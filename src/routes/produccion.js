const express = require('express');
const mongoose = require('mongoose');
const OrdenManufactura = require('../models/OrdenManufactura');
const Corte = require('../models/Corte');
const Documento = require('../models/Documento');
const { requireUser } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { avisar } = require('../lib/flash');
const { pageNum, paginar } = require('../lib/paginacion');
const { filtroOrdenes, fold } = require('../lib/texto');
const { urlBom } = require('../lib/odoo');
const { sincronizarOrdenes } = require('../lib/manufactura');
const { enlaceDrive, nombreDesdeDrive } = require('../lib/drive');
const { clip, parseCantidad, formatCantidad, formatDia, formatFecha } = require('../lib/format');
const { leerOrdenCompra, agregarCorteACompra, leerCantidadesRecibidas, asignarUrlCompra } = require('../lib/compra');
const { etiquetaNivel } = require('../lib/roles');

const PAGE_SIZE = 20;
const router = express.Router();

function cantidadCorte(valor) {
  if (String(valor ?? '').trim() === '') return 1;
  const n = parseCantidad(valor);
  return n > 0 ? n : 1;
}

function borradorCorte(body) {
  return {
    link: String(body.link || ''),
    cantidad: String(body.cantidad ?? '1'),
  };
}

function ordenVisible(corte, ordenFija) {
  if (ordenFija) return ordenFija;
  const orden = corte.orden;
  if (orden && typeof orden === 'object' && orden.referencia != null) return orden;
  return null;
}

function textoCorte(corte, orden) {
  const pedida = corte.cantidad == null ? 1 : corte.cantidad;
  const partes = [
    corte.numero,
    corte.nombre,
    formatCantidad(pedida),
    corte.cantidadRecibida == null ? '' : formatCantidad(corte.cantidadRecibida),
    formatFecha(corte.createdAt),
    corte.ordenCompra,
    corte.confirmada == null ? '' : (corte.confirmada ? 'si' : 'no'),
    formatDia(corte.fechaEsperada),
    corte.proveedor,
    formatDia(corte.fechaCompra),
    corte.nota,
    orden && orden.referencia,
    orden && orden.origen,
    orden && orden.cliente,
    orden && orden.titulo,
    orden && orden.producto,
  ];
  return fold(partes.filter((parte) => parte != null && String(parte).trim()).join(' '));
}

function mismaRecibida(a, b) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return Math.abs(Number(a) - Number(b)) < 0.0005;
}

function pintar(corte) {
  const pedida = Number(corte.cantidad == null ? 1 : corte.cantidad);
  if (corte.cantidadRecibida == null || !Number.isFinite(Number(corte.cantidadRecibida))) {
    corte.recibidaClase = '';
  } else {
    corte.recibidaClase = Math.abs(pedida - Number(corte.cantidadRecibida)) < 0.0005 ? 'bien' : 'mal';
  }
  if (corte.confirmada === true) corte.confirmadaClase = 'bien';
  else if (corte.confirmada === false) corte.confirmadaClase = 'mal';
  else corte.confirmadaClase = '';
}

async function aplicarRecibidas(cortes, ordenFija) {
  if (!cortes.length) return;
  let consultaOk = false;
  let mapa = new Map();
  const conCompra = cortes.some((corte) => String(corte.ordenCompra || '').trim());
  if (conCompra) {
    try {
      mapa = await leerCantidadesRecibidas(cortes);
      consultaOk = true;
    } catch (err) {
      consultaOk = false;
    }
  } else {
    consultaOk = true;
  }
  const ops = [];
  for (const corte of cortes) {
    const anterior = corte.cantidadRecibida;
    if (!String(corte.ordenCompra || '').trim()) corte.cantidadRecibida = null;
    else if (mapa.has(String(corte._id))) corte.cantidadRecibida = mapa.get(String(corte._id));
    else if (consultaOk) corte.cantidadRecibida = null;
    const texto = textoCorte(corte, ordenVisible(corte, ordenFija));
    if (!mismaRecibida(anterior, corte.cantidadRecibida) || texto !== (corte.textoFold || '')) {
      ops.push({
        updateOne: {
          filter: { _id: corte._id },
          update: { $set: { cantidadRecibida: corte.cantidadRecibida, textoFold: texto } },
        },
      });
    }
    corte.textoFold = texto;
    pintar(corte);
  }
  if (ops.length) await Corte.bulkWrite(ops);
}

async function completarTextosPendientes() {
  const pendientes = await Corte.find({
    $or: [{ textoFold: '' }, { textoFold: null }, { textoFold: { $exists: false } }],
  }).populate('orden').limit(500).lean();
  if (!pendientes.length) return;
  await Corte.bulkWrite(pendientes.map((corte) => ({
    updateOne: {
      filter: { _id: corte._id },
      update: { $set: { textoFold: textoCorte(corte, ordenVisible(corte)) } },
    },
  })));
}

function etiquetaRol(nivel) {
  return etiquetaNivel(nivel);
}

function porcentajeDoc(valor) {
  const n = Math.round(Number(valor) / 25) * 25;
  if (!Number.isFinite(n)) return 0;
  return Math.min(100, Math.max(0, n));
}

function borradorDocumento(body) {
  const compras = body.compras === '1';
  const produccion = body.produccion === '1';
  const calidad = body.calidad === '1';
  const ingenieria = body.ingenieria === '1';
  return {
    link: String(body.link || ''),
    compras,
    produccion,
    calidad,
    ingenieria,
    porcentajeCompras: compras ? porcentajeDoc(body.porcentajeCompras) : 0,
    porcentajeProduccion: produccion ? porcentajeDoc(body.porcentajeProduccion) : 0,
    porcentajeCalidad: calidad ? porcentajeDoc(body.porcentajeCalidad) : 0,
    porcentajeIngenieria: ingenieria ? porcentajeDoc(body.porcentajeIngenieria) : 0,
  };
}

function puedeCambiarDocumento(user, doc) {
  if (!user) return false;
  if (user.nivel === 'administrador') return true;
  return !!doc.creadoPor && String(doc.creadoPor) === String(user.id);
}

async function mostrarOrden(res, orden, extra) {
  const cortes = await Corte.find({ orden: orden._id }).sort({ numero: 1 }).lean();
  const documentos = await Documento.find({ orden: orden._id }).sort({ numero: 1 }).lean();
  const usuario = res.req.session && res.req.session.user;
  documentos.forEach((doc) => {
    doc.puedeCambiar = puedeCambiarDocumento(usuario, doc);
  });
  await aplicarRecibidas(cortes, orden);
  await asignarUrlCompra(cortes);
  res.render('orden', {
    title: orden.referencia || 'Orden de manufactura',
    seccion: 'produccion',
    orden: { ...orden, urlLista: urlBom(orden.bomId) },
    cortes,
    documentos,
    borrador: extra && extra.borrador,
  });
}

router.get('/produccion', requireUser, (req, res) => {
  res.render('produccion', { title: 'Producción', seccion: 'produccion' });
});

router.post('/produccion/actualizar', requireUser, asyncRoute(async (req, res) => {
  try {
    const resumen = await sincronizarOrdenes();
    avisar(req, 'ok', resumen.mensaje);
    return res.redirect('/produccion/ordenes');
  } catch (err) {
    const mensaje = err.status
      ? err.message
      : 'No se pudieron actualizar las órdenes de manufactura.';
    avisar(req, 'error', mensaje);
    return res.redirect('/produccion');
  }
}));

function volverOrdenes(req) {
  const params = new URLSearchParams();
  const q = String(req.body.q || req.query.q || '');
  if (q) params.set('q', q);
  const pagina = pageNum(req.body.page || req.query.page);
  if (pagina > 1) params.set('page', String(pagina));
  if (String(req.body.ocultos || req.query.ocultos || '') === '1') params.set('ocultos', '1');
  const consulta = params.toString();
  return `/produccion/ordenes${consulta ? `?${consulta}` : ''}`;
}

router.get('/produccion/ordenes', requireUser, asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const verOcultos = String(req.query.ocultos || '') === '1';
  const filtro = filtroOrdenes(q);
  if (!verOcultos) filtro.oculto = { $ne: true };
  const total = await OrdenManufactura.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const ordenes = await OrdenManufactura.find(filtro)
    .sort({ referencia: -1, odooId: -1 })
    .skip((pagina - 1) * PAGE_SIZE)
    .limit(PAGE_SIZE)
    .lean();
  ordenes.forEach((orden) => {
    orden.urlLista = urlBom(orden.bomId);
  });
  res.render('ordenes', {
    title: 'O. Manufactura',
    seccion: 'produccion',
    ordenes,
    q,
    verOcultos,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q, verOcultos ? { ocultos: '1' } : null),
    claseCuerpo: 'lista-fit',
  });
}));

router.post('/produccion/ordenes/:id/ocultar', requireUser, asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const resultado = await OrdenManufactura.updateOne(
    { _id: req.params.id },
    { $set: { oculto: req.body.oculto === '1' } }
  );
  if (!resultado.matchedCount) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  return res.redirect(volverOrdenes(req));
}));

router.get('/produccion/cortes', requireUser, asyncRoute(async (req, res) => {
  await completarTextosPendientes();
  const vinculados = await Corte.find({ ordenCompra: { $nin: ['', null] } }).populate('orden').lean();
  if (vinculados.length) await aplicarRecibidas(vinculados);
  const sueltos = await Corte.find({ $or: [{ ordenCompra: '' }, { ordenCompra: null }] }).populate('orden').lean();
  const textos = sueltos.flatMap((corte) => {
    const texto = textoCorte(corte, ordenVisible(corte));
    if (texto === (corte.textoFold || '')) return [];
    return [{ updateOne: { filter: { _id: corte._id }, update: { $set: { textoFold: texto } } } }];
  });
  if (textos.length) await Corte.bulkWrite(textos);
  const q = String(req.query.q || '');
  const filtro = filtroOrdenes(q);
  const total = await Corte.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const cortes = await Corte.find(filtro)
    .sort({ numero: -1 })
    .skip((pagina - 1) * PAGE_SIZE)
    .limit(PAGE_SIZE)
    .populate('orden')
    .lean();
  cortes.forEach(pintar);
  await asignarUrlCompra(cortes);
  res.render('cortes', {
    title: 'Cortes',
    seccion: 'produccion',
    cortes,
    q,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q),
  });
}));

router.get('/produccion/ordenes/:id', requireUser, asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const orden = await OrdenManufactura.findById(req.params.id).lean();
  if (!orden) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  return mostrarOrden(res, orden);
}));

router.post('/produccion/ordenes/:id/cortes', requireUser, asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const orden = await OrdenManufactura.findById(req.params.id).lean();
  if (!orden) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const form = borradorCorte(req.body);
  const link = enlaceDrive(form.link);
  if (!link) {
    res.locals.flash = { tipo: 'error', mensaje: 'Pegá un enlace de Google Drive.' };
    return res.render('agregar-corte', {
      title: 'Agregar corte',
      seccion: 'produccion',
      orden,
      borrador: form,
    });
  }
  const nombre = clip(await nombreDesdeDrive(link), 300);
  const ultimo = await Corte.findOne().sort({ numero: -1 }).select('numero').lean();
  const numero = (ultimo && ultimo.numero || 0) + 1;
  const creado = await Corte.create({
    numero,
    orden: orden._id,
    link,
    nombre,
    cantidad: cantidadCorte(form.cantidad),
  });
  await Corte.updateOne({ _id: creado._id }, {
    $set: { textoFold: textoCorte(creado.toObject(), orden) },
  });
  avisar(req, 'ok', nombre
    ? 'Se agregó el corte. El nombre del archivo se leyó desde Drive.'
    : 'Se agregó el corte. Drive no informó el nombre del archivo.');
  return res.redirect(`/produccion/ordenes/${orden._id}`);
}));

async function cargarCorte(req, res) {
  if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.corteId)) return null;
  const orden = await OrdenManufactura.findById(req.params.id).lean();
  if (!orden) return null;
  const corte = await Corte.findOne({ _id: req.params.corteId, orden: orden._id }).lean();
  if (!corte) return null;
  return { orden, corte };
}

router.get('/produccion/ordenes/:id/documentos/nuevo', requireUser, asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const orden = await OrdenManufactura.findById(req.params.id).lean();
  if (!orden) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  return res.render('agregar-documento', {
    title: 'Agregar documento',
    seccion: 'produccion',
    orden,
    rol: etiquetaRol(req.session.user && req.session.user.nivel),
    borrador: null,
  });
}));

router.post('/produccion/ordenes/:id/documentos', requireUser, asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const orden = await OrdenManufactura.findById(req.params.id).lean();
  if (!orden) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const borrador = borradorDocumento(req.body);
  const link = enlaceDrive(borrador.link);
  if (!link) {
    res.locals.flash = { tipo: 'error', mensaje: 'Pegá un enlace de Google Drive.' };
    return res.render('agregar-documento', {
      title: 'Agregar documento',
      seccion: 'produccion',
      orden,
      rol: etiquetaRol(req.session.user && req.session.user.nivel),
      borrador,
    });
  }
  const nombre = clip(await nombreDesdeDrive(link), 300);
  const ultimo = await Documento.findOne().sort({ numero: -1 }).select('numero').lean();
  const numero = (ultimo && ultimo.numero || 0) + 1;
  await Documento.create({
    numero,
    orden: orden._id,
    link,
    nombre,
    rol: etiquetaRol(req.session.user && req.session.user.nivel),
    creadoPor: String(req.session.user.id),
    porcentajeCompras: borrador.porcentajeCompras,
    porcentajeProduccion: borrador.porcentajeProduccion,
    porcentajeCalidad: borrador.porcentajeCalidad,
    porcentajeIngenieria: borrador.porcentajeIngenieria,
    compras: borrador.compras,
    produccion: borrador.produccion,
    calidad: borrador.calidad,
    ingenieria: borrador.ingenieria,
  });
  avisar(req, 'ok', nombre
    ? 'Se agregó el documento. El nombre del archivo se leyó desde Drive.'
    : 'Se agregó el documento. Drive no informó el nombre del archivo.');
  return res.redirect(`/produccion/ordenes/${orden._id}`);
}));

async function cargarDocumento(req) {
  if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.docId)) return null;
  const orden = await OrdenManufactura.findById(req.params.id).lean();
  if (!orden) return null;
  const documento = await Documento.findOne({ _id: req.params.docId, orden: orden._id }).lean();
  if (!documento) return null;
  return { orden, documento };
}

router.get('/produccion/ordenes/:id/documentos/:docId', requireUser, asyncRoute(async (req, res) => {
  const datos = await cargarDocumento(req);
  if (!datos) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'El documento no existe.' });
  const puede = puedeCambiarDocumento(req.session.user, datos.documento);
  return res.render('agregar-documento', {
    title: puede ? 'Cambiar documento' : 'Documento',
    seccion: 'produccion',
    orden: datos.orden,
    rol: datos.documento.rol || etiquetaRol(null),
    documento: datos.documento,
    puedeCambiar: puede,
    borrador: null,
  });
}));

router.post('/produccion/ordenes/:id/documentos/:docId', requireUser, asyncRoute(async (req, res) => {
  const datos = await cargarDocumento(req);
  if (!datos) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'El documento no existe.' });
  if (!puedeCambiarDocumento(req.session.user, datos.documento)) {
    avisar(req, 'error', 'Solo el usuario que lo creó o un administrador puede cambiar este documento.');
    return res.redirect(`/produccion/ordenes/${datos.orden._id}/documentos/${datos.documento._id}`);
  }
  const borrador = borradorDocumento(req.body);
  const link = enlaceDrive(borrador.link);
  if (!link) {
    res.locals.flash = { tipo: 'error', mensaje: 'Pegá un enlace de Google Drive.' };
    return res.render('agregar-documento', {
      title: 'Cambiar documento',
      seccion: 'produccion',
      orden: datos.orden,
      rol: datos.documento.rol,
      documento: datos.documento,
      puedeCambiar: true,
      borrador,
    });
  }
  const nombre = clip(await nombreDesdeDrive(link), 300);
  await Documento.updateOne({ _id: datos.documento._id }, {
    $set: {
      link,
      nombre,
      porcentajeCompras: borrador.porcentajeCompras,
      porcentajeProduccion: borrador.porcentajeProduccion,
      porcentajeCalidad: borrador.porcentajeCalidad,
      porcentajeIngenieria: borrador.porcentajeIngenieria,
      compras: borrador.compras,
      produccion: borrador.produccion,
      calidad: borrador.calidad,
      ingenieria: borrador.ingenieria,
    },
  });
  avisar(req, 'ok', 'Se actualizó el documento.');
  return res.redirect(`/produccion/ordenes/${datos.orden._id}`);
}));

router.get('/produccion/ordenes/:id/cortes/nuevo', requireUser, asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const orden = await OrdenManufactura.findById(req.params.id).lean();
  if (!orden) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  return res.render('agregar-corte', {
    title: 'Agregar corte',
    seccion: 'produccion',
    orden,
    borrador: null,
  });
}));

router.get('/produccion/ordenes/:id/cortes/:corteId', requireUser, asyncRoute(async (req, res) => {
  const datos = await cargarCorte(req, res);
  if (!datos) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'El corte no existe.' });
  await aplicarRecibidas([datos.corte], datos.orden);
  return res.render('corte', {
    title: datos.corte.nombre || `Corte ${datos.corte.numero}`,
    seccion: 'produccion',
    orden: datos.orden,
    corte: datos.corte,
  });
}));

router.post('/produccion/ordenes/:id/cortes/:corteId', requireUser, asyncRoute(async (req, res) => {
  const datos = await cargarCorte(req, res);
  if (!datos) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'El corte no existe.' });
  const cantidad = cantidadCorte(req.body.cantidad);
  const ordenCompra = clip(req.body.ordenCompra, 80);
  const nota = clip(req.body.nota, 4000);
  const cambios = {
    cantidad,
    ordenCompra,
    nota,
    proveedor: '',
    fechaEsperada: null,
    confirmada: null,
    cantidadRecibida: null,
  };
  const guardarLocal = async () => {
    cambios.textoFold = textoCorte({ ...datos.corte, ...cambios }, datos.orden);
    await Corte.updateOne({ _id: datos.corte._id }, { $set: cambios });
  };
  if (!ordenCompra) {
    await guardarLocal();
    avisar(req, 'ok', 'Se guardó el corte.');
    return res.redirect(`/produccion/ordenes/${datos.orden._id}/cortes/${datos.corte._id}`);
  }
  let compra;
  try {
    compra = await leerOrdenCompra(ordenCompra);
  } catch (err) {
    res.locals.flash = { tipo: 'error', mensaje: err.status ? err.message : 'No se pudo consultar la orden de compra en Odoo.' };
    const corteVista = { ...datos.corte, cantidad, ordenCompra, nota };
    pintar(corteVista);
    return res.render('corte', {
      title: datos.corte.nombre || `Corte ${datos.corte.numero}`,
      seccion: 'produccion',
      orden: datos.orden,
      corte: corteVista,
    });
  }
  if (!compra) {
    await guardarLocal();
    res.locals.flash = { tipo: 'error', mensaje: 'No coincide con ninguna orden de compra.' };
    const corteVista = { ...datos.corte, ...cambios };
    pintar(corteVista);
    return res.render('corte', {
      title: datos.corte.nombre || `Corte ${datos.corte.numero}`,
      seccion: 'produccion',
      orden: datos.orden,
      corte: corteVista,
    });
  }
  cambios.ordenCompra = compra.nombre;
  cambios.proveedor = compra.proveedor;
  cambios.fechaEsperada = compra.fechaEsperada;
  cambios.confirmada = compra.confirmada;
  await guardarLocal();
  try {
    const publicado = await agregarCorteACompra({
      compra,
      numero: datos.corte.numero,
      link: datos.corte.link,
      cantidad,
      archivo: datos.corte.nombre,
    });
    cambios.cantidadRecibida = publicado.cantidadRecibida;
    await guardarLocal();
    const accion = publicado.nueva
      ? `Se agregó ${publicado.nombre} a ${compra.nombre}.`
      : `Se actualizó la cantidad de ${publicado.nombre} en ${compra.nombre}.`;
    avisar(req, 'ok', `Se completaron el proveedor y la fecha esperada desde ${compra.nombre}. ${accion}`);
  } catch (err) {
    avisar(req, 'error', err.status ? err.message : 'Se guardó el corte, pero no se pudo agregar el producto a la orden de compra.');
  }
  return res.redirect(`/produccion/ordenes/${datos.orden._id}/cortes/${datos.corte._id}`);
}));

router.post('/produccion/ordenes/:id/cortes/:corteId/borrar', requireUser, asyncRoute(async (req, res) => {
  const datos = await cargarCorte(req, res);
  if (!datos) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'El corte no existe.' });
  if (datos.corte.confirmada) {
    avisar(req, 'error', 'No se puede borrar un corte de una orden de compra confirmada.');
    return res.redirect(`/produccion/ordenes/${datos.orden._id}`);
  }
  await Corte.deleteOne({ _id: datos.corte._id });
  avisar(req, 'ok', 'Se borró el corte.');
  return res.redirect(`/produccion/ordenes/${datos.orden._id}`);
}));

module.exports = router;
