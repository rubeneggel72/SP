const { fold } = require('./texto');
const OrdenCompra = require('../models/OrdenCompra');
const Recepcion = require('../models/Recepcion');

function productosDe(lineas) {
  return (lineas || [])
    .filter((linea) => linea && !linea.tipo && (linea.productoId || String(linea.producto || '').trim()))
    .map((linea) => ({
      lineaId: Number(linea.id) || null,
      productoId: Number(linea.productoId) || null,
      producto: String(linea.producto || '').trim(),
      detalle: String(linea.detalle || '').trim(),
      cantidad: Number(linea.cantidad) || 0,
    }));
}

function leerCantidad(valor) {
  const s = String(valor ?? '').trim();
  if (!s) return null;
  let limpio = s.replace(/\s/g, '');
  if (limpio.includes(',') && limpio.includes('.')) limpio = limpio.replace(/\./g, '').replace(',', '.');
  else if (limpio.includes(',')) limpio = limpio.replace(',', '.');
  const n = Number(limpio);
  if (!Number.isFinite(n) || n <= 0 || n > 1e6) return null;
  return Math.round(n * 1000) / 1000;
}

function recibidoDe(movimientos, lineaId) {
  return (movimientos || []).reduce((suma, item) => {
    if (Number(item.lineaId) !== Number(lineaId)) return suma;
    return Math.round((suma + (Number(item.cantidad) || 0)) * 1000) / 1000;
  }, 0);
}

function filasRecepcion(recepcion) {
  const movimientos = (recepcion && recepcion.recepciones) || [];
  return ((recepcion && recepcion.productos) || []).map((linea) => {
    const pedida = Math.round((Number(linea.cantidad) || 0) * 1000) / 1000;
    const recibida = recibidoDe(movimientos, linea.lineaId);
    return {
      lineaId: linea.lineaId,
      productoId: linea.productoId,
      producto: linea.producto || '',
      detalle: linea.detalle || '',
      cantidad: pedida,
      recibida,
      pendiente: Math.max(0, Math.round((pedida - recibida) * 1000) / 1000),
    };
  });
}

const ESTADOS_RECEPCION = {
  'por-completar': 'Por completar',
  parcial: 'Parcial',
  completado: 'Completado',
};

function estadoDe(filas) {
  const utiles = (filas || []).filter((fila) => Number(fila.cantidad) > 0);
  if (!utiles.length || utiles.every((fila) => !fila.recibida)) return 'por-completar';
  if (utiles.every((fila) => fila.pendiente <= 0.0001)) return 'completado';
  return 'parcial';
}

function anotarRecepciones(filas) {
  filas.forEach((fila) => {
    const estado = estadoDe(filasRecepcion(fila));
    fila.estadoRecepcion = estado;
    fila.estadoRecepcionEtiqueta = ESTADOS_RECEPCION[estado];
    fila.empresa = fila.empresa === 'ec2' ? 'ec2' : 'ec';
  });
}

async function registrarRecepcion(compraId) {
  const compra = await OrdenCompra.findOne({ odooId: Number(compraId), estado: 'purchase' }).lean();
  if (!compra) return null;
  const productos = productosDe(compra.lineas);
  const doc = {
    compraId: Number(compra.odooId),
    numero: compra.numero || '',
    proveedor: compra.proveedor || '',
    titulo: compra.titulo || '',
    comprador: compra.comprador || '',
    empresa: compra.empresa === 'ec2' ? 'ec2' : 'ec',
    fecha: compra.confirmacion || null,
    llegada: compra.llegada || null,
    productos,
    texto: fold([
      compra.numero,
      compra.proveedor,
      compra.titulo,
      compra.comprador,
      ...productos.map((linea) => `${linea.producto} ${linea.detalle}`),
    ].filter(Boolean).join(' ')),
  };
  await Recepcion.updateOne({ compraId: doc.compraId }, { $set: doc }, { upsert: true });
  return doc;
}

async function recibirRecepcion(compraId, body) {
  const doc = await Recepcion.findOne({ compraId: Number(compraId) });
  if (!doc) {
    const error = new Error('Esa recepción no existe.');
    error.status = 404;
    throw error;
  }
  const filas = filasRecepcion(doc);
  const lineaId = Number(body.lineaId);
  const fila = filas.find((item) => item.lineaId === lineaId);
  const cantidad = leerCantidad(body.cantidad);
  if (!fila) {
    const error = new Error('Ese producto no se puede recibir.');
    error.status = 400;
    throw error;
  }
  if (cantidad == null) {
    const error = new Error('Indicá la cantidad a recibir.');
    error.status = 400;
    throw error;
  }
  if (cantidad - fila.pendiente > 0.0001) {
    const error = new Error('No podés recibir más que la cantidad pendiente.');
    error.status = 400;
    throw error;
  }
  await Recepcion.updateOne(
    { compraId: Number(compraId) },
    { $push: { recepciones: { lineaId, productoId: Number(body.productoId) || fila.productoId || null, cantidad, fecha: new Date() } } }
  );
  return cantidad;
}

module.exports = {
  filasRecepcion,
  anotarRecepciones,
  registrarRecepcion,
  recibirRecepcion,
  ESTADOS_RECEPCION,
};
