const express = require('express');
const { requireAdmin } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { avisar } = require('../lib/flash');
const { guardarClaveOdoo } = require('../lib/claveOdoo');

const router = express.Router();

router.get('/administrador', requireAdmin, (req, res) => {
  res.render('administrador', { title: 'Administrador', seccion: 'administrador' });
});

router.get('/administrador/odoo', requireAdmin, (req, res) => {
  res.render('api-odoo', { title: 'Api Odoo', seccion: 'administrador' });
});

router.post('/administrador/odoo', requireAdmin, asyncRoute(async (req, res) => {
  try {
    await guardarClaveOdoo(req.body.clave);
  } catch (err) {
    avisar(req, 'error', err.status ? err.message : 'No se pudo guardar la clave de API.');
    return res.redirect('/administrador/odoo');
  }
  avisar(req, 'ok', 'Se guardó la clave de API de Odoo.');
  return res.redirect('/administrador/odoo');
}));

module.exports = router;
