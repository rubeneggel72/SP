const OrdenManufactura = require('../models/OrdenManufactura');
const { sesion, ejecutar, texto, fallo, urlVenta } = require('./odoo');
const { fold } = require('./texto');
const { formatDia, formatCantidad } = require('./format');

const CAMPOS_ORDEN = [
  'name',
  'origin',
  'product_id',
  'product_qty',
  'bom_id',
  'user_id',
  'x_studio_repuesto_1',
  'x_studio_lista_materiales',
  'x_studio_related_field_6or_1jojrj2tm',
  'create_date',
];

const CAMPOS_VENTA = [
  'name',
  'partner_id',
  'user_id',
  'date_order',
  'commitment_date',
  'x_studio_ttulo',
  'x_studio_ttulo_1',
  'x_studio_ttulo_2',
  'x_studio_fecha_entrega',
  'x_studio_fecha_entrega_1',
  'x_studio_fe',
];

function fechaOdoo(valor) {
  if (!valor || valor === false) return null;
  const s = String(valor).trim();
  const dia = s.match(/^(\d{4}-\d{2}-\d{2})$/);
  const fecha = dia ? new Date(`${dia[1]}T12:00:00Z`) : new Date(`${s.replace(' ', 'T')}Z`);
  return Number.isNaN(fecha.getTime()) ? null : fecha;
}

function mismaFecha(a, b) {
  const ta = a ? new Date(a).getTime() : null;
  const tb = b ? new Date(b).getTime() : null;
  return ta === tb;
}

const ESTADOS_VENTA = {
  draft: 'Presupuesto',
  sent: 'Presupuesto enviado',
  sale: 'Orden de venta',
  cancel: 'Cancelada',
};

const ENTREGAS_VENTA = {
  pending: 'Sin entregar',
  started: 'Iniciada',
  partial: 'Parcial',
  full: 'Entregada',
};

const CAMPOS_LISTA_VENTA = CAMPOS_VENTA.concat(['state', 'delivery_status']);
const CACHE_VENTAS_MS = 5 * 60 * 1000;
let cacheVentas = null;

function tituloVenta(pedido) {
  return texto(pedido.x_studio_ttulo) || texto(pedido.x_studio_ttulo_1) || texto(pedido.x_studio_ttulo_2);
}

function fechaEntrega(pedido) {
  return fechaOdoo(pedido.x_studio_fecha_entrega)
    || fechaOdoo(pedido.x_studio_fecha_entrega_1)
    || fechaOdoo(pedido.x_studio_fe)
    || fechaOdoo(pedido.commitment_date);
}

function clavesOrigen(origen) {
  const valor = String(origen || '').trim();
  if (!valor) return [];
  const claves = [valor];
  const codigo = valor.match(/^(S\d+)/i);
  if (codigo && codigo[1].toUpperCase() !== valor.toUpperCase()) claves.push(codigo[1]);
  return claves;
}

async function leerTodo(uid, modelo, dominio, campos) {
  const filas = [];
  const limite = 100;
  let offset = 0;
  for (;;) {
    const lote = await ejecutar(uid, modelo, 'search_read', [dominio], {
      fields: campos,
      limit: limite,
      offset,
      order: 'id asc',
    });
    filas.push(...lote);
    if (lote.length < limite) break;
    offset += lote.length;
  }
  return filas;
}

async function ventasPorOrigen(uid, origenes) {
  const claves = [...new Set(origenes.flatMap(clavesOrigen))];
  const mapa = new Map();
  const lote = 40;
  for (let i = 0; i < claves.length; i += lote) {
    const grupo = claves.slice(i, i + lote);
    const dominio = [];
    for (let n = 1; n < grupo.length; n += 1) dominio.push('|');
    for (const nombre of grupo) dominio.push(['name', '=ilike', nombre]);
    const pedidos = await ejecutar(uid, 'sale.order', 'search_read', [dominio], {
      fields: CAMPOS_VENTA,
      limit: grupo.length,
    });
    for (const pedido of pedidos) {
      mapa.set(texto(pedido.name).toUpperCase(), pedido);
    }
  }
  return mapa;
}

function ventaDe(mapa, origen) {
  for (const clave of clavesOrigen(origen)) {
    const pedido = mapa.get(clave.toUpperCase());
    if (pedido) return pedido;
  }
  return null;
}

function textoOrden(registro) {
  const partes = [
    registro.origen,
    registro.cliente,
    registro.titulo,
    formatDia(registro.fechaVenta),
    formatDia(registro.fechaEntrega),
    registro.referencia,
    formatCantidad(registro.cantidad),
    registro.producto,
    registro.equipo ? 'si' : 'no',
    registro.responsable,
    registro.listaMateriales,
  ];
  return fold(partes.filter((parte) => parte != null && String(parte).trim()).join(' '));
}

function estadoSinComenzar(fecha) {
  return {
    estado: 'sin-comenzar',
    autor: null,
    autorNombre: '',
    autorAvatar: '',
    creadoEn: fecha || new Date(),
  };
}

function armarRegistro(orden, pedido) {
  const lista = texto(orden.x_studio_lista_materiales) || texto(orden.bom_id);
  const responsable = texto(orden.x_studio_related_field_6or_1jojrj2tm) || texto(orden.user_id);
  const registro = {
    odooId: orden.id,
    referencia: texto(orden.name),
    equipo: Boolean(orden.x_studio_repuesto_1),
    cantidad: Number(orden.product_qty) || 0,
    producto: texto(orden.product_id),
    listaMateriales: lista,
    bomId: Array.isArray(orden.bom_id) ? Number(orden.bom_id[0]) || null : null,
    responsable,
    origen: texto(orden.origin),
    cliente: pedido ? texto(pedido.partner_id) : '',
    titulo: pedido ? tituloVenta(pedido) : '',
    fechaVenta: pedido ? fechaOdoo(pedido.date_order) : null,
    fechaEntrega: pedido ? fechaEntrega(pedido) : null,
    fechaCreacion: fechaOdoo(orden.create_date),
    vendedor: pedido ? texto(pedido.user_id) : '',
  };
  registro.textoFold = textoOrden(registro);
  return registro;
}

function cambio(actual, nuevo) {
  return actual.referencia !== nuevo.referencia
    || Boolean(actual.equipo) !== nuevo.equipo
    || Math.abs(Number(actual.cantidad) - nuevo.cantidad) > 0.0001
    || actual.producto !== nuevo.producto
    || actual.listaMateriales !== nuevo.listaMateriales
    || Number(actual.bomId || 0) !== Number(nuevo.bomId || 0)
    || actual.responsable !== nuevo.responsable
    || actual.origen !== nuevo.origen
    || actual.cliente !== nuevo.cliente
    || actual.titulo !== nuevo.titulo
    || !mismaFecha(actual.fechaVenta, nuevo.fechaVenta)
    || !mismaFecha(actual.fechaEntrega, nuevo.fechaEntrega)
    || !mismaFecha(actual.fechaCreacion, nuevo.fechaCreacion)
    || actual.vendedor !== nuevo.vendedor
    || actual.textoFold !== nuevo.textoFold;
}

async function sincronizarOrdenes() {
  const uid = await sesion();
  let ordenes;
  try {
    ordenes = await leerTodo(uid, 'mrp.production', [], CAMPOS_ORDEN);
  } catch (err) {
    if (err.status) throw err;
    throw fallo('No se pudieron leer las órdenes de fabricación de Odoo.', 502);
  }
  const ventas = await ventasPorOrigen(uid, ordenes.map((orden) => orden.origin));
  const registros = ordenes.map((orden) => armarRegistro(orden, ventaDe(ventas, orden.origin)));
  const ids = registros.map((registro) => registro.odooId);
  const actuales = await OrdenManufactura.find({ odooId: { $in: ids } }).lean();
  const porId = new Map(actuales.map((actual) => [actual.odooId, actual]));
  const ops = [];
  let nuevas = 0;
  let actualizadas = 0;
  for (const registro of registros) {
    const actual = porId.get(registro.odooId);
    if (!actual) {
      nuevas += 1;
      ops.push({ insertOne: { document: {
        ...registro,
        oculto: false,
        estadosProduccion: [estadoSinComenzar(registro.fechaCreacion)],
      } } });
    } else if (cambio(actual, registro)) {
      actualizadas += 1;
      ops.push({ updateOne: { filter: { odooId: registro.odooId }, update: { $set: registro } } });
    }
  }
  if (ops.length) await OrdenManufactura.bulkWrite(ops, { ordered: false });
  const borradas = await OrdenManufactura.deleteMany({ odooId: { $nin: ids } });
  const quitadas = borradas.deletedCount || 0;
  return {
    total: registros.length,
    nuevas,
    actualizadas,
    borradas: quitadas,
    mensaje: `Órdenes de manufactura actualizadas: ${registros.length} en total, ${nuevas} nuevas, ${actualizadas} modificadas y ${quitadas} borradas.`,
  };
}

function armarVenta(pedido) {
  const fechaVenta = fechaOdoo(pedido.date_order);
  const entrega = fechaEntrega(pedido);
  const estado = texto(pedido.state);
  const despacho = pedido.delivery_status && pedido.delivery_status !== false ? String(pedido.delivery_status) : '';
  return {
    id: pedido.id,
    numero: texto(pedido.name),
    fechaVenta,
    fechaEntrega: entrega,
    ventaMs: fechaVenta ? fechaVenta.getTime() : null,
    entregaMs: entrega ? entrega.getTime() : null,
    vendedor: texto(pedido.user_id),
    cliente: texto(pedido.partner_id),
    titulo: tituloVenta(pedido),
    estado,
    estadoEtiqueta: ESTADOS_VENTA[estado] || estado,
    estadoClase: { draft: 'sin-comenzar', sent: 'pausado', sale: 'comenzado', cancel: 'anulado' }[estado] || '',
    despacho,
    entregaEtiqueta: ENTREGAS_VENTA[despacho] || '',
    entregaClase: { pending: 'sin-comenzar', started: 'comenzado', partial: 'pausado', full: 'completado' }[despacho] || '',
    url: urlVenta(pedido.id),
  };
}

function olvidarVentas() {
  cacheVentas = null;
}

async function leerVentas() {
  if (cacheVentas && Date.now() - cacheVentas.en < CACHE_VENTAS_MS) return cacheVentas.filas;
  const uid = await sesion();
  let pedidos;
  try {
    pedidos = await leerTodo(uid, 'sale.order', [], CAMPOS_LISTA_VENTA);
  } catch (err) {
    if (err.status) throw err;
    throw fallo('No se pudieron leer las órdenes de venta de Odoo.', 502);
  }
  const filas = pedidos.map(armarVenta);
  cacheVentas = { en: Date.now(), filas };
  return filas;
}

module.exports = { sincronizarOrdenes, textoOrden, clavesOrigen, leerVentas, olvidarVentas };
