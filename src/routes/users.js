const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const { cifrarClave, descifrarClave, claveValida } = require('../lib/claveUsuario');
const { requireAdmin, requireUser } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { avisar } = require('../lib/flash');
const { IDS } = require('../lib/roles');
const { TIPOS_AVISO, avisosPorRol, guardarAvisosPorRol } = require('../lib/notificar');
const { SECCIONES_NAV, navPorRol, guardarNavPorRol } = require('../lib/navVisibilidad');
const { propagarPerfil } = require('../lib/perfil');
const { fotoVisible } = require('../lib/foto');
const { telefonoCanon, mismoTelefono, numerosDeUsuario, pasarNumerosAUsuarios } = require('../lib/botWhatsapp');
const { patenteDe } = require('../lib/capturas');

const AVATARES = path.join(__dirname, '../../public/avatars');
const TIPOS = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

function almacenamiento(idDe) {
  return multer.diskStorage({
    destination: (req, file, cb) => {
      fs.mkdirSync(AVATARES, { recursive: true });
      cb(null, AVATARES);
    },
    filename: (req, file, cb) => {
      cb(null, `${idDe(req)}${TIPOS[file.mimetype] || ''}`);
    },
  });
}

function crearUpload(idDe) {
  return multer({
    storage: almacenamiento(idDe),
    limits: { fileSize: 2 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
      if (TIPOS[file.mimetype]) return cb(null, true);
      const error = new Error('Elegí una imagen png, jpg, webp o gif.');
      error.code = 'TIPO';
      cb(error);
    },
  });
}

const upload = crearUpload((req) => req.params.id);
const uploadPropio = crearUpload((req) => (req.session && req.session.user ? req.session.user.id : 'perfil'));

function recibirAvatar(uploadDe, volver) {
  return (req, res, next) => {
    uploadDe.single('avatar')(req, res, (err) => {
      if (!err) return next();
      const mensaje = err.code === 'LIMIT_FILE_SIZE'
        ? 'La imagen no puede pasar de 2 MB.'
        : (err.code === 'TIPO' ? err.message : 'No se pudo guardar la imagen.');
      avisar(req, 'error', mensaje);
      return res.redirect(volver);
    });
  };
}

const subirAvatar = recibirAvatar(upload, '/usuarios');
const subirAvatarPropio = recibirAvatar(uploadPropio, '/perfil');

function borrarArchivoAvatar(ruta) {
  const limpia = String(ruta || '').split('?')[0];
  if (!limpia.startsWith('/avatars/')) return;
  fs.rmSync(path.join(AVATARES, path.basename(limpia)), { force: true });
}

function aplicarAvatar(user, file) {
  if (!file) return;
  const archivo = `/avatars/${file.filename}`;
  const anterior = String(user.avatar || '').split('?')[0];
  if (anterior && anterior !== archivo) borrarArchivoAvatar(anterior);
  user.avatar = `${archivo}?v=${Date.now()}`;
}

const router = express.Router();

router.get('/perfil', requireUser, (req, res) => {
  res.render('perfil', {
    title: 'Editar perfil',
    seccion: '',
  });
});

router.post('/perfil', requireUser, subirAvatarPropio, asyncRoute(async (req, res) => {
  const nombre = String(req.body.nombre || '').trim().slice(0, 80);
  if (!nombre) {
    if (req.file) borrarArchivoAvatar(`/avatars/${req.file.filename}`);
    avisar(req, 'error', 'Escribí tu nombre.');
    return res.redirect('/perfil');
  }
  const user = await User.findById(req.session.user.id);
  if (!user) {
    if (req.file) borrarArchivoAvatar(`/avatars/${req.file.filename}`);
    avisar(req, 'error', 'Tu cuenta no existe.');
    return res.redirect('/login');
  }
  if (req.file && !TIPOS[req.file.mimetype]) {
    borrarArchivoAvatar(`/avatars/${req.file.filename}`);
    avisar(req, 'error', 'Elegí una imagen png, jpg, webp o gif.');
    return res.redirect('/perfil');
  }
  const nombreAnterior = user.nombre || '';
  user.nombre = nombre;
  aplicarAvatar(user, req.file);
  await user.save();
  await propagarPerfil(user, nombreAnterior);
  req.session.user.nombre = user.nombre;
  req.session.user.avatar = user.avatar;
  avisar(req, 'ok', 'Se guardó tu perfil.');
  return res.redirect('/perfil');
}));

router.get('/usuarios', requireAdmin, asyncRoute(async (req, res) => {
  await pasarNumerosAUsuarios();
  const usuarios = await User.find().select('+claveVisible').sort({ createdAt: 1 }).lean();
  await Promise.all(usuarios.map(async (usuario) => {
    usuario.avatar = await fotoVisible(usuario);
    usuario.clave = descifrarClave(usuario.claveVisible);
    usuario.numeros = numerosDeUsuario(usuario);
    delete usuario.claveVisible;
  }));
  const avisosDeRol = await avisosPorRol();
  const navDeRol = await navPorRol();
  res.render('usuarios', {
    title: 'Usuarios',
    seccion: 'usuarios',
    usuarios,
    tiposAviso: TIPOS_AVISO,
    avisosDeRol,
    seccionesNav: SECCIONES_NAV,
    navDeRol,
  });
}));

router.post('/usuarios/avisos', requireAdmin, asyncRoute(async (req, res) => {
  await guardarAvisosPorRol(req.body);
  avisar(req, 'ok', 'Se guardaron las notificaciones de cada rol.');
  res.redirect('/usuarios');
}));

router.post('/usuarios/menu', requireAdmin, asyncRoute(async (req, res) => {
  await guardarNavPorRol(req.body);
  avisar(req, 'ok', 'Se guardó qué ve cada rol en el menú.');
  res.redirect('/usuarios');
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

router.post('/usuarios/:id/perfil', requireAdmin, subirAvatar, asyncRoute(async (req, res) => {
  const user = await User.findById(req.params.id);
  if (!user) {
    if (req.file) borrarArchivoAvatar(`/avatars/${req.file.filename}`);
    avisar(req, 'error', 'El usuario no existe.');
    return res.redirect('/usuarios');
  }
  if (req.file && !TIPOS[req.file.mimetype]) {
    borrarArchivoAvatar(`/avatars/${req.file.filename}`);
    avisar(req, 'error', 'Elegí una imagen png, jpg, webp o gif.');
    return res.redirect('/usuarios');
  }
  const nombreAnterior = user.nombre || '';
  user.nombre = String(req.body.nombre || '').trim().slice(0, 80);
  const pedidos = []
    .concat(req.body.whatsapp || [])
    .map((valor) => String(valor || '').trim().slice(0, 32))
    .filter(Boolean);
  const numeros = [];
  for (const whatsapp of pedidos) {
    const canon = telefonoCanon(whatsapp);
    if (canon.length < 10) {
      if (req.file) borrarArchivoAvatar(`/avatars/${req.file.filename}`);
      avisar(req, 'error', 'El WhatsApp tiene que tener código de área y, si es de Argentina, el 9 del celular.');
      return res.redirect('/usuarios');
    }
    if (numeros.some((item) => mismoTelefono(item.telefonoCanon, canon))) continue;
    numeros.push({ telefono: whatsapp, telefonoCanon: canon });
  }
  if (numeros.length) {
    const otros = await User.find({ _id: { $ne: user._id } }).select('whatsapp whatsappCanon whatsapps').lean();
    const repetido = numeros.find((numero) => otros.some((otro) => numerosDeUsuario(otro).some((item) => mismoTelefono(item.telefonoCanon, numero.telefonoCanon))));
    if (repetido) {
      if (req.file) borrarArchivoAvatar(`/avatars/${req.file.filename}`);
      avisar(req, 'error', 'Ese WhatsApp ya está cargado en otro usuario.');
      return res.redirect('/usuarios');
    }
  }
  user.whatsapp = numeros[0] ? numeros[0].telefono : '';
  user.whatsappCanon = numeros[0] ? numeros[0].telefonoCanon : '';
  user.whatsapps = numeros;
  user.patente = patenteDe(req.body.patente);
  aplicarAvatar(user, req.file);
  await user.save();
  await propagarPerfil(user, nombreAnterior);
  if (String(user._id) === req.session.user.id) {
    req.session.user.nombre = user.nombre;
    req.session.user.avatar = user.avatar;
  }
  avisar(req, 'ok', 'Se guardó el nombre, el avatar, el WhatsApp y la patente.');
  res.redirect('/usuarios');
}));

router.post('/usuarios/:id/clave', requireAdmin, asyncRoute(async (req, res) => {
  const user = await User.findById(req.params.id).select('+password +claveVisible');
  if (!user) {
    avisar(req, 'error', 'El usuario no existe.');
    return res.redirect('/usuarios');
  }
  const clave = String(req.body.clave || '');
  const error = claveValida(clave);
  if (error) {
    avisar(req, 'error', error);
    return res.redirect('/usuarios');
  }
  user.password = await bcrypt.hash(clave, 10);
  user.claveVisible = cifrarClave(clave);
  await user.save();
  avisar(req, 'ok', 'Se guardó la contraseña.');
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
  borrarArchivoAvatar(user.avatar);
  await user.deleteOne();
  avisar(req, 'ok', 'Usuario borrado. Sus cotizaciones siguen en el sistema.');
  res.redirect('/usuarios');
}));

module.exports = router;
