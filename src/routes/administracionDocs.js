const express = require('express');
const mongoose = require('mongoose');
const { requireSeccion } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { pageNum, paginar } = require('../lib/paginacion');
const { terminosBusqueda, termRegex, coincideBusqueda } = require('../lib/texto');
const Captura = require('../models/Captura');
const User = require('../models/User');
const { etiquetaTipo, etiquetaClase, etiquetaCategoria, importesFactura } = require('../lib/capturas');
const { formatPrecio } = require('../lib/format');

const router = express.Router();
const PAGE = 20;
const PAGE_USUARIOS = 40;

function filtroDe(clase, q, usuarioId) {
  const partes = [{ tipo: 'factura', clase }];
  if (usuarioId) partes.push({ usuarioId: String(usuarioId) });
  terminosBusqueda(q).forEach((termino) => partes.push({ texto: termRegex(termino) }));
  return { $and: partes };
}

function filtroGastos(q) {
  const partes = [{
    tipo: 'factura',
    $or: [
      { clase: 'gastos' },
      { clase: 'recuperoiva' },
      { clase: 'viaticos', $or: [{ numero: { $nin: [null, ''] } }, { cuit: { $nin: [null, ''] } }] },
    ],
  }];
  terminosBusqueda(q).forEach((termino) => partes.push({ texto: termRegex(termino) }));
  return { $and: partes };
}

function esAdelanto(doc) {
  return doc && (doc.clase === 'reciboadelanto' || (doc.clase === 'viaticos' && !doc.numero && !doc.cuit));
}

function plata(valor) {
  return Math.round((Number(valor) || 0) * 100) / 100;
}

function importeDe(doc) {
  const monto = plata(doc && doc.precio);
  return esAdelanto(doc) ? monto : -monto;
}

function conSaldos(filas) {
  let saldo = 0;
  return (filas || []).map((fila) => {
    const importe = importeDe(fila);
    saldo = plata(saldo + importe);
    return { ...fila, importe, saldo };
  });
}

function idUsuario(valor) {
  return mongoose.isValidObjectId(valor) ? String(valor) : '';
}

async function totalesPorUsuario(clase) {
  const filas = await Captura.aggregate([
    { $match: { tipo: 'factura', clase, usuarioId: { $gt: '' } } },
    { $group: { _id: '$usuarioId', cantidad: { $sum: 1 }, total: { $sum: { $ifNull: ['$precio', 0] } } } },
  ]);
  return new Map(filas.map((fila) => [String(fila._id), {
    cantidad: fila.cantidad || 0,
    total: fila.total || 0,
  }]));
}

async function saldosViaticos() {
  const docs = await Captura.find({
    tipo: 'factura',
    usuarioId: { $gt: '' },
    clase: { $in: ['reciboadelanto', 'viaticos'] },
  }).select('usuarioId clase precio numero cuit').lean();
  const mapa = new Map();
  docs.forEach((doc) => {
    const id = String(doc.usuarioId);
    const actual = mapa.get(id) || { cantidad: 0, total: 0 };
    actual.cantidad += 1;
    actual.total = Math.round((actual.total + importeDe(doc)) * 100) / 100;
    mapa.set(id, actual);
  });
  return mapa;
}

async function totalDeUsuario(clase, usuarioId) {
  const filas = await Captura.aggregate([
    { $match: { tipo: 'factura', clase, usuarioId: String(usuarioId) } },
    { $group: { _id: null, total: { $sum: { $ifNull: ['$precio', 0] } } } },
  ]);
  return filas[0] ? filas[0].total || 0 : 0;
}

function textoTotal(valor) {
  return `${formatPrecio(valor || 0)} ARS`;
}

function importesGasto(doc) {
  const importes = importesFactura(doc);
  const total = importes.total;
  const iva = importes.iva;
  const otrosImpuestos = importes.otrosImpuestos;
  const precioNeto = importes.neto != null
    ? importes.neto
    : (total != null && iva != null && otrosImpuestos != null
      ? Math.round((total - iva - otrosImpuestos) * 100) / 100
      : null);
  const netoReal = total != null && iva != null
    ? Math.round((total - iva) * 100) / 100
    : null;
  return {
    ...doc,
    precio: total,
    precioNeto,
    iva,
    otrosImpuestos,
    netoReal,
    sumaNetoReal: doc && doc.clase !== 'recuperoiva',
  };
}

function sumaNetoReal(filas) {
  return (filas || []).reduce((suma, fila) => {
    if (!fila.sumaNetoReal || fila.netoReal == null) return suma;
    return Math.round((suma + fila.netoReal) * 100) / 100;
  }, 0);
}

router.get('/administracion/gastos', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const filtro = filtroGastos(q);
  const total = await Captura.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / PAGE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const todos = (await Captura.find(filtro).select('-imagen').sort({ createdAt: -1 }).lean()).map(importesGasto);
  const filas = todos.slice((pagina - 1) * PAGE, pagina * PAGE);
  res.render('administracion-docs', {
    title: 'Gastos',
    seccion: 'gastos',
    titulo: 'Gastos',
    ayuda: `${total} ${total === 1 ? 'documento' : 'documentos'}${q ? ` para «${q}»` : ''}. Entran viáticos, recupero IVA y gastos. El neto real suma viáticos y gastos.`,
    totalTodo: textoTotal(sumaNetoReal(todos)),
    totalEtiqueta: 'Neto real',
    ruta: '/administracion/gastos',
    volver: '',
    columnasGastos: true,
    filas,
    q,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q),
    etiquetaTipo,
    etiquetaClase,
    etiquetaCategoria,
  });
}));

router.get('/administracion/viaticos', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const terminos = terminosBusqueda(q);
  const usuarios = await User.find().select('nombre email').sort({ nombre: 1, email: 1 }).lean();
  const porUsuario = await saldosViaticos();
  let lista = usuarios.map((usuario) => {
    const dato = porUsuario.get(String(usuario._id)) || { cantidad: 0, total: 0 };
    return {
      id: String(usuario._id),
      nombre: usuario.nombre || usuario.email || 'Usuario',
      cantidad: dato.cantidad,
      totalTexto: textoTotal(dato.total),
    };
  });
  if (terminos.length) {
    lista = lista.filter((usuario) => coincideBusqueda(usuario.nombre, terminos));
  }
  const total = lista.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE_USUARIOS));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = lista.slice((pagina - 1) * PAGE_USUARIOS, pagina * PAGE_USUARIOS);
  res.render('viaticos-usuarios', {
    title: 'Viáticos',
    seccion: 'viaticos',
    titulo: 'Viáticos',
    ruta: '/administracion/viaticos',
    columna: 'Movimientos',
    columnaTotal: 'Saldo',
    ayudaSaldo: 'El adelanto suma y el viático resta.',
    filas,
    q,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q),
  });
}));

router.get('/administracion/viaticos/:id', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const id = idUsuario(req.params.id);
  const usuario = id ? await User.findById(id).select('nombre email').lean() : null;
  if (!usuario) return res.redirect('/administracion/viaticos');
  const q = String(req.query.q || '');
  const libro = conSaldos(await Captura.find({
    tipo: 'factura',
    usuarioId: id,
    clase: { $in: ['reciboadelanto', 'viaticos'] },
  }).select('-imagen').sort({ createdAt: 1, _id: 1 }).lean());
  const saldoActual = libro.length ? libro[libro.length - 1].saldo : 0;
  const visibles = q
    ? libro.filter((fila) => coincideBusqueda(fila.texto, terminosBusqueda(q)))
    : libro;
  const total = visibles.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = visibles.slice().reverse().slice((pagina - 1) * PAGE, pagina * PAGE);
  const nombre = usuario.nombre || usuario.email || 'Usuario';
  res.render('administracion-docs', {
    title: `Viáticos · ${nombre}`,
    seccion: 'viaticos',
    titulo: nombre,
    ayuda: `${total} ${total === 1 ? 'movimiento' : 'movimientos'}${q ? ` para «${q}»` : ''}. El adelanto suma y el viático resta.`,
    totalTodo: textoTotal(saldoActual),
    totalEtiqueta: 'Saldo',
    libro: true,
    ruta: `/administracion/viaticos/${id}`,
    volver: '/administracion/viaticos',
    filas,
    q,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q),
    etiquetaTipo,
    etiquetaClase,
    etiquetaCategoria,
  });
}));

router.get('/administracion/recupero-iva', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const terminos = terminosBusqueda(q);
  const usuarios = await User.find().select('nombre email').sort({ nombre: 1, email: 1 }).lean();
  const porUsuario = await totalesPorUsuario('recuperoiva');
  let lista = usuarios.map((usuario) => {
    const dato = porUsuario.get(String(usuario._id)) || { cantidad: 0, total: 0 };
    return {
      id: String(usuario._id),
      nombre: usuario.nombre || usuario.email || 'Usuario',
      cantidad: dato.cantidad,
      totalTexto: textoTotal(dato.total),
    };
  });
  if (terminos.length) {
    lista = lista.filter((usuario) => coincideBusqueda(usuario.nombre, terminos));
  }
  const total = lista.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE_USUARIOS));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = lista.slice((pagina - 1) * PAGE_USUARIOS, pagina * PAGE_USUARIOS);
  res.render('viaticos-usuarios', {
    title: 'Recupero IVA',
    seccion: 'recuperoiva',
    titulo: 'Recupero IVA',
    ruta: '/administracion/recupero-iva',
    columna: 'Recupero IVA',
    filas,
    q,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q),
  });
}));

router.get('/administracion/recupero-iva/:id', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const id = idUsuario(req.params.id);
  const usuario = id ? await User.findById(id).select('nombre email').lean() : null;
  if (!usuario) return res.redirect('/administracion/recupero-iva');
  const q = String(req.query.q || '');
  const filtro = filtroDe('recuperoiva', q, id);
  const total = await Captura.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / PAGE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = (await Captura.find(filtro).select('-imagen')
    .sort({ createdAt: -1 })
    .skip((pagina - 1) * PAGE)
    .limit(PAGE)
    .lean()).map((fila) => {
    const importes = importesFactura(fila);
    return { ...fila, neto: importes.neto, iva: importes.iva, otrosImpuestos: importes.otrosImpuestos, precio: importes.total };
  });
  const nombre = usuario.nombre || usuario.email || 'Usuario';
  const suma = await totalDeUsuario('recuperoiva', id);
  res.render('administracion-docs', {
    title: `Recupero IVA · ${nombre}`,
    seccion: 'recuperoiva',
    titulo: nombre,
    ayuda: `${total} ${total === 1 ? 'documento' : 'documentos'}${q ? ` para «${q}»` : ''}.`,
    totalTodo: textoTotal(suma),
    ruta: `/administracion/recupero-iva/${id}`,
    volver: '/administracion/recupero-iva',
    columnasImportes: true,
    filas,
    q,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q),
    etiquetaTipo,
    etiquetaClase,
    etiquetaCategoria,
  });
}));

router.get('/administracion/recibo-adelanto', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const terminos = terminosBusqueda(q);
  const usuarios = await User.find().select('nombre email').sort({ nombre: 1, email: 1 }).lean();
  const porUsuario = await totalesPorUsuario('reciboadelanto');
  let lista = usuarios.map((usuario) => {
    const dato = porUsuario.get(String(usuario._id)) || { cantidad: 0, total: 0 };
    return {
      id: String(usuario._id),
      nombre: usuario.nombre || usuario.email || 'Usuario',
      cantidad: dato.cantidad,
      totalTexto: textoTotal(dato.total),
    };
  });
  if (terminos.length) {
    lista = lista.filter((usuario) => coincideBusqueda(usuario.nombre, terminos));
  }
  const total = lista.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE_USUARIOS));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = lista.slice((pagina - 1) * PAGE_USUARIOS, pagina * PAGE_USUARIOS);
  res.render('viaticos-usuarios', {
    title: 'Recibo adelanto',
    seccion: 'reciboadelanto',
    titulo: 'Recibo adelanto',
    ruta: '/administracion/recibo-adelanto',
    columna: 'Recibo adelanto',
    filas,
    q,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q),
  });
}));

router.get('/administracion/recibo-adelanto/:id', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const id = idUsuario(req.params.id);
  const usuario = id ? await User.findById(id).select('nombre email').lean() : null;
  if (!usuario) return res.redirect('/administracion/recibo-adelanto');
  const q = String(req.query.q || '');
  const filtro = filtroDe('reciboadelanto', q, id);
  const total = await Captura.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / PAGE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = await Captura.find(filtro).select('-imagen')
    .sort({ createdAt: -1 })
    .skip((pagina - 1) * PAGE)
    .limit(PAGE)
    .lean();
  const nombre = usuario.nombre || usuario.email || 'Usuario';
  const suma = await totalDeUsuario('reciboadelanto', id);
  res.render('administracion-docs', {
    title: `Recibo adelanto · ${nombre}`,
    seccion: 'reciboadelanto',
    titulo: nombre,
    ayuda: `${total} ${total === 1 ? 'documento' : 'documentos'}${q ? ` para «${q}»` : ''}.`,
    totalTodo: textoTotal(suma),
    ruta: `/administracion/recibo-adelanto/${id}`,
    volver: '/administracion/recibo-adelanto',
    filas,
    q,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q),
    etiquetaTipo,
    etiquetaClase,
    etiquetaCategoria,
  });
}));

module.exports = router;
