const express = require('express');
const { requireUser } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { avisar } = require('../lib/flash');
const { pageNum, paginar } = require('../lib/paginacion');
const { fold, terminosBusqueda, termRegex } = require('../lib/texto');
const Captura = require('../models/Captura');
const { etiquetaTipo, etiquetaClase, sugerencias, borrarCaptura, asegurarImagen, cambiarClase } = require('../lib/capturas');

const router = express.Router();
const PAGE = 20;

function idDe(valor) {
  return /^[a-f0-9]{24}$/i.test(String(valor || '')) ? String(valor) : '';
}

function filtroDe(q, tipo, clase) {
  const partes = [];
  if (clase === 'servicios' || clase === 'proveedores' || clase === 'gastos') {
    partes.push({ tipo: 'factura', clase });
  } else if (tipo === 'remito' || tipo === 'factura' || tipo === 'cheque') {
    partes.push({ tipo });
  }
  const terminos = terminosBusqueda(q);
  terminos.forEach((termino) => partes.push({ texto: termRegex(fold(termino)) }));
  if (!partes.length) return {};
  return { $and: partes };
}

router.get('/capturas', requireUser, asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const tipo = String(req.query.tipo || '');
  const clase = String(req.query.clase || '');
  const filtro = filtroDe(q, tipo, clase);
  const total = await Captura.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / PAGE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = await Captura.find(filtro).select('-imagen')
    .sort({ createdAt: -1 })
    .skip((pagina - 1) * PAGE)
    .limit(PAGE)
    .lean();
  res.render('capturas', {
    title: 'Documentos',
    seccion: 'capturas',
    filas,
    q,
    tipo,
    clase,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q, { tipo: clase ? '' : (tipo || ''), clase: clase || '' }),
    etiquetaTipo,
    etiquetaClase,
  });
}));

router.get('/capturas/:id/archivo', requireUser, asyncRoute(async (req, res) => {
  const doc = idDe(req.params.id) ? await Captura.findById(req.params.id).select('archivo imagen') : null;
  const bytes = await asegurarImagen(doc);
  if (!bytes) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'Ese documento no existe.' });
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.send(bytes);
}));

router.post('/capturas/:id/clase', requireUser, asyncRoute(async (req, res) => {
  const id = idDe(req.params.id);
  if (!id || !await cambiarClase(id, req.body && req.body.clase)) {
    avisar(req, 'error', 'No se pudo cambiar la categoría.');
    return res.redirect(id ? `/capturas/${id}` : '/capturas');
  }
  avisar(req, 'ok', 'Se cambió la categoría.');
  return res.redirect(`/capturas/${id}`);
}));

router.post('/capturas/:id/borrar', requireUser, asyncRoute(async (req, res) => {
  const id = idDe(req.params.id);
  if (!id || !await borrarCaptura(id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'Ese documento no existe.' });
  }
  avisar(req, 'ok', 'Se borró el documento.');
  return res.redirect('/capturas');
}));

router.get('/capturas/:id', requireUser, asyncRoute(async (req, res) => {
  const doc = idDe(req.params.id) ? await Captura.findById(req.params.id).select('-imagen').lean() : null;
  if (!doc) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'Ese documento no existe.' });
  const extra = await sugerencias(doc);
  return res.render('captura', {
    title: etiquetaTipo(doc.tipo),
    seccion: 'capturas',
    doc,
    ordenes: extra.ordenes,
    contacto: extra.contacto,
    etiquetaTipo,
    etiquetaClase,
  });
}));

module.exports = router;
