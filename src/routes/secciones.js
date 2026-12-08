const express = require('express');
const { requireUser, requireRol } = require('../middleware/auth');

const SECCIONES = [
  { ruta: '/expedicion', title: 'Expedición', seccion: 'expedicion' },
  { ruta: '/calidad', title: 'Calidad', seccion: 'calidad' },
  { ruta: '/administracion', title: 'Administración', seccion: 'administracion' },
];

const router = express.Router();

router.get('/ingenieria', requireRol('ingenieria'), (req, res) => {
  res.render('seccion', { title: 'Ingeniería', seccion: 'ingenieria' });
});

SECCIONES.forEach((item) => {
  const guard = item.seccion === 'expedicion' ? requireUser : requireRol(item.seccion);
  router.get(item.ruta, guard, (req, res) => {
    res.render('seccion', { title: item.title, seccion: item.seccion });
  });
});

module.exports = router;
