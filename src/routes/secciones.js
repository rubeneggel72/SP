const express = require('express');
const { requireSeccion } = require('../middleware/auth');

const SECCIONES = [
  { ruta: '/expedicion', title: 'Expedición', seccion: 'expedicion' },
  { ruta: '/calidad', title: 'Calidad', seccion: 'calidad' },
  { ruta: '/administracion', title: 'Administración', seccion: 'administracion' },
];

const router = express.Router();

router.get('/ingenieria', requireSeccion('ingenieria'), (req, res) => {
  res.render('seccion', { title: 'Ingeniería', seccion: 'ingenieria' });
});

SECCIONES.forEach((item) => {
  router.get(item.ruta, requireSeccion(item.seccion), (req, res) => {
    res.render('seccion', { title: item.title, seccion: item.seccion });
  });
});

module.exports = router;
