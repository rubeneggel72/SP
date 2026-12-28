const OrdenRetrabajo = require('../models/OrdenRetrabajo');
const OrdenManufactura = require('../models/OrdenManufactura');
const { ajustarExistenciaOdoo } = require('./stock');

function redondear(valor) {
  return Math.round((Number(valor) || 0) * 1000) / 1000;
}

function enConfeccion(estado) {
  return estado !== 'aprobada';
}

function manufacturasDe(orden) {
  const lista = Array.isArray(orden && orden.manufacturas) ? orden.manufacturas.filter((item) => item && item.odooId) : [];
  if (lista.length) return lista;
  if (orden && orden.manufacturaOdooId) {
    return [{
      productoId: null,
      nombre: '',
      cantidad: 0,
      odooId: orden.manufacturaOdooId,
      referencia: orden.manufacturaRef || '',
      descontado: false,
      cantidadDevuelta: 0,
    }];
  }
  return [];
}

async function ordenDeManufactura(odooId) {
  const id = Number(odooId);
  if (!id) return null;
  return OrdenRetrabajo.findOne({
    $or: [
      { 'manufacturas.odooId': id },
      { manufacturaOdooId: id },
    ],
  });
}

async function devolverStockRetrabajo(ordenLocalId, cantidad) {
  const local = await OrdenManufactura.findById(ordenLocalId).select('odooId').lean();
  if (!local || !local.odooId) return null;
  const orden = await ordenDeManufactura(local.odooId);
  if (!orden || orden.estado !== 'aprobada') return null;
  const item = manufacturasDe(orden).find((fila) => Number(fila.odooId) === Number(local.odooId));
  if (!item || !item.productoId || !item.descontado) return null;
  const pendiente = redondear((Number(item.cantidad) || 0) - (Number(item.cantidadDevuelta) || 0));
  const devolver = redondear(Math.min(pendiente, Number(cantidad) || 0));
  if (devolver <= 0.0001) return null;
  await ajustarExistenciaOdoo(item.productoId, devolver);
  const manufacturas = manufacturasDe(orden).map((fila) => {
    if (Number(fila.odooId) !== Number(local.odooId)) return fila;
    return {
      productoId: fila.productoId,
      nombre: fila.nombre || '',
      cantidad: fila.cantidad,
      odooId: fila.odooId,
      referencia: fila.referencia || '',
      descontado: true,
      cantidadDevuelta: redondear((Number(fila.cantidadDevuelta) || 0) + devolver),
    };
  });
  orden.manufacturas = manufacturas;
  await orden.save();
  return { productoId: item.productoId, cantidad: devolver };
}

async function revertirDevolucionRetrabajo(ordenLocalId, cantidad) {
  const local = await OrdenManufactura.findById(ordenLocalId).select('odooId').lean();
  if (!local || !local.odooId) return;
  const orden = await ordenDeManufactura(local.odooId);
  if (!orden) return;
  const item = manufacturasDe(orden).find((fila) => Number(fila.odooId) === Number(local.odooId));
  if (!item || !item.productoId) return;
  const devolver = redondear(Math.min(Number(item.cantidadDevuelta) || 0, Number(cantidad) || 0));
  if (devolver <= 0.0001) return;
  await ajustarExistenciaOdoo(item.productoId, -devolver);
  orden.manufacturas = manufacturasDe(orden).map((fila) => {
    if (Number(fila.odooId) !== Number(local.odooId)) return fila;
    return {
      productoId: fila.productoId,
      nombre: fila.nombre || '',
      cantidad: fila.cantidad,
      odooId: fila.odooId,
      referencia: fila.referencia || '',
      descontado: Boolean(fila.descontado),
      cantidadDevuelta: redondear((Number(fila.cantidadDevuelta) || 0) - devolver),
    };
  });
  await orden.save();
}

async function restaurarStockRetrabajo(orden) {
  const restaurados = [];
  try {
    for (const item of manufacturasDe(orden)) {
      if (!item.descontado || !item.productoId) continue;
      const falta = redondear((Number(item.cantidad) || 0) - (Number(item.cantidadDevuelta) || 0));
      if (falta <= 0.0001) continue;
      await ajustarExistenciaOdoo(item.productoId, falta);
      restaurados.push({ productoId: item.productoId, cantidad: falta });
    }
  } catch (err) {
    for (const item of restaurados) {
      await ajustarExistenciaOdoo(item.productoId, -item.cantidad).catch(() => {});
    }
    throw err;
  }
}

module.exports = {
  enConfeccion,
  manufacturasDe,
  devolverStockRetrabajo,
  revertirDevolucionRetrabajo,
  restaurarStockRetrabajo,
};
