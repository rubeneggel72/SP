const OrdenVenta = require('../models/OrdenVenta');
const OperacionStock = require('../models/OperacionStock');
const ProductoGenerico = require('../models/ProductoGenerico');
const { formatCantidad, formatPrecio, formatDia } = require('./format');
const { terminosBusqueda, fold, coincideBusqueda } = require('./texto');

const COLUMNAS_FILTRO = ['numero', 'cliente', 'fecha', 'entrega', 'producto', 'cantidad', 'precio', 'descuento', 'precio1', 'subtotal', 'despachado', 'pendiente'];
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
    .select('odooId numero cliente titulo fecha entrega lineas lineasUno despachos')
    .lean();
  const entregas = [];
  ordenes.forEach((orden) => (orden.despachos || []).forEach((item) => {
    if (item.entregaOdooId) entregas.push(Number(item.entregaOdooId));
  }));
  const operaciones = entregas.length
    ? await OperacionStock.find({ odooId: { $in: [...new Set(entregas)] } }).select('odooId estado').lean()
    : [];
  const cancelados = new Set(operaciones.filter((op) => op.estado === 'cancel').map((op) => Number(op.odooId)));
  const genericos = await ProductoGenerico.find({}).select('productoId nombre').lean();
  const idsGenericos = new Set(genericos.map((item) => Number(item.productoId)).filter(Boolean));
  const nombresGenericos = new Set(genericos.map((item) => fold(item.nombre)).filter(Boolean));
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
      const entrega = orden.entrega || null;
      filas.push({
        ordenId: orden.odooId,
        numero: orden.numero || '',
        cliente: orden.cliente || '',
        titulo: orden.titulo || '',
        fecha,
        entrega,
        fechaMs: fecha ? new Date(fecha).getTime() : 0,
        entregaMs: entrega ? new Date(entrega).getTime() : 0,
        lineaId: Number(linea.id) || 0,
        productoId: Number(linea.productoId),
        producto: linea.producto || '',
        detalle: linea.detalle || '',
        generico: idsGenericos.has(Number(linea.productoId)) || nombresGenericos.has(fold(linea.producto)),
        cantidad,
        despachado: hecho,
        pendiente,
        precio: Number(linea.precio) || 0,
        descuento: Number(linea.descuento) || 0,
        precio1,
        subtotal: Math.round((precio1 + precio2) * 100) / 100,
        texto: [orden.numero, orden.cliente, orden.titulo, linea.producto, fecha ? formatDia(fecha) : '', entrega ? formatDia(entrega) : ''].filter(Boolean).join(' '),
      });
    });
  });
  return filas;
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
        detalles: [],
      });
    }
    const grupo = grupos.get(clave);
    if (!grupo.producto) grupo.producto = nombreGrupo(fila);
    grupo.cantidad = redondoCantidad(grupo.cantidad + (Number(fila.cantidad) || 0));
    grupo.despachado = redondoCantidad(grupo.despachado + (Number(fila.despachado) || 0));
    grupo.pendiente = redondoCantidad(grupo.pendiente + (Number(fila.pendiente) || 0));
    grupo.detalles.push({
      lineaId: Number(fila.lineaId) || 0,
      numero: fila.numero || '',
      cliente: fila.cliente || '',
      titulo: fila.titulo || '',
      detalle: fila.detalle || '',
      fecha: fila.fecha || null,
      entrega: fila.entrega || null,
      cantidad: Number(fila.cantidad) || 0,
      despachado: Number(fila.despachado) || 0,
      pendiente: Number(fila.pendiente) || 0,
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
  COLUMNAS_FILTRO,
};
