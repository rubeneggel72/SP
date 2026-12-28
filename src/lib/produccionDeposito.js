const mongoose = require('mongoose');
const OrdenProduccionDeposito = require('../models/OrdenProduccionDeposito');
const ProductoStock = require('../models/ProductoStock');
const { ingresarExistencia, descontarExistencia } = require('./stock');
const { devolverStockRetrabajo, revertirDevolucionRetrabajo } = require('./retrabajos');
const { notificarTraslado } = require('./notificar');

function redondear(valor) {
  return Math.round((Number(valor) || 0) * 1000) / 1000;
}

function fallo(mensaje) {
  const error = new Error(mensaje);
  error.status = 400;
  return error;
}

function leerCantidad(valor) {
  const s = String(valor ?? '').trim().replace(/\s/g, '');
  if (!s) return null;
  let limpio = s;
  if (limpio.includes(',') && limpio.includes('.')) limpio = limpio.replace(/\./g, '').replace(',', '.');
  else if (limpio.includes(',')) limpio = limpio.replace(',', '.');
  const n = Number(limpio);
  if (!Number.isFinite(n) || n < 0) return null;
  return redondear(n);
}

function cantidadesPedidas(body) {
  const ids = [].concat(body.materialId || []);
  const cants = [].concat(body.materialCant || []);
  const mapa = new Map();
  ids.forEach((id, i) => {
    const producto = Number(id);
    if (!producto) return;
    const cant = leerCantidad(cants[i]);
    if (cant == null) return;
    mapa.set(producto, redondear((mapa.get(producto) || 0) + cant));
  });
  return mapa;
}

async function normalizarEstadosDeposito() {
  await OrdenProduccionDeposito.updateMany(
    { estado: { $nin: ['aprobado', 'no-aprobado'] } },
    { $set: { estado: 'aprobado' } }
  );
}

async function crearOrdenDeposito({ orden, producto, cantidad, parcial, lineas, autor }) {
  const doc = await OrdenProduccionDeposito.create({
    ordenId: orden._id,
    origen: orden.origen || '',
    referencia: orden.referencia || '',
    cliente: orden.cliente || '',
    titulo: orden.titulo || '',
    fechaVenta: orden.fechaVenta || null,
    fechaEntrega: orden.fechaEntrega || null,
    cantidad,
    parcial: Boolean(parcial),
    productoId: producto.odooId,
    producto: producto.nombre || orden.producto || '',
    estado: 'no-aprobado',
    lineas: lineas.map((linea) => ({
      productoId: Number(linea.productoId) || null,
      nombre: linea.nombre || '',
      codigo: linea.codigo || '',
      unidad: linea.unidad || '',
      porUsar: redondear(linea.porUsar),
      descontada: redondear(linea.descontada),
    })),
  });
  try {
    await notificarTraslado({
      autor,
      nivel: 'compras',
      tipo: 'produccionDeposito',
      titulo: doc.referencia || doc.origen || 'Producción a depósito',
    });
  } catch (err) { /* la orden quedó aunque el aviso no salga */ }
  return doc;
}

async function aprobarOrdenDeposito(id, usuario) {
  if (!mongoose.isValidObjectId(id)) throw fallo('La orden no existe.');
  const doc = await OrdenProduccionDeposito.findById(id);
  if (!doc) throw fallo('La orden no existe.');
  if (doc.estado === 'aprobado') throw fallo('La orden ya está aprobada.');
  const productoId = Number(doc.productoId);
  const cantidad = redondear(doc.cantidad);
  if (!productoId || cantidad <= 0) throw fallo('La orden no tiene una cantidad para ingresar.');
  const actual = await ProductoStock.findOne({ odooId: productoId }).select('existencia').lean();
  const antes = Number(actual && actual.existencia) || 0;
  let devolucion = null;
  try {
    devolucion = await devolverStockRetrabajo(doc.ordenId, cantidad);
  } catch (err) {
    throw err;
  }
  const despues = redondear(antes + cantidad);
  try {
    if (!devolucion) await ingresarExistencia(new Map([[productoId, cantidad]]));
  } catch (err) {
    if (devolucion) await revertirDevolucionRetrabajo(doc.ordenId, devolucion.cantidad).catch(() => {});
    throw err;
  }
  const actualizado = devolucion
    ? await ProductoStock.findOne({ odooId: productoId }).select('existencia').lean()
    : null;
  doc.existenciaAntes = antes;
  doc.existenciaDespues = actualizado ? redondear(Number(actualizado.existencia) || 0) : despues;
  doc.estado = 'aprobado';
  doc.aprobadoNombre = (usuario && (usuario.nombre || usuario.email)) || '';
  doc.aprobadoEn = new Date();
  try {
    await doc.save();
  } catch (err) {
    if (devolucion) await revertirDevolucionRetrabajo(doc.ordenId, devolucion.cantidad).catch(() => {});
    else await descontarExistencia(new Map([[productoId, cantidad]])).catch(() => {});
    throw err;
  }
}

function armarCierre(estado, orden, lineas, body) {
  const tope = redondear(orden.cantidad);
  if (tope <= 0) throw fallo('La orden no tiene cantidad para completar.');
  if (estado === 'completado') {
    return {
      cantidad: tope,
      parcial: false,
      lineas: lineas.filter((linea) => Number(linea.productoId)).map((linea) => ({
        ...linea,
        descontada: redondear(linea.porUsar),
      })),
    };
  }
  const cantidad = leerCantidad(body.cantidadParcial);
  if (cantidad == null || cantidad <= 0 || cantidad - tope > 0.0001) {
    throw fallo('La cantidad parcial tiene que ser mayor a 0 y menor o igual a la de la orden.');
  }
  const pedidas = cantidadesPedidas(body);
  const materiales = lineas.filter((linea) => Number(linea.productoId));
  const descuentos = materiales.map((linea) => {
    const id = Number(linea.productoId);
    if (!pedidas.has(id)) throw fallo(`Falta la cantidad a descontar de ${linea.nombre || 'un material'}.`);
    const descontada = pedidas.get(id);
    const especificada = redondear(linea.porUsar);
    if (descontada - especificada > 0.0001) {
      throw fallo(`No se puede descontar más de ${linea.nombre || 'ese material'} que la cantidad especificada.`);
    }
    return { ...linea, descontada };
  });
  return { cantidad, parcial: true, lineas: descuentos };
}

async function listarOrdenesDeposito() {
  await normalizarEstadosDeposito();
  const docs = await OrdenProduccionDeposito.find().sort({ creadoEn: -1 }).lean();
  return docs.map((doc) => ({
    id: String(doc._id),
    origen: doc.origen || '',
    referencia: doc.referencia || '',
    cliente: doc.cliente || '',
    titulo: doc.titulo || '',
    fechaVenta: doc.fechaVenta || null,
    fechaEntrega: doc.fechaEntrega || null,
    cantidad: Number(doc.cantidad) || 0,
    parcial: doc.parcial === true,
    producto: doc.producto || '',
    existenciaAntes: doc.existenciaAntes == null ? null : Number(doc.existenciaAntes),
    existenciaDespues: doc.existenciaDespues == null ? null : Number(doc.existenciaDespues),
    estado: doc.estado === 'aprobado' ? 'aprobado' : 'no-aprobado',
    componentes: (doc.lineas || []).map((linea) => ({
      nombre: linea.nombre || '',
      unidad: linea.unidad || '',
      porUsar: Number(linea.porUsar) || 0,
      descontada: Number(linea.descontada) || 0,
    })),
  }));
}

module.exports = {
  armarCierre,
  crearOrdenDeposito,
  aprobarOrdenDeposito,
  listarOrdenesDeposito,
};
