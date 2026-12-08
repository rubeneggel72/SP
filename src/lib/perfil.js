const mongoose = require('mongoose');
const User = require('../models/User');
const { fotoVisible } = require('./foto');
const Notificacion = require('../models/Notificacion');
const OrdenManufactura = require('../models/OrdenManufactura');

function nombreVisible(user) {
  return (user && (user.nombre || user.email)) || '';
}

async function aplicarPerfilActual(items, leer) {
  if (!items || !items.length) return;
  const ids = [];
  const emails = [];
  items.forEach((item) => {
    const ref = leer(item);
    if (ref.id && mongoose.isValidObjectId(ref.id)) ids.push(String(ref.id));
    const email = String(ref.email || '').trim().toLowerCase();
    if (email) emails.push(email);
  });
  const filtro = [];
  if (ids.length) filtro.push({ _id: { $in: [...new Set(ids)] } });
  if (emails.length) filtro.push({ email: { $in: [...new Set(emails)] } });
  if (!filtro.length) return;
  const usuarios = await User.find({ $or: filtro }).select('nombre email avatar').lean();
  const porId = new Map(usuarios.map((usuario) => [String(usuario._id), usuario]));
  const porEmail = new Map(usuarios.map((usuario) => [usuario.email, usuario]));
  await Promise.all(items.map(async (item) => {
    const ref = leer(item);
    const email = String(ref.email || '').trim().toLowerCase();
    const usuario = (ref.id && porId.get(String(ref.id))) || (email && porEmail.get(email));
    if (!usuario) return;
    const nombre = nombreVisible(usuario);
    const avatar = await fotoVisible(usuario);
    item.autorNombre = nombre;
    item.autorAvatar = avatar;
    item.autorFoto = avatar;
    item.autorInicial = nombre ? nombre.charAt(0).toUpperCase() : '';
  }));
}

function aplicarPerfilEnAvisos(avisos) {
  return aplicarPerfilActual(avisos, (aviso) => ({
    id: aviso.autor,
    email: aviso.autorEmail,
  }));
}

function aplicarPerfilEnHistorial(historial) {
  return aplicarPerfilActual(historial, (item) => ({
    id: item.autor,
    email: String(item.autorNombre || '').includes('@') ? item.autorNombre : '',
  }));
}

async function propagarPerfil(user, nombreAnterior) {
  const visible = nombreVisible(user);
  const avatar = user.avatar || '';
  await Notificacion.updateMany(
    { $or: [{ autorEmail: user.email }, { autor: user._id }] },
    { $set: { autorNombre: visible, autorAvatar: avatar, autor: user._id } }
  );
  await OrdenManufactura.updateMany(
    { 'estadosProduccion.autor': user._id },
    {
      $set: {
        'estadosProduccion.$[estado].autorNombre': visible,
        'estadosProduccion.$[estado].autorAvatar': avatar,
      },
    },
    { arrayFilters: [{ 'estado.autor': user._id }] }
  );
  const anteriores = [...new Set(
    [nombreAnterior, user.email].map((valor) => String(valor || '').trim()).filter(Boolean)
  )];
  if (!anteriores.length) return;
  const otros = await User.find({
    _id: { $ne: user._id },
    nombre: { $in: anteriores },
  }).select('nombre').lean();
  const ocupados = new Set(otros.map((otro) => otro.nombre).filter(Boolean));
  const libres = anteriores.filter((nombre) => nombre === user.email || !ocupados.has(nombre));
  if (!libres.length) return;
  await OrdenManufactura.updateMany(
    { 'estadosProduccion.autorNombre': { $in: libres } },
    {
      $set: {
        'estadosProduccion.$[estado].autor': user._id,
        'estadosProduccion.$[estado].autorNombre': visible,
        'estadosProduccion.$[estado].autorAvatar': avatar,
      },
    },
    {
      arrayFilters: [{
        'estado.autorNombre': { $in: libres },
        'estado.autor': null,
      }],
    }
  );
}

module.exports = {
  nombreVisible,
  aplicarPerfilEnAvisos,
  aplicarPerfilEnHistorial,
  propagarPerfil,
};
