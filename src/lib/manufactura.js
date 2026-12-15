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
    productoId: Array.isArray(orden.product_id) ? Number(orden.product_id[0]) || null : null,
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
    || Number(actual.productoId || 0) !== Number(nuevo.productoId || 0)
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
    if (actual && actual.productoManual) {
      registro.producto = actual.producto || registro.producto;
      registro.textoFold = textoOrden(registro);
    }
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

const ESTADOS_COMPONENTE = {
  draft: { etiqueta: 'Borrador', clase: 'sin-comenzar' },
  waiting: { etiqueta: 'En espera', clase: 'sin-comenzar' },
  confirmed: { etiqueta: 'Confirmado', clase: 'pausado' },
  partially_available: { etiqueta: 'Parcial', clase: 'pausado' },
  assigned: { etiqueta: 'Reservado', clase: 'comenzado' },
  done: { etiqueta: 'Consumido', clase: 'completado' },
  cancel: { etiqueta: 'Cancelado', clase: 'anulado' },
};

function idRelacion(valor) {
  if (Array.isArray(valor)) return Number(valor[0]) || null;
  const n = Number(valor);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function lineaDeMove(move) {
  const estado = String(move.state || '');
  const etiqueta = ESTADOS_COMPONENTE[estado] || { etiqueta: estado || '—', clase: '' };
  return {
    id: Number(move.id) || null,
    productoId: idRelacion(move.product_id),
    nombre: texto(move.product_id),
    cantidad: Number(move.product_uom_qty) || 0,
    consumida: Number(move.quantity) || 0,
    unidad: texto(move.product_uom) || 'Cantidad',
    estado,
    estadoEtiqueta: etiqueta.etiqueta,
    estadoClase: etiqueta.clase,
  };
}

async function materialesDeOrden(odooId) {
  const id = Number(odooId);
  if (!id) return [];
  const uid = await sesion();
  const moves = await leerTodo(uid, 'stock.move', [
    ['raw_material_production_id', '=', id],
    ['state', '!=', 'cancel'],
  ], ['product_id', 'product_uom_qty', 'quantity', 'state', 'product_uom']);
  return moves.map(lineaDeMove);
}

async function agregarMaterialOrden(odooId, productoId, cantidad) {
  const id = Number(odooId);
  const producto = Number(productoId);
  const qty = Number(cantidad);
  if (!id) throw fallo('La orden no está en Odoo.', 400);
  if (!producto) throw fallo('Elegí un producto.', 400);
  if (!Number.isFinite(qty) || qty <= 0 || qty > 1e6) throw fallo('Indicá la cantidad del material.', 400);
  const uid = await sesion();
  const ordenes = await ejecutar(uid, 'mrp.production', 'read', [[id]], { fields: ['state'] });
  const orden = ordenes && ordenes[0];
  if (!orden) throw fallo('La orden no está en Odoo.', 404);
  if (orden.state === 'done' || orden.state === 'cancel') {
    throw fallo('No se pueden agregar materiales a una orden terminada o cancelada.', 400);
  }
  const productos = await ejecutar(uid, 'product.product', 'read', [[producto]], { fields: ['uom_id'] });
  const ficha = productos && productos[0];
  if (!ficha) throw fallo('Ese producto no está en el catálogo.', 400);
  const comando = {
    product_id: producto,
    product_uom_qty: Math.round(qty * 1000) / 1000,
  };
  const uom = idRelacion(ficha.uom_id);
  if (uom) comando.product_uom = uom;
  try {
    await ejecutar(uid, 'mrp.production', 'write', [[id], { move_raw_ids: [[0, 0, comando]] }]);
  } catch (err) {
    if (!comando.product_uom) throw err;
    delete comando.product_uom;
    await ejecutar(uid, 'mrp.production', 'write', [[id], { move_raw_ids: [[0, 0, comando]] }]);
  }
}

async function editarCantidadMaterialOrden(odooId, moveId, cantidad) {
  const id = Number(odooId);
  const move = Number(moveId);
  const qty = Math.round(Number(cantidad) * 1000) / 1000;
  if (!id || !move) throw fallo('Ese material no está en la orden.', 400);
  if (!Number.isFinite(qty) || qty <= 0 || qty > 1e6) throw fallo('Indicá la cantidad del material.', 400);
  const uid = await sesion();
  const ordenes = await ejecutar(uid, 'mrp.production', 'read', [[id]], { fields: ['state'] });
  const orden = ordenes && ordenes[0];
  if (!orden) throw fallo('La orden no está en Odoo.', 404);
  if (orden.state === 'done' || orden.state === 'cancel') {
    throw fallo('No se pueden cambiar materiales de una orden terminada o cancelada.', 400);
  }
  const moves = await ejecutar(uid, 'stock.move', 'read', [[move]], {
    fields: ['state', 'raw_material_production_id', 'quantity', 'product_uom_qty'],
  });
  const fila = moves && moves[0];
  if (!fila || idRelacion(fila.raw_material_production_id) !== id) {
    throw fallo('Ese material no está en la orden.', 404);
  }
  if (fila.state === 'done') throw fallo('No se puede cambiar la cantidad de un material consumido.', 400);
  const consumida = Number(fila.quantity) || 0;
  if (qty + 0.0001 < consumida) throw fallo('La cantidad no puede ser menor que lo ya consumido.', 400);
  const actual = Math.round((Number(fila.product_uom_qty) || 0) * 1000) / 1000;
  if (Math.abs(actual - qty) < 0.0001) return;
  const valores = { product_uom_qty: qty };
  try {
    await ejecutar(uid, 'stock.move', 'write', [[move], valores]);
  } catch (err) {
    await ejecutar(uid, 'mrp.production', 'write', [[id], { move_raw_ids: [[1, move, valores]] }]);
  }
}

async function quitarMaterialOrden(odooId, moveId) {
  const id = Number(odooId);
  const move = Number(moveId);
  if (!id || !move) throw fallo('Ese material no está en la orden.', 400);
  const uid = await sesion();
  const moves = await ejecutar(uid, 'stock.move', 'read', [[move]], {
    fields: ['state', 'raw_material_production_id', 'quantity'],
  });
  const fila = moves && moves[0];
  if (!fila || idRelacion(fila.raw_material_production_id) !== id) {
    throw fallo('Ese material no está en la orden.', 404);
  }
  if (fila.state === 'done' || Number(fila.quantity) > 0.0001) {
    throw fallo('No se puede quitar un material que ya fue consumido.', 400);
  }
  try {
    await ejecutar(uid, 'mrp.production', 'write', [[id], { move_raw_ids: [[2, move, 0]] }]);
  } catch (err) {
    if (fila.state !== 'cancel') {
      try { await ejecutar(uid, 'stock.move', 'action_cancel', [[move]]); } catch (cancelacion) { /* sigue el unlink */ }
    }
    await ejecutar(uid, 'stock.move', 'unlink', [[move]]);
  }
}

async function materialesPorOrdenes(odooIds) {
  const ids = [...new Set((odooIds || []).map((id) => Number(id)).filter(Boolean))];
  const mapa = new Map();
  if (!ids.length) return mapa;
  const uid = await sesion();
  const campos = ['raw_material_production_id', 'product_id', 'product_uom_qty', 'product_uom'];
  const lote = 80;
  for (let i = 0; i < ids.length; i += lote) {
    const grupo = ids.slice(i, i + lote);
    const moves = await leerTodo(uid, 'stock.move', [
      ['raw_material_production_id', 'in', grupo],
      ['state', '!=', 'cancel'],
    ], campos);
    moves.forEach((move) => {
      const ordenId = idRelacion(move.raw_material_production_id);
      const cant = Number(move.product_uom_qty) || 0;
      if (!ordenId || cant <= 0.0001) return;
      if (!mapa.has(ordenId)) mapa.set(ordenId, new Map());
      const lineas = mapa.get(ordenId);
      const productoId = idRelacion(move.product_id);
      const clave = productoId || texto(move.product_id);
      if (!clave) return;
      const previa = lineas.get(clave);
      if (!previa) {
        lineas.set(clave, {
          productoId: productoId || null,
          nombre: texto(move.product_id),
          codigo: '',
          unidad: texto(move.product_uom) || '',
          porUsar: Math.round(cant * 1000) / 1000,
        });
        return;
      }
      previa.porUsar = Math.round((previa.porUsar + cant) * 1000) / 1000;
    });
  }
  const resultado = new Map();
  mapa.forEach((lineas, ordenId) => resultado.set(ordenId, [...lineas.values()]));
  return resultado;
}

function idCreado(valor) {
  return Array.isArray(valor) ? Number(valor[0]) : Number(valor);
}

async function crearOrdenFabricacion({ productoId, cantidad, origen, equipo, productoTexto, cliente, titulo, fechaVenta, fechaEntrega }) {
  const uid = await sesion();
  const defecto = await ejecutar(uid, 'mrp.production', 'default_get', [[
    'company_id', 'picking_type_id', 'location_src_id', 'location_dest_id',
  ]]);
  const idDe = (valor) => (Array.isArray(valor) ? Number(valor[0]) : Number(valor)) || null;
  const valores = {
    product_id: productoId,
    product_qty: cantidad,
    origin: origen || false,
    x_studio_repuesto_1: Boolean(equipo),
  };
  const companyId = idDe(defecto.company_id);
  const tipoId = idDe(defecto.picking_type_id);
  const origenId = idDe(defecto.location_src_id);
  const destinoId = idDe(defecto.location_dest_id);
  if (companyId) valores.company_id = companyId;
  if (tipoId) valores.picking_type_id = tipoId;
  if (origenId) valores.location_src_id = origenId;
  if (destinoId) valores.location_dest_id = destinoId;
  let creado;
  try {
    creado = await ejecutar(uid, 'mrp.production', 'create', [[valores]]);
  } catch (err) {
    delete valores.x_studio_repuesto_1;
    creado = await ejecutar(uid, 'mrp.production', 'create', [[valores]]);
  }
  const id = idCreado(creado);
  if (!id) throw fallo('No se pudo crear la orden de manufactura.', 502);
  const leida = await ejecutar(uid, 'mrp.production', 'read', [[id]], { fields: ['name', 'create_date'] });
  const fila = leida && leida[0] ? leida[0] : {};
  const fechaCreacion = fechaOdoo(fila.create_date) || new Date();
  const registro = {
    odooId: id,
    referencia: texto(fila.name),
    equipo: Boolean(equipo),
    cantidad,
    producto: productoTexto,
    productoManual: true,
    origen: origen || '',
    cliente: cliente || '',
    titulo: titulo || '',
    fechaVenta: fechaVenta || null,
    fechaEntrega: fechaEntrega || null,
    fechaCreacion,
    oculto: false,
    estadosProduccion: [estadoSinComenzar(fechaCreacion)],
  };
  registro.textoFold = textoOrden(registro);
  await OrdenManufactura.updateOne({ odooId: id }, {
    $set: {
      producto: registro.producto,
      productoId,
      productoManual: true,
      equipo: registro.equipo,
      cantidad: registro.cantidad,
      origen: registro.origen,
      cliente: registro.cliente,
      titulo: registro.titulo,
      fechaVenta: registro.fechaVenta,
      fechaEntrega: registro.fechaEntrega,
      textoFold: registro.textoFold,
    },
    $setOnInsert: {
      odooId: id,
      referencia: registro.referencia,
      fechaCreacion: registro.fechaCreacion,
      oculto: false,
      estadosProduccion: registro.estadosProduccion,
    },
  }, { upsert: true });
  return { odooId: id, referencia: registro.referencia };
}

async function borrarOrdenFabricacion(odooId) {
  const id = Number(odooId);
  if (!id) return;
  const uid = await sesion();
  const filas = await ejecutar(uid, 'mrp.production', 'search_read', [[['id', '=', id]]], {
    fields: ['state'],
    limit: 1,
  });
  if (filas[0]) {
    const estado = filas[0].state || '';
    if (estado === 'done') throw fallo('No se puede borrar una orden de fabricación terminada.', 400);
    const quitar = () => ejecutar(uid, 'mrp.production', 'unlink', [[id]]);
    if (estado !== 'draft' && estado !== 'cancel') {
      await ejecutar(uid, 'mrp.production', 'action_cancel', [[id]]);
      await quitar();
    } else {
      try {
        await quitar();
      } catch (err) {
        if (estado === 'cancel') throw err;
        await ejecutar(uid, 'mrp.production', 'action_cancel', [[id]]);
        await quitar();
      }
    }
  }
  await OrdenManufactura.deleteOne({ odooId: id });
}

module.exports = {
  sincronizarOrdenes,
  textoOrden,
  clavesOrigen,
  leerVentas,
  olvidarVentas,
  materialesDeOrden,
  materialesPorOrdenes,
  agregarMaterialOrden,
  editarCantidadMaterialOrden,
  quitarMaterialOrden,
  crearOrdenFabricacion,
  borrarOrdenFabricacion,
};
