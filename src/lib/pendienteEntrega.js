const OrdenVenta = require('../models/OrdenVenta');
const OrdenCompra = require('../models/OrdenCompra');
const ProductoGenerico = require('../models/ProductoGenerico');
const ProductoStock = require('../models/ProductoStock');
const { idsOrdenesVenta, leerVentasPorIds, leerLineasDeVentas } = require('./ventas');
const { sesion, ejecutar } = require('./odoo');
const { formatCantidad, formatPrecio, formatDia } = require('./format');
const { terminosBusqueda, fold, coincideBusqueda } = require('./texto');

const COLUMNAS_FILTRO = ['numero', 'cliente', 'fecha', 'entrega', 'producto', 'cantidad', 'precio', 'descuento', 'precio1', 'subtotal', 'despachado', 'pendiente', 'epc'];
const COLUMNAS_TEXTO = ['numero', 'cliente', 'producto', 'fecha', 'entrega'];

function textosColumna(fila, col) {
  if (col === 'numero' || col === 'cliente' || col === 'producto') return [fila[col] || ''];
  if (col === 'fecha' || col === 'entrega') return [fila[col] ? formatDia(fila[col]) : '—'];
  if (col === 'precio' || col === 'precio1' || col === 'subtotal') {
    return [formatPrecio(fila[col]), String(fila[col] ?? '')];
  }
  return [formatCantidad(fila[col]), String(fila[col] ?? '')];
}

function valorColumna(fila, col) {
  return textosColumna(fila, col)[0] || '—';
}

function coincideFiltroColumna(fila, col, q) {
  const elegido = fold(q);
  if (!elegido) return true;
  return fold(valorColumna(fila, col)) === elegido;
}

function leerFiltrosColumna(query) {
  const filtros = {};
  COLUMNAS_FILTRO.forEach((col) => {
    const valor = String((query && query[`f_${col}`]) || '').trim().slice(0, 400);
    if (valor) filtros[col] = valor;
  });
  return filtros;
}

function valoresFiltroPendiente(filas, q, filtros) {
  const valores = {};
  COLUMNAS_FILTRO.forEach((col) => {
    const otros = { ...filtros };
    delete otros[col];
    const base = filtrarPendiente(filas, q, otros);
    const vistos = new Map();
    base.forEach((fila) => {
      const texto = valorColumna(fila, col);
      const clave = fold(texto);
      if (!vistos.has(clave)) vistos.set(clave, texto);
    });
    if (filtros[col] && !vistos.has(fold(filtros[col]))) vistos.set(fold(filtros[col]), filtros[col]);
    const numerica = !COLUMNAS_TEXTO.includes(col);
    valores[col] = [...vistos.values()].sort((a, b) => {
      if (col === 'fecha' || col === 'entrega') {
        const clave = (texto) => {
          const partes = String(texto).match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
          return partes ? `${partes[3]}-${partes[2]}-${partes[1]}` : '';
        };
        const ca = clave(a);
        const cb = clave(b);
        if (ca !== cb) return ca.localeCompare(cb);
      }
      if (numerica) {
        const na = Number(String(a).replace(/\./g, '').replace(',', '.'));
        const nb = Number(String(b).replace(/\./g, '').replace(',', '.'));
        if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
      }
      return String(a).localeCompare(String(b), 'es', { sensitivity: 'base', numeric: true });
    });
  });
  return valores;
}

function filtrarPendiente(filas, q, filtros) {
  const terminos = terminosBusqueda(q);
  return (filas || []).filter((fila) => {
    if (terminos.length) {
      const coincideBuscador = terminos.every((termino) => {
        if (!termino.prefijo) return coincideBusqueda(fila.texto, [termino]);
        const inicio = fold(termino.texto);
        return [fila.numero, fila.cliente, fila.producto, fila.fecha ? formatDia(fila.fecha) : '', fila.entrega ? formatDia(fila.entrega) : ''].some((campo) => fold(campo).startsWith(inicio));
      });
      if (!coincideBuscador) return false;
    }
    return COLUMNAS_FILTRO.every((col) => !filtros[col] || coincideFiltroColumna(fila, col, filtros[col]));
  });
}

function redondoCantidad(valor) {
  return Math.round((Number(valor) || 0) * 1000) / 1000;
}

async function listarPendienteEntrega() {
  const ids = await idsOrdenesVenta();
  const [ventas, lineasPorOrden, locales, genericos, productos] = await Promise.all([
    leerVentasPorIds(ids),
    leerLineasDeVentas(ids),
    OrdenVenta.find({ odooId: { $in: ids } }).select('odooId lineasUno').lean(),
    ProductoGenerico.find({}).select('productoId nombre').lean(),
    ProductoStock.find({}).select('odooId nombre').lean(),
  ]);
  const unosPorOrden = new Map(locales.map((orden) => [Number(orden.odooId), orden.lineasUno || []]));
  const nombresSputnik = new Map(productos.map((item) => [Number(item.odooId), String(item.nombre || '').trim()]));
  const idsGenericos = new Set(genericos.map((item) => Number(item.productoId)).filter(Boolean));
  const nombresGenericos = new Set(genericos.map((item) => fold(item.nombre)).filter(Boolean));
  const filas = [];

  ventas.forEach((orden) => {
    if (orden.estado !== 'sale') return;
    const unos = new Map((unosPorOrden.get(Number(orden.id)) || []).map((fila) => [Number(fila.lineaId), fila]));
    (lineasPorOrden.get(orden.id) || []).forEach((linea) => {
      if (!linea || linea.tipo || !linea.productoId) return;
      const cantidad = redondoCantidad(linea.cantidad);
      const hecho = redondoCantidad(linea.entregada);
      const pendiente = redondoCantidad(linea.porEntregar);
      if (!(pendiente > 0.0001)) return;
      const guardada = unos.get(Number(linea.id));
      const unoPorc = guardada && Number.isFinite(Number(guardada.unoPorc)) ? Number(guardada.unoPorc) : 100;
      const subtotalLinea = Number(linea.subtotal) || 0;
      const precio1 = Math.round(subtotalLinea * unoPorc) / 100;
      const precio2 = Math.round(subtotalLinea * (100 - unoPorc)) / 100;
      const fecha = orden.fecha || null;
      const entrega = orden.entrega || null;
      const nombreLinea = linea.producto || '';
      const producto = nombresSputnik.get(Number(linea.productoId)) || nombreLinea;
      filas.push({
        ordenId: orden.id,
        numero: orden.numero || '',
        cliente: orden.cliente || '',
        clienteId: Number(orden.clienteId) || 0,
        titulo: orden.titulo || '',
        fecha,
        entrega,
        fechaMs: fecha ? new Date(fecha).getTime() : 0,
        entregaMs: entrega ? new Date(entrega).getTime() : 0,
        lineaId: Number(linea.id) || 0,
        productoId: Number(linea.productoId),
        producto,
        nombreLinea,
        detalle: linea.detalle || '',
        generico: idsGenericos.has(Number(linea.productoId)) || nombresGenericos.has(fold(producto)) || nombresGenericos.has(fold(nombreLinea)),
        cantidad,
        despachado: hecho,
        pendiente,
        precio: Number(linea.precio) || 0,
        descuento: Number(linea.descuento) || 0,
        precio1,
        subtotal: Math.round((precio1 + precio2) * 100) / 100,
        texto: [orden.numero, orden.cliente, orden.titulo, producto, nombreLinea, fecha ? formatDia(fecha) : '', entrega ? formatDia(entrega) : ''].filter(Boolean).join(' '),
      });
    });
  });
  return filas;
}

function fechaOdoo(valor) {
  if (!valor || valor === false) return null;
  const s = String(valor).trim();
  const dia = s.match(/^(\d{4}-\d{2}-\d{2})$/);
  const fecha = dia ? new Date(`${dia[1]}T12:00:00Z`) : new Date(`${s.replace(' ', 'T')}Z`);
  return Number.isNaN(fecha.getTime()) ? null : fecha;
}

function comprasVacias() {
  return {
    sinRecibir: { cantidad: 0, ordenes: [] },
    tramite: { cantidad: 0, ordenes: [] },
  };
}

function sumarCompra(destino, cantidad, numero, fecha) {
  destino.cantidad = redondoCantidad(destino.cantidad + cantidad);
  const clave = `${numero}|${fecha ? fecha.getTime() : ''}`;
  if (!destino.claves) destino.claves = new Set();
  if (destino.claves.has(clave)) return;
  destino.claves.add(clave);
  destino.ordenes.push({ numero, fecha });
}

function ordenarCompras(dato) {
  dato.ordenes.sort((a, b) => {
    const fa = a.fecha ? a.fecha.getTime() : Number.MAX_SAFE_INTEGER;
    const fb = b.fecha ? b.fecha.getTime() : Number.MAX_SAFE_INTEGER;
    if (fa !== fb) return fa - fb;
    return String(a.numero || '').localeCompare(String(b.numero || ''), 'es', { sensitivity: 'base', numeric: true });
  });
  delete dato.claves;
}

function textoOrdenesCompra(ordenes) {
  return (ordenes || []).map((orden) => {
    const fecha = orden.fecha ? formatDia(orden.fecha) : '';
    return fecha ? `${orden.numero} ${fecha}` : (orden.numero || '—');
  }).join(', ');
}

function aplicarLineaCompra(mapa, productoId, estado, cantidad, recibida, numero, fecha) {
  const id = Number(productoId);
  const falta = redondoCantidad((Number(cantidad) || 0) - (Number(recibida) || 0));
  if (!id || !(falta > 0.0001) || !numero) return;
  if (!mapa.has(id)) mapa.set(id, comprasVacias());
  const compras = mapa.get(id);
  if (estado === 'purchase' || estado === 'done') sumarCompra(compras.sinRecibir, falta, numero, fecha);
  else if (estado === 'draft' || estado === 'sent') sumarCompra(compras.tramite, falta, numero, fecha);
}

function cerrarCompras(mapa) {
  mapa.forEach((compras) => {
    ordenarCompras(compras.sinRecibir);
    ordenarCompras(compras.tramite);
  });
  return mapa;
}

async function comprasVivas(ids) {
  const uid = await sesion();
  const lineas = [];
  for (let i = 0; i < ids.length; i += 80) {
    const lote = ids.slice(i, i + 80);
    let offset = 0;
    for (;;) {
      const parte = await ejecutar(uid, 'purchase.order.line', 'search_read', [[
        ['product_id', 'in', lote],
        ['order_id.state', 'in', ['draft', 'sent', 'purchase', 'done']],
      ]], {
        fields: ['product_id', 'product_qty', 'qty_received', 'order_id', 'display_type'],
        limit: 200,
        offset,
        context: { lang: 'es_419' },
      });
      lineas.push(...(parte || []));
      if (!parte || parte.length < 200) break;
      offset += parte.length;
    }
  }
  const ordenIds = [...new Set(lineas.map((linea) => (Array.isArray(linea.order_id) ? Number(linea.order_id[0]) : 0)).filter(Boolean))];
  const pedidos = [];
  for (let i = 0; i < ordenIds.length; i += 80) {
    const lote = ordenIds.slice(i, i + 80);
    const parte = await ejecutar(uid, 'purchase.order', 'read', [lote], {
      fields: ['name', 'state', 'date_planned'],
      context: { lang: 'es_419' },
    });
    pedidos.push(...(parte || []));
  }
  const porOrden = new Map(pedidos.map((pedido) => [pedido.id, pedido]));
  const mapa = new Map();
  lineas.forEach((linea) => {
    if (linea.display_type && linea.display_type !== false) return;
    const ordenId = Array.isArray(linea.order_id) ? Number(linea.order_id[0]) : 0;
    const pedido = porOrden.get(ordenId);
    if (!pedido) return;
    const productoId = Array.isArray(linea.product_id) ? linea.product_id[0] : null;
    aplicarLineaCompra(
      mapa,
      productoId,
      pedido.state,
      linea.product_qty,
      linea.qty_received,
      pedido.name,
      fechaOdoo(pedido.date_planned)
    );
  });
  return cerrarCompras(mapa);
}

async function comprasLocales(ids) {
  const ordenes = await OrdenCompra.find({
    estado: { $in: ['draft', 'sent', 'purchase', 'done'] },
    'lineas.productoId': { $in: ids },
  }).select('numero estado llegada lineas.productoId lineas.cantidad lineas.recibida lineas.tipo').lean();
  const mapa = new Map();
  ordenes.forEach((orden) => {
    (orden.lineas || []).forEach((linea) => {
      if (linea.tipo) return;
      aplicarLineaCompra(mapa, linea.productoId, orden.estado, linea.cantidad, linea.recibida, orden.numero, orden.llegada || null);
    });
  });
  return cerrarCompras(mapa);
}

async function comprasPendientes(ids) {
  const limpios = [...new Set((ids || []).map(Number).filter(Boolean))];
  if (!limpios.length) return new Map();
  try {
    return await comprasVivas(limpios);
  } catch (err) {
    return comprasLocales(limpios);
  }
}

async function aplicarComprasPendientes(filas) {
  const mapa = await comprasPendientes((filas || []).map((fila) => fila.productoId));
  (filas || []).forEach((fila) => {
    const compras = mapa.get(Number(fila.productoId)) || comprasVacias();
    fila.compradoSinRecibir = compras.sinRecibir;
    fila.tramiteCompras = compras.tramite;
  });
  return filas;
}

async function aplicarComprasAGrupos(grupos) {
  const mapa = await comprasPendientes((grupos || []).map((grupo) => grupo.productoId));
  (grupos || []).forEach((grupo) => {
    const compras = mapa.get(Number(grupo.productoId)) || comprasVacias();
    grupo.compradoSinRecibir = compras.sinRecibir;
    grupo.tramiteCompras = compras.tramite;
  });
  return grupos;
}

function claveProducto(fila) {
  if (fila.generico) return `g:${fold(fila.detalle || fila.producto)}`;
  if (fila.productoId) return `p:${fila.productoId}`;
  return `n:${fold(fila.producto)}`;
}

function nombreGrupo(fila) {
  if (fila.generico) {
    const detalle = String(fila.detalle || '').trim();
    if (detalle) return detalle;
  }
  return fila.producto || '';
}

function agruparResumenPendiente(filas) {
  const grupos = new Map();
  (filas || []).forEach((fila) => {
    const clave = claveProducto(fila);
    if (!grupos.has(clave)) {
      grupos.set(clave, {
        productoId: fila.productoId || null,
        producto: nombreGrupo(fila),
        generico: Boolean(fila.generico),
        cantidad: 0,
        despachado: 0,
        pendiente: 0,
        epc: 0,
        epcOrdenes: [],
        detalles: [],
      });
    }
    const grupo = grupos.get(clave);
    if (!grupo.producto) grupo.producto = nombreGrupo(fila);
    grupo.cantidad = redondoCantidad(grupo.cantidad + (Number(fila.cantidad) || 0));
    grupo.despachado = redondoCantidad(grupo.despachado + (Number(fila.despachado) || 0));
    grupo.pendiente = redondoCantidad(grupo.pendiente + (Number(fila.pendiente) || 0));
    grupo.epc = Number(fila.epc) || 0;
    grupo.epcOrdenes = fila.epcOrdenes || [];
    grupo.detalles.push({
      lineaId: Number(fila.lineaId) || 0,
      numero: fila.numero || '',
      cliente: fila.cliente || '',
      titulo: fila.titulo || '',
      nombreLinea: fila.nombreLinea || '',
      detalle: fila.detalle || '',
      fecha: fila.fecha || null,
      entrega: fila.entrega || null,
      cantidad: Number(fila.cantidad) || 0,
      despachado: Number(fila.despachado) || 0,
      pendiente: Number(fila.pendiente) || 0,
      clienteId: Number(fila.clienteId) || 0,
      epc: Number(fila.epc) || 0,
    });
  });
  const lista = [...grupos.values()];
  lista.forEach((grupo) => {
    grupo.detalles.sort((a, b) => {
      const orden = String(a.numero || '').localeCompare(String(b.numero || ''), 'es', { sensitivity: 'base', numeric: true });
      if (orden) return orden;
      return (a.lineaId || 0) - (b.lineaId || 0);
    });
  });
  lista.sort((a, b) => String(a.producto || '').localeCompare(String(b.producto || ''), 'es', { sensitivity: 'base', numeric: true }));
  return lista;
}

function idsLineaPendiente(body) {
  const crudo = body && body.linea;
  const lista = Array.isArray(crudo) ? crudo : (crudo == null || crudo === '' ? [] : [crudo]);
  const ids = [];
  const vistos = new Set();
  lista.forEach((valor) => {
    const id = Number(valor);
    if (!Number.isInteger(id) || id <= 0 || vistos.has(id)) return;
    vistos.add(id);
    ids.push(id);
  });
  return ids.slice(0, 800);
}

module.exports = {
  listarPendienteEntrega,
  filtrarPendiente,
  leerFiltrosColumna,
  valoresFiltroPendiente,
  agruparResumenPendiente,
  idsLineaPendiente,
  aplicarComprasPendientes,
  aplicarComprasAGrupos,
  textoOrdenesCompra,
  COLUMNAS_FILTRO,
};
