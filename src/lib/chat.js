const mongoose = require('mongoose');
const User = require('../models/User');
const Conversacion = require('../models/Conversacion');
const Mensaje = require('../models/Mensaje');
const Lectura = require('../models/Lectura');
const { etiquetaNivel } = require('./roles');
const { tieneRol } = require('../middleware/auth');
const { fotoVisible } = require('./foto');
const { formatFecha } = require('./format');
const { fallo } = require('./odoo');

const SECTORES = [
  ['ventas', 'Ventas'],
  ['compras', 'Compras'],
  ['ingenieria', 'Ingeniería'],
  ['produccion', 'Producción'],
  ['calidad', 'Calidad'],
  ['administracion', 'Administración'],
];
const ORDEN = SECTORES.map(([id]) => id).concat(['administrador', 'supervisor', 'usuario']);

function sectorValido(id) {
  return SECTORES.some(([sector]) => sector === id);
}

function nombreSector(id) {
  const fila = SECTORES.find(([sector]) => sector === id);
  return fila ? fila[1] : etiquetaNivel(id);
}

function puedeSector(user, sector) {
  return sectorValido(sector) && tieneRol(user, sector);
}

function idDe(valor) {
  const id = String(valor || '');
  return mongoose.isValidObjectId(id) ? id : '';
}

function claveDirecto(a, b) {
  return `directo:${[String(a), String(b)].sort().join(':')}`;
}

function sectoresDe(user) {
  return SECTORES.filter(([id]) => puedeSector(user, id)).map(([id, nombre]) => ({ id, nombre }));
}

async function asegurarSector(sector) {
  if (!sectorValido(sector)) throw fallo('Ese sector no existe.', 404);
  return Conversacion.findOneAndUpdate(
    { clave: `sector:${sector}` },
    { $setOnInsert: { tipo: 'sector', sector, clave: `sector:${sector}`, participantes: [] } },
    { upsert: true, new: true }
  );
}

async function asegurarDirecto(mio, otroId) {
  const otro = idDe(otroId);
  if (!otro || otro === String(mio)) throw fallo('Elegí a otra persona.', 400);
  const destino = await User.findById(otro).select('nombre email avatar nivel').lean();
  if (!destino) throw fallo('Esa persona no existe.', 404);
  const conversacion = await Conversacion.findOneAndUpdate(
    { clave: claveDirecto(mio, otro) },
    { $setOnInsert: { tipo: 'directo', sector: '', clave: claveDirecto(mio, otro), participantes: [mio, otro] } },
    { upsert: true, new: true }
  );
  return { conversacion, destino };
}

async function noLeidosDe(usuario, conversaciones) {
  const mapa = new Map();
  if (!conversaciones.length) return mapa;
  const ids = conversaciones.map((fila) => fila._id);
  const lecturas = await Lectura.find({ usuario, conversacion: { $in: ids } }).select('conversacion leidoEn').lean();
  const leido = new Map(lecturas.map((fila) => [String(fila.conversacion), fila.leidoEn]));
  await Promise.all(conversaciones.map(async (fila) => {
    const desde = leido.get(String(fila._id)) || new Date(0);
    const n = await Mensaje.countDocuments({
      conversacion: fila._id,
      autor: { $ne: usuario },
      createdAt: { $gt: desde },
    });
    mapa.set(String(fila._id), n);
  }));
  return mapa;
}

async function contarPendientes(user) {
  if (!user) return 0;
  const sectores = sectoresDe(user).map((fila) => `sector:${fila.id}`);
  const conversaciones = await Conversacion.find({
    $or: [
      { clave: { $in: sectores } },
      { tipo: 'directo', participantes: user.id },
    ],
  }).select('_id').lean();
  const cuentas = await noLeidosDe(user.id, conversaciones);
  let total = 0;
  cuentas.forEach((n) => { total += n; });
  return total;
}

async function serializar(docs) {
  const fotos = new Map();
  async function foto(usuario) {
    if (!usuario) return '';
    const id = String(usuario._id);
    if (fotos.has(id)) return fotos.get(id);
    const url = await fotoVisible(usuario);
    fotos.set(id, url);
    return url;
  }
  return Promise.all(docs.map(async (doc) => {
    const usuario = doc.autor || {};
    const nombre = usuario.nombre || usuario.email || 'Usuario';
    const avatar = await foto(usuario);
    return {
      id: String(doc._id),
      texto: doc.texto,
      nombre,
      avatar,
      inicial: nombre.charAt(0).toUpperCase() || '?',
      fecha: formatFecha(doc.createdAt),
      propio: false,
    };
  }));
}

async function mensajesDe(conversacion, mio) {
  const docs = await Mensaje.find({ conversacion: conversacion._id })
    .sort({ createdAt: -1 })
    .limit(80)
    .populate('autor', 'nombre email avatar')
    .lean();
  const items = await serializar(docs.reverse());
  items.forEach((item) => {
    const doc = docs.find((fila) => String(fila._id) === item.id);
    item.propio = Boolean(doc && String(doc.autor && doc.autor._id) === String(mio));
  });
  await Lectura.updateOne(
    { usuario: mio, conversacion: conversacion._id },
    { $set: { leidoEn: new Date() } },
    { upsert: true }
  );
  return items;
}

async function publicar(conversacion, mio, texto) {
  const limpio = String(texto || '').trim().slice(0, 2000);
  if (!limpio) throw fallo('Escribí un mensaje.', 400);
  const doc = await Mensaje.create({ conversacion: conversacion._id, autor: mio, texto: limpio });
  await doc.populate('autor', 'nombre email avatar');
  conversacion.ultimo = limpio.slice(0, 140);
  conversacion.ultimoEn = doc.createdAt;
  await conversacion.save();
  await Lectura.updateOne(
    { usuario: mio, conversacion: conversacion._id },
    { $set: { leidoEn: doc.createdAt } },
    { upsert: true }
  );
  const [item] = await serializar([doc]);
  item.propio = true;
  return item;
}

async function bandeja(user) {
  const sectores = sectoresDe(user);
  const claves = sectores.map((fila) => `sector:${fila.id}`);
  const [canales, directos, personas] = await Promise.all([
    Conversacion.find({ clave: { $in: claves } }).lean(),
    Conversacion.find({ tipo: 'directo', participantes: user.id }).sort({ ultimoEn: -1 }).limit(40).lean(),
    User.find({ _id: { $ne: user.id } }).select('nombre email avatar nivel').sort({ nombre: 1, email: 1 }).lean(),
  ]);
  const porClave = new Map(canales.map((fila) => [fila.clave, fila]));
  const cuentas = await noLeidosDe(user.id, canales.concat(directos));
  const otrosIds = directos.flatMap((fila) => fila.participantes.map(String)).filter((id) => id !== String(user.id));
  const otros = await User.find({ _id: { $in: otrosIds } }).select('nombre email avatar nivel').lean();
  const porId = new Map(otros.map((fila) => [String(fila._id), fila]));
  const fotos = new Map();
  async function foto(fila) {
    const id = String(fila._id);
    if (fotos.has(id)) return fotos.get(id);
    const url = await fotoVisible(fila);
    fotos.set(id, url);
    return url;
  }
  const gente = await Promise.all(personas.map(async (fila) => {
    const nombre = fila.nombre || fila.email;
    return {
      id: String(fila._id),
      nombre,
      avatar: await foto(fila),
      inicial: nombre.charAt(0).toUpperCase() || '?',
      sector: fila.nivel,
      sectorNombre: nombreSector(fila.nivel),
    };
  }));
  gente.sort((a, b) => (ORDEN.indexOf(a.sector) - ORDEN.indexOf(b.sector)) || a.nombre.localeCompare(b.nombre, 'es'));
  const grupos = [];
  gente.forEach((fila) => {
    let grupo = grupos.find((item) => item.id === fila.sector);
    if (!grupo) {
      grupo = { id: fila.sector, nombre: fila.sectorNombre, personas: [] };
      grupos.push(grupo);
    }
    grupo.personas.push(fila);
  });
  const hilos = await Promise.all(directos.map(async (fila) => {
    const otroId = fila.participantes.map(String).find((id) => id !== String(user.id));
    const otro = porId.get(otroId);
    const nombre = otro ? (otro.nombre || otro.email) : 'Persona';
    return {
      id: otroId,
      nombre,
      avatar: otro ? await foto(otro) : '',
      inicial: nombre.charAt(0).toUpperCase() || '?',
      ultimo: fila.ultimo || '',
      noLeidos: cuentas.get(String(fila._id)) || 0,
    };
  }));
  return {
    sectores: sectores.map((fila) => {
      const canal = porClave.get(`sector:${fila.id}`);
      return {
        id: fila.id,
        nombre: fila.nombre,
        ultimo: canal ? canal.ultimo : '',
        noLeidos: canal ? (cuentas.get(String(canal._id)) || 0) : 0,
      };
    }),
    grupos,
    directos: hilos,
  };
}

module.exports = {
  SECTORES,
  nombreSector,
  puedeSector,
  idDe,
  asegurarSector,
  asegurarDirecto,
  mensajesDe,
  publicar,
  bandeja,
  contarPendientes,
};
