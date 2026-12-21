const User = require('../models/User');
const Notificacion = require('../models/Notificacion');
const AvisoRol = require('../models/AvisoRol');
const { IDS } = require('./roles');
const { nombreVisible } = require('./perfil');

function datosAutor(autor) {
  return {
    autor: autor && autor.id ? autor.id : null,
    autorEmail: autor && autor.email ? autor.email : '',
    autorNombre: nombreVisible(autor),
    autorAvatar: autor && autor.avatar ? autor.avatar : '',
  };
}

const TIPOS_AVISO = [
  { id: 'corte', etiqueta: 'Corte nuevo' },
  { id: 'comprasKm', etiqueta: 'Compras KM' },
];

async function avisosPorRol() {
  const filas = await AvisoRol.find().lean();
  const mapa = {};
  filas.forEach((fila) => {
    mapa[fila.rol] = fila.tipos || [];
  });
  return mapa;
}

async function guardarAvisosPorRol(body) {
  const ops = IDS.map((rol) => {
    const tipos = TIPOS_AVISO
      .map((tipo) => tipo.id)
      .filter((tipo) => [].concat(body[tipo] || []).includes(rol));
    return {
      updateOne: {
        filter: { rol },
        update: { $set: { tipos } },
        upsert: true,
      },
    };
  });
  if (ops.length) await AvisoRol.bulkWrite(ops);
}

const AREA_A_ROL = {
  compras: 'compras',
  produccion: 'produccion',
  calidad: 'calidad',
  ingenieria: 'ingenieria',
};

async function notificarDocumentoNuevo({ autor, titulo, ordenId, documentoId, areas }) {
  const niveles = Object.entries(AREA_A_ROL)
    .filter(([area]) => areas && areas[area])
    .map(([, rol]) => rol)
    .filter((rol) => IDS.includes(rol));
  if (!niveles.length) return;
  const usuarios = await User.find({ nivel: { $in: niveles } }).select('_id').lean();
  if (!usuarios.length) return;
  const firma = datosAutor(autor);
  await Notificacion.insertMany(usuarios.map((usuario) => ({
    tipo: 'documento',
    destinatario: String(usuario._id),
    ...firma,
    titulo: titulo || '',
    orden: ordenId,
    documento: documentoId,
    leida: false,
  })));
}

async function notificarCompraKm({ titulo, compraId }) {
  const roles = await AvisoRol.find({ tipos: 'comprasKm' }).select('rol').lean();
  const niveles = roles.map((fila) => fila.rol).filter((rol) => IDS.includes(rol));
  if (!niveles.length || !compraId) return;
  const usuarios = await User.find({ nivel: { $in: niveles } }).select('_id').lean();
  if (!usuarios.length) return;
  await Notificacion.insertMany(usuarios.map((usuario) => ({
    tipo: 'comprasKm',
    destinatario: String(usuario._id),
    titulo: titulo || 'Compras KM',
    compraId,
    leida: false,
  })));
}

async function notificarCorteNuevo({ autor, titulo, ordenId, corteId }) {
  const roles = await AvisoRol.find({ tipos: 'corte' }).select('rol').lean();
  const niveles = roles.map((fila) => fila.rol).filter((rol) => IDS.includes(rol));
  if (!niveles.length) return;
  const usuarios = await User.find({ nivel: { $in: niveles } }).select('_id').lean();
  if (!usuarios.length) return;
  const firma = datosAutor(autor);
  await Notificacion.insertMany(usuarios.map((usuario) => ({
    tipo: 'corte',
    destinatario: String(usuario._id),
    ...firma,
    titulo: titulo || '',
    orden: ordenId,
    corte: corteId,
    leida: false,
  })));
}

function textoNotificacion(aviso) {
  if (!aviso) return '';
  if (aviso.tipo === 'comprasKm') return 'Se aprobó una orden de Compras KM';
  if (aviso.tipo === 'almacenProduccion') return 'Orden de almacén a producción para aprobar';
  if (aviso.tipo === 'produccionDeposito') return 'Orden de producción a depósito para aprobar';
  if (aviso.tipo === 'requiereIngenieria') return 'Una cotización requiere ingeniería';
  const quien = aviso.autorNombre || aviso.autorEmail || 'Alguien';
  return `${quien} agregó un nuevo ${aviso.tipo === 'documento' ? 'documento' : 'corte'}`;
}

async function notificarRequiereIngenieria({ autor, titulo, ventaId }) {
  const id = Number(ventaId);
  if (!Number.isInteger(id) || id <= 0) return;
  const usuarios = await User.find({ nivel: 'ingenieria' }).select('_id').lean();
  const autorId = autor && autor.id ? String(autor.id) : '';
  const destinos = usuarios.filter((usuario) => String(usuario._id) !== autorId);
  if (!destinos.length) return;
  const firma = datosAutor(autor);
  await Notificacion.insertMany(destinos.map((usuario) => ({
    tipo: 'requiereIngenieria',
    destinatario: String(usuario._id),
    ...firma,
    titulo: titulo || '',
    ventaId: id,
    leida: false,
  })));
}

async function notificarTraslado({ autor, nivel, tipo, titulo }) {
  const rol = String(nivel || '');
  if (!IDS.includes(rol) || !tipo) return;
  const usuarios = await User.find({ nivel: rol }).select('_id').lean();
  if (!usuarios.length) return;
  const firma = datosAutor(autor);
  await Notificacion.insertMany(usuarios.map((usuario) => ({
    tipo,
    destinatario: String(usuario._id),
    ...firma,
    titulo: titulo || '',
    leida: false,
  })));
}

module.exports = {
  TIPOS_AVISO,
  avisosPorRol,
  guardarAvisosPorRol,
  notificarCorteNuevo,
  notificarCompraKm,
  notificarDocumentoNuevo,
  notificarTraslado,
  notificarRequiereIngenieria,
  textoNotificacion,
};
