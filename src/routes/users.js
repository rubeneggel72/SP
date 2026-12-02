const express = require('express');
const User = require('../models/User');
const { requireAdmin } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { avisar } = require('../lib/flash');
const { IDS } = require('../lib/roles');

const router = express.Router();

router.get('/usuarios', requireAdmin, asyncRoute(async (req, res) => {
  const usuarios = await User.find().sort({ createdAt: 1 }).lean();
  res.render('usuarios', { title: 'Usuarios', seccion: 'usuarios', usuarios });
}));

const NIVELES = new Set(IDS);

router.post('/usuarios/:id/nivel', requireAdmin, asyncRoute(async (req, res) => {
  const nivel = NIVELES.has(req.body.nivel) ? req.body.nivel : '';
  const user = await User.findById(req.params.id);
  if (!user || !nivel) {
    avisar(req, 'error', user ? 'Elegí un nivel válido.' : 'El usuario no existe.');
    return res.redirect('/usuarios');
  }
  if (user.nivel === 'administrador' && nivel !== 'administrador') {
    const admins = await User.countDocuments({ nivel: 'administrador' });
    if (admins <= 1) {
      avisar(req, 'error', 'Tiene que quedar al menos un administrador.');
      return res.redirect('/usuarios');
    }
  }
  user.nivel = nivel;
  await user.save();
  if (String(user._id) === req.session.user.id) req.session.user.nivel = nivel;
  avisar(req, 'ok', 'Se actualizó el nivel.');
  res.redirect('/usuarios');
}));

router.post('/usuarios/:id/borrar', requireAdmin, asyncRoute(async (req, res) => {
  const user = await User.findById(req.params.id);
  if (!user) {
    avisar(req, 'error', 'El usuario no existe.');
    return res.redirect('/usuarios');
  }
  if (String(user._id) === req.session.user.id) {
    avisar(req, 'error', 'No podés borrar tu propia cuenta mientras estás adentro.');
    return res.redirect('/usuarios');
  }
  if (user.nivel === 'administrador') {
    const admins = await User.countDocuments({ nivel: 'administrador' });
    if (admins <= 1) {
      avisar(req, 'error', 'Tiene que quedar al menos un administrador.');
      return res.redirect('/usuarios');
    }
  }
  await user.deleteOne();
  avisar(req, 'ok', 'Usuario borrado. Sus cotizaciones siguen en el sistema.');
  res.redirect('/usuarios');
}));

module.exports = router;
