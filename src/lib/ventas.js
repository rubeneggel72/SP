const { sesion, ejecutar, texto, fallo, urlVenta } = require('./odoo');
const { fold, terminosSugerencia, coincideBusqueda, coincideProducto } = require('./texto');
const { formatDia, parsePrecio, codigoMoneda, ivaDe } = require('./format');
const { fotoVenta, registrarDiferenciasVenta } = require('./actividadCotizacion');
const { crearOrdenFabricacion } = require('./manufactura');
const OrdenManufactura = require('../models/OrdenManufactura');
const OrdenVenta = require('../models/OrdenVenta');
const DespieceGenerico = require('../models/DespieceGenerico');
const OrdenEntrega = require('../models/OrdenEntrega');
const CompraForzada = require('../models/CompraForzada');
const ActividadCotizacion = require('../models/ActividadCotizacion');
const ChatterOdoo = require('../models/ChatterOdoo');
const ProductoGenerico = require('../models/ProductoGenerico');
const { volcarPendientes, retirarCanceladas } = require('./comprasKm');
const { registrarExpedicion } = require('./expedicion');
const { notificarRequiereIngenieria } = require('./notificar');
const { planPagosDe } = require('./planPagos');
const Comprador = require('../models/Comprador');

const avatares = new Map();

const CONDICIONES_VENTA = '- Los valores cotizados no incluyen: Flete, I.V.A., instalación o puesta en marcha, servicios de grúa (para descarga y armado de equipos) ni aquellos elementos y/o servicios no descriptos en la presente.';

function escaparHtml(valor) {
  return String(valor || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function notaPlana(html) {
  if (html == null || html === false) return '';
  return String(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function notaHtml(valor) {
  const plano = String(valor || '').replace(/\r/g, '').trim();
  if (!plano) return false;
  return plano.split('\n').map((linea) => {
    const limpia = linea.trim();
    if (!limpia) return '<p><br></p>';
    if (/^condiciones de venta$/i.test(limpia)) {
      return `<p><strong><u>${escaparHtml(limpia)}</u></strong></p>`;
    }
    return `<p>${escaparHtml(linea)}</p>`;
  }).join('');
}

function condicionesPedidas(body) {
  if (!(body && (body.condiciones === '1' || body.condiciones === 'on'))) return '';
  return String(body.condicionesTexto || '').replace(/\r/g, '').trim();
}

const CAMPOS = [
  'name',
  'partner_id',
  'user_id',
  'client_order_ref',
  'date_order',
  'create_date',
  'commitment_date',
  'amount_untaxed',
  'amount_total',
  'currency_id',
  'pricelist_id',
  'state',
  'delivery_status',
  'x_studio_ttulo',
  'x_studio_ttulo_1',
  'x_studio_ttulo_2',
  'x_studio_fecha_entrega',
  'x_studio_fecha_entrega_1',
  'x_studio_fe',
];

const CAMPOS_LINEA = [
  'sequence',
  'display_type',
  'product_id',
  'name',
  'product_uom_qty',
  'qty_delivered',
  'qty_to_deliver',
  'qty_invoiced',
  'price_unit',
  'discount',
  'price_subtotal',
];

const ESTADOS = {
  draft: 'Cotización',
  sent: 'Cotización enviada',
  sale: 'Orden de venta',
  cancel: 'Cancelada',
};

const ENTREGAS = {
  pending: { etiqueta: 'Sin entregar', clase: 'sin-comenzar' },
  started: { etiqueta: 'Iniciada', clase: 'comenzado' },
  partial: { etiqueta: 'Parcial', clase: 'pausado' },
  full: { etiqueta: 'Entregada', clase: 'completado' },
};

const PASOS = [
  { id: 'draft', etiqueta: 'Cotización' },
  { id: 'sent', etiqueta: 'Cotización enviada' },
  { id: 'sale', etiqueta: 'Orden de venta' },
];

function fechaOdoo(valor) {
  if (!valor || valor === false) return null;
  const s = String(valor).trim();
  const dia = s.match(/^(\d{4}-\d{2}-\d{2})$/);
  const fecha = dia ? new Date(`${dia[1]}T12:00:00Z`) : new Date(`${s.replace(' ', 'T')}Z`);
  return Number.isNaN(fecha.getTime()) ? null : fecha;
}

function diaInput(fecha) {
  if (!fecha) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(fecha);
}

function odooDia(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return false;
  return `${iso} 15:00:00`;
}

function tituloDe(pedido) {
  return texto(pedido.x_studio_ttulo) || texto(pedido.x_studio_ttulo_1) || texto(pedido.x_studio_ttulo_2);
}

function entregaDe(pedido) {
  return fechaOdoo(pedido.x_studio_fecha_entrega)
    || fechaOdoo(pedido.x_studio_fecha_entrega_1)
    || fechaOdoo(pedido.x_studio_fe)
    || fechaOdoo(pedido.commitment_date);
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

function lista(valor) {
  if (valor == null || valor === '') return [];
  return Array.isArray(valor) ? valor : [valor];
}

function idCreado(valor) {
  return Array.isArray(valor) ? Number(valor[0]) : Number(valor);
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

function armarVenta(pedido) {
  const entregaInfo = ENTREGAS[pedido.delivery_status] || { etiqueta: '', clase: '' };
  const fecha = fechaOdoo(pedido.date_order);
  const entrega = entregaDe(pedido);
  const total = Number(pedido.amount_total);
  const neto = Number(pedido.amount_untaxed);
  const estado = pedido.state || '';
  const venta = {
    id: pedido.id,
    numero: texto(pedido.name),
    url: urlVenta(pedido.id),
    cliente: texto(pedido.partner_id),
    clienteId: Array.isArray(pedido.partner_id) ? pedido.partner_id[0] : null,
    titulo: tituloDe(pedido),
    referencia: texto(pedido.client_order_ref),
    vendedor: texto(pedido.user_id),
    vendedorId: Array.isArray(pedido.user_id) ? pedido.user_id[0] : null,
    esCotizacion: estado !== 'sale',
    fecha,
    fechaMs: fecha ? fecha.getTime() : null,
    entrega,
    entregaMs: entrega ? entrega.getTime() : null,
    plazo: diaInput(fecha),
    fechaCreacion: fechaOdoo(pedido.create_date) || fecha,
    fechaCreacionDia: diaInput(fechaOdoo(pedido.create_date) || fecha),
    fechaVenta: estado === 'sale' ? fecha : null,
    fechaVentaDia: estado === 'sale' ? diaInput(fecha) : '',
    entregaDia: diaInput(entrega),
    total: Number.isFinite(total) ? total : null,
    neto: Number.isFinite(neto) ? neto : null,
    moneda: codigoMoneda(texto(pedido.currency_id)),
    estado,
    estadoEtiqueta: ESTADOS[estado] || texto(estado),
    entregaEtiqueta: entregaInfo.etiqueta,
    entregaClase: entregaInfo.clase,
  };
  venta.texto = fold([
    venta.numero,
    venta.cliente,
    venta.titulo,
    venta.referencia,
    venta.vendedor,
    formatDia(venta.fecha),
    formatDia(venta.entrega),
    venta.moneda,
    venta.estadoEtiqueta,
    venta.entregaEtiqueta,
  ].filter((parte) => parte).join(' '));
  return venta;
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
    cantidad: Number(linea.product_uom_qty) || 0,
    cantidadTexto: textoNumero(linea.product_uom_qty),
    entregada: Number(linea.qty_delivered) || 0,
    porEntregar: linea.qty_to_deliver == null || linea.qty_to_deliver === false
      ? Math.max(0, Math.round(((Number(linea.product_uom_qty) || 0) - (Number(linea.qty_delivered) || 0)) * 1000) / 1000)
      : Number(linea.qty_to_deliver) || 0,
    facturada,
    precio: Number(linea.price_unit) || 0,
    precioTexto: textoNumero(linea.price_unit),
    descuento: Number(linea.discount) || 0,
    descuentoTexto: Number(linea.discount) ? textoNumero(linea.discount) : '',
    subtotal: Number(linea.price_subtotal) || 0,
    precioBloqueado: facturada > 0,
  };
}

async function leerTodo(uid) {
  const filas = [];
  const limite = 80;
  let offset = 0;
  for (;;) {
    const lote = await ejecutar(uid, 'sale.order', 'search_read', [[['state', '!=', 'cancel']]], {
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

function compraLocalEsVenta(doc) {
  const fecha = doc.fecha || null;
  const entrega = doc.entrega || null;
  return {
    id: doc.odooId,
    numero: doc.numero || '',
    url: urlVenta(doc.odooId),
    cliente: doc.cliente || '',
    clienteId: doc.clienteId || null,
    titulo: doc.titulo || '',
    referencia: doc.referencia || '',
    vendedor: doc.vendedor || '',
    vendedorId: doc.vendedorId || null,
    tieneAvatar: Boolean(doc.tieneAvatar),
    esCotizacion: Boolean(doc.esCotizacion),
    fecha,
    fechaMs: fecha ? new Date(fecha).getTime() : null,
    entrega,
    entregaMs: entrega ? new Date(entrega).getTime() : null,
    plazo: doc.plazo || '',
    entregaDia: doc.entregaDia || '',
    total: doc.requiereIva === false && doc.neto != null ? Number(doc.neto) : (doc.total == null ? null : Number(doc.total)),
    neto: doc.neto == null ? null : Number(doc.neto),
    requiereIva: doc.requiereIva !== false,
    moneda: codigoMoneda(doc.moneda),
    estado: doc.estado || '',
    estadoEtiqueta: doc.estadoEtiqueta || '',
    entregaEtiqueta: doc.entregaEtiqueta || '',
    entregaClase: doc.entregaClase || '',
    texto: doc.texto || '',
    empresa: doc.empresa === 'ec2' ? 'ec2' : 'ec',
    equipo: Boolean(doc.equipo),
    estadoDespacho: doc.estadoDespacho || 'por-completar',
  };
}

async function leerVentasLocal() {
  const filas = await OrdenVenta.find({ estado: { $ne: 'cancel' } }).select('-lineas').lean();
  return filas.map(compraLocalEsVenta);
}

function documentoVenta(venta, lineas) {
  const doc = {
    odooId: venta.id,
    numero: venta.numero || '',
    cliente: venta.cliente || '',
    clienteId: venta.clienteId || null,
    titulo: venta.titulo || '',
    referencia: venta.referencia || '',
    vendedor: venta.vendedor || '',
    vendedorId: venta.vendedorId || null,
    tieneAvatar: Boolean(venta.vendedorId && avatares.get(venta.vendedorId)),
    esCotizacion: Boolean(venta.esCotizacion),
    fecha: venta.fecha || null,
    entrega: venta.entrega || null,
    plazo: venta.plazo || '',
    entregaDia: venta.entregaDia || '',
    total: venta.total == null ? null : venta.total,
    neto: venta.neto == null ? null : venta.neto,
    moneda: venta.moneda || '',
    estado: venta.estado || '',
    estadoEtiqueta: venta.estadoEtiqueta || '',
    entregaEtiqueta: venta.entregaEtiqueta || '',
    entregaClase: venta.entregaClase || '',
    texto: venta.texto || '',
  };
  if (lineas) doc.lineas = lineas;
  return doc;
}

function firmaVenta(doc) {
  const lineas = (doc.lineas || []).map((linea) => [
    linea.id, linea.producto, linea.cantidad, linea.precio, linea.detalle, linea.entregada, linea.porEntregar, linea.facturada,
  ].join(':')).join(';');
  return [
    doc.numero, doc.estado, doc.cliente, doc.clienteId, doc.titulo, doc.referencia,
    doc.vendedorId, doc.total, doc.moneda, doc.esCotizacion ? 1 : 0, doc.tieneAvatar ? 1 : 0,
    doc.fecha ? new Date(doc.fecha).getTime() : '',
    doc.entrega ? new Date(doc.entrega).getTime() : '',
    lineas,
  ].join('|');
}

async function idsOrdenesVenta() {
  const uid = await sesion();
  const ids = await ejecutar(uid, 'sale.order', 'search', [[['state', '=', 'sale']]]);
  return (ids || []).map(Number).filter(Boolean);
}

async function leerVentasPorIds(ids) {
  const uid = await sesion();
  const lista = [...new Set((ids || []).map(Number).filter(Boolean))];
  const pedidos = [];
  for (let i = 0; i < lista.length; i += 80) {
    const lote = await ejecutar(uid, 'sale.order', 'search_read', [[['id', 'in', lista.slice(i, i + 80)]]], {
      fields: CAMPOS,
      limit: 80,
    });
    pedidos.push(...lote);
  }
  return pedidos.map(armarVenta);
}

async function leerLineasDeVentas(ids) {
  const uid = await sesion();
  return leerLineas(uid, ids);
}

async function leerLineas(uid, idsOrden) {
  const mapa = new Map(idsOrden.map((id) => [id, []]));
  const tam = 50;
  for (let i = 0; i < idsOrden.length; i += tam) {
    const grupo = idsOrden.slice(i, i + tam);
    let offset = 0;
    for (;;) {
      const lote = await ejecutar(uid, 'sale.order.line', 'search_read', [[['order_id', 'in', grupo]]], {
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
    await OrdenVenta.bulkWrite(ops.slice(i, i + tam), { ordered: false });
  }
}

async function asegurarVentasAlDia() {
  const uid = await sesion();
  const ids = await ejecutar(uid, 'sale.order', 'search', [[['state', '!=', 'cancel']]]);
  const locales = await OrdenVenta.distinct('odooId', { estado: { $ne: 'cancel' } });
  const tengo = new Set(locales);
  if ((ids || []).some((id) => !tengo.has(id))) await sincronizarVentas();
}

async function sincronizarVentas() {
  avatares.clear();
  const uid = await sesion();
  let pedidos;
  try {
    pedidos = await leerTodo(uid);
  } catch (err) {
    if (err.status) throw err;
    throw fallo('No se pudieron leer las ventas de Odoo.', 502);
  }
  const ventas = pedidos.map(armarVenta);
  await guardarAvatares(uid, ventas.map((venta) => venta.vendedorId), { forzar: true });
  const lineas = await leerLineas(uid, ventas.map((venta) => venta.id));
  const actuales = await OrdenVenta.find({}).select('odooId numero estado cliente clienteId titulo referencia vendedorId total moneda esCotizacion tieneAvatar fecha entrega lineas').lean();
  const porId = new Map(actuales.map((actual) => [actual.odooId, actual]));
  const ops = [];
  let nuevas = 0;
  let actualizadas = 0;
  const ids = [];
  const recienAprobadas = [];
  for (const venta of ventas) {
    ids.push(venta.id);
    venta.tieneAvatar = Boolean(venta.vendedorId && avatares.get(venta.vendedorId));
    const doc = documentoVenta(venta, lineas.get(venta.id) || []);
    const actual = porId.get(venta.id);
    if (!actual) {
      nuevas += 1;
      ops.push({ updateOne: { filter: { odooId: doc.odooId }, update: { $set: doc }, upsert: true } });
      if (doc.estado === 'sale') recienAprobadas.push(doc.odooId);
    } else if (firmaVenta(actual) !== firmaVenta(doc)) {
      actualizadas += 1;
      ops.push({ updateOne: { filter: { odooId: doc.odooId }, update: { $set: doc } } });
      if (actual.estado !== 'sale' && doc.estado === 'sale') recienAprobadas.push(doc.odooId);
    }
  }
  await guardarLote(ops);
  for (const ventaId of recienAprobadas) {
    try {
      await registrarExpedicion(ventaId);
    } catch (error) {
      console.error('No se pudo guardar la expedición.');
    }
  }
  const canceladas = await OrdenVenta.updateMany(
    { odooId: { $nin: ids }, estado: { $ne: 'cancel' } },
    { $set: { estado: 'cancel', esCotizacion: false, estadoEtiqueta: 'Cancelada' } }
  );
  const pasadas = canceladas.modifiedCount || 0;
  try {
    await retirarCanceladas();
    await volcarPendientes();
  } catch (error) {
    console.error(`Compras KM: ${error.message}`);
  }
  return {
    total: ventas.length,
    nuevas,
    actualizadas,
    canceladas: pasadas,
    mensaje: `Ventas sincronizadas: ${ventas.length} en total, ${nuevas} nuevas, ${actualizadas} modificadas y ${pasadas} canceladas.`,
  };
}

async function reflejarVenta(orden, uid) {
  if (!orden || !orden.id) return;
  if (orden.vendedorId) await guardarAvatares(uid, [orden.vendedorId]);
  orden.tieneAvatar = Boolean(orden.vendedorId && avatares.get(orden.vendedorId));
  await OrdenVenta.updateOne({ odooId: orden.id }, { $set: documentoVenta(orden, orden.lineas || []) }, { upsert: true });
}

async function guardarCopia(id) {
  try {
    await leerOrden(id);
  } catch (err) {
    console.error('No se pudo guardar la copia local de la venta.');
  }
}

async function leerVendedores(uid, actualId) {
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

function armarOrden(pedido, lineas, vendedores) {
  const estado = pedido.state || '';
  const base = armarVenta(pedido);
  return {
    ...base,
    editable: estado !== 'cancel' && estado !== 'sale',
    pasos: PASOS.map((paso) => ({ ...paso, actual: paso.id === estado })),
    lineas: lineas.map(armarLinea),
    vendedores,
    pdf: '',
    puedeConfirmar: estado === 'draft' || estado === 'sent',
    puedeCancelar: estado === 'draft' || estado === 'sent' || estado === 'sale',
    puedeBorrador: estado === 'cancel',
    puedeEliminar: estado === 'cancel',
    puedeAgregar: estado === 'draft' || estado === 'sent',
  };
}

const REPORTE_RESPALDO = 'studio_customization.cotizacion_en_pdf_2a768261-3d1e-42f7-8912-d60d2101f3ca';
let reporteVenta = '';

async function xmlReporteVenta(uid) {
  if (reporteVenta) return reporteVenta;
  try {
    const acciones = await ejecutar(uid, 'ir.actions.report', 'search_read', [[
      ['model', '=', 'sale.order'],
      ['report_type', '=', 'qweb-pdf'],
      ['binding_model_id', '!=', false],
      ['report_name', '=', 'sale.report_saleorder_copy_3'],
    ]], { fields: ['id'], limit: 1, order: 'write_date desc' });
    const accionId = acciones[0] && acciones[0].id;
    if (accionId) {
      const datos = await ejecutar(uid, 'ir.model.data', 'search_read', [[
        ['model', '=', 'ir.actions.report'],
        ['res_id', '=', accionId],
      ]], { fields: ['module', 'name'], limit: 1 });
      if (datos[0] && datos[0].module && datos[0].name) {
        reporteVenta = `${datos[0].module}.${datos[0].name}`;
        return reporteVenta;
      }
    }
  } catch (err) {
    reporteVenta = REPORTE_RESPALDO;
    return reporteVenta;
  }
  reporteVenta = REPORTE_RESPALDO;
  return reporteVenta;
}

async function urlReporte(uid, id) {
  const base = String(process.env.ODOO_URL || '').trim().replace(/\/$/, '');
  const n = Number(id);
  if (!base || !n) return '';
  const nombre = await xmlReporteVenta(uid);
  return `${base}/report/pdf/${nombre}/${n}`;
}

async function leerOrden(id) {
  const uid = await sesion();
  const pedidos = await ejecutar(uid, 'sale.order', 'search_read', [[['id', '=', id]]], {
    fields: CAMPOS.concat(['note']),
    limit: 1,
  });
  if (!pedidos.length) return null;
  const lineas = await ejecutar(uid, 'sale.order.line', 'search_read', [[['order_id', '=', id]]], {
    fields: CAMPOS_LINEA,
    order: 'sequence asc, id asc',
    limit: 200,
  });
  const usuarios = await leerVendedores(uid, Array.isArray(pedidos[0].user_id) ? pedidos[0].user_id[0] : null);
  const orden = armarOrden(pedidos[0], lineas, usuarios);
  orden.pdf = await urlReporte(uid, orden.id);
  await reflejarVenta(orden, uid);
  const local = await OrdenVenta.findOne({ odooId: orden.id }).select('empresa uno cambio via2').lean();
  orden.empresa = local && local.empresa === 'ec2' ? 'ec2' : 'ec';
  orden.uno = local && local.uno != null && Number.isFinite(Number(local.uno)) ? Number(local.uno) : null;
  orden.cambio = local && local.cambio != null && Number.isFinite(Number(local.cambio)) ? Number(local.cambio) : null;
  orden.via2 = Boolean(local && local.via2);
  orden.pricelistId = Array.isArray(pedidos[0].pricelist_id) ? pedidos[0].pricelist_id[0] : null;
  orden.nota = notaPlana(pedidos[0].note);
  return orden;
}

function monedaPedida(valor) {
  const codigo = codigoMoneda(valor);
  return codigo === 'ARS' || codigo === 'USD' ? codigo : '';
}

function unoDe(valor) {
  if (valor == null) return null;
  const s = String(valor).trim();
  if (!s) return null;
  const n = numero(s);
  if (n == null || n < 0 || n > 1e9) return null;
  return Math.round(n * 100) / 100;
}

async function listaParaMoneda(uid, moneda, pricelistActual) {
  const listas = await ejecutar(uid, 'product.pricelist', 'search_read', [[]], {
    fields: ['name', 'currency_id', 'active'],
    context: { active_test: false },
    limit: 50,
  });
  const deMoneda = listas.filter((lista) => codigoMoneda(texto(lista.currency_id)) === moneda);
  if (pricelistActual && deMoneda.some((lista) => lista.id === pricelistActual)) return pricelistActual;
  const activa = deMoneda.find((lista) => lista.active !== false && moneda === 'USD' && /repuestos/i.test(lista.name))
    || deMoneda.find((lista) => lista.active !== false)
    || deMoneda[0];
  if (!activa) throw fallo(`No hay una lista de precios en ${moneda}.`, 400);
  return activa.id;
}

async function idCliente(uid, nombre, clienteId) {
  const elegido = Number(clienteId);
  if (Number.isInteger(elegido) && elegido > 0) {
    const marcado = await ejecutar(uid, 'res.partner', 'search_read', [[
      ['id', '=', elegido],
      ['customer_rank', '>', 0],
    ]], { fields: ['id'], limit: 1 });
    if (marcado.length) return marcado[0].id;
  }
  const limpio = String(nombre || '').trim();
  if (!limpio) throw fallo('Completá el cliente.', 400);
  const exactos = await ejecutar(uid, 'res.partner', 'search_read', [[['name', '=', limpio]]], {
    fields: ['id', 'customer_rank'],
    limit: 5,
  });
  if (exactos.length === 1) return exactos[0].id;
  if (exactos.length > 1) {
    const clientes = exactos.filter((fila) => Number(fila.customer_rank) > 0);
    if (clientes.length === 1) return clientes[0].id;
    throw fallo('Hay más de un cliente con ese nombre. Elegí uno de la lista.', 400);
  }
  const parecidos = await ejecutar(uid, 'res.partner', 'search_read', [[
    ['customer_rank', '>', 0],
    ['name', 'ilike', limpio],
  ]], { fields: ['name'], limit: 8 });
  if (parecidos.length === 1) return parecidos[0].id;
  const mismos = parecidos.filter((fila) => fold(texto(fila.name)) === fold(limpio));
  if (mismos.length === 1) return mismos[0].id;
  if (parecidos.length > 1) throw fallo('Hay varios clientes. Elegí uno de la lista.', 400);
  throw fallo('No encontré ese cliente.', 400);
}

async function buscarClientes(consulta) {
  const terminos = terminosSugerencia(consulta);
  if (terminos) return buscarClientesPorTerminos(terminos);
  const q = String(consulta || '').trim().replace(/[%\\]/g, '');
  if (!q) return [];
  const uid = await sesion();
  const prefijo = await ejecutar(uid, 'res.partner', 'search_read', [[
    ['customer_rank', '>', 0],
    ['name', '=ilike', `${q}%`],
  ]], { fields: ['name', 'city'], limit: 8, order: 'name asc' });
  let resto = [];
  if (prefijo.length < 8) {
    const contiene = await ejecutar(uid, 'res.partner', 'search_read', [[
      ['customer_rank', '>', 0],
      ['name', 'ilike', q],
    ]], { fields: ['name', 'city'], limit: 24, order: 'name asc' });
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

async function buscarClientesPorTerminos(terminos) {
  if (!terminos.length) return [];
  const principal = terminos.find((termino) => termino.prefijo) || terminos[0];
  const uid = await sesion();
  const operador = principal.prefijo ? '=ilike' : 'ilike';
  const valor = principal.prefijo ? `${principal.texto}%` : principal.texto;
  const filas = await ejecutar(uid, 'res.partner', 'search_read', [[
    ['customer_rank', '>', 0],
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

async function buscarProducto(uid, consulta, productoId) {
  const elegido = Number(productoId);
  if (Number.isInteger(elegido) && elegido > 0) {
    const marcado = await ejecutar(uid, 'product.product', 'search_read', [[
      ['id', '=', elegido],
      ['sale_ok', '=', true],
    ]], { fields: ['name', 'uom_id'], limit: 1 });
    if (marcado.length) return marcado[0];
  }
  const q = String(consulta || '').trim();
  if (!q) return null;
  const filas = await ejecutar(uid, 'product.product', 'search_read', [[
    ['sale_ok', '=', true],
    '|', '|',
    ['default_code', '=ilike', q],
    ['name', '=ilike', q],
    ['name', 'ilike', q],
  ]], { fields: ['name', 'uom_id', 'default_code'], limit: 8 });
  const exacto = filas.find((producto) => fold(texto(producto.default_code)) === fold(q) || fold(texto(producto.name)) === fold(q));
  if (exacto) return exacto;
  if (filas.length === 1) return filas[0];
  if (!filas.length) throw fallo('No encontré ese producto.', 400);
  throw fallo('Hay varios productos. Elegí uno de la lista.', 400);
}

async function buscarProductos(consulta) {
  const terminos = terminosSugerencia(consulta);
  if (terminos) return buscarProductosPorTerminos(terminos, ['sale_ok', '=', true]);
  const q = String(consulta || '').trim().replace(/[%\\]/g, '');
  if (!q) return [];
  const uid = await sesion();
  const prefijo = await ejecutar(uid, 'product.product', 'search_read', [[
    ['sale_ok', '=', true],
    '|',
    ['default_code', '=ilike', `${q}%`],
    ['name', '=ilike', `${q}%`],
  ]], { fields: ['name', 'default_code'], limit: 8, order: 'name asc' });
  let resto = [];
  if (prefijo.length < 8) {
    const contiene = await ejecutar(uid, 'product.product', 'search_read', [[
      ['sale_ok', '=', true],
      '|',
      ['default_code', 'ilike', q],
      ['name', 'ilike', q],
    ]], { fields: ['name', 'default_code'], limit: 24, order: 'name asc' });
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

async function buscarProductosPorTerminos(terminos, condicion) {
  if (!terminos.length) return [];
  const principal = terminos.find((termino) => termino.prefijo) || terminos[0];
  const uid = await sesion();
  const operador = principal.prefijo ? '=ilike' : 'ilike';
  const valor = principal.prefijo ? `${principal.texto}%` : principal.texto;
  const filas = await ejecutar(uid, 'product.product', 'search_read', [[
    condicion,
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

function parseDescuento(valor) {
  const s = String(valor ?? '').trim();
  if (!s) return 0;
  const n = parsePrecio(s);
  if (n == null || n > 100) return false;
  return n;
}

async function productoEsGenerico(producto) {
  const id = Number(producto && producto.id);
  const nombre = fold(texto(producto && producto.name));
  const genericos = await ProductoGenerico.find({}).select('productoId nombre').lean();
  return genericos.some((item) => (id && Number(item.productoId) === id) || (nombre && fold(item.nombre) === nombre));
}

function textoNota(valor) {
  return String(valor || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
}

function nombreConNota(nombreProducto, descripcion, generico) {
  const nombre = String(nombreProducto || '').trim();
  const nota = textoNota(descripcion);
  if (!nota || nota === nombre) return nombre;
  if (generico) return nota;
  if (nota.startsWith(nombre) || nota.includes('\n')) return nota;
  return nombre ? `${nombre}\n${nota}` : nota;
}

async function agregarProducto(uid, ordenId, consulta, cantidadTexto, precioTexto, productoId, descuentoTexto, descripcionTexto) {
  const producto = await buscarProducto(uid, consulta, productoId);
  if (!producto) throw fallo('No encontré ese producto.', 400);
  const cantidad = numero(cantidadTexto);
  const precio = parsePrecio(precioTexto);
  const descuento = parseDescuento(descuentoTexto);
  if (descuento === false) throw fallo('El descuento tiene que ser un porcentaje entre 0 y 100.', 400);
  const generico = await productoEsGenerico(producto);
  const nombre = nombreConNota(texto(producto.name), descripcionTexto, generico);
  const valores = {
    order_id: ordenId,
    product_id: producto.id,
    name: nombre,
    product_uom_qty: cantidad == null || cantidad <= 0 ? 1 : cantidad,
    price_unit: precio == null ? 0 : precio,
    discount: descuento,
    customer_lead: 0,
  };
  const unidad = Array.isArray(producto.uom_id) ? producto.uom_id[0] : null;
  if (unidad) valores.product_uom_id = unidad;
  const creada = await ejecutar(uid, 'sale.order.line', 'create', [[valores]]);
  const lineaId = Array.isArray(creada) ? creada[0] : creada;
  if (nombre && lineaId) {
    await ejecutar(uid, 'sale.order.line', 'write', [[lineaId], { name: nombre }]);
  }
  return lineaId;
}

function unoPorcDe(valor) {
  if (valor == null || String(valor).trim() === '') return 100;
  const n = numero(valor);
  if (n == null || n < 0 || n > 100) return null;
  return Math.round(n * 100) / 100;
}

async function guardarLineasUno(id, body) {
  const orden = await OrdenVenta.findOne({ odooId: id }).select('lineas lineasUno').lean();
  if (!orden) return;
  const actuales = new Map((orden.lineasUno || []).map((fila) => [Number(fila.lineaId), {
    unoPorc: Number(fila.unoPorc),
    iva: fila.iva == null ? null : Number(fila.iva),
  }]));
  const ids = lista(body.lineaId);
  const porcentajes = lista(body.unoPorc);
  const ivas = lista(body.ivaLinea);
  for (let i = 0; i < ids.length; i += 1) {
    const lineaId = Number(ids[i]);
    if (!lineaId) continue;
    const unoPorc = unoPorcDe(porcentajes[i]);
    if (unoPorc == null) throw fallo('UNO % tiene que ser un porcentaje entre 0 y 100.', 400);
    const previa = actuales.get(lineaId) || { unoPorc: 100, iva: null };
    actuales.set(lineaId, {
      unoPorc,
      iva: ivas[i] == null || String(ivas[i]).trim() === '' ? previa.iva : ivaDe(ivas[i]),
    });
  }
  const vivos = new Set((orden.lineas || []).filter((linea) => linea && !linea.tipo && linea.id).map((linea) => Number(linea.id)));
  const lineasUno = [...actuales.entries()]
    .filter(([lineaId]) => vivos.has(lineaId))
    .map(([lineaId, fila]) => ({
      lineaId,
      unoPorc: Number.isFinite(fila.unoPorc) ? fila.unoPorc : 100,
      iva: fila.iva == null || !Number.isFinite(fila.iva) ? null : fila.iva,
    }));
  await OrdenVenta.updateOne({ odooId: id }, { $set: { lineasUno } });
}

function marcaDeLinea({ verFap, verStk, verRv, opdf, guardada }) {
  const op = opdf === 'stk' || opdf === 'rv' ? opdf : 'fap';
  const pedida = guardada
    ? { fap: Boolean(guardada.fap), stk: Boolean(guardada.stk), rv: Boolean(guardada.rv) }
    : { fap: op === 'fap', stk: op === 'stk', rv: op === 'rv' };
  const ver = { fap: Boolean(verFap), stk: Boolean(verStk), rv: Boolean(verRv) };
  const visibles = ['fap', 'stk', 'rv'].filter((marca) => pedida[marca] && ver[marca]);
  const elegida = (visibles.includes(op) ? op : visibles[0])
    || (ver.fap && op === 'fap' ? 'fap' : '')
    || (ver.stk && op === 'stk' ? 'stk' : '')
    || (ver.rv && op === 'rv' ? 'rv' : '')
    || (ver.fap ? 'fap' : ver.stk ? 'stk' : ver.rv ? 'rv' : '');
  return {
    verFap: ver.fap,
    verStk: ver.stk,
    verRv: ver.rv,
    marcaFap: elegida === 'fap',
    marcaStk: elegida === 'stk',
    marcaRv: elegida === 'rv',
  };
}

async function guardarMarcasLinea(id, body) {
  const orden = await OrdenVenta.findOne({ odooId: id }).select('lineas marcasLinea').lean();
  if (!orden) return;
  const actuales = new Map((orden.marcasLinea || []).map((marca) => [Number(marca.lineaId), {
    lineaId: Number(marca.lineaId),
    fap: Boolean(marca.fap),
    stk: Boolean(marca.stk),
    rv: Boolean(marca.rv),
    ordenOdooId: Number(marca.ordenOdooId) || null,
  }]));
  (orden.lineas || []).forEach((linea) => {
    if (!linea || linea.tipo || !linea.id) return;
    const clave = `marcaFap-${linea.id}`;
    if (!Object.prototype.hasOwnProperty.call(body, clave)) return;
    const pedidas = {
      fap: body[clave] === '1',
      stk: body[`marcaStk-${linea.id}`] === '1',
      rv: body[`marcaRv-${linea.id}`] === '1',
    };
    const elegida = ['fap', 'stk', 'rv'].find((marca) => pedidas[marca]) || '';
    const previa = actuales.get(Number(linea.id));
    actuales.set(Number(linea.id), {
      lineaId: Number(linea.id),
      fap: elegida === 'fap',
      stk: elegida === 'stk',
      rv: elegida === 'rv',
      ordenOdooId: previa && previa.ordenOdooId ? previa.ordenOdooId : null,
    });
  });
  const vivos = new Set((orden.lineas || []).filter((linea) => linea && !linea.tipo && linea.id).map((linea) => Number(linea.id)));
  const marcasLinea = [...actuales.values()].filter((marca) => vivos.has(marca.lineaId));
  await OrdenVenta.updateOne({ odooId: id }, { $set: { marcasLinea } });
}

async function crearFabricacionesFap(id) {
  const doc = await OrdenVenta.findOne({ odooId: id }).lean();
  if (!doc || (doc.estado !== 'draft' && doc.estado !== 'sent')) return 0;
  const genericos = await ProductoGenerico.find({}).select('productoId nombre').lean();
  const idsGenericos = new Set(genericos.map((item) => Number(item.productoId)).filter(Boolean));
  const nombresGenericos = new Set(genericos.map((item) => fold(item.nombre)).filter(Boolean));
  const lineas = new Map((doc.lineas || []).map((linea) => [Number(linea.id), linea]));
  const marcas = doc.marcasLinea || [];
  const idsMo = marcas.map((marca) => Number(marca.ordenOdooId)).filter(Boolean);
  const vivas = new Set();
  if (idsMo.length) {
    const existentes = await OrdenManufactura.find({ odooId: { $in: idsMo } }).select('odooId').lean();
    existentes.forEach((orden) => vivas.add(orden.odooId));
  }
  let creadas = 0;
  for (const marca of marcas) {
    if (!marca.fap) continue;
    const linea = lineas.get(Number(marca.lineaId));
    if (!linea || linea.tipo || !linea.productoId) continue;
    if (idsGenericos.has(Number(linea.productoId)) || nombresGenericos.has(fold(linea.producto))) continue;
    const previa = Number(marca.ordenOdooId);
    if (previa && vivas.has(previa)) continue;
    const cantidad = Number(linea.cantidad) || 0;
    if (cantidad <= 0) continue;
    const nombre = String(linea.producto || '').trim();
    const detalle = String(linea.detalle || '').trim();
    const productoTexto = detalle && fold(detalle) !== fold(nombre) ? `${nombre}-${detalle}` : nombre;
    const creada = await crearOrdenFabricacion({
      productoId: Number(linea.productoId),
      cantidad,
      origen: doc.numero || '',
      equipo: Boolean(doc.equipo),
      productoTexto,
      cliente: doc.cliente || '',
      titulo: doc.titulo || '',
      fechaVenta: doc.fecha || null,
      fechaEntrega: doc.entrega || null,
    });
    marca.ordenOdooId = creada.odooId;
    vivas.add(creada.odooId);
    creadas += 1;
    await OrdenVenta.updateOne({ odooId: id }, { $set: { marcasLinea: marcas } });
  }
  return creadas;
}

async function quitarProductoDeVenta(id, lineaId) {
  const uid = await sesion();
  const orden = await leerOrden(id);
  if (!orden) throw fallo('No encontré la cotización.', 404);
  if (!orden.puedeAgregar) throw fallo('Esta cotización ya no deja sacar productos.', 400);
  const idLinea = Number(lineaId);
  const linea = (orden.lineas || []).find((item) => Number(item.id) === idLinea);
  if (!linea) throw fallo('No encontré ese producto en la cotización.', 404);
  const local = await OrdenVenta.findOne({ odooId: id }).select('marcasLinea').lean();
  const marca = ((local && local.marcasLinea) || []).find((item) => Number(item.lineaId) === idLinea);
  if (marca && marca.ordenOdooId) {
    const viva = await OrdenManufactura.findOne({ odooId: Number(marca.ordenOdooId) }).select('odooId').lean();
    if (viva) throw fallo('Primero hay que borrar la orden de manufactura de ese producto.', 400);
  }
  await ejecutar(uid, 'sale.order.line', 'unlink', [[idLinea]]);
  await OrdenVenta.updateOne(
    { odooId: id },
    {
      $pull: {
        lineasUno: { lineaId: idLinea },
        marcasLinea: { lineaId: idLinea },
      },
    }
  );
  await DespieceGenerico.deleteMany({ ventaId: id, lineaId: idLinea });
  await guardarCopia(id);
  return { numero: orden.numero || '' };
}

async function guardarOrden(id, body, user) {
  const userId = user && typeof user === 'object' ? user.id : user;
  const uid = await sesion();
  const orden = await leerOrden(id);
  if (!orden) throw fallo('No encontré la cotización.', 404);
  const antes = fotoVenta(orden);
  if (orden.estado === 'cancel') throw fallo('Esta cotización no se puede editar.', 400);
  if (orden.estado !== 'sale' && body.uno != null) {
    const crudoUno = String(body.uno).trim();
    if (crudoUno && unoDe(crudoUno) == null) throw fallo('UNO tiene que ser un número.', 400);
  }
  if (orden.editable) {
    const porcentajes = lista(body.unoPorc);
    for (let i = 0; i < porcentajes.length; i += 1) {
      if (unoPorcDe(porcentajes[i]) == null) throw fallo('UNO % tiene que ser un porcentaje entre 0 y 100.', 400);
    }
    if (body.nuevoUnoPorc != null && unoPorcDe(body.nuevoUnoPorc) == null) {
      throw fallo('UNO % tiene que ser un porcentaje entre 0 y 100.', 400);
    }
  }
  const valores = {
    client_order_ref: String(body.referencia || '').trim(),
    x_studio_ttulo: String(body.titulo || '').trim(),
  };
  const entrega = odooDia(body.entrega);
  if (entrega) valores.commitment_date = entrega;
  const vendedor = Number(body.vendedor);
  if (Number.isInteger(vendedor) && vendedor > 0) valores.user_id = vendedor;
  if (orden.estado !== 'sale') {
    const plazo = odooDia(body.plazo);
    if (plazo) valores.date_order = plazo;
    const nombre = String(body.cliente || '').trim();
    const elegido = Number(body.clienteId);
    const cambioId = Number.isInteger(elegido) && elegido > 0 && elegido !== orden.clienteId;
    if (cambioId || (nombre && nombre !== orden.cliente)) {
      const partnerId = await idCliente(uid, nombre, body.clienteId);
      valores.partner_id = partnerId;
      valores.partner_invoice_id = partnerId;
      valores.partner_shipping_id = partnerId;
    }
    const moneda = monedaPedida(body.moneda);
    const actual = monedaPedida(orden.moneda) || 'USD';
    if (moneda && moneda !== actual) {
      valores.pricelist_id = await listaParaMoneda(uid, moneda, orden.pricelistId);
    }
  }
  if (body.condicionesPresente === '1' && orden.estado !== 'sale') {
    const pedida = condicionesPedidas(body);
    if (pedida !== String(orden.nota || '').trim()) valores.note = pedida ? notaHtml(pedida) : false;
  }
  await ejecutar(uid, 'sale.order', 'write', [[id], valores]);
  if (orden.editable) {
    const propias = new Map(orden.lineas.map((linea) => [linea.id, linea]));
    const ids = lista(body.lineaId);
    const cantidades = lista(body.cantidad);
    const precios = lista(body.precio);
    const descuentos = lista(body.descuento);
    const detalles = lista(body.detalle);
    for (let i = 0; i < ids.length; i += 1) {
      const lineaId = Number(ids[i]);
      const actual = propias.get(lineaId);
      if (!actual || actual.tipo) continue;
      const cambios = {};
      const detalle = String(detalles[i] || '').trim();
      if (detalle && detalle !== actual.detalle) cambios.name = detalle;
      const cantidad = numero(cantidades[i]);
      if (cantidad != null && Math.abs(cantidad - actual.cantidad) > 0.0001) cambios.product_uom_qty = cantidad;
      if (!actual.precioBloqueado) {
        const precio = parsePrecio(precios[i]);
        if (precio != null && Math.abs(precio - actual.precio) > 0.009) cambios.price_unit = precio;
        const descuento = parseDescuento(descuentos[i]);
        if (descuento === false) throw fallo('El descuento tiene que ser un porcentaje entre 0 y 100.', 400);
        if (Math.abs(descuento - actual.descuento) > 0.009) cambios.discount = descuento;
      }
      if (Object.keys(cambios).length) {
        await ejecutar(uid, 'sale.order.line', 'write', [[lineaId], cambios]);
      }
    }
    if (orden.puedeAgregar && String(body.nuevoProducto || '').trim()) {
      const nuevaId = await agregarProducto(uid, id, body.nuevoProducto, body.nuevaCantidad, body.nuevoPrecio, body.nuevoProductoId, body.nuevoDescuento, body.nuevoDetalle);
      const unoNuevo = unoPorcDe(body.nuevoUnoPorc);
      if (unoNuevo == null) throw fallo('UNO % tiene que ser un porcentaje entre 0 y 100.', 400);
      if (nuevaId) {
        await OrdenVenta.updateOne(
          { odooId: id },
          { $push: { lineasUno: { lineaId: Number(nuevaId), unoPorc: unoNuevo, iva: ivaDe(body.nuevoIva) } } }
        );
      }
    }
  }
  await guardarCopia(id);
  if (orden.editable) await guardarLineasUno(id, body);
  if (orden.editable) await guardarMarcasLinea(id, body);
  const previo = await OrdenVenta.findOne({ odooId: id }).select('requiereIngenieria numero titulo').lean();
  const local = {
    empresa: String(body.empresa || '').toLowerCase() === 'ec2' ? 'ec2' : 'ec',
    equipo: body.equipo === '1' || body.equipo === 'on',
    repuesto: body.repuesto === '1' || body.repuesto === 'on',
    requiereIngenieria: body.requiereIngenieria === '1' || body.requiereIngenieria === 'on',
    agregarFoto: body.agregarFoto === '1' || body.agregarFoto === 'on',
  };
  if (orden.estado !== 'sale' && body.uno != null) {
    const crudo = String(body.uno).trim();
    local.uno = crudo ? unoDe(crudo) : null;
  }
  if (orden.estado !== 'sale' && body.cambio != null) {
    const crudoCambio = String(body.cambio).trim();
    local.cambio = crudoCambio ? unoDe(crudoCambio) : null;
  }
  if (orden.estado !== 'sale' && body.via2 != null) {
    local.via2 = body.via2 === '1' || body.via2 === 'on';
    const unosGuardados = await OrdenVenta.findOne({ odooId: id }).select('lineasUno').lean();
    const hayVia2 = ((unosGuardados && unosGuardados.lineasUno) || []).some((fila) => {
      const uno = Number(fila && fila.unoPorc);
      return Number.isFinite(uno) && uno < 99.999;
    });
    if (hayVia2) local.via2 = true;
  }
  if (body.requiereIvaPresente === '1') {
    local.requiereIva = body.requiereIva === '1' || body.requiereIva === 'on';
  }
  if (orden.estado !== 'sale' && body.planPagosPresente === '1') {
    local.planPagos = planPagosDe(body);
  }
  await OrdenVenta.updateOne({ odooId: id }, { $set: local });
  if (local.requiereIngenieria && !(previo && previo.requiereIngenieria)) {
    try {
      const numero = (previo && previo.numero) || orden.numero || '';
      const titulo = (previo && previo.titulo) || orden.titulo || '';
      await notificarRequiereIngenieria({
        autor: user && typeof user === 'object' ? user : null,
        titulo: [numero, titulo].filter(Boolean).join(' · '),
        ventaId: id,
      });
    } catch (err) {
      console.error('No se pudo avisar a Ingeniería.');
    }
  }
  const fabricaciones = orden.editable ? await crearFabricacionesFap(id) : 0;
  if (!userId) return { fabricaciones };
  try {
    const luego = await leerOrden(id);
    if (luego) await registrarDiferenciasVenta(id, userId, antes, fotoVenta(luego));
  } catch (err) {
    console.error('No se pudo registrar la actividad de la venta.');
  }
  return { fabricaciones };
}

async function crearCotizacion(body, autor) {
  const uid = await sesion();
  const partnerId = await idCliente(uid, body.cliente, body.clienteId);
  const defecto = await ejecutar(uid, 'sale.order', 'default_get', [[
    'company_id', 'pricelist_id', 'picking_policy', 'warehouse_id',
  ]]);
  const companyId = Array.isArray(defecto.company_id) ? defecto.company_id[0] : defecto.company_id;
  let pricelistId = Array.isArray(defecto.pricelist_id) ? defecto.pricelist_id[0] : defecto.pricelist_id;
  if (!pricelistId) {
    const clientes = await ejecutar(uid, 'res.partner', 'read', [[partnerId], ['property_product_pricelist']]);
    const lista = clientes[0] && clientes[0].property_product_pricelist;
    pricelistId = Array.isArray(lista) ? lista[0] : null;
  }
  const valores = {
    partner_id: partnerId,
    partner_invoice_id: partnerId,
    partner_shipping_id: partnerId,
    company_id: companyId,
    picking_policy: defecto.picking_policy || 'direct',
    x_studio_ttulo: String(body.titulo || '').trim(),
  };
  if (pricelistId) valores.pricelist_id = pricelistId;
  const warehouseId = Array.isArray(defecto.warehouse_id) ? defecto.warehouse_id[0] : defecto.warehouse_id;
  if (warehouseId) valores.warehouse_id = warehouseId;
  const dia = odooDia(body.entrega);
  if (dia) valores.commitment_date = dia;
  const plazo = odooDia(body.plazo);
  if (plazo) valores.date_order = plazo;
  const referencia = String(body.referencia || '').trim();
  if (referencia) valores.client_order_ref = referencia;
  const vendedor = Number(body.vendedor);
  if (Number.isInteger(vendedor) && vendedor > 0) valores.user_id = vendedor;
  if (body.condicionesForm === '1') {
    const pedida = condicionesPedidas(body);
    valores.note = pedida ? notaHtml(pedida) : false;
  }
  const creado = await ejecutar(uid, 'sale.order', 'create', [[valores]]);
  const id = idCreado(creado);
  if (!id) throw fallo('No se pudo crear la cotización.', 502);
  const lineas = lineasNuevas(body);
  if (lineas.length) {
    try {
      for (const linea of lineas) {
        await agregarProducto(uid, id, linea.producto, linea.cantidad, linea.precio, linea.productoId, linea.descuento, linea.detalle);
      }
    } catch (err) {
      try { await ejecutar(uid, 'sale.order', 'unlink', [[id]]); } catch (unlinkErr) {
        try { await ejecutar(uid, 'sale.order', 'action_cancel', [[id]]); } catch (cancelErr) { /* queda en Odoo */ }
      }
      throw err;
    }
  }
  await guardarCopia(id);
  await OrdenVenta.updateOne(
    { odooId: id },
    { $set: {
      empresa: String(body.empresa || '').toLowerCase() === 'ec2' ? 'ec2' : 'ec',
      equipo: body.equipo === '1' || body.equipo === 'on',
      repuesto: body.repuesto === '1' || body.repuesto === 'on',
      requiereIva: body.requiereIva === '1' || body.requiereIva === 'on',
      requiereIngenieria: body.requiereIngenieria === '1' || body.requiereIngenieria === 'on',
      agregarFoto: body.agregarFoto === '1' || body.agregarFoto === 'on',
    } }
  );
  if (body.requiereIngenieria === '1' || body.requiereIngenieria === 'on') {
    try {
      const creada = await OrdenVenta.findOne({ odooId: id }).select('numero titulo').lean();
      await notificarRequiereIngenieria({
        autor: autor || null,
        titulo: creada ? [creada.numero, creada.titulo].filter(Boolean).join(' · ') : '',
        ventaId: id,
      });
    } catch (err) {
      console.error('No se pudo avisar a Ingeniería.');
    }
  }
  return id;
}

function lineasNuevas(body) {
  const productos = lista(body.lineaProducto);
  if (productos.length) {
    const ids = lista(body.lineaProductoId);
    const cantidades = lista(body.lineaCantidad);
    const precios = lista(body.lineaPrecio);
    const descuentos = lista(body.lineaDescuento);
    const detalles = lista(body.lineaDetalle);
    return productos.map((producto, i) => ({
      producto: String(producto || '').trim(),
      productoId: ids[i] || '',
      cantidad: cantidades[i] || '1',
      precio: precios[i] || '',
      descuento: descuentos[i] || '',
      detalle: detalles[i] || '',
    })).filter((linea) => linea.producto);
  }
  if (!String(body.producto || '').trim()) return [];
  return [{
    producto: String(body.producto).trim(),
    productoId: body.productoId || '',
    cantidad: body.cantidad || '1',
    precio: body.precio || '',
    descuento: body.descuento || '',
    detalle: body.detalle || '',
  }];
}

async function eliminarOrden(id) {
  const uid = await sesion();
  const filas = await ejecutar(uid, 'sale.order', 'read', [[id], ['state']]);
  const pedido = filas && filas[0];
  if (pedido && pedido.state !== 'cancel') {
    throw fallo('Solo se puede eliminar una cotización u orden cancelada.', 400);
  }
  if (pedido) await ejecutar(uid, 'sale.order', 'unlink', [[id]]);
  await OrdenVenta.deleteOne({ odooId: id });
  await DespieceGenerico.deleteMany({ ventaId: id });
  await OrdenEntrega.deleteMany({ ventaId: id });
  await CompraForzada.deleteMany({ ventaId: id });
  await ActividadCotizacion.deleteMany({ venta: id });
  await ChatterOdoo.deleteMany({ modelo: 'sale.order', documento: id });
}

async function accionOrden(id, accion) {
  const uid = await sesion();
  const metodos = {
    confirmar: 'action_confirm',
    cancelar: 'action_cancel',
    borrador: 'action_draft',
  };
  const metodo = metodos[accion];
  if (!metodo) throw fallo('Esa acción no existe.', 400);
  await ejecutar(uid, 'sale.order', metodo, [[id]]);
  await guardarCopia(id);
}

module.exports = {
  leerVentasLocal,
  sincronizarVentas,
  asegurarVentasAlDia,
  idsOrdenesVenta,
  leerVentasPorIds,
  leerLineasDeVentas,
  leerOrden,
  guardarOrden,
  quitarProductoDeVenta,
  crearCotizacion,
  accionOrden,
  eliminarOrden,
  buscarClientes,
  buscarProductos,
  marcaDeLinea,
  leerVendedores,
  CONDICIONES_VENTA,
};
