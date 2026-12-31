const { sesion, ejecutar, texto, fallo, urlCompra, urlFactura, urlReporteCompra } = require('./odoo');
const { fold, terminosSugerencia, coincideBusqueda, coincideProducto } = require('./texto');
const { formatDia, parsePrecio, codigoMoneda, ivaDe } = require('./format');
const { planPagosDe } = require('./planPagos');
const OrdenCompra = require('../models/OrdenCompra');
const Comprador = require('../models/Comprador');
const Captura = require('../models/Captura');

const avatares = new Map();

const CAMPOS = [
  'name',
  'partner_id',
  'partner_ref',
  'user_id',
  'date_order',
  'date_approve',
  'date_planned',
  'amount_total',
  'currency_id',
  'state',
  'locked',
  'is_shipped',
  'invoice_status',
  'invoice_count',
  'receipt_status',
  'x_studio_titulo',
  'x_studio_con_precios_1',
  'x_studio_links',
  'x_studio_ingles',
  'x_studio_facturas',
  'x_studio_related_field_1vd_1jl2l3r0g',
  'x_studio_destino_1',
  'x_studio_orden_fabricacin_1',
  'x_studio_porcentaje_dest_1',
  'x_studio_destino_2_1',
  'x_studio_orden_fabricacin_2',
  'x_studio_porcentaje_dest_2',
  'x_studio_destino_3_1',
  'x_studio_orden_fabricacin_3',
  'x_studio_porcentaje_dest_3',
  'x_studio_destino_4_1',
  'x_studio_orden_fabricacin_4',
  'x_studio_porcentaje_dest_4',
];

const ESTADOS = {
  draft: 'Solicitud',
  sent: 'Enviada',
  'to approve': 'Por aprobar',
  purchase: 'Orden de compra',
  cancel: 'Cancelada',
};

const RECIBOS = {
  pending: { etiqueta: 'Sin recibir', clase: 'sin-comenzar' },
  partial: { etiqueta: 'Parcial', clase: 'pausado' },
  full: { etiqueta: 'Recibida', clase: 'completado' },
};

const FACTURACION = {
  no: { etiqueta: 'Sin facturar', clase: 'sin-comenzar' },
  'to invoice': { etiqueta: 'Espera factura', clase: 'pausado' },
  invoiced: { etiqueta: 'Facturada', clase: 'completado' },
};

const COBROS = {
  not_paid: { etiqueta: 'Impaga', clase: 'sin-comenzar' },
  in_payment: { etiqueta: 'En pago', clase: 'comenzado' },
  paid: { etiqueta: 'Pagada', clase: 'completado' },
  partial: { etiqueta: 'Parcial', clase: 'pausado' },
  reversed: { etiqueta: 'Revertida', clase: 'anulado' },
  blocked: { etiqueta: 'Bloqueada', clase: 'anulado' },
};

function fechaOdoo(valor) {
  if (!valor || valor === false) return null;
  const s = String(valor).trim();
  const dia = s.match(/^(\d{4}-\d{2}-\d{2})$/);
  const fecha = dia ? new Date(`${dia[1]}T12:00:00Z`) : new Date(`${s.replace(' ', 'T')}Z`);
  return Number.isNaN(fecha.getTime()) ? null : fecha;
}

function textoPorc(valor) {
  const n = Number(valor);
  if (!Number.isFinite(n)) return '';
  return n.toLocaleString('es-AR', { maximumFractionDigits: 2 });
}

function repartos(pedido) {
  return [1, 2, 3, 4].map((n) => {
    const destino = texto(n === 1 ? pedido.x_studio_destino_1 : pedido[`x_studio_destino_${n}_1`]);
    const of = texto(pedido[`x_studio_orden_fabricacin_${n}`]);
    const porc = Number(pedido[`x_studio_porcentaje_dest_${n}`]);
    return {
      destino,
      of,
      porc: Number.isFinite(porc) ? porc : 0,
    };
  }).filter((bloque) => bloque.destino || bloque.of);
}

function unir(partes) {
  return partes.filter((parte) => parte).join(' · ');
}

function armarCompra(pedido) {
  const bloques = repartos(pedido);
  const recibo = RECIBOS[pedido.receipt_status] || { etiqueta: '', clase: '' };
  const factura = FACTURACION[pedido.invoice_status] || { etiqueta: '', clase: '' };
  const cobroClave = pedido.x_studio_related_field_1vd_1jl2l3r0g;
  const cobro = COBROS[cobroClave] || { etiqueta: '', clase: '' };
  const confirmacion = fechaOdoo(pedido.date_approve);
  const llegada = fechaOdoo(pedido.date_planned);
  const total = Number(pedido.amount_total);
  const compra = {
    id: pedido.id,
    numero: texto(pedido.name),
    url: urlCompra(pedido.id),
    proveedor: texto(pedido.partner_id),
    proveedorId: Array.isArray(pedido.partner_id) ? pedido.partner_id[0] : null,
    referencia: texto(pedido.partner_ref),
    comprador: texto(pedido.user_id),
    compradorId: Array.isArray(pedido.user_id) ? pedido.user_id[0] : null,
    esPedido: pedido.state !== 'purchase',
    titulo: texto(pedido.x_studio_titulo),
    plazo: diaInput(fechaOdoo(pedido.date_order)),
    bloqueada: Boolean(pedido.locked),
    enviada: Boolean(pedido.is_shipped),
    sinPrecios: Boolean(pedido.x_studio_con_precios_1),
    links: Boolean(pedido.x_studio_links),
    ingles: Boolean(pedido.x_studio_ingles),
    confirmacion,
    confirmacionMs: confirmacion ? confirmacion.getTime() : null,
    llegada,
    llegadaMs: llegada ? llegada.getTime() : null,
    total: Number.isFinite(total) ? total : null,
    moneda: codigoMoneda(texto(pedido.currency_id)),
    estado: pedido.state || '',
    estadoEtiqueta: ESTADOS[pedido.state] || texto(pedido.state),
    recepcionEtiqueta: recibo.etiqueta,
    recepcionClase: recibo.clase,
    facturacionEtiqueta: factura.etiqueta,
    facturacionClase: factura.clase,
    facturas: texto(pedido.x_studio_facturas),
    facturasCantidad: Number(pedido.invoice_count) || 0,
    cobroEtiqueta: cobro.etiqueta,
    cobroClase: cobro.clase,
    destino: unir(bloques.map((bloque) => bloque.destino)),
    of: unir(bloques.map((bloque) => bloque.of)),
    porc: unir(bloques.map((bloque) => textoPorc(bloque.porc))),
    porcOrden: bloques.length ? bloques[0].porc : null,
  };
  compra.texto = fold([
    compra.numero,
    compra.proveedor,
    compra.referencia,
    compra.comprador,
    compra.titulo,
    formatDia(compra.confirmacion),
    formatDia(compra.llegada),
    compra.moneda,
    compra.estadoEtiqueta,
    compra.recepcionEtiqueta,
    compra.facturacionEtiqueta,
    compra.facturas,
    compra.cobroEtiqueta,
    compra.destino,
    compra.of,
    compra.porc,
  ].filter((parte) => parte).join(' '));
  return compra;
}

async function leerTodo(uid) {
  const filas = [];
  const limite = 80;
  let offset = 0;
  for (;;) {
    const lote = await ejecutar(uid, 'purchase.order', 'search_read', [[['state', '!=', 'cancel']]], {
      fields: CAMPOS,
      limit: limite,
      offset,
      order: 'id desc',
    });
    filas.push(...lote);
    if (lote.length < limite) break;
    offset += lote.length;
  }
  return filas;
}

function olvidarCompras() {
  avatares.clear();
}

function bufferAvatar(valor) {
  if (!valor) return null;
  if (Buffer.isBuffer(valor)) return valor.length ? valor : null;
  if (valor.buffer) {
    const datos = Buffer.from(valor.buffer);
    return datos.length ? datos : null;
  }
  return null;
}

async function guardarAvatares(uid, ids, opciones = {}) {
  const pedidos = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  if (!pedidos.length) return;
  if (!opciones.forzar) {
    const faltanLocal = pedidos.filter((id) => !avatares.has(id));
    if (faltanLocal.length) {
      const locales = await Comprador.find({ odooId: { $in: faltanLocal } }).select('odooId avatar').lean();
      locales.forEach((doc) => avatares.set(doc.odooId, bufferAvatar(doc.avatar)));
    }
  }
  const faltan = pedidos.filter((id) => opciones.forzar || !avatares.has(id));
  if (!faltan.length) return;
  let filas = [];
  try {
    filas = await ejecutar(uid, 'res.users', 'read', [faltan, ['name', 'avatar_128']]);
  } catch (err) {
    return;
  }
  const ops = [];
  const vistos = new Set();
  filas.forEach((fila) => {
    vistos.add(fila.id);
    const datos = fila.avatar_128 && fila.avatar_128 !== false ? Buffer.from(fila.avatar_128, 'base64') : null;
    avatares.set(fila.id, datos);
    ops.push({
      updateOne: {
        filter: { odooId: fila.id },
        update: { $set: { odooId: fila.id, nombre: texto(fila.name), avatar: datos } },
        upsert: true,
      },
    });
  });
  faltan.forEach((id) => {
    if (!vistos.has(id)) avatares.set(id, null);
  });
  if (ops.length) await Comprador.bulkWrite(ops, { ordered: false });
}

function leerAvatar(id) {
  return avatares.get(Number(id)) || null;
}

async function asegurarAvatar(id) {
  const clave = Number(id);
  if (!Number.isInteger(clave) || clave <= 0) return null;
  if (avatares.has(clave)) return avatares.get(clave);
  const local = await Comprador.findOne({ odooId: clave }).select('avatar').lean();
  if (local) {
    const datos = bufferAvatar(local.avatar);
    avatares.set(clave, datos);
    if (datos) return datos;
  }
  const uid = await sesion();
  await guardarAvatares(uid, [clave]);
  return avatares.get(clave) || null;
}

function compraLocal(doc) {
  const confirmacion = doc.confirmacion || null;
  const llegada = doc.llegada || null;
  return {
    id: doc.odooId,
    empresa: doc.empresa === 'ec2' ? 'ec2' : 'ec',
    numero: doc.numero || '',
    url: urlCompra(doc.odooId),
    proveedor: doc.proveedor || '',
    proveedorId: doc.proveedorId || null,
    referencia: doc.referencia || '',
    comprador: doc.comprador || '',
    compradorId: doc.compradorId || null,
    tieneAvatar: Boolean(doc.tieneAvatar),
    esPedido: Boolean(doc.esPedido),
    titulo: doc.titulo || '',
    plazo: doc.plazo || '',
    bloqueada: Boolean(doc.bloqueada),
    enviada: Boolean(doc.enviada),
    sinPrecios: Boolean(doc.sinPrecios),
    links: Boolean(doc.links),
    ingles: Boolean(doc.ingles),
    confirmacion,
    confirmacionMs: confirmacion ? new Date(confirmacion).getTime() : null,
    llegada,
    llegadaMs: llegada ? new Date(llegada).getTime() : null,
    total: doc.total == null ? null : Number(doc.total),
    moneda: codigoMoneda(doc.moneda),
    estado: doc.estado || '',
    estadoEtiqueta: doc.estadoEtiqueta || '',
    recepcionEtiqueta: doc.recepcionEtiqueta || '',
    recepcionClase: doc.recepcionClase || '',
    facturacionEtiqueta: doc.facturacionEtiqueta || '',
    facturacionClase: doc.facturacionClase || '',
    facturas: doc.facturas || '',
    facturasCantidad: Number(doc.facturasCantidad) || 0,
    cobroEtiqueta: doc.cobroEtiqueta || '',
    cobroClase: doc.cobroClase || '',
    destino: doc.destino || '',
    of: doc.of || '',
    porc: doc.porc || '',
    porcOrden: doc.porcOrden == null ? null : Number(doc.porcOrden),
    texto: doc.texto || '',
  };
}

function cantidadStudio(textoFacturas) {
  return String(textoFacturas || '').split(/[,;\n·]+/).map((n) => n.trim()).filter(Boolean).length;
}

async function leerCompras() {
  const filas = await OrdenCompra.find({ estado: { $ne: 'cancel' } }).select('-lineas').lean();
  const compras = filas.map(compraLocal);
  const ids = compras.map((compra) => compra.id).filter(Boolean);
  const asignadas = ids.length
    ? await Captura.aggregate([
      { $match: { tipo: 'factura', clase: 'proveedores', ordenCargadaId: { $in: ids } } },
      { $group: { _id: '$ordenCargadaId', cantidad: { $sum: 1 } } },
    ])
    : [];
  const porOrden = new Map(asignadas.map((fila) => [Number(fila._id), Number(fila.cantidad) || 0]));
  compras.forEach((compra) => {
    compra.facturasCantidad = Math.max(
      Number(compra.facturasCantidad) || 0,
      porOrden.get(Number(compra.id)) || 0,
      cantidadStudio(compra.facturas)
    );
  });
  return compras;
}

function documentoCompra(compra, lineas) {
  const doc = {
    odooId: compra.id,
    numero: compra.numero || '',
    proveedor: compra.proveedor || '',
    proveedorId: compra.proveedorId || null,
    referencia: compra.referencia || '',
    comprador: compra.comprador || '',
    compradorId: compra.compradorId || null,
    tieneAvatar: Boolean(compra.compradorId && avatares.get(compra.compradorId)),
    esPedido: Boolean(compra.esPedido),
    titulo: compra.titulo || '',
    plazo: compra.plazo || '',
    confirmacion: compra.confirmacion || null,
    llegada: compra.llegada || null,
    total: compra.total == null ? null : compra.total,
    moneda: codigoMoneda(compra.moneda),
    estado: compra.estado || '',
    estadoEtiqueta: compra.estadoEtiqueta || '',
    bloqueada: Boolean(compra.bloqueada),
    enviada: Boolean(compra.enviada),
    sinPrecios: Boolean(compra.sinPrecios),
    links: Boolean(compra.links),
    ingles: Boolean(compra.ingles),
    recepcionEtiqueta: compra.recepcionEtiqueta || '',
    recepcionClase: compra.recepcionClase || '',
    facturacionEtiqueta: compra.facturacionEtiqueta || '',
    facturacionClase: compra.facturacionClase || '',
    facturas: compra.facturas || '',
    facturasCantidad: Number(compra.facturasCantidad) || 0,
    cobroEtiqueta: compra.cobroEtiqueta || '',
    cobroClase: compra.cobroClase || '',
    destino: compra.destino || '',
    of: compra.of || '',
    porc: compra.porc || '',
    porcOrden: compra.porcOrden == null ? null : compra.porcOrden,
    texto: compra.texto || '',
  };
  if (lineas) doc.lineas = lineas;
  return doc;
}

function firmaCompra(doc) {
  const lineas = (doc.lineas || []).map((linea) => [
    linea.id,
    linea.cantidad,
    linea.precio,
    linea.recibida,
    linea.facturada,
    linea.detalle,
  ].join(':')).join(';');
  const confirmacion = doc.confirmacion ? new Date(doc.confirmacion).getTime() : '';
  const llegada = doc.llegada ? new Date(doc.llegada).getTime() : '';
  return [
    doc.numero,
    doc.estado,
    doc.proveedor,
    doc.proveedorId,
    doc.titulo,
    doc.referencia,
    doc.compradorId,
    doc.total,
    doc.moneda,
    doc.facturas,
    doc.facturasCantidad,
    doc.destino,
    doc.of,
    doc.porc,
    doc.plazo,
    doc.esPedido ? 1 : 0,
    doc.tieneAvatar ? 1 : 0,
    doc.bloqueada ? 1 : 0,
    doc.sinPrecios ? 1 : 0,
    doc.links ? 1 : 0,
    doc.ingles ? 1 : 0,
    confirmacion,
    llegada,
    lineas,
  ].join('|');
}

async function leerLineas(uid, idsOrden) {
  const mapa = new Map(idsOrden.map((id) => [id, []]));
  const tam = 50;
  for (let i = 0; i < idsOrden.length; i += tam) {
    const grupo = idsOrden.slice(i, i + tam);
    let offset = 0;
    for (;;) {
      const lote = await ejecutar(uid, 'purchase.order.line', 'search_read', [[['order_id', 'in', grupo]]], {
        fields: CAMPOS_LINEA.concat(['order_id']),
        limit: 400,
        offset,
        order: 'sequence asc, id asc',
      });
      lote.forEach((linea) => {
        const ordenId = Array.isArray(linea.order_id) ? linea.order_id[0] : linea.order_id;
        if (!mapa.has(ordenId)) mapa.set(ordenId, []);
        mapa.get(ordenId).push(armarLinea(linea));
      });
      if (lote.length < 400) break;
      offset += lote.length;
    }
  }
  return mapa;
}

async function guardarLote(ops) {
  const tam = 400;
  for (let i = 0; i < ops.length; i += tam) {
    await OrdenCompra.bulkWrite(ops.slice(i, i + tam), { ordered: false });
  }
}

async function asegurarComprasAlDia() {
  const uid = await sesion();
  const ids = await ejecutar(uid, 'purchase.order', 'search', [[['state', '!=', 'cancel']]]);
  const locales = await OrdenCompra.distinct('odooId', { estado: { $ne: 'cancel' } });
  const tengo = new Set(locales);
  if ((ids || []).some((id) => !tengo.has(id))) await sincronizarCompras();
}

async function sincronizarCompras() {
  olvidarCompras();
  const uid = await sesion();
  let pedidos;
  try {
    pedidos = await leerTodo(uid);
  } catch (err) {
    if (err.status) throw err;
    throw fallo('No se pudieron leer las órdenes de compra de Odoo.', 502);
  }
  const compras = pedidos.map(armarCompra);
  await guardarAvatares(uid, compras.map((compra) => compra.compradorId), { forzar: true });
  const lineas = await leerLineas(uid, compras.map((compra) => compra.id));
  const actuales = await OrdenCompra.find({}).select('odooId numero estado proveedor proveedorId titulo referencia compradorId total moneda facturas destino of porc plazo esPedido tieneAvatar bloqueada sinPrecios links ingles confirmacion llegada lineas').lean();
  const porId = new Map(actuales.map((actual) => [actual.odooId, actual]));
  const ops = [];
  let nuevas = 0;
  let actualizadas = 0;
  const ids = [];
  for (const compra of compras) {
    ids.push(compra.id);
    compra.tieneAvatar = Boolean(compra.compradorId && avatares.get(compra.compradorId));
    const doc = documentoCompra(compra, lineas.get(compra.id) || []);
    const actual = porId.get(compra.id);
    if (!actual) {
      nuevas += 1;
      ops.push({ updateOne: { filter: { odooId: doc.odooId }, update: { $set: doc }, upsert: true } });
    } else if (firmaCompra(actual) !== firmaCompra(doc)) {
      actualizadas += 1;
      ops.push({ updateOne: { filter: { odooId: doc.odooId }, update: { $set: doc } } });
    }
  }
  await guardarLote(ops);
  const canceladas = await OrdenCompra.updateMany(
    { odooId: { $nin: ids }, estado: { $ne: 'cancel' } },
    { $set: { estado: 'cancel', esPedido: false, estadoEtiqueta: 'Cancelada' } }
  );
  const pasadas = canceladas.modifiedCount || 0;
  return {
    total: compras.length,
    nuevas,
    actualizadas,
    canceladas: pasadas,
    mensaje: `Compras sincronizadas: ${compras.length} en total, ${nuevas} nuevas, ${actualizadas} modificadas y ${pasadas} canceladas.`,
  };
}

async function guardarCopia(id) {
  try {
    await leerOrden(id);
  } catch (err) {
    console.error('No se pudo guardar la copia local de la compra.');
  }
}

async function reflejarCompra(orden, uid) {
  if (!orden || !orden.id) return;
  if (orden.compradorId) await guardarAvatares(uid, [orden.compradorId]);
  orden.tieneAvatar = Boolean(orden.compradorId && avatares.get(orden.compradorId));
  const doc = documentoCompra(orden, orden.lineas || []);
  await OrdenCompra.updateOne({ odooId: orden.id }, { $set: doc }, { upsert: true });
}

const CAMPOS_ORDEN = [
  'name',
  'state',
  'locked',
  'partner_id',
  'partner_ref',
  'user_id',
  'currency_id',
  'date_order',
  'date_approve',
  'date_planned',
  'amount_total',
  'is_shipped',
  'incoming_picking_count',
  'picking_ids',
  'invoice_status',
  'receipt_status',
  'invoice_ids',
  'x_studio_titulo',
  'x_studio_con_precios_1',
  'x_studio_links',
  'x_studio_ingles',
  'x_studio_facturas',
  'x_studio_related_field_1vd_1jl2l3r0g',
  'x_studio_destino_1',
  'x_studio_orden_fabricacin_1',
  'x_studio_porcentaje_dest_1',
  'x_studio_destino_2_1',
  'x_studio_orden_fabricacin_2',
  'x_studio_porcentaje_dest_2',
  'x_studio_destino_3_1',
  'x_studio_orden_fabricacin_3',
  'x_studio_porcentaje_dest_3',
  'x_studio_destino_4_1',
  'x_studio_orden_fabricacin_4',
  'x_studio_porcentaje_dest_4',
];

const CAMPOS_LINEA = [
  'sequence',
  'display_type',
  'product_id',
  'name',
  'product_qty',
  'qty_received',
  'qty_invoiced',
  'price_unit',
  'price_subtotal',
  'x_studio_notas',
  'x_studio_related_field_3c8_1jpai2sd9',
  'x_studio_related_field_81_1jp8j9iod',
];

const PASOS = [
  { id: 'draft', etiqueta: 'Solicitud de cotización' },
  { id: 'sent', etiqueta: 'Solicitud de cotización enviada' },
  { id: 'purchase', etiqueta: 'Orden de compra' },
];

function diaInput(fecha) {
  if (!fecha) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(fecha);
}

function textoNumero(valor) {
  const n = Number(valor);
  if (!Number.isFinite(n)) return '';
  return String(n).replace('.', ',');
}

function numero(valor) {
  if (valor == null) return null;
  const s = String(valor).trim();
  if (!s) return null;
  let limpio = s.replace(/\s/g, '');
  if (limpio.includes(',') && limpio.includes('.')) limpio = limpio.replace(/\./g, '').replace(',', '.');
  else if (limpio.includes(',')) limpio = limpio.replace(',', '.');
  const n = Number(limpio);
  return Number.isFinite(n) ? n : null;
}

function odooDia(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return false;
  return `${iso} 15:00:00`;
}

function lista(valor) {
  if (valor == null || valor === '') return [];
  return Array.isArray(valor) ? valor : [valor];
}

function idCreado(valor) {
  return Array.isArray(valor) ? Number(valor[0]) : Number(valor);
}

function armarLinea(linea) {
  const tipo = linea.display_type && linea.display_type !== false ? String(linea.display_type) : '';
  const facturada = Number(linea.qty_invoiced) || 0;
  return {
    id: linea.id,
    tipo,
    productoId: Array.isArray(linea.product_id) ? linea.product_id[0] : null,
    producto: texto(linea.product_id),
    detalle: texto(linea.name),
    notas: texto(linea.x_studio_notas),
    paraProveedor: texto(linea.x_studio_related_field_3c8_1jpai2sd9),
    link: texto(linea.x_studio_related_field_81_1jp8j9iod),
    cantidad: Number(linea.product_qty) || 0,
    cantidadTexto: textoNumero(linea.product_qty),
    recibida: Number(linea.qty_received) || 0,
    facturada,
    precio: Number(linea.price_unit) || 0,
    precioTexto: textoNumero(linea.price_unit),
    subtotal: Number(linea.price_subtotal) || 0,
    precioBloqueado: facturada > 0,
  };
}

function armarOrden(pedido, lineas, compradores) {
  const estado = pedido.state || '';
  const base = armarCompra(pedido);
  return {
    ...base,
    bloqueada: Boolean(pedido.locked),
    enviada: Boolean(pedido.is_shipped),
    editable: !pedido.locked && estado !== 'cancel',
    proveedorId: Array.isArray(pedido.partner_id) ? pedido.partner_id[0] : null,
    compradorId: Array.isArray(pedido.user_id) ? pedido.user_id[0] : null,
    plazo: diaInput(fechaOdoo(pedido.date_order)),
    confirmacionDia: diaInput(base.confirmacion),
    llegadaDia: diaInput(base.llegada),
    sinPrecios: Boolean(pedido.x_studio_con_precios_1),
    links: Boolean(pedido.x_studio_links),
    ingles: Boolean(pedido.x_studio_ingles),
    pasos: PASOS.map((paso) => ({ ...paso, actual: paso.id === estado })),
    lineas: lineas.map(armarLinea),
    compradores,
    pdf: urlReporteCompra(pedido.id, estado),
    puedeRecibir: estado === 'purchase' && !pedido.is_shipped && Number(pedido.incoming_picking_count) > 0,
    recibeMercaderia: Boolean(pedido.receipt_status) || Number(pedido.incoming_picking_count) > 0 || Boolean(pedido.is_shipped),
    puedeFactura: estado === 'purchase',
    puedeEnviar: estado === 'draft' || estado === 'sent' || estado === 'purchase',
    puedeConfirmar: estado === 'draft' || estado === 'sent',
    puedeAgregar: !pedido.locked && (estado === 'draft' || estado === 'sent'),
    puedeAprobar: estado === 'to approve',
    puedeCancelar: !pedido.locked && ['draft', 'sent', 'to approve', 'purchase'].includes(estado),
    puedeBorrador: estado === 'cancel',
  };
}

async function leerCompradores(uid, actualId) {
  try {
    const filas = await ejecutar(uid, 'res.users', 'search_read', [[['share', '=', false], ['active', '=', true]]], {
      fields: ['name'],
      limit: 200,
      order: 'name asc',
    });
    const listaUsuarios = filas.map((fila) => ({ id: fila.id, nombre: texto(fila.name) })).filter((fila) => fila.nombre);
    if (actualId && !listaUsuarios.some((fila) => fila.id === actualId)) {
      const actual = await ejecutar(uid, 'res.users', 'read', [[actualId], ['name']]);
      if (actual[0]) listaUsuarios.unshift({ id: actual[0].id, nombre: texto(actual[0].name) });
    }
    return listaUsuarios;
  } catch (err) {
    return [];
  }
}

async function facturasDeOdoo(uid, pedido) {
  const ids = Array.isArray(pedido.invoice_ids) ? pedido.invoice_ids.map(Number).filter((n) => n > 0) : [];
  let moves = [];
  if (ids.length) {
    try {
      moves = await ejecutar(uid, 'account.move', 'read', [ids, ['name', 'ref', 'payment_reference', 'move_type', 'state']]);
    } catch (err) {
      moves = [];
    }
  }
  moves = (moves || []).filter((fila) => fila && fila.state !== 'cancel');
  const usadas = new Set();
  const tokens = String(texto(pedido.x_studio_facturas) || '').split(/[,;\n·]+/).map((n) => n.trim()).filter(Boolean);
  const coincide = (move, token) => {
    const buscado = fold(token);
    if (!buscado) return false;
    return [move.name, move.ref, move.payment_reference].some((valor) => fold(texto(valor)).includes(buscado));
  };
  const lista = [];
  tokens.forEach((token) => {
    const move = moves.find((fila) => !usadas.has(fila.id) && coincide(fila, token))
      || (moves.length === 1 && !usadas.has(moves[0].id) ? moves[0] : null);
    if (move) {
      usadas.add(move.id);
      lista.push({ numero: token, url: urlFactura(move.id, move.move_type) });
      return;
    }
    lista.push({ numero: token, url: urlCompra(pedido.id) });
  });
  moves.forEach((move) => {
    if (usadas.has(move.id)) return;
    lista.push({
      numero: texto(move.name) || texto(move.ref) || texto(move.payment_reference) || 'Factura',
      url: urlFactura(move.id, move.move_type),
    });
  });
  return lista.filter((fila) => fila.numero && fila.url);
}

async function leerOrden(id) {
  const uid = await sesion();
  const pedidos = await ejecutar(uid, 'purchase.order', 'search_read', [[['id', '=', id]]], {
    fields: CAMPOS_ORDEN,
    limit: 1,
  });
  if (!pedidos.length) return null;
  const pedido = pedidos[0];
  const lineas = await ejecutar(uid, 'purchase.order.line', 'search_read', [[['order_id', '=', id]]], {
    fields: CAMPOS_LINEA,
    order: 'sequence asc, id asc',
    limit: 200,
  });
  const usuarios = await leerCompradores(uid, Array.isArray(pedido.user_id) ? pedido.user_id[0] : null);
  const orden = armarOrden(pedido, lineas, usuarios);
  await reflejarCompra(orden, uid);
  orden.facturasEnlace = await facturasDeOdoo(uid, pedido);
  const local = await OrdenCompra.findOne({ odooId: id }).select('empresa planPagos via2 sinIva lineasUno').lean();
  orden.empresa = local && local.empresa === 'ec2' ? 'ec2' : 'ec';
  orden.planPagos = Array.isArray(local && local.planPagos) ? local.planPagos : [];
  orden.sinIva = Boolean(local && local.sinIva);
  const unos = new Map(((local && local.lineasUno) || []).map((fila) => [Number(fila.lineaId), fila]));
  orden.lineas.forEach((linea) => {
    if (!linea || linea.tipo) return;
    const guardado = unos.get(Number(linea.id));
    const uno = guardado && Number.isFinite(Number(guardado.unoPorc)) ? Number(guardado.unoPorc) : 100;
    linea.unoPorc = Math.round(Math.min(100, Math.max(0, uno)) * 100) / 100;
    linea.iva = ivaDe(guardado && guardado.iva != null ? guardado.iva : 21);
    const base = Math.round((Number(linea.cantidad) || 0) * (Number(linea.precio) || 0) * 100) / 100;
    linea.subtotal = base;
    linea.imp = orden.sinIva ? 0 : Math.round(base * linea.iva) / 100;
    linea.totalLinea = Math.round((base + linea.imp) * 100) / 100;
    linea.precio1 = Math.round(base * linea.unoPorc) / 100;
    linea.precio2 = Math.round(base * (100 - linea.unoPorc)) / 100;
  });
  const hayPrecio2 = orden.lineas.some((linea) => linea && !linea.tipo && Math.abs(Number(linea.precio2) || 0) > 0.0001);
  orden.via2 = Boolean(local && local.via2) || hayPrecio2;
  return orden;
}

function unoPorcDe(valor) {
  if (valor == null || String(valor).trim() === '') return 100;
  const n = numero(valor);
  if (n == null || n < 0 || n > 100) return null;
  return Math.round(n * 100) / 100;
}

async function idProveedor(uid, nombre, proveedorId) {
  const elegido = Number(proveedorId);
  if (Number.isInteger(elegido) && elegido > 0) {
    const marcado = await ejecutar(uid, 'res.partner', 'search_read', [[
      ['id', '=', elegido],
      ['supplier_rank', '>', 0],
    ]], { fields: ['id'], limit: 1 });
    if (marcado.length) return marcado[0].id;
  }
  const limpio = String(nombre || '').trim();
  if (!limpio) throw fallo('Completá el proveedor.', 400);
  const exactos = await ejecutar(uid, 'res.partner', 'search_read', [[['name', '=', limpio]]], {
    fields: ['id'],
    limit: 5,
  });
  if (exactos.length === 1) return exactos[0].id;
  if (exactos.length > 1) throw fallo('Hay más de un proveedor con ese nombre. Elegí uno de la lista.', 400);
  const parecidos = await ejecutar(uid, 'res.partner', 'search_read', [[
    ['supplier_rank', '>', 0],
    ['name', 'ilike', limpio],
  ]], { fields: ['name'], limit: 8 });
  if (parecidos.length === 1) return parecidos[0].id;
  const mismos = parecidos.filter((fila) => fold(texto(fila.name)) === fold(limpio));
  if (mismos.length === 1) return mismos[0].id;
  if (parecidos.length > 1) throw fallo('Hay varios proveedores. Elegí uno de la lista.', 400);
  throw fallo('No encontré ese proveedor.', 400);
}

async function buscarProveedores(consulta) {
  const terminos = terminosSugerencia(consulta);
  if (terminos) return buscarProveedoresPorTerminos(terminos);
  const q = String(consulta || '').trim().replace(/[%_\\]/g, '');
  if (!q) return [];
  const uid = await sesion();
  const campos = ['name', 'city'];
  const prefijo = await ejecutar(uid, 'res.partner', 'search_read', [[
    ['supplier_rank', '>', 0],
    ['name', '=ilike', `${q}%`],
  ]], { fields: campos, limit: 8, order: 'name asc' });
  let resto = [];
  if (prefijo.length < 8) {
    const contiene = await ejecutar(uid, 'res.partner', 'search_read', [[
      ['supplier_rank', '>', 0],
      ['name', 'ilike', q],
    ]], { fields: campos, limit: 24, order: 'name asc' });
    const ids = new Set(prefijo.map((fila) => fila.id));
    const clave = fold(q);
    resto = contiene.filter((fila) => !ids.has(fila.id) && !fold(texto(fila.name)).startsWith(clave));
  }
  return [...prefijo, ...resto].slice(0, 8).map((fila) => ({
    id: fila.id,
    nombre: texto(fila.name),
    ciudad: texto(fila.city),
  })).filter((fila) => fila.nombre);
}

async function guardarOrden(id, body) {
  const uid = await sesion();
  const orden = await leerOrden(id);
  if (!orden) throw fallo('No encontré la orden de compra.', 404);
  if (!orden.editable) throw fallo('Esta orden no se puede editar.', 400);
  if (body.via2 != null) {
    const unosPrevios = lista(body.unoPorc);
    for (let i = 0; i < unosPrevios.length; i += 1) {
      if (unoPorcDe(unosPrevios[i]) == null) throw fallo('UNO % tiene que ser un porcentaje entre 0 y 100.', 400);
    }
    if (body.nuevoUnoPorc != null && unoPorcDe(body.nuevoUnoPorc) == null) {
      throw fallo('UNO % tiene que ser un porcentaje entre 0 y 100.', 400);
    }
  }
  const valores = {
    x_studio_titulo: String(body.titulo || '').trim(),
    partner_ref: String(body.referencia || '').trim(),
    x_studio_con_precios_1: body.sinPrecios === '1',
    x_studio_links: body.links === '1',
    x_studio_ingles: body.ingles === '1',
  };
  const llegada = odooDia(body.llegada);
  if (llegada) valores.date_planned = llegada;
  const comprador = Number(body.comprador);
  if (Number.isInteger(comprador) && comprador > 0) valores.user_id = comprador;
  if (orden.estado !== 'purchase') {
    const plazo = odooDia(body.plazo);
    if (plazo) valores.date_order = plazo;
    const nombre = String(body.proveedor || '').trim();
    const elegido = Number(body.proveedorId);
    const cambioId = Number.isInteger(elegido) && elegido > 0 && elegido !== orden.proveedorId;
    if (cambioId || (nombre && nombre !== orden.proveedor)) valores.partner_id = await idProveedor(uid, nombre, body.proveedorId);
  }
  await ejecutar(uid, 'purchase.order', 'write', [[id], valores]);

  const propias = new Map(orden.lineas.map((linea) => [linea.id, linea]));
  const ids = lista(body.lineaId);
  const cantidades = lista(body.cantidad);
  const precios = lista(body.precio);
  const detalles = lista(body.detalle);
  const notas = lista(body.notas);
  for (let i = 0; i < ids.length; i += 1) {
    const lineaId = Number(ids[i]);
    const actual = propias.get(lineaId);
    if (!actual) continue;
    const cambios = {};
    const detalle = String(detalles[i] || '').trim();
    const nota = String(notas[i] || '').trim();
    if (detalle !== actual.detalle) cambios.name = detalle;
    if (nota !== actual.notas) cambios.x_studio_notas = nota;
    if (!actual.tipo) {
      const cantidad = numero(cantidades[i]);
      if (cantidad != null && Math.abs(cantidad - actual.cantidad) > 0.0001) cambios.product_qty = cantidad;
      if (!actual.precioBloqueado) {
        const precio = parsePrecio(precios[i]);
        if (precio != null && Math.abs(precio - actual.precio) > 0.009) cambios.price_unit = precio;
      }
    }
    if (Object.keys(cambios).length) {
      await ejecutar(uid, 'purchase.order.line', 'write', [[lineaId], cambios]);
    }
  }
  let nuevaLineaId = null;
  if (orden.puedeAgregar && String(body.nuevoProducto || '').trim()) {
    const llegada = odooDia(body.llegada) || (orden.llegadaDia ? odooDia(orden.llegadaDia) : false);
    nuevaLineaId = await agregarProducto(uid, id, valores.partner_id || orden.proveedorId, body.nuevoProducto, body.nuevaCantidad, body.nuevoPrecio, llegada, body.nuevoProductoId);
  }
  await guardarCopia(id);
  const local = { empresa: String(body.empresa || '').toLowerCase() === 'ec2' ? 'ec2' : 'ec' };
  if (body.planPagosPresente === '1') local.planPagos = planPagosDe(body);
  if (body.sinIvaPresente === '1') local.sinIva = body.sinIva === '1';
  const idsLinea = lista(body.lineaId);
  const unos = lista(body.unoPorc);
  const lineasUno = [];
  for (let i = 0; i < idsLinea.length; i += 1) {
    const lineaId = Number(idsLinea[i]);
    if (!Number.isInteger(lineaId) || lineaId <= 0) continue;
    const uno = unoPorcDe(unos[i]);
    if (body.via2 != null && uno == null) throw fallo('UNO % tiene que ser un porcentaje entre 0 y 100.', 400);
    const actual = propias.get(lineaId);
    lineasUno.push({
      lineaId,
      unoPorc: uno == null ? 100 : uno,
      iva: actual && !actual.tipo ? ivaDe(body[`iva-${lineaId}`]) : 21,
    });
  }
  if (nuevaLineaId) {
    const unoNuevo = unoPorcDe(body.nuevoUnoPorc);
    if (body.via2 != null && unoNuevo == null) throw fallo('UNO % tiene que ser un porcentaje entre 0 y 100.', 400);
    lineasUno.push({
      lineaId: Number(nuevaLineaId),
      unoPorc: unoNuevo == null ? 100 : unoNuevo,
      iva: ivaDe(body.nuevoIva),
    });
  }
  local.lineasUno = lineasUno;
  if (body.via2 != null) {
    local.via2 = body.via2 === '1' || body.via2 === 'on' || lineasUno.some((fila) => fila.unoPorc < 99.999);
  }
  await OrdenCompra.updateOne(
    { odooId: id },
    { $set: local }
  );
  if (body.epc != null) {
    const { guardarEpcOrden } = require('./epc');
    await guardarEpcOrden(id, body);
  }
}

async function buscarProveedoresPorTerminos(terminos) {
  if (!terminos.length) return [];
  const principal = terminos.find((termino) => termino.prefijo) || terminos[0];
  const uid = await sesion();
  const operador = principal.prefijo ? '=ilike' : 'ilike';
  const valor = principal.prefijo ? `${principal.texto}%` : principal.texto;
  const filas = await ejecutar(uid, 'res.partner', 'search_read', [[
    ['supplier_rank', '>', 0],
    ['name', operador, valor],
  ]], { fields: ['name', 'city'], limit: 40, order: 'name asc' });
  return filas
    .filter((fila) => coincideBusqueda(texto(fila.name), terminos))
    .slice(0, 8)
    .map((fila) => ({
      id: fila.id,
      nombre: texto(fila.name),
      ciudad: texto(fila.city),
    }))
    .filter((fila) => fila.nombre);
}

const CAMPOS_PRODUCTO = ['name', 'uom_id', 'product_tmpl_id', 'default_code'];

async function buscarProducto(uid, consulta, productoId) {
  const elegido = Number(productoId);
  if (Number.isInteger(elegido) && elegido > 0) {
    const marcado = await ejecutar(uid, 'product.product', 'search_read', [[
      ['id', '=', elegido],
      ['purchase_ok', '=', true],
    ]], { fields: CAMPOS_PRODUCTO, limit: 1 });
    if (marcado.length) return marcado[0];
  }
  const q = String(consulta || '').trim();
  if (!q) return null;
  const filas = await ejecutar(uid, 'product.product', 'search_read', [[
    ['purchase_ok', '=', true],
    '|', '|',
    ['default_code', '=ilike', q],
    ['name', '=ilike', q],
    ['name', 'ilike', q],
  ]], { fields: CAMPOS_PRODUCTO, limit: 8 });
  const exacto = filas.find((producto) => fold(texto(producto.default_code)) === fold(q) || fold(texto(producto.name)) === fold(q));
  if (exacto) return exacto;
  if (filas.length === 1) return filas[0];
  if (!filas.length) throw fallo('No encontré ese producto.', 400);
  throw fallo('Hay varios productos. Elegí uno de la lista.', 400);
}

async function buscarProductos(consulta) {
  const terminos = terminosSugerencia(consulta);
  if (terminos) return buscarProductosCompraPorTerminos(terminos);
  const q = String(consulta || '').trim().replace(/[%\\]/g, '');
  if (!q) return [];
  const uid = await sesion();
  const campos = ['name', 'default_code'];
  const prefijo = await ejecutar(uid, 'product.product', 'search_read', [[
    ['purchase_ok', '=', true],
    '|',
    ['default_code', '=ilike', `${q}%`],
    ['name', '=ilike', `${q}%`],
  ]], { fields: campos, limit: 8, order: 'name asc' });
  let resto = [];
  if (prefijo.length < 8) {
    const contiene = await ejecutar(uid, 'product.product', 'search_read', [[
      ['purchase_ok', '=', true],
      '|',
      ['default_code', 'ilike', q],
      ['name', 'ilike', q],
    ]], { fields: campos, limit: 24, order: 'name asc' });
    const ids = new Set(prefijo.map((fila) => fila.id));
    const clave = fold(q);
    resto = contiene.filter((fila) => {
      if (ids.has(fila.id)) return false;
      return !fold(texto(fila.default_code)).startsWith(clave) && !fold(texto(fila.name)).startsWith(clave);
    });
  }
  const clave = fold(q);
  return [...prefijo, ...resto].sort((a, b) => {
    const pa = fold(texto(a.default_code)).startsWith(clave) ? 0 : 1;
    const pb = fold(texto(b.default_code)).startsWith(clave) ? 0 : 1;
    if (pa !== pb) return pa - pb;
    return texto(a.name).localeCompare(texto(b.name), 'es', { sensitivity: 'base' });
  }).slice(0, 8).map((fila) => ({
    id: fila.id,
    nombre: texto(fila.name),
    codigo: texto(fila.default_code),
  })).filter((fila) => fila.nombre);
}

async function buscarProductosCompraPorTerminos(terminos) {
  if (!terminos.length) return [];
  const principal = terminos.find((termino) => termino.prefijo) || terminos[0];
  const uid = await sesion();
  const operador = principal.prefijo ? '=ilike' : 'ilike';
  const valor = principal.prefijo ? `${principal.texto}%` : principal.texto;
  const filas = await ejecutar(uid, 'product.product', 'search_read', [[
    ['purchase_ok', '=', true],
    '|',
    ['default_code', operador, valor],
    ['name', operador, valor],
  ]], { fields: ['name', 'default_code'], limit: 40, order: 'name asc' });
  return filas
    .filter((fila) => coincideProducto(texto(fila.default_code), texto(fila.name), terminos))
    .slice(0, 8)
    .map((fila) => ({
      id: fila.id,
      nombre: texto(fila.name),
      codigo: texto(fila.default_code),
    }))
    .filter((fila) => fila.nombre);
}

async function precioProveedor(uid, producto, partnerId) {
  const plantilla = Array.isArray(producto.product_tmpl_id) ? producto.product_tmpl_id[0] : null;
  if (!plantilla || !partnerId) return null;
  try {
    const filas = await ejecutar(uid, 'product.supplierinfo', 'search_read', [[
      ['partner_id', '=', partnerId],
      '|',
      ['product_id', '=', producto.id],
      ['product_tmpl_id', '=', plantilla],
    ]], { fields: ['price'], limit: 1 });
    const precio = filas.length ? Number(filas[0].price) : null;
    return Number.isFinite(precio) ? precio : null;
  } catch (err) {
    return null;
  }
}

async function agregarProducto(uid, ordenId, partnerId, consulta, cantidadTexto, precioTexto, llegada, productoId, nota) {
  const producto = await buscarProducto(uid, consulta, productoId);
  if (!producto) throw fallo('No encontré ese producto.', 400);
  const cantidad = numero(cantidadTexto);
  const precioEscrito = parsePrecio(precioTexto);
  const precio = precioEscrito == null ? await precioProveedor(uid, producto, partnerId) : precioEscrito;
  const detalle = String(nota || '').trim();
  const valores = {
    order_id: ordenId,
    product_id: producto.id,
    name: detalle ? `${texto(producto.name)} (${detalle})` : texto(producto.name),
    product_qty: cantidad == null || cantidad <= 0 ? 1 : cantidad,
    price_unit: precio == null ? 0 : precio,
  };
  const unidad = Array.isArray(producto.uom_id) ? producto.uom_id[0] : null;
  if (unidad) valores.product_uom_id = unidad;
  if (llegada) valores.date_planned = llegada;
  const creado = await ejecutar(uid, 'purchase.order.line', 'create', [[valores]]);
  return idCreado(creado);
}

async function crearPedido(body) {
  const uid = await sesion();
  const partnerId = await idProveedor(uid, body.proveedor, body.proveedorId);
  const defecto = await ejecutar(uid, 'purchase.order', 'default_get', [[
    'picking_type_id', 'currency_id', 'company_id',
  ]]);
  const companyId = Array.isArray(defecto.company_id) ? defecto.company_id[0] : defecto.company_id;
  let currencyId = Array.isArray(defecto.currency_id) ? defecto.currency_id[0] : defecto.currency_id;
  if (!currencyId && companyId) {
    const empresas = await ejecutar(uid, 'res.company', 'read', [[companyId], ['currency_id']]);
    currencyId = empresas[0] && Array.isArray(empresas[0].currency_id) ? empresas[0].currency_id[0] : null;
  }
  const pickingId = Array.isArray(defecto.picking_type_id) ? defecto.picking_type_id[0] : defecto.picking_type_id;
  const valores = {
    partner_id: partnerId,
    company_id: companyId,
    picking_type_id: pickingId,
    currency_id: currencyId,
    x_studio_titulo: String(body.titulo || '').trim(),
  };
  const dia = odooDia(body.llegada);
  if (dia) {
    valores.date_order = dia;
    valores.date_planned = dia;
  }
  const creado = await ejecutar(uid, 'purchase.order', 'create', [[valores]]);
  const id = idCreado(creado);
  if (!id) throw fallo('No se pudo crear el pedido.', 502);
  if (String(body.producto || '').trim()) {
    try {
      await agregarProducto(uid, id, partnerId, body.producto, body.cantidad, body.precio, dia, body.productoId);
    } catch (err) {
      try {
        await ejecutar(uid, 'purchase.order', 'unlink', [[id]]);
      } catch (unlinkErr) {
        try { await ejecutar(uid, 'purchase.order', 'button_cancel', [[id]]); } catch (cancelErr) { /* el pedido queda en Odoo */ }
      }
      throw err;
    }
  }
  await guardarCopia(id);
  await OrdenCompra.updateOne(
    { odooId: id },
    { $set: { empresa: String(body.empresa || '').toLowerCase() === 'ec2' ? 'ec2' : 'ec' } }
  );
  return id;
}

async function cerrarRecepcion(uid, resultado) {
  if (!resultado || typeof resultado !== 'object' || !resultado.res_model) return;
  if (resultado.res_model === 'stock.backorder.confirmation' && resultado.res_id) {
    await ejecutar(uid, 'stock.backorder.confirmation', 'process', [[resultado.res_id]]);
  }
}

async function recibirOrden(id) {
  const uid = await sesion();
  const pedidos = await ejecutar(uid, 'purchase.order', 'search_read', [[['id', '=', id]]], {
    fields: ['state', 'is_shipped', 'incoming_picking_count', 'picking_ids'],
    limit: 1,
  });
  const pedido = pedidos[0];
  if (!pedido) throw fallo('No encontré la orden de compra.', 404);
  if (pedido.state !== 'purchase' || pedido.is_shipped || !Number(pedido.incoming_picking_count)) {
    throw fallo('Esta orden no tiene mercadería pendiente de recibir.', 400);
  }
  const recepciones = await ejecutar(uid, 'stock.picking', 'search_read', [[
    ['id', 'in', pedido.picking_ids || []],
    ['state', 'not in', ['done', 'cancel']],
  ]], { fields: ['id'], limit: 20 });
  if (!recepciones.length) throw fallo('No hay una recepción pendiente.', 400);
  for (const recepcion of recepciones) {
    const resultado = await ejecutar(uid, 'stock.picking', 'button_validate', [[recepcion.id]]);
    await cerrarRecepcion(uid, resultado);
  }
}

async function enviarOrden(id) {
  const uid = await sesion();
  const pedidos = await ejecutar(uid, 'purchase.order', 'search_read', [[['id', '=', id], ['state', 'in', ['draft', 'sent', 'purchase']]]], {
    fields: ['state'],
    limit: 1,
  });
  if (!pedidos.length) throw fallo('Esta orden no se puede enviar.', 400);
  const accion = await ejecutar(uid, 'purchase.order', 'action_rfq_send', [[id]], {
    context: { send_rfq: pedidos[0].state !== 'purchase' },
  });
  const ctx = (accion && accion.context) || {};
  const creado = await ejecutar(uid, 'mail.compose.message', 'create', [[{}]], { context: ctx });
  const composerId = idCreado(creado);
  if (!composerId) throw fallo('No se pudo preparar el envío.', 502);
  await ejecutar(uid, 'mail.compose.message', 'action_send_mail', [[composerId]], { context: ctx });
}

async function accionOrden(id, accion) {
  const uid = await sesion();
  if (accion === 'recibir') {
    await recibirOrden(id);
    await guardarCopia(id);
    return null;
  }
  if (accion === 'enviar') {
    await enviarOrden(id);
    await guardarCopia(id);
    return null;
  }
  const metodos = {
    confirmar: 'button_confirm',
    aprobar: 'button_approve',
    cancelar: 'button_cancel',
    borrador: 'button_draft',
  };
  const metodo = metodos[accion];
  if (!metodo) throw fallo('Esa acción no existe.', 400);
  await ejecutar(uid, 'purchase.order', metodo, [[id]]);
  await guardarCopia(id);
  return null;
}

async function subirFactura(id, archivo) {
  if (!archivo || !archivo.buffer || !archivo.buffer.length) throw fallo('Elegí el archivo de la factura.', 400);
  const uid = await sesion();
  const pedidos = await ejecutar(uid, 'purchase.order', 'search_read', [[['id', '=', id], ['state', '=', 'purchase']]], {
    fields: ['id'],
    limit: 1,
  });
  if (!pedidos.length) throw fallo('Solo se puede subir una factura a una orden de compra confirmada.', 400);
  const creado = await ejecutar(uid, 'ir.attachment', 'create', [[{
    name: String(archivo.originalname || 'factura').slice(0, 180),
    mimetype: archivo.mimetype || 'application/octet-stream',
    datas: archivo.buffer.toString('base64'),
  }]]);
  const adjuntoId = idCreado(creado);
  if (!adjuntoId) throw fallo('No se pudo guardar la factura.', 502);
  await ejecutar(uid, 'purchase.order', 'action_create_invoice', [[id], [adjuntoId]]);
  await guardarCopia(id);
}

async function asignarMaterialesAOrden(codigo, lineas) {
  const codigoLimpio = String(codigo || '').replace(/\s+/g, ' ').trim();
  if (!codigoLimpio) throw fallo('Escribí el código de la orden.', 400);
  const uid = await sesion();
  const pedidos = await ejecutar(uid, 'purchase.order', 'search_read', [[
    ['name', '=ilike', codigoLimpio],
    ['state', '!=', 'cancel'],
  ]], {
    fields: ['id', 'name', 'state', 'locked', 'partner_id', 'date_planned'],
    limit: 5,
  });
  const clave = fold(codigoLimpio);
  const exacto = pedidos.find((pedido) => fold(texto(pedido.name)) === clave) || null;
  if (!exacto) throw fallo('No encontré esa orden de compra.', 404);
  if (exacto.locked || !['draft', 'sent'].includes(exacto.state)) {
    throw fallo('Esa orden no admite materiales. Tiene que estar en solicitud.', 400);
  }
  const partnerId = Array.isArray(exacto.partner_id) ? exacto.partner_id[0] : null;
  const validas = (lineas || []).filter((linea) => Number(linea.productoId) && Number(linea.cantidad) > 0);
  if (!validas.length) throw fallo('Esas órdenes no tienen materiales para cargar.', 400);
  for (const linea of validas) {
    await agregarProducto(
      uid,
      exacto.id,
      partnerId,
      linea.nombre,
      String(linea.cantidad),
      '',
      exacto.date_planned || false,
      linea.productoId
    );
  }
  await guardarCopia(exacto.id);
  olvidarCompras();
  return { id: exacto.id, numero: texto(exacto.name), materiales: validas.length };
}

async function agregarProductosAPedido(ordenId, lineas) {
  const uid = await sesion();
  const pedidos = await ejecutar(uid, 'purchase.order', 'search_read', [[['id', '=', ordenId]]], {
    fields: ['id', 'name', 'state', 'locked', 'partner_id', 'date_planned'],
    limit: 1,
  });
  const pedido = pedidos[0];
  if (!pedido) throw fallo('No encontré la orden de compra.', 404);
  if (pedido.locked || !['draft', 'sent'].includes(pedido.state)) {
    throw fallo('La orden de Compras KM ya no admite ítems.', 400);
  }
  const partnerId = Array.isArray(pedido.partner_id) ? pedido.partner_id[0] : null;
  const validas = (lineas || []).filter((linea) => Number(linea.productoId) && Number(linea.cantidad) > 0);
  if (!validas.length) throw fallo('No hay ítems para cargar.', 400);
  const lineasId = [];
  for (const linea of validas) {
    const lineaId = await agregarProducto(
      uid,
      pedido.id,
      partnerId,
      linea.nombre,
      String(linea.cantidad),
      '',
      pedido.date_planned || false,
      linea.productoId,
      linea.nota
    );
    if (lineaId) lineasId.push(lineaId);
  }
  await guardarCopia(pedido.id);
  olvidarCompras();
  return { id: pedido.id, numero: texto(pedido.name), materiales: validas.length, lineas: lineasId };
}

async function quitarProductoDePedido(ordenId, lineaId, pista) {
  const uid = await sesion();
  const pedidos = await ejecutar(uid, 'purchase.order', 'search_read', [[['id', '=', ordenId]]], {
    fields: ['id', 'name', 'state', 'locked'],
    limit: 1,
  });
  const pedido = pedidos[0];
  if (!pedido || pedido.state === 'cancel') return { quitada: false };
  if (pedido.locked || !['draft', 'sent'].includes(pedido.state)) {
    throw fallo(`La orden ${texto(pedido.name)} ya se cerró y no se puede sacar el ítem.`, 400);
  }
  let idLinea = Number(lineaId) || null;
  if (idLinea) {
    const existe = await ejecutar(uid, 'purchase.order.line', 'search_read', [[
      ['id', '=', idLinea],
      ['order_id', '=', pedido.id],
    ]], { fields: ['id'], limit: 1 });
    if (!existe.length) idLinea = null;
  }
  if (!idLinea && pista && Number(pista.productoId)) {
    const lineas = await ejecutar(uid, 'purchase.order.line', 'search_read', [[
      ['order_id', '=', pedido.id],
      ['product_id', '=', Number(pista.productoId)],
    ]], { fields: ['id', 'name', 'product_qty'], limit: 40 });
    const nota = String(pista.nota || '').trim();
    const cantidad = Number(pista.cantidad);
    const conNota = nota ? lineas.filter((linea) => String(linea.name || '').includes(nota)) : lineas;
    const conCantidad = conNota.filter((linea) => Math.abs(Number(linea.product_qty) - cantidad) < 0.0001);
    const elegida = conCantidad[0] || conNota[0] || null;
    idLinea = elegida ? elegida.id : null;
  }
  if (!idLinea) return { quitada: false };
  await ejecutar(uid, 'purchase.order.line', 'unlink', [[idLinea]]);
  await guardarCopia(pedido.id);
  olvidarCompras();
  return { quitada: true, numero: texto(pedido.name) };
}

const PRODUCTO_TERCERIZACION = 'Tercerizacion';

async function asegurarProductoTercerizacion(uid) {
  const filas = await ejecutar(uid, 'product.product', 'search_read', [[
    ['name', '=', PRODUCTO_TERCERIZACION],
  ]], { fields: ['id', 'name', 'uom_id', 'purchase_ok', 'product_tmpl_id'], limit: 1 });
  if (filas.length) {
    const producto = filas[0];
    if (producto.purchase_ok === false) {
      await ejecutar(uid, 'product.product', 'write', [[producto.id], { purchase_ok: true }]);
    }
    return producto;
  }
  const creado = await ejecutar(uid, 'product.template', 'create', [[{
    name: PRODUCTO_TERCERIZACION,
    type: 'service',
    purchase_ok: true,
    sale_ok: false,
    is_storable: false,
    purchase_method: 'purchase',
  }]]);
  const plantillaId = idCreado(creado);
  const variantes = await ejecutar(uid, 'product.product', 'search_read', [[['product_tmpl_id', '=', plantillaId]]], {
    fields: ['id', 'name', 'uom_id', 'purchase_ok', 'product_tmpl_id'],
    limit: 1,
  });
  if (!variantes[0]) throw fallo('No se pudo crear el producto Tercerizacion.', 502);
  return variantes[0];
}

async function proveedorTercero(uid, nombre) {
  const limpio = String(nombre || '').trim();
  if (!limpio) throw fallo('Falta el nombre del empleado tercero.', 400);
  const base = limpio.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  const candidatos = [...new Set([limpio, base].filter(Boolean))];
  for (const busqueda of candidatos) {
    const exactos = await ejecutar(uid, 'res.partner', 'search_read', [[['name', '=', busqueda]]], {
      fields: ['id', 'supplier_rank'],
      limit: 1,
    });
    if (!exactos[0]) continue;
    if (!(Number(exactos[0].supplier_rank) > 0)) {
      await ejecutar(uid, 'res.partner', 'write', [[exactos[0].id], { supplier_rank: 1 }]);
    }
    return exactos[0].id;
  }
  const creado = await ejecutar(uid, 'res.partner', 'create', [[{
    name: limpio,
    supplier_rank: 1,
    company_type: 'person',
  }]]);
  const id = idCreado(creado);
  if (!id) throw fallo('No se pudo crear el proveedor del tercero.', 502);
  return id;
}

async function crearOrdenTercerizacion({ proveedor, compradorId, nota, precio, llegada, titulo }) {
  const uid = await sesion();
  const producto = await asegurarProductoTercerizacion(uid);
  const partnerId = await proveedorTercero(uid, proveedor);
  const defecto = await ejecutar(uid, 'purchase.order', 'default_get', [[
    'picking_type_id', 'currency_id', 'company_id',
  ]]);
  const companyId = Array.isArray(defecto.company_id) ? defecto.company_id[0] : defecto.company_id;
  let currencyId = null;
  if (companyId) {
    const empresas = await ejecutar(uid, 'res.company', 'read', [[companyId], ['currency_id']]);
    currencyId = empresas[0] && Array.isArray(empresas[0].currency_id) ? empresas[0].currency_id[0] : null;
  }
  if (!currencyId) currencyId = Array.isArray(defecto.currency_id) ? defecto.currency_id[0] : defecto.currency_id;
  const pickingId = Array.isArray(defecto.picking_type_id) ? defecto.picking_type_id[0] : defecto.picking_type_id;
  const dia = odooDia(llegada);
  const valores = {
    partner_id: partnerId,
    company_id: companyId,
    picking_type_id: pickingId,
    currency_id: currencyId,
    user_id: compradorId,
    x_studio_titulo: String(titulo || '').trim(),
  };
  if (dia) valores.date_planned = dia;
  const creado = await ejecutar(uid, 'purchase.order', 'create', [[valores]]);
  const id = idCreado(creado);
  if (!id) throw fallo('No se pudo crear la orden de compra.', 502);
  try {
    const unidad = Array.isArray(producto.uom_id) ? producto.uom_id[0] : null;
    const linea = {
      order_id: id,
      product_id: producto.id,
      name: texto(producto.name) || PRODUCTO_TERCERIZACION,
      product_qty: 1,
      price_unit: Number(precio) || 0,
      x_studio_notas: String(nota || '').trim(),
    };
    if (unidad) linea.product_uom_id = unidad;
    if (dia) linea.date_planned = dia;
    await ejecutar(uid, 'purchase.order.line', 'create', [[linea]]);
    await ejecutar(uid, 'purchase.order', 'button_confirm', [[id]]);
    let pedidos = await ejecutar(uid, 'purchase.order', 'search_read', [[['id', '=', id]]], {
      fields: ['name', 'state'],
      limit: 1,
    });
    if (pedidos[0] && pedidos[0].state === 'to approve') {
      await ejecutar(uid, 'purchase.order', 'button_approve', [[id]]);
      pedidos = await ejecutar(uid, 'purchase.order', 'search_read', [[['id', '=', id]]], {
        fields: ['name', 'state'],
        limit: 1,
      });
    }
    await guardarCopia(id);
    olvidarCompras();
    return { id, numero: texto(pedidos[0] && pedidos[0].name) };
  } catch (err) {
    try {
      await ejecutar(uid, 'purchase.order', 'unlink', [[id]]);
    } catch (unlinkErr) {
      try { await ejecutar(uid, 'purchase.order', 'button_cancel', [[id]]); } catch (cancelErr) { /* el pedido queda en Odoo */ }
    }
    throw err;
  }
}

async function comprasVivas(ids) {
  const limpios = [...new Set((ids || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!limpios.length) return new Set();
  const uid = await sesion();
  const pedidos = await ejecutar(uid, 'purchase.order', 'search_read', [[
    ['id', 'in', limpios],
    ['state', '!=', 'cancel'],
  ]], { fields: ['id'], limit: limpios.length });
  return new Set(pedidos.map((pedido) => pedido.id));
}

async function anularOrdenTercerizacion(compraId) {
  const id = Number(compraId);
  if (!Number.isInteger(id) || id <= 0) return;
  const uid = await sesion();
  const pedidos = await ejecutar(uid, 'purchase.order', 'search_read', [[['id', '=', id]]], {
    fields: ['state'],
    limit: 1,
  });
  const estado = pedidos[0] && pedidos[0].state;
  if (pedidos[0] && estado !== 'cancel') {
    if (estado === 'draft' || estado === 'sent') {
      try {
        await ejecutar(uid, 'purchase.order', 'unlink', [[id]]);
      } catch (err) {
        await ejecutar(uid, 'purchase.order', 'button_cancel', [[id]]);
      }
    } else {
      await ejecutar(uid, 'purchase.order', 'button_cancel', [[id]]);
    }
  }
  await OrdenCompra.updateOne(
    { odooId: id },
    { $set: { estado: 'cancel', esPedido: false, estadoEtiqueta: 'Cancelada' } }
  );
  olvidarCompras();
}

module.exports = {
  leerCompras,
  sincronizarCompras,
  asegurarComprasAlDia,
  olvidarCompras,
  leerAvatar,
  asegurarAvatar,
  leerOrden,
  guardarOrden,
  accionOrden,
  subirFactura,
  crearPedido,
  buscarProveedores,
  buscarProductos,
  asignarMaterialesAOrden,
  agregarProductosAPedido,
  quitarProductoDePedido,
  asegurarProductoTercerizacion,
  crearOrdenTercerizacion,
  anularOrdenTercerizacion,
  comprasVivas,
};
