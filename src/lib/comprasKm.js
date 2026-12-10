const Ajuste = require('../models/Ajuste');
const OrdenCompra = require('../models/OrdenCompra');
const OrdenVenta = require('../models/OrdenVenta');
const CompraForzada = require('../models/CompraForzada');
const { sesion, ejecutar } = require('./odoo');
const { fold } = require('./texto');
const { crearPedido, olvidarCompras, agregarProductosAPedido, quitarProductoDePedido } = require('./compras');
const { notificarCompraKm } = require('./notificar');

const CLAVE_DIA = 'comprasKmDia';
const CLAVE_CICLO = 'comprasKmCiclo';
const CLIENTE = 'KM CHINA';
const PAR = [
  { clave: 'normalId', titulo: 'Normal' },
  { clave: 'urgenteId', titulo: 'Urgente' },
];

let corriendo = false;

function diaDelMes(valor) {
  const n = Number(String(valor ?? '').trim());
  if (!Number.isInteger(n) || n < 1 || n > 31) return null;
  return n;
}

function mesActual(fecha) {
  const dia = fecha || new Date();
  return `${dia.getFullYear()}-${String(dia.getMonth() + 1).padStart(2, '0')}`;
}

function diaDisparo(dia, fecha) {
  const hoy = fecha || new Date();
  const ultimo = new Date(hoy.getFullYear(), hoy.getMonth() + 1, 0).getDate();
  return Math.min(dia, ultimo);
}

async function leerDia() {
  const ajuste = await Ajuste.findOne({ clave: CLAVE_DIA }).select('valor').lean();
  return diaDelMes(ajuste && ajuste.valor);
}

async function leerCiclo() {
  const ajuste = await Ajuste.findOne({ clave: CLAVE_CICLO }).select('valor').lean();
  let datos = {};
  try { datos = JSON.parse(ajuste && ajuste.valor || '{}'); } catch (error) { datos = {}; }
  return {
    normalId: Number(datos.normalId) || null,
    urgenteId: Number(datos.urgenteId) || null,
    ultimoCierre: String(datos.ultimoCierre || ''),
    avisadas: Array.isArray(datos.avisadas) ? datos.avisadas.map(Number).filter(Boolean) : [],
  };
}

async function guardarCiclo(ciclo) {
  await Ajuste.updateOne({ clave: CLAVE_CICLO }, { $set: { valor: JSON.stringify({
    normalId: ciclo.normalId || null,
    urgenteId: ciclo.urgenteId || null,
    ultimoCierre: ciclo.ultimoCierre || '',
    avisadas: ciclo.avisadas || [],
  }) } }, { upsert: true });
}

async function clienteKm(uid) {
  const exactos = await ejecutar(uid, 'res.partner', 'search_read', [[['name', '=', CLIENTE]]], {
    fields: ['id', 'name', 'supplier_rank'],
    limit: 5,
  });
  if (exactos.length === 1) return exactos[0];
  const parecidos = await ejecutar(uid, 'res.partner', 'search_read', [[['name', 'ilike', CLIENTE]]], {
    fields: ['id', 'name', 'supplier_rank'],
    limit: 12,
  });
  const iguales = (exactos.length ? exactos : parecidos).filter((fila) => fold(fila.name) === fold(CLIENTE));
  const lista = iguales.length ? iguales : parecidos;
  if (lista.length === 1) return lista[0];
  const proveedores = lista.filter((fila) => Number(fila.supplier_rank) > 0);
  if (proveedores.length === 1) return proveedores[0];
  const nombres = lista.map((fila) => fila.name).join(', ');
  throw new Error(nombres ? `Hay varios contactos para ${CLIENTE}: ${nombres}.` : `No encontré el cliente ${CLIENTE}.`);
}

async function leerPedido(uid, id) {
  const numero = Number(id);
  if (!numero) return null;
  const pedidos = await ejecutar(uid, 'purchase.order', 'search_read', [[['id', '=', numero]]], {
    fields: ['id', 'name', 'state', 'x_studio_titulo'],
    limit: 1,
  });
  if (!pedidos.length) return null;
  const lineas = await ejecutar(uid, 'purchase.order.line', 'search_read', [[['order_id', '=', numero]]], {
    fields: ['display_type', 'product_id', 'product_qty'],
    limit: 200,
  });
  const pedido = pedidos[0];
  pedido.tiene = lineas.some((linea) => {
    const nota = linea.display_type && linea.display_type !== false;
    const producto = Array.isArray(linea.product_id) ? linea.product_id[0] : linea.product_id;
    return !nota && producto && Number(linea.product_qty) > 0;
  });
  return pedido;
}

async function crearOrden(uid, cliente, titulo) {
  const id = await crearPedido({
    proveedor: cliente.name,
    proveedorId: Number(cliente.supplier_rank) > 0 ? cliente.id : '',
    titulo,
    empresa: 'ec',
  });
  olvidarCompras();
  const pedido = await leerPedido(uid, id);
  console.log(`Compras KM: quedó creada ${titulo} ${pedido && pedido.name ? pedido.name : id}.`);
  return id;
}

async function aprobar(uid, pedido) {
  let estado = pedido.state;
  if (estado === 'draft' || estado === 'sent') {
    await ejecutar(uid, 'purchase.order', 'button_confirm', [[pedido.id]]);
    const siguiente = await leerPedido(uid, pedido.id);
    estado = siguiente ? siguiente.state : estado;
  }
  if (estado === 'to approve') {
    await ejecutar(uid, 'purchase.order', 'button_approve', [[pedido.id]]);
  }
}

async function eliminar(uid, id) {
  try {
    await ejecutar(uid, 'purchase.order', 'unlink', [[id]]);
  } catch (error) {
    await ejecutar(uid, 'purchase.order', 'button_cancel', [[id]]);
  }
  await OrdenCompra.updateOne(
    { odooId: id },
    { $set: { estado: 'cancel', esPedido: false, estadoEtiqueta: 'Cancelada' } }
  );
  olvidarCompras();
}

async function cerrarPar(uid, ciclo) {
  for (const item of PAR) {
    const id = ciclo[item.clave];
    const pedido = await leerPedido(uid, id);
    if (!pedido || pedido.state === 'cancel') continue;
    if (!pedido.tiene) {
      await eliminar(uid, pedido.id);
      console.log(`Compras KM: ${item.titulo} ${pedido.name || pedido.id} no tenía ítems y se eliminó.`);
      continue;
    }
    await aprobar(uid, pedido);
    if (!ciclo.avisadas.includes(pedido.id)) {
      const fresco = await leerPedido(uid, pedido.id);
      await notificarCompraKm({
        titulo: `${item.titulo}${fresco && fresco.name ? ` · ${fresco.name}` : ''}`,
        compraId: pedido.id,
      });
      ciclo.avisadas.push(pedido.id);
      await guardarCiclo(ciclo);
      console.log(`Compras KM: se aprobó ${item.titulo} ${fresco && fresco.name ? fresco.name : pedido.id}.`);
    }
  }
}

async function asegurarPar(uid, cliente, ciclo) {
  let cambio = false;
  for (const item of PAR) {
    const pedido = await leerPedido(uid, ciclo[item.clave]);
    const abierta = pedido && pedido.state !== 'cancel';
    if (abierta) continue;
    ciclo[item.clave] = await crearOrden(uid, cliente, item.titulo);
    cambio = true;
    await guardarCiclo(ciclo);
  }
  return cambio;
}

async function tickComprasKm() {
  if (corriendo) return;
  corriendo = true;
  try {
    const dia = await leerDia();
    if (!dia) return;
    const ciclo = await leerCiclo();
    const hoy = new Date();
    const mes = mesActual(hoy);
    const uid = await sesion();
    const cliente = await clienteKm(uid);
    if (hoy.getDate() >= diaDisparo(dia, hoy) && ciclo.ultimoCierre !== mes && (ciclo.normalId || ciclo.urgenteId)) {
      await cerrarPar(uid, ciclo);
      ciclo.normalId = null;
      ciclo.urgenteId = null;
      ciclo.avisadas = [];
      ciclo.ultimoCierre = mes;
      await guardarCiclo(ciclo);
    }
    await asegurarPar(uid, cliente, ciclo);
  } catch (error) {
    console.error(`Compras KM: ${error.message}`);
  } finally {
    corriendo = false;
  }
}

function vigilarComprasKm() {
  tickComprasKm();
  const timer = setInterval(tickComprasKm, 30 * 60 * 1000);
  if (typeof timer.unref === 'function') timer.unref();
}

async function ordenesActuales() {
  const ciclo = await leerCiclo();
  const ids = PAR.map((item) => ciclo[item.clave]).filter(Boolean);
  if (!ids.length) return [];
  const locales = await OrdenCompra.find({ odooId: { $in: ids }, estado: { $ne: 'cancel' } })
    .select('odooId numero titulo estado')
    .lean();
  const porId = new Map(locales.map((orden) => [orden.odooId, orden]));
  return PAR.map((item) => {
    const orden = porId.get(ciclo[item.clave]);
    if (!orden) return null;
    return {
      id: orden.odooId,
      titulo: item.titulo,
      numero: orden.numero || '',
    };
  }).filter(Boolean);
}

function vacioVolcado() {
  return { agregadas: 0, ordenes: [] };
}

function fraseVolcado(resultado) {
  if (!resultado || !resultado.agregadas) return '';
  const nombres = [];
  const vistos = new Set();
  for (const orden of resultado.ordenes || []) {
    if (vistos.has(orden.id)) continue;
    vistos.add(orden.id);
    nombres.push(`${orden.titulo}${orden.numero ? ` ${orden.numero}` : ''}`);
  }
  const varios = resultado.agregadas > 1;
  const que = varios ? 'Los ítems forzados se cargaron' : 'El ítem forzado se cargó';
  const donde = nombres.length > 1
    ? `en las órdenes ${nombres.join(' y ')}`
    : `en la orden ${nombres[0] || 'de Compras KM'}`;
  return ` ${que} ${donde}.`;
}

async function esperarTurno() {
  const inicio = Date.now();
  while (corriendo) {
    if (Date.now() - inicio > 20000) throw new Error('Compras KM está ocupado. Probá de nuevo.');
    await new Promise((resolver) => setTimeout(resolver, 300));
  }
  corriendo = true;
}

async function volcarForzadas(ventaId, opciones = {}) {
  const id = Number(ventaId);
  if (!id) return vacioVolcado();
  const venta = await OrdenVenta.findOne({ odooId: id }).select('estado numero').lean();
  if (!opciones.aprobada && (!venta || venta.estado !== 'sale')) return vacioVolcado();
  const pendientes = await CompraForzada.find({ ventaId: id, volcada: { $ne: true } }).lean();
  if (!pendientes.length) return vacioVolcado();
  await esperarTurno();
  try {
    const frescas = await CompraForzada.find({ ventaId: id, volcada: { $ne: true } }).lean();
    if (!frescas.length) return vacioVolcado();
    const dia = await leerDia();
    if (!dia) throw new Error('Falta fijar el día de Compras KM.');
    const uid = await sesion();
    const cliente = await clienteKm(uid);
    const ciclo = await leerCiclo();
    await asegurarPar(uid, cliente, ciclo);
    const ordenes = [];
    let agregadas = 0;
    for (const item of frescas) {
      const clave = item.urgente ? 'urgenteId' : 'normalId';
      const titulo = item.urgente ? 'Urgente' : 'Normal';
      const ordenId = ciclo[clave];
      if (!ordenId) throw new Error(`No está la orden ${titulo} de Compras KM.`);
      const cargada = await agregarProductosAPedido(ordenId, [{
        productoId: item.productoId,
        nombre: item.producto,
        cantidad: item.cantidad,
        nota: item.ventaNumero || (venta && venta.numero) || '',
      }]);
      await CompraForzada.updateOne(
        { _id: item._id, volcada: { $ne: true } },
        { $set: { volcada: true, compraId: ordenId, lineaCompraId: (cargada.lineas && cargada.lineas[0]) || null } }
      );
      agregadas += 1;
      ordenes.push({ id: ordenId, titulo, numero: cargada.numero || '' });
      console.log(`Compras KM: ${item.producto || item.productoId} de ${item.ventaNumero || id} se cargó en ${titulo} ${cargada.numero || ordenId}.`);
    }
    return { agregadas, ordenes };
  } finally {
    corriendo = false;
  }
}

async function sacarItem(item) {
  if (!item || !item.volcada || !item.compraId) return false;
  await quitarProductoDePedido(item.compraId, item.lineaCompraId, {
    productoId: item.productoId,
    cantidad: item.cantidad,
    nota: item.ventaNumero || '',
  });
  return true;
}

async function retirarForzada(item) {
  if (!item) return;
  if (!item.volcada || !item.compraId) {
    await CompraForzada.deleteOne({ _id: item._id });
    return;
  }
  await esperarTurno();
  try {
    const fresca = await CompraForzada.findById(item._id).lean();
    if (!fresca) return;
    if (fresca.volcada && fresca.compraId) await sacarItem(fresca);
    await CompraForzada.deleteOne({ _id: fresca._id });
  } finally {
    corriendo = false;
  }
}

async function retirarVenta(ventaId) {
  const id = Number(ventaId);
  if (!id) return { quitadas: 0 };
  const items = await CompraForzada.find({ ventaId: id, volcada: true }).lean();
  if (!items.length) return { quitadas: 0 };
  await esperarTurno();
  try {
    let quitadas = 0;
    for (const item of items) {
      await sacarItem(item);
      await CompraForzada.updateOne(
        { _id: item._id },
        { $set: { volcada: false, compraId: null, lineaCompraId: null } }
      );
      quitadas += 1;
    }
    if (quitadas) console.log(`Compras KM: se sacaron ${quitadas} ítems de la venta ${id}.`);
    return { quitadas };
  } finally {
    corriendo = false;
  }
}

async function retirarCanceladas() {
  const volcadas = await CompraForzada.find({ volcada: true }).select('ventaId').lean();
  const ids = [...new Set(volcadas.map((fila) => fila.ventaId).filter(Boolean))];
  if (!ids.length) return;
  const ventas = await OrdenVenta.find({ odooId: { $in: ids }, estado: 'cancel' }).select('odooId').lean();
  for (const venta of ventas) {
    try {
      await retirarVenta(venta.odooId);
    } catch (error) {
      console.error(`Compras KM: no se pudo sacar la venta ${venta.odooId}. ${error.message}`);
    }
  }
}

async function volcarPendientes() {
  const pendientes = await CompraForzada.find({ volcada: { $ne: true } }).select('ventaId').lean();
  const ids = [...new Set(pendientes.map((fila) => fila.ventaId).filter(Boolean))];
  if (!ids.length) return;
  const ventas = await OrdenVenta.find({ odooId: { $in: ids }, estado: 'sale' }).select('odooId').lean();
  for (const venta of ventas) {
    try {
      await volcarForzadas(venta.odooId);
    } catch (error) {
      console.error(`Compras KM: no se pudo cargar la venta ${venta.odooId}. ${error.message}`);
    }
  }
}

module.exports = {
  tickComprasKm,
  vigilarComprasKm,
  ordenesActuales,
  volcarForzadas,
  volcarPendientes,
  retirarForzada,
  retirarVenta,
  retirarCanceladas,
  fraseVolcado,
};
