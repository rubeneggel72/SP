const express = require('express');
const { requireUser } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { pageNum, paginar } = require('../lib/paginacion');
const { fold, terminosBusqueda, termRegex } = require('../lib/texto');
const Captura = require('../models/Captura');
const { etiquetaTipo, rutaDe, sugerencias } = require('../lib/capturas');

const router = express.Router();
const PAGE = 20;

function idDe(valor) {
  return /^[a-f0-9]{24}$/i.test(String(valor || '')) ? String(valor) : '';
}

function filtroDe(q, tipo) {
  const partes = [];
  if (tipo === 'remito' || tipo === 'factura' || tipo === 'cheque') partes.push({ tipo });
  const terminos = terminosBusqueda(q);
  terminos.forEach((termino) => partes.push({ texto: termRegex(fold(termino)) }));
  if (!partes.length) return {};
  return { $and: partes };
}

router.get('/capturas', requireUser, asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const tipo = String(req.query.tipo || '');
  const filtro = filtroDe(q, tipo);
  const total = await Captura.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / PAGE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = await Captura.find(filtro)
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
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q, { tipo: tipo || '' }),
    etiquetaTipo,
  });
}));

router.get('/capturas/:id/archivo', requireUser, asyncRoute(async (req, res) => {
  const doc = idDe(req.params.id) ? await Captura.findById(req.params.id).select('archivo').lean() : null;
  if (!doc) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'Ese documento no existe.' });
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.sendFile(rutaDe(doc.archivo));
}));

router.get('/capturas/:id', requireUser, asyncRoute(async (req, res) => {
  const doc = idDe(req.params.id) ? await Captura.findById(req.params.id).lean() : null;
  if (!doc) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'Ese documento no existe.' });
  const extra = await sugerencias(doc);
  return res.render('captura', {
    title: etiquetaTipo(doc.tipo),
    seccion: 'capturas',
    doc,
    ordenes: extra.ordenes,
    contacto: extra.contacto,
    etiquetaTipo,
  });
}));

module.exports = router;
