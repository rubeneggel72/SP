const express = require('express');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const { asyncRoute } = require('../lib/asyncRoute');
const { inicioDe } = require('../middleware/auth');
const { avisar } = require('../lib/flash');
const { cifrarClave } = require('../lib/claveUsuario');

const router = express.Router();

function emailValido(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function entrar(req, user, next, done) {
  req.session.regenerate((err) => {
    if (err) return next(err);
    req.session.user = {
      id: String(user._id),
      email: user.email,
      nivel: user.nivel,
      nombre: user.nombre || '',
      avatar: user.avatar || '',
    };
    req.session.save((saveErr) => {
      if (saveErr) return next(saveErr);
      return done();
    });
  });
}

router.get('/login', (req, res) => {
  if (req.session.user) return res.redirect(inicioDe(req.session.user));
  res.render('login', { title: 'Ingresar', error: null, email: '' });
});

router.post('/login', asyncRoute(async (req, res, next) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const user = await User.findOne({ email }).select('+password');
  const ok = user && await bcrypt.compare(password, user.password);
  if (!ok) {
    return res.status(401).render('login', {
      title: 'Ingresar',
      error: 'Email o contraseña incorrectos.',
      email,
    });
  }
  entrar(req, user, next, () => res.redirect(inicioDe(user)));
}));

async function puedeCrearCuenta(req) {
  if (req.session.user && req.session.user.nivel === 'administrador') return true;
  return (await User.countDocuments()) === 0;
}

function negarAlta(req, res) {
  if (!req.session.user) return res.redirect('/login');
  return res.redirect(inicioDe(req.session.user));
}

router.get('/signup', asyncRoute(async (req, res) => {
  if (!(await puedeCrearCuenta(req))) return negarAlta(req, res);
  res.render('signup', { title: 'Crear cuenta', error: null, email: '' });
}));

router.post('/signup', asyncRoute(async (req, res, next) => {
  if (!(await puedeCrearCuenta(req))) return negarAlta(req, res);
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const confirmar = String(req.body.confirmar || '');
  const volver = (error) => res.status(400).render('signup', { title: 'Crear cuenta', error, email });

  if (!emailValido(email)) return volver('Ingresá un email válido. El email es el usuario.');
  if (password.length < 6) return volver('La contraseña tiene que tener al menos 6 caracteres.');
  if (password.length > 200) return volver('La contraseña es demasiado larga.');
  if (password !== confirmar) return volver('Las contraseñas no coinciden.');

  const existe = await User.findOne({ email }).select('_id');
  if (existe) return volver('Ya hay una cuenta con ese email.');

  const esPrimera = (await User.countDocuments()) === 0;
  let user;
  try {
    user = await User.create({
      email,
      password: await bcrypt.hash(password, 10),
      claveVisible: cifrarClave(password),
      nivel: esPrimera ? 'administrador' : 'usuario',
    });
  } catch (err) {
    if (err.code === 11000) return volver('Ya hay una cuenta con ese email.');
    throw err;
  }
  if (req.session.user && req.session.user.nivel === 'administrador') {
    avisar(req, 'ok', `Se creó ${user.email} como usuario. Desde la lista podés cambiar el nivel.`);
    return res.redirect('/usuarios');
  }
  entrar(req, user, next, () => res.redirect(inicioDe(user)));
}));

router.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('sputnik.sid');
    res.redirect('/login');
  });
});

function abrirSesion(req, user) {
  return new Promise((resolve, reject) => {
    entrar(req, user, reject, resolve);
  });
}

module.exports = router;
module.exports.abrirSesion = abrirSesion;
