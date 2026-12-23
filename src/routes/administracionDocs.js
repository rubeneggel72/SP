const express = require('express');
const mongoose = require('mongoose');
const { requireSeccion } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { pageNum, paginar } = require('../lib/paginacion');
const { terminosBusqueda, termRegex, coincideBusqueda } = require('../lib/texto');
const Captura = require('../models/Captura');
const User = require('../models/User');
const { etiquetaTipo, etiquetaClase } = require('../lib/capturas');

const router = express.Router();
const PAGE = 20;
const PAGE_USUARIOS = 40;

function filtroDe(clase, q, usuarioId) {
  const partes = [{ tipo: 'factura', clase }];
  if (usuarioId) partes.push({ usuarioId: String(usuarioId) });
  terminosBusqueda(q).forEach((termino) => partes.push({ texto: termRegex(termino) }));
  return { $and: partes };
}

function idUsuario(valor) {
  return mongoose.isValidObjectId(valor) ? String(valor) : '';
}

router.get('/administracion/gastos', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const filtro = filtroDe('gastos', q);
  const total = await Captura.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / PAGE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = await Captura.find(filtro).select('-imagen')
    .sort({ createdAt: -1 })
    .skip((pagina - 1) * PAGE)
    .limit(PAGE)
    .lean();
  res.render('administracion-docs', {
    title: 'Gastos',
    seccion: 'gastos',
    titulo: 'Gastos',
    ayuda: `${total} ${total === 1 ? 'documento' : 'documentos'}${q ? ` para «${q}»` : ''}.`,
    ruta: '/administracion/gastos',
    volver: '',
    filas,
    q,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q),
    etiquetaTipo,
    etiquetaClase,
  });
}));

router.get('/administracion/viaticos', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const terminos = terminosBusqueda(q);
  const usuarios = await User.find().select('nombre email').sort({ nombre: 1, email: 1 }).lean();
  const conteos = await Captura.aggregate([
    { $match: { tipo: 'factura', clase: 'viaticos', usuarioId: { $gt: '' } } },
    { $group: { _id: '$usuarioId', cantidad: { $sum: 1 } } },
  ]);
  const porUsuario = new Map(conteos.map((fila) => [String(fila._id), fila.cantidad]));
  let lista = usuarios.map((usuario) => ({
    id: String(usuario._id),
    nombre: usuario.nombre || usuario.email || 'Usuario',
    cantidad: porUsuario.get(String(usuario._id)) || 0,
  }));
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
    columna: 'Viáticos',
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
  const filtro = filtroDe('viaticos', q, id);
  const total = await Captura.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / PAGE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = await Captura.find(filtro).select('-imagen')
    .sort({ createdAt: -1 })
    .skip((pagina - 1) * PAGE)
    .limit(PAGE)
    .lean();
  const nombre = usuario.nombre || usuario.email || 'Usuario';
  res.render('administracion-docs', {
    title: `Viáticos · ${nombre}`,
    seccion: 'viaticos',
    titulo: nombre,
    ayuda: `${total} ${total === 1 ? 'viático' : 'viáticos'}${q ? ` para «${q}»` : ''}.`,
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
  });
}));

router.get('/administracion/recupero-iva', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const terminos = terminosBusqueda(q);
  const usuarios = await User.find().select('nombre email').sort({ nombre: 1, email: 1 }).lean();
  const conteos = await Captura.aggregate([
    { $match: { tipo: 'factura', clase: 'recuperoiva', usuarioId: { $gt: '' } } },
    { $group: { _id: '$usuarioId', cantidad: { $sum: 1 } } },
  ]);
  const porUsuario = new Map(conteos.map((fila) => [String(fila._id), fila.cantidad]));
  let lista = usuarios.map((usuario) => ({
    id: String(usuario._id),
    nombre: usuario.nombre || usuario.email || 'Usuario',
    cantidad: porUsuario.get(String(usuario._id)) || 0,
  }));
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
  const filas = await Captura.find(filtro).select('-imagen')
    .sort({ createdAt: -1 })
    .skip((pagina - 1) * PAGE)
    .limit(PAGE)
    .lean();
  const nombre = usuario.nombre || usuario.email || 'Usuario';
  res.render('administracion-docs', {
    title: `Recupero IVA · ${nombre}`,
    seccion: 'recuperoiva',
    titulo: nombre,
    ayuda: `${total} ${total === 1 ? 'documento' : 'documentos'}${q ? ` para «${q}»` : ''}.`,
    ruta: `/administracion/recupero-iva/${id}`,
    volver: '/administracion/recupero-iva',
    filas,
    q,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q),
    etiquetaTipo,
    etiquetaClase,
  });
}));

router.get('/administracion/recibo-adelanto', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const terminos = terminosBusqueda(q);
  const usuarios = await User.find().select('nombre email').sort({ nombre: 1, email: 1 }).lean();
  const conteos = await Captura.aggregate([
    { $match: { tipo: 'factura', clase: 'reciboadelanto', usuarioId: { $gt: '' } } },
    { $group: { _id: '$usuarioId', cantidad: { $sum: 1 } } },
  ]);
  const porUsuario = new Map(conteos.map((fila) => [String(fila._id), fila.cantidad]));
  let lista = usuarios.map((usuario) => ({
    id: String(usuario._id),
    nombre: usuario.nombre || usuario.email || 'Usuario',
    cantidad: porUsuario.get(String(usuario._id)) || 0,
  }));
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
  res.render('administracion-docs', {
    title: `Recibo adelanto · ${nombre}`,
    seccion: 'reciboadelanto',
    titulo: nombre,
    ayuda: `${total} ${total === 1 ? 'documento' : 'documentos'}${q ? ` para «${q}»` : ''}.`,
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
  });
}));

module.exports = router;
