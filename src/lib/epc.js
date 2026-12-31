const OrdenCompra = require('../models/OrdenCompra');
const { formatCantidad } = require('./format');

function redondo(valor) {
  return Math.round((Number(valor) || 0) * 1000) / 1000;
}

function cantidadEpc(valor) {
  const texto = String(valor ?? '').trim();
  if (!texto) return 0;
  const n = Number(texto.replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || n > 1e6) return null;
  return redondo(n);
}

function mapaEpc(lineasEpc) {
  return new Map((lineasEpc || []).map((fila) => [Number(fila.lineaId), redondo(fila.cantidad)]));
}

function lineasProducto(lineas) {
  return (lineas || []).filter((linea) => linea && !linea.tipo && Number(linea.id || linea.lineaId));
}

function textoLineas(lineas) {
  return lineas.map((linea) => formatCantidad(linea.epc) || '0').join(' · ');
}

async function aplicarEpcCompras(compras) {
  const ids = (compras || []).map((compra) => Number(compra.id)).filter(Boolean);
  if (!ids.length) return compras;
  const ordenes = await OrdenCompra.find({ odooId: { $in: ids } })
    .select('odooId lineas lineasEpc')
    .lean();
  const porId = new Map(ordenes.map((orden) => [Number(orden.odooId), orden]));
  (compras || []).forEach((compra) => {
    const orden = porId.get(Number(compra.id));
    const guardadas = mapaEpc(orden && orden.lineasEpc);
    const lineas = lineasProducto(orden && orden.lineas).map((linea) => ({
      id: Number(linea.id),
      producto: linea.producto || '',
      epc: guardadas.get(Number(linea.id)) || 0,
    }));
    compra.epcLineas = lineas;
    compra.epcTexto = lineas.length ? formatCantidad(lineas.reduce((suma, linea) => suma + (Number(linea.epc) || 0), 0)) : '';
  });
  return compras;
}

async function aplicarEpcOrden(orden) {
  if (!orden) return orden;
  const local = await OrdenCompra.findOne({ odooId: orden.id }).select('lineasEpc').lean();
  const guardadas = mapaEpc(local && local.lineasEpc);
  (orden.lineas || []).forEach((linea) => {
    if (!linea || linea.tipo) return;
    linea.epc = guardadas.get(Number(linea.id)) || 0;
  });
  return orden;
}

function leerCantidades(ids, valores) {
  const lineas = [];
  ids.forEach((id, indice) => {
    const lineaId = Number(id);
    if (!Number.isInteger(lineaId) || lineaId <= 0) return;
    const cantidad = cantidadEpc(valores[indice]);
    if (cantidad == null) {
      const error = new Error('La cantidad EPC tiene que ser un número mayor o igual a 0.');
      error.status = 400;
      throw error;
    }
    lineas.push({ lineaId, cantidad });
  });
  return lineas;
}

async function guardarEpcOrden(id, body) {
  const ordenId = Number(id);
  const orden = await OrdenCompra.findOne({ odooId: ordenId }).select('lineas').lean();
  if (!orden) {
    const error = new Error('No encontré la orden de compra.');
    error.status = 404;
    throw error;
  }
  const ids = [].concat(body.lineaId || []);
  const valores = [].concat(body.epc || []);
  const permitidas = new Set(lineasProducto(orden.lineas).map((linea) => Number(linea.id)));
  const lineasEpc = leerCantidades(ids, valores).filter((fila) => permitidas.has(fila.lineaId));
  await OrdenCompra.updateOne({ odooId: ordenId }, { $set: { lineasEpc } });
}

async function guardarEpcLista(body) {
  const cambios = new Map();
  Object.keys(body || {}).forEach((clave) => {
    const partes = String(clave).match(/^epc-(\d+)-(\d+)$/);
    if (!partes) return;
    const ordenId = Number(partes[1]);
    const lineaId = Number(partes[2]);
    const cantidad = cantidadEpc(body[clave]);
    if (cantidad == null) {
      const error = new Error('La cantidad EPC tiene que ser un número mayor o igual a 0.');
      error.status = 400;
      throw error;
    }
    if (!cambios.has(ordenId)) cambios.set(ordenId, []);
    cambios.get(ordenId).push({ lineaId, cantidad });
  });
  const ids = [...cambios.keys()];
  if (!ids.length) return;
  const ordenes = await OrdenCompra.find({ odooId: { $in: ids } }).select('odooId lineas lineasEpc').lean();
  for (const orden of ordenes) {
    const permitidas = new Set(lineasProducto(orden.lineas).map((linea) => Number(linea.id)));
    const actuales = mapaEpc(orden.lineasEpc);
    (cambios.get(Number(orden.odooId)) || []).forEach((fila) => {
      if (permitidas.has(fila.lineaId)) actuales.set(fila.lineaId, fila.cantidad);
    });
    const lineasEpc = [...actuales.entries()]
      .filter(([lineaId]) => permitidas.has(lineaId))
      .map(([lineaId, cantidad]) => ({ lineaId, cantidad }));
    await OrdenCompra.updateOne({ odooId: orden.odooId }, { $set: { lineasEpc } });
  }
}

async function aplicarEpcPendiente(filas) {
  const ids = [...new Set((filas || []).map((fila) => Number(fila.productoId)).filter(Boolean))];
  const mapa = new Map(ids.map((id) => [id, { cantidad: 0, ordenes: [] }]));
  if (ids.length) {
    const ordenes = await OrdenCompra.find({
      estado: { $in: ['draft', 'sent', 'to approve', 'purchase', 'done'] },
      'lineas.productoId': { $in: ids },
    }).select('numero lineas lineasEpc').lean();
    ordenes.forEach((orden) => {
      const guardadas = mapaEpc(orden.lineasEpc);
      (orden.lineas || []).forEach((linea) => {
        const productoId = Number(linea.productoId);
        if (linea.tipo || !mapa.has(productoId)) return;
        const informado = guardadas.get(Number(linea.id)) || 0;
        const falta = Math.max(0, redondo((Number(linea.cantidad) || 0) - (Number(linea.recibida) || 0)));
        const listo = Math.min(informado, falta);
        if (!(listo > 0.0001)) return;
        const dato = mapa.get(productoId);
        dato.cantidad = redondo(dato.cantidad + listo);
        if (!dato.ordenes.some((item) => item.numero === orden.numero)) {
          dato.ordenes.push({ numero: orden.numero || '', fecha: null });
        }
      });
    });
  }
  (filas || []).forEach((fila) => {
    const dato = mapa.get(Number(fila.productoId)) || { cantidad: 0, ordenes: [] };
    fila.epc = dato.cantidad;
    fila.epcOrdenes = dato.ordenes;
  });
  return filas;
}

module.exports = {
  aplicarEpcCompras,
  aplicarEpcOrden,
  aplicarEpcPendiente,
  guardarEpcOrden,
  guardarEpcLista,
};
