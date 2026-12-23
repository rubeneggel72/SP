const OrdenVenta = require('../models/OrdenVenta');
const OperacionStock = require('../models/OperacionStock');

function redondoCantidad(valor) {
  return Math.round((Number(valor) || 0) * 1000) / 1000;
}

function despachadoDe(despachos, cancelados) {
  const mapa = new Map();
  (despachos || []).forEach((item) => {
    if (cancelados.has(Number(item.entregaOdooId))) return;
    const id = Number(item.lineaId);
    const cant = Number(item.cantidad) || 0;
    if (!id || cant <= 0) return;
    mapa.set(id, redondoCantidad((mapa.get(id) || 0) + cant));
  });
  return mapa;
}

async function listarPendienteEntrega() {
  const ordenes = await OrdenVenta.find({ estado: 'sale' })
    .select('odooId numero cliente titulo fecha lineas lineasUno despachos')
    .lean();
  const entregas = [];
  ordenes.forEach((orden) => (orden.despachos || []).forEach((item) => {
    if (item.entregaOdooId) entregas.push(Number(item.entregaOdooId));
  }));
  const operaciones = entregas.length
    ? await OperacionStock.find({ odooId: { $in: [...new Set(entregas)] } }).select('odooId estado').lean()
    : [];
  const cancelados = new Set(operaciones.filter((op) => op.estado === 'cancel').map((op) => Number(op.odooId)));
  const filas = [];

  ordenes.forEach((orden) => {
    const despachado = despachadoDe(orden.despachos, cancelados);
    const unos = new Map(((orden.lineasUno) || []).map((fila) => [Number(fila.lineaId), fila]));
    (orden.lineas || []).forEach((linea) => {
      if (!linea || linea.tipo || !linea.productoId) return;
      const cantidad = redondoCantidad(linea.cantidad);
      if (!(cantidad > 0)) return;
      const hecho = despachado.get(Number(linea.id)) || 0;
      const pendiente = redondoCantidad(cantidad - hecho);
      if (!(pendiente > 0.0001)) return;
      const guardada = unos.get(Number(linea.id));
      const unoPorc = guardada && Number.isFinite(Number(guardada.unoPorc)) ? Number(guardada.unoPorc) : 100;
      const subtotalLinea = Number(linea.subtotal) || 0;
      const precio1 = Math.round(subtotalLinea * unoPorc) / 100;
      const precio2 = Math.round(subtotalLinea * (100 - unoPorc)) / 100;
      const fecha = orden.fecha || null;
      filas.push({
        ordenId: orden.odooId,
        numero: orden.numero || '',
        cliente: orden.cliente || '',
        titulo: orden.titulo || '',
        fechaMs: fecha ? new Date(fecha).getTime() : 0,
        productoId: Number(linea.productoId),
        producto: linea.producto || '',
        cantidad,
        despachado: hecho,
        pendiente,
        precio: Number(linea.precio) || 0,
        descuento: Number(linea.descuento) || 0,
        precio1,
        subtotal: Math.round((precio1 + precio2) * 100) / 100,
        texto: [orden.numero, orden.cliente, orden.titulo, linea.producto].filter(Boolean).join(' '),
      });
    });
  });
  return filas;
}

module.exports = { listarPendienteEntrega };
