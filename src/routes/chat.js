const express = require('express');
const { asyncRoute } = require('../lib/asyncRoute');
const { requireUser } = require('../middleware/auth');
const {
  nombreSector,
  puedeSector,
  idDe,
  asegurarSector,
  asegurarDirecto,
  mensajesDe,
  publicar,
  bandeja,
} = require('../lib/chat');

const router = express.Router();

function errorDe(res, err, respaldo) {
  const mensaje = err && err.status ? err.message : respaldo;
  return res.status(err && err.status ? err.status : 502).json({ error: mensaje });
}

router.get('/chat', requireUser, (req, res) => {
  res.render('chat', {
    title: 'Chat',
    seccion: 'chat',
    claseCuerpo: 'chat-pagina',
  });
});

router.get('/chat/bandeja', requireUser, asyncRoute(async (req, res) => {
  res.json(await bandeja(req.session.user));
}));

router.get('/chat/sector/:sector', requireUser, asyncRoute(async (req, res) => {
  if (!puedeSector(req.session.user, req.params.sector)) {
    return res.status(403).json({ error: 'Este sector no es el tuyo.' });
  }
  try {
    const conversacion = await asegurarSector(req.params.sector);
    const mensajes = await mensajesDe(conversacion, req.session.user.id);
    return res.json({ titulo: nombreSector(req.params.sector), mensajes });
  } catch (err) {
    return errorDe(res, err, 'No se pudo abrir el sector.');
  }
}));

router.post('/chat/sector/:sector', requireUser, asyncRoute(async (req, res) => {
  if (!puedeSector(req.session.user, req.params.sector)) {
    return res.status(403).json({ error: 'Este sector no es el tuyo.' });
  }
  try {
    const conversacion = await asegurarSector(req.params.sector);
    const mensaje = await publicar(conversacion, req.session.user.id, req.body.texto);
    return res.json({ mensaje });
  } catch (err) {
    return errorDe(res, err, 'No se pudo enviar.');
  }
}));

router.get('/chat/con/:id', requireUser, asyncRoute(async (req, res) => {
  if (!idDe(req.params.id)) return res.status(404).json({ error: 'Esa persona no existe.' });
  try {
    const { conversacion, destino } = await asegurarDirecto(req.session.user.id, req.params.id);
    const mensajes = await mensajesDe(conversacion, req.session.user.id);
    return res.json({ titulo: destino.nombre || destino.email, mensajes });
  } catch (err) {
    return errorDe(res, err, 'No se pudo abrir la conversación.');
  }
}));

router.post('/chat/con/:id', requireUser, asyncRoute(async (req, res) => {
  if (!idDe(req.params.id)) return res.status(404).json({ error: 'Esa persona no existe.' });
  try {
    const { conversacion } = await asegurarDirecto(req.session.user.id, req.params.id);
    const mensaje = await publicar(conversacion, req.session.user.id, req.body.texto);
    return res.json({ mensaje });
  } catch (err) {
    return errorDe(res, err, 'No se pudo enviar.');
  }
}));

module.exports = router;
