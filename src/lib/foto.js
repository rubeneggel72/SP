const User = require('../models/User');
const { sesion, ejecutar, texto } = require('./odoo');
const { asegurarAvatar } = require('./compras');

let catalogo = null;
let vence = 0;

function propia(avatar) {
  return String(avatar || '').split('?')[0].startsWith('/avatars/');
}

async function catalogoOdoo() {
  if (catalogo && vence > Date.now()) return catalogo;
  const uid = await sesion();
  const filas = await ejecutar(uid, 'res.users', 'search_read', [[
    ['active', '=', true],
    ['share', '=', false],
  ]], { fields: ['login', 'email', 'partner_id'], limit: 300 });
  catalogo = filas.map((fila) => ({
    id: fila.id,
    partnerId: Array.isArray(fila.partner_id) ? Number(fila.partner_id[0]) : null,
    login: String(fila.login || '').trim().toLowerCase(),
    email: String(texto(fila.email) || '').trim().toLowerCase(),
  }));
  vence = Date.now() + 10 * 60 * 1000;
  return catalogo;
}

function buscar(filas, email) {
  const limpio = String(email || '').trim().toLowerCase();
  if (!limpio) return null;
  return filas.find((fila) => fila.login === limpio || fila.email === limpio) || null;
}

async function urlOdoo(id) {
  const imagen = await asegurarAvatar(id);
  return imagen ? `/compras/avatar/${id}` : '';
}

async function fotoVisible(user) {
  if (!user) return '';
  if (propia(user.avatar)) return user.avatar;
  try {
    const fila = buscar(await catalogoOdoo(), user.email);
    if (!fila) return '';
    return await urlOdoo(fila.id);
  } catch (err) {
    return '';
  }
}

async function fotosPorPartner(partnerIds) {
  const mapa = new Map();
  const pedidos = [...new Set(partnerIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (!pedidos.length) return mapa;
  let filas = [];
  try {
    filas = await catalogoOdoo();
  } catch (err) {
    return mapa;
  }
  const propias = await User.find({ avatar: /^\// }).select('email avatar').lean();
  const porEmail = new Map();
  propias.forEach((usuario) => {
    if (propia(usuario.avatar)) porEmail.set(usuario.email, usuario.avatar);
  });
  await Promise.all(pedidos.map(async (partnerId) => {
    const fila = filas.find((item) => item.partnerId === partnerId);
    if (!fila) return;
    const subida = porEmail.get(fila.login) || porEmail.get(fila.email) || '';
    mapa.set(partnerId, subida || await urlOdoo(fila.id));
  }));
  return mapa;
}

module.exports = { propia, fotoVisible, fotosPorPartner };
