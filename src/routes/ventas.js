const express = require('express');
const { asyncRoute } = require('../lib/asyncRoute');
const { requireAlgunaSeccion } = require('../middleware/auth');
const { avisar } = require('../lib/flash');
const { terminarActualizacion } = require('../lib/actualizar');
const { pageNum, paginar } = require('../lib/paginacion');
const { clip, formatDia, formatCantidad, formatPrecio } = require('../lib/format');
const { anotar, listar } = require('../lib/actividadCotizacion');
const { leerChatter, publicarChatter } = require('../lib/chatter');
const { leerAdjuntosOdoo, bajarAdjuntoOdoo, subirAdjuntoOdoo, borrarAdjuntoOdoo, enviarAdjunto } = require('../lib/adjuntos');
const { recibirAdjunto } = require('../lib/subirAdjunto');
const { terminosBusqueda, fold, coincideBusqueda } = require('../lib/texto');
const {
  leerVentasLocal,
  sincronizarVentas,
  asegurarVentasAlDia,
  leerOrden,
  guardarOrden,
  quitarProductoDeVenta,
  crearCotizacion,
  accionOrden,
  eliminarOrden,
  buscarClientes,
  buscarProductos,
  marcaDeLinea,
  CONDICIONES_VENTA,
} = require('../lib/ventas');
const { resumenMovimientos, fabricacionAbierta, despacharVenta, asegurarStock } = require('../lib/stock');
const { leerContactos, sincronizarContactos } = require('../lib/contactos');
const { crearProyectoOrden, eliminarProyectoOrden, nombreProyectoOrden } = require('../lib/proyectos');
const OperacionStock = require('../models/OperacionStock');
const ProductoStock = require('../models/ProductoStock');
const ProductoGenerico = require('../models/ProductoGenerico');
const DespieceGenerico = require('../models/DespieceGenerico');
const OrdenManufactura = require('../models/OrdenManufactura');
const OrdenVenta = require('../models/OrdenVenta');
const Captura = require('../models/Captura');
const { puedeAbrirCaptura, puedeAsignarRemito, listarRemitosParaAsignar, asignarRemitoAOrden, quitarRemitoDeOrden, remitosDeOrden } = require('../lib/capturas');
const CompraForzada = require('../models/CompraForzada');
const { volcarForzadas, fraseVolcado, retirarForzada, retirarVenta } = require('../lib/comprasKm');
const { comprasPorProducto } = require('../lib/materialesCompra');
const { veSeccion } = require('../lib/navVisibilidad');
const { generarPdfCotizacion } = require('../lib/pdfCotizacion');
const User = require('../models/User');
const { estadoSesion } = require('../lib/botWhatsappSesion');
const { enviarDocumento, enviarTexto } = require('../lib/botWhatsappApi');
const { guardarMensajeBot, telefonoDeUsuario } = require('../lib/botWhatsapp');
const { registrarExpedicion } = require('../lib/expedicion');
const { cotizacionOficial } = require('../lib/dolar');
const { listarPendienteEntrega, filtrarPendiente, leerFiltrosColumna, valoresFiltroPendiente, agruparResumenPendiente, idsLineaPendiente, aplicarComprasPendientes, aplicarComprasAGrupos } = require('../lib/pendienteEntrega');
const { aplicarEpcPendiente } = require('../lib/epc');
const { generarPdfResumenPendiente } = require('../lib/pdfResumenPendiente');
const { generarExcelPendiente } = require('../lib/excelPendiente');
const { cobrosDeOrdenes } = require('../lib/clientesAdmin');

function idVenta(valor) {
  const id = Number(valor);
  if (!Number.isInteger(id) || id <= 0) return null;
  return id;
}

function mensajeError(err, respaldo) {
  const texto = err && err.status ? err.message : respaldo;
  return String(texto || respaldo).replace(/\s+/g, ' ').trim().slice(0, 400);
}

function cantidadForzar(valor) {
  const s = String(valor ?? '').trim();
  if (!s) return null;
  let limpio = s.replace(/\s/g, '');
  if (limpio.includes(',') && limpio.includes('.')) limpio = limpio.replace(/\./g, '').replace(',', '.');
  else if (limpio.includes(',')) limpio = limpio.replace(',', '.');
  const n = Number(limpio);
  if (!Number.isFinite(n) || n <= 0 || n > 1e9) return null;
  return Math.round(n * 1000) / 1000;
}

const ESTADOS_DESPACHO = {
  'por-completar': 'Por completar',
  parcial: 'Parcial',
  completado: 'Completado',
};

function estadoDespachoDe(lineas, despachos, cancelados) {
  const hechos = new Map();
  (despachos || []).forEach((item) => {
    if (cancelados && cancelados.has(Number(item.entregaOdooId))) return;
    const lineaId = Number(item.lineaId);
    const cant = Number(item.cantidad) || 0;
    if (!lineaId || cant <= 0) return;
    hechos.set(lineaId, Math.round(((hechos.get(lineaId) || 0) + cant) * 1000) / 1000);
  });
  const propias = (lineas || []).filter((linea) => !linea.tipo && linea.productoId && Number(linea.cantidad) > 0);
  if (!propias.length) return 'por-completar';
  let alguna = false;
  let todas = true;
  propias.forEach((linea) => {
    const total = Math.round((Number(linea.cantidad) || 0) * 1000) / 1000;
    const hecho = hechos.get(Number(linea.id)) || 0;
    if (hecho > 0.0001) alguna = true;
    if (total - hecho > 0.0001) todas = false;
  });
  if (todas) return 'completado';
  if (alguna) return 'parcial';
  return 'por-completar';
}

async function guardarEstadoDespacho(odooId, lineas) {
  const doc = await OrdenVenta.findOne({ odooId: Number(odooId) }).select('lineas despachos estadoDespacho').lean();
  if (!doc) return 'por-completar';
  const ids = [...new Set((doc.despachos || []).map((item) => Number(item.entregaOdooId)).filter(Boolean))];
  const operaciones = ids.length
    ? await OperacionStock.find({ odooId: { $in: ids } }).select('odooId estado').lean()
    : [];
  const cancelados = new Set(operaciones.filter((op) => op.estado === 'cancel').map((op) => op.odooId));
  const estado = estadoDespachoDe(lineas || doc.lineas, doc.despachos, cancelados);
  if (doc.estadoDespacho !== estado) {
    await OrdenVenta.updateOne({ odooId: Number(odooId) }, { $set: { estadoDespacho: estado } });
  }
  return estado;
}

async function marcarEstadoDespacho(lista) {
  const ids = lista.map((venta) => Number(venta.id)).filter(Boolean);
  if (!ids.length) return;
  const docs = await OrdenVenta.find({ odooId: { $in: ids } }).select('odooId lineas despachos estadoDespacho').lean();
  const porId = new Map(docs.map((doc) => [doc.odooId, doc]));
  const entregas = [];
  docs.forEach((doc) => (doc.despachos || []).forEach((item) => {
    if (item.entregaOdooId) entregas.push(Number(item.entregaOdooId));
  }));
  const operaciones = entregas.length
    ? await OperacionStock.find({ odooId: { $in: [...new Set(entregas)] } }).select('odooId estado').lean()
    : [];
  const cancelados = new Set(operaciones.filter((op) => op.estado === 'cancel').map((op) => op.odooId));
  const writes = [];
  lista.forEach((venta) => {
    const doc = porId.get(Number(venta.id));
    const estado = doc ? estadoDespachoDe(doc.lineas, doc.despachos, cancelados) : 'por-completar';
    venta.estadoDespacho = estado;
    venta.estadoDespachoEtiqueta = ESTADOS_DESPACHO[estado];
    if (doc && doc.estadoDespacho !== estado) {
      writes.push({ updateOne: { filter: { odooId: doc.odooId }, update: { $set: { estadoDespacho: estado } } } });
    }
  });
  if (writes.length) await OrdenVenta.bulkWrite(writes, { ordered: false });
}

const PAGE_SIZE = 20;
const ORDEN = {
  numero: (venta) => venta.numero,
  fecha: (venta) => venta.fechaMs,
  entrega: (venta) => venta.entregaMs,
  vendedor: (venta) => venta.vendedor,
  cliente: (venta) => venta.cliente,
  titulo: (venta) => venta.titulo,
  total: (venta) => venta.total,
  estado: (venta) => venta.estadoEtiqueta,
  equipo: (venta) => (venta.equipo ? 1 : 0),
  despacho: (venta) => venta.estadoDespachoEtiqueta || '',
};
const NUMERICAS = new Set(['fecha', 'entrega', 'total', 'equipo']);

function comparar(col, dir) {
  const valor = ORDEN[col] || ORDEN.numero;
  const numerica = NUMERICAS.has(col);
  return (a, b) => {
    const va = valor(a);
    const vb = valor(b);
    const vacioA = va == null || va === '';
    const vacioB = vb == null || vb === '';
    if (vacioA && vacioB) return 0;
    if (vacioA) return 1;
    if (vacioB) return -1;
    const cmp = numerica
      ? Number(va) - Number(vb)
      : String(va).localeCompare(String(vb), 'es', { sensitivity: 'base', numeric: true });
    return dir === 'desc' ? -cmp : cmp;
  };
}

const ESTADOS_MO = {
  'sin-comenzar': 'Sin comenzar',
  comenzado: 'En proceso',
  pausado: 'Pausado',
  completado: 'Completado',
  'completo-parcial': 'Completo parcial',
  anulado: 'Anulado',
};

function ultimoEstadoMo(orden) {
  const lista = (orden && orden.estadosProduccion) || [];
  return lista.slice().sort((a, b) => new Date(b.creadoEn || 0) - new Date(a.creadoEn || 0))[0] || null;
}

async function despiecesDeVenta(ventaId, lineas) {
  const ids = lineas.map((linea) => Number(linea.id)).filter(Boolean);
  const mapa = new Map();
  if (!ids.length) return mapa;
  const docs = await DespieceGenerico.find({ ventaId, lineaId: { $in: ids } }).lean();
  const moIds = [...new Set(docs.flatMap((doc) => (doc.lineas || []).map((linea) => Number(linea.ordenOdooId))).filter(Boolean))];
  const ordenes = moIds.length
    ? await OrdenManufactura.find({ odooId: { $in: moIds } })
      .select('odooId referencia fechaEstimadaInicio fechaEstimada estadosProduccion')
      .lean()
    : [];
  const porMo = new Map(ordenes.map((orden) => [orden.odooId, orden]));
  docs.forEach((doc) => {
    mapa.set(Number(doc.lineaId), (doc.lineas || []).map((linea) => {
      const orden = linea.ordenOdooId ? porMo.get(Number(linea.ordenOdooId)) : null;
      const estado = ultimoEstadoMo(orden);
      return {
        cantidadTexto: formatCantidad(linea.cantidad),
        nombre: linea.nombre || '',
        productoId: linea.productoId,
        descripcion: linea.descripcion || '',
        autorNombre: linea.autorNombre || '',
        autorAvatar: linea.autorAvatar || '',
        ordenOdooId: orden ? orden.odooId : null,
        ordenMongoId: orden ? String(orden._id) : '',
        referencia: orden ? orden.referencia || '' : '',
        inicioTexto: orden && orden.fechaEstimadaInicio ? formatDia(orden.fechaEstimadaInicio) : '',
        finTexto: orden && orden.fechaEstimada ? formatDia(orden.fechaEstimada) : '',
        estadoEtiqueta: estado ? (ESTADOS_MO[estado.estado] || estado.estado) : '',
        estadoClase: estado ? estado.estado : '',
      };
    }));
  });
  return mapa;
}

function sectorPedido(user, desde) {
  if (desde === 'ingenieria' && veSeccion(user, 'ingenieria')) return 'ingenieria';
  if (desde === 'compras' && veSeccion(user, 'compras')) return 'compras';
  if (desde === 'produccion' && (veSeccion(user, 'produccion') || veSeccion(user, 'manufactura'))) return 'produccion';
  if (desde === 'expedicion' && veSeccion(user, 'stock')) return 'expedicion';
  if (desde === 'administracion' && veSeccion(user, 'administracion')) return 'administracion';
  return '';
}

function leerCantidadDespacho(valor) {
  const s = String(valor ?? '').trim();
  if (!s) return null;
  let limpio = s.replace(/\s/g, '');
  if (limpio.includes(',') && limpio.includes('.')) limpio = limpio.replace(/\./g, '').replace(',', '.');
  else if (limpio.includes(',')) limpio = limpio.replace(',', '.');
  const n = Number(limpio);
  if (!Number.isFinite(n) || n <= 0 || n > 1e6) return null;
  return Math.round(n * 1000) / 1000;
}

async function despachadoPorLinea(odooId) {
  const doc = await OrdenVenta.findOne({ odooId }).select('despachos').lean();
  const lista = (doc && doc.despachos) || [];
  const ids = [...new Set(lista.map((item) => Number(item.entregaOdooId)).filter(Boolean))];
  const operaciones = ids.length
    ? await OperacionStock.find({ odooId: { $in: ids } }).select('odooId estado').lean()
    : [];
  const cancelados = new Set(operaciones.filter((op) => op.estado === 'cancel').map((op) => op.odooId));
  const mapa = new Map();
  lista.forEach((item) => {
    if (cancelados.has(Number(item.entregaOdooId))) return;
    const id = Number(item.lineaId);
    const cant = Number(item.cantidad) || 0;
    if (!id || cant <= 0) return;
    mapa.set(id, Math.round(((mapa.get(id) || 0) + cant) * 1000) / 1000);
  });
  return mapa;
}

function accesoVentas(req, res) {
  const pedido = String((req.query && req.query.desde) || '');
  const sector = sectorPedido(req.session.user, pedido);
  if (pedido && !sector) {
    res.status(403).render('error', { title: 'Acceso denegado', mensaje: 'Esta sección no está habilitada para tu rol.' });
    return null;
  }
  if (!sector && !veSeccion(req.session.user, 'ventas') && !veSeccion(req.session.user, 'ordenesVenta')) {
    res.status(403).render('error', { title: 'Acceso denegado', mensaje: 'Esta sección no está habilitada para tu rol.' });
    return null;
  }
  return sector;
}

const router = express.Router();

const MENSAJES_ACCION = {
  confirmar: 'Se aprobó la cotización y pasó a orden de venta.',
  cancelar: 'Se canceló.',
  borrador: 'Volvió a cotización.',
};

router.post('/ventas/actualizar', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  try {
    const resumen = await sincronizarVentas();
    avisar(req, 'ok', resumen.mensaje);
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudieron sincronizar las ventas.'));
  }
  return terminarActualizacion(req, res, '/ventas');
}));

router.get('/ventas/clientes', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  try {
    res.json(await buscarClientes(req.query.q));
  } catch (err) {
    res.status(err.status || 502).json([]);
  }
}));

router.get('/ventas/productos', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  try {
    res.json(await buscarProductos(req.query.q));
  } catch (err) {
    res.status(err.status || 502).json([]);
  }
}));

router.get('/ventas/producto-iva', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  const id = Number(req.query.id);
  if (!Number.isInteger(id) || id <= 0) return res.json({ iva: 21 });
  const producto = await ProductoStock.findOne({ odooId: id }).select('iva').lean();
  return res.json({ iva: producto && producto.iva != null ? Number(producto.iva) : 21 });
}));

function volverEleccion(valor) {
  const texto = String(valor || '').split('#')[0];
  const corte = texto.indexOf('?');
  const ruta = corte === -1 ? texto : texto.slice(0, corte);
  const consulta = corte === -1 ? '' : texto.slice(corte + 1);
  if (ruta !== '/ventas/nueva' && !/^\/ventas\/\d+$/.test(ruta)) return '/ventas';
  const destino = new URLSearchParams(consulta).get('destino');
  if (destino && /^[a-z0-9-]+$/.test(destino)) return `${ruta}?destino=${destino}`;
  return ruta;
}

function compararTexto(dir) {
  return (a, b) => {
    const va = fold(a);
    const vb = fold(b);
    if (!va && !vb) return 0;
    if (!va) return 1;
    if (!vb) return -1;
    const cmp = va.localeCompare(vb, 'es', { sensitivity: 'base', numeric: true });
    return dir === 'desc' ? -cmp : cmp;
  };
}

function urlEleccion(base, cambios, actual) {
  const params = new URLSearchParams();
  const q = Object.prototype.hasOwnProperty.call(cambios, 'q') ? cambios.q : actual.q;
  const col = cambios.col || actual.col;
  const dir = cambios.dir || actual.dir;
  const page = cambios.page || '';
  if (actual.volver) params.set('volver', actual.volver);
  if (q) params.set('q', q);
  if (!(col === actual.colDefecto && dir === 'asc')) {
    params.set('col', col);
    params.set('dir', dir);
  }
  if (page && page !== 1) params.set('page', String(page));
  const consulta = params.toString();
  return consulta ? `${base}?${consulta}` : base;
}

router.get('/ventas/elegir-clientes', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  const volver = volverEleccion(req.query.volver);
  const q = String(req.query.q || '');
  const columnas = {
    nombre: (fila) => fila.nombre,
    ciudad: (fila) => fila.ciudad,
    telefono: (fila) => fila.telefono,
    email: (fila) => fila.email,
    empresa: (fila) => fila.empresa,
  };
  const col = Object.prototype.hasOwnProperty.call(columnas, req.query.col) ? req.query.col : 'nombre';
  const dir = req.query.dir === 'desc' ? 'desc' : 'asc';
  let aviso = '';
  let contactos = [];
  try {
    contactos = await leerContactos();
    if (!contactos.length) {
      await sincronizarContactos();
      contactos = await leerContactos();
    }
  } catch (err) {
    aviso = mensajeError(err, 'No se pudieron leer los clientes.');
    try { contactos = await leerContactos(); } catch (lectura) { contactos = []; }
  }
  const terminos = terminosBusqueda(q);
  const lista = contactos.filter((contacto) => {
    if (!contacto.cliente) return false;
    if (!terminos.length) return true;
    return coincideBusqueda(contacto.texto, terminos);
  });
  lista.sort((a, b) => compararTexto(dir)(columnas[col](a), columnas[col](b)));
  const paginas = Math.max(1, Math.ceil(lista.length / 40));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const paginaLista = lista.slice((pagina - 1) * 40, pagina * 40);
  const actual = { q, col, dir, volver, colDefecto: 'nombre' };
  const extra = { volver };
  if (!(col === 'nombre' && dir === 'asc')) {
    extra.col = col;
    extra.dir = dir;
  }
  return res.render('elegir-lista', {
    title: 'Clientes',
    seccion: 'ventas',
    accion: '/ventas/elegir-clientes',
    placeholder: 'nombre o ciudad',
    volver,
    q,
    col,
    dir,
    colDefecto: 'nombre',
    columnas: [
      { clave: 'nombre', etiqueta: 'Nombre' },
      { clave: 'ciudad', etiqueta: 'Ciudad' },
      { clave: 'telefono', etiqueta: 'Teléfono' },
      { clave: 'email', etiqueta: 'Correo' },
      { clave: 'empresa', etiqueta: 'Empresa' },
    ],
    filas: paginaLista.map((contacto) => ({
      nombre: contacto.nombre || '—',
      ciudad: contacto.ciudad || '—',
      telefono: contacto.telefono || '—',
      email: contacto.email || '—',
      empresa: contacto.empresa || '—',
      href: `${volver}?elegirCliente=${contacto.odooId}&clienteNombre=${encodeURIComponent(contacto.nombre || '')}`,
    })),
    total: lista.length,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q, extra),
    hrefColumna: (clave) => urlEleccion('/ventas/elegir-clientes', { col: clave, dir: col === clave && dir === 'asc' ? 'desc' : 'asc' }, actual),
    hrefLimpiar: urlEleccion('/ventas/elegir-clientes', { q: '' }, actual),
    aviso,
  });
}));

router.get('/ventas/elegir-productos', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  const volver = volverEleccion(req.query.volver);
  const q = String(req.query.q || '');
  const columnas = {
    codigo: (fila) => fila.codigo,
    nombre: (fila) => fila.nombre,
    categoria: (fila) => fila.categoria,
    unidad: (fila) => fila.unidad,
    precio: (fila) => fila.precio,
  };
  const col = Object.prototype.hasOwnProperty.call(columnas, req.query.col) ? req.query.col : 'codigo';
  const dir = req.query.dir === 'desc' ? 'desc' : 'asc';
  let aviso = '';
  let productos = [];
  try {
    await asegurarStock();
    productos = await ProductoStock.find({ activo: { $ne: false }, venta: { $ne: false } }).lean();
  } catch (err) {
    aviso = mensajeError(err, 'No se pudieron leer los productos.');
  }
  const terminos = terminosBusqueda(q);
  const lista = productos.filter((producto) => {
    if (!terminos.length) return true;
    return coincideBusqueda(producto.texto || `${producto.codigo} ${producto.nombre}`, terminos);
  });
  lista.sort((a, b) => {
    if (col === 'precio') {
      const cmp = (Number(a.precio) || 0) - (Number(b.precio) || 0);
      return dir === 'desc' ? -cmp : cmp;
    }
    return compararTexto(dir)(columnas[col](a), columnas[col](b));
  });
  const paginas = Math.max(1, Math.ceil(lista.length / 40));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const paginaLista = lista.slice((pagina - 1) * 40, pagina * 40);
  const actual = { q, col, dir, volver, colDefecto: 'codigo' };
  const extra = { volver };
  if (!(col === 'codigo' && dir === 'asc')) {
    extra.col = col;
    extra.dir = dir;
  }
  return res.render('elegir-lista', {
    title: 'Productos',
    seccion: 'ventas',
    accion: '/ventas/elegir-productos',
    placeholder: 'código o nombre',
    volver,
    q,
    col,
    dir,
    colDefecto: 'codigo',
    columnas: [
      { clave: 'codigo', etiqueta: 'Código' },
      { clave: 'nombre', etiqueta: 'Nombre' },
      { clave: 'categoria', etiqueta: 'Categoría' },
      { clave: 'unidad', etiqueta: 'Unidad' },
      { clave: 'precio', etiqueta: 'Precio', num: true },
    ],
    filas: paginaLista.map((producto) => {
      const nombre = producto.nombre || '';
      return {
        codigo: producto.codigo || '—',
        nombre: producto.nombre || '—',
        categoria: producto.categoria || '—',
        unidad: producto.unidad || '—',
        precio: producto.precio == null ? '—' : formatPrecio(producto.precio),
        href: `${volver}${volver.includes('?') ? '&' : '?'}elegirProducto=${producto.odooId}&productoNombre=${encodeURIComponent(nombre)}`,
      };
    }),
    total: lista.length,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q, extra),
    hrefColumna: (clave) => urlEleccion('/ventas/elegir-productos', { col: clave, dir: col === clave && dir === 'asc' ? 'desc' : 'asc' }, actual),
    hrefLimpiar: urlEleccion('/ventas/elegir-productos', { q: '' }, actual),
    aviso,
  });
}));

function datosNueva(body) {
  const productos = [].concat(body.lineaProducto || []);
  const ids = [].concat(body.lineaProductoId || []);
  const detalles = [].concat(body.lineaDetalle || []);
  const cantidades = [].concat(body.lineaCantidad || []);
  const precios = [].concat(body.lineaPrecio || []);
  const descuentos = [].concat(body.lineaDescuento || []);
  const lineas = productos.map((producto, i) => ({
    producto: String(producto || ''),
    productoId: String(ids[i] || ''),
    detalle: String(detalles[i] || ''),
    cantidad: String(cantidades[i] || '1'),
    precio: String(precios[i] || ''),
    descuento: String(descuentos[i] || ''),
  })).filter((linea) => linea.producto.trim());
  return {
    empresa: String(body.empresa || '').toLowerCase() === 'ec2' ? 'ec2' : 'ec',
    cliente: String(body.cliente || ''),
    clienteId: String(body.clienteId || ''),
    titulo: String(body.titulo || ''),
    entrega: String(body.entrega || ''),
    referencia: String(body.referencia || ''),
    vendedor: String(body.vendedor || ''),
    vendedores: [],
    plazo: String(body.plazo || ''),
    equipo: body.equipo === '1' || body.equipo === 'on',
    repuesto: body.repuesto === '1' || body.repuesto === 'on',
    requiereIngenieria: body.requiereIngenieria === '1' || body.requiereIngenieria === 'on',
    agregarFoto: body.agregarFoto === '1' || body.agregarFoto === 'on',
    producto: String(body.producto || ''),
    productoId: String(body.productoId || ''),
    cantidad: String(body.cantidad || '1'),
    precio: String(body.precio || ''),
    descuento: String(body.descuento || ''),
    detalle: String(body.detalle || ''),
    requiereIva: body.requiereIvaPresente === '1' ? (body.requiereIva === '1' || body.requiereIva === 'on') : true,
    lineas,
    clon: Boolean(lineas.length || body.referencia || body.plazo || body.vendedor),
    origen: '',
    condiciones: body.condiciones === '1' || body.condiciones === 'on',
    condicionesTexto: String(body.condicionesTexto || ''),
    condicionesDefecto: CONDICIONES_VENTA,
  };
}

router.get('/ventas/nueva', requireAlgunaSeccion(['ventas', 'ordenesVenta']), (req, res) => {
  res.render('venta-nueva', {
    title: 'Nueva cotización',
    seccion: 'ventas',
    datos: datosNueva({}),
  });
});

router.post('/ventas/nueva', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  try {
    const id = await crearCotizacion(req.body, req.session.user);
    try {
      await anotar(id, req.session.user.id, { venta: true, tipo: 'cambio', cambios: ['Creó la cotización.'] });
    } catch (anotacion) {
      console.error('No se pudo registrar la actividad de la venta.');
    }
    avisar(req, 'ok', 'Se creó la cotización.');
    return res.redirect(`/ventas/${id}`);
  } catch (err) {
    res.locals.flash = { tipo: 'error', mensaje: mensajeError(err, 'No se pudo crear la cotización.') };
    return res.render('venta-nueva', {
      title: 'Nueva cotización',
      seccion: 'ventas',
      datos: datosNueva(req.body || {}),
    });
  }
}));

const ORDEN_PENDIENTE = {
  numero: (fila) => fila.numero,
  cliente: (fila) => fila.cliente,
  fecha: (fila) => fila.fechaMs,
  entrega: (fila) => fila.entregaMs,
  producto: (fila) => fila.producto,
  cantidad: (fila) => fila.cantidad,
  precio: (fila) => fila.precio,
  descuento: (fila) => fila.descuento,
  precio1: (fila) => fila.precio1,
  subtotal: (fila) => fila.subtotal,
  despachado: (fila) => fila.despachado,
  pendiente: (fila) => fila.pendiente,
  epc: (fila) => fila.epc,
};

function compararPendiente(col, dir) {
  const leer = ORDEN_PENDIENTE[col] || ORDEN_PENDIENTE.numero;
  const signo = dir === 'asc' ? 1 : -1;
  return (a, b) => {
    const va = leer(a);
    const vb = leer(b);
    if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * signo;
    return String(va || '').localeCompare(String(vb || ''), 'es', { sensitivity: 'base', numeric: true }) * signo;
  };
}

router.get('/ventas/pendiente-entrega', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const col = Object.prototype.hasOwnProperty.call(ORDEN_PENDIENTE, req.query.col) ? req.query.col : 'numero';
  const dir = req.query.dir === 'asc' ? 'asc' : 'desc';
  const filtros = leerFiltrosColumna(req.query);
  const todas = await listarPendienteEntrega();
  try { await aplicarEpcPendiente(todas); } catch (err) { todas.forEach((fila) => { fila.epc = 0; fila.epcOrdenes = []; }); }
  const valores = valoresFiltroPendiente(todas, q, filtros);
  let filas = filtrarPendiente(todas, q, filtros);
  filas.sort(compararPendiente(col, dir));
  const total = filas.length;
  const paginas = Math.max(1, Math.ceil(total / 40));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const lista = filas.slice((pagina - 1) * 40, pagina * 40);
  const paramsLista = (cambios) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    Object.entries(filtros).forEach(([clave, valor]) => params.set(`f_${clave}`, valor));
    if (col !== 'numero' || dir !== 'desc' || cambios.col) {
      params.set('col', cambios.col || col);
      params.set('dir', cambios.dir || dir);
    }
    return params;
  };
  const hrefOrden = (clave, sentido) => {
    const params = paramsLista({ col: clave, dir: sentido });
    return `/ventas/pendiente-entrega?${params}`;
  };
  const hrefFiltro = (clave, valor) => {
    const params = paramsLista({});
    if (valor) params.set(`f_${clave}`, valor);
    else params.delete(`f_${clave}`);
    params.delete('page');
    return `/ventas/pendiente-entrega?${params}`;
  };
  const menuOrden = {};
  const menuFiltro = {};
  Object.keys(ORDEN_PENDIENTE).forEach((clave) => {
    menuOrden[clave] = { asc: hrefOrden(clave, 'asc'), desc: hrefOrden(clave, 'desc') };
    const mapa = { todos: hrefFiltro(clave, ''), valores: {} };
    (valores[clave] || []).forEach((valor) => { mapa.valores[valor] = hrefFiltro(clave, valor); });
    menuFiltro[clave] = mapa;
  });
  const extra = {};
  Object.entries(filtros).forEach(([clave, valor]) => { extra[`f_${clave}`] = valor; });
  if (col !== 'numero' || dir !== 'desc') {
    extra.col = col;
    extra.dir = dir;
  }
  res.render('pendiente-entrega', {
    title: 'Pendiente a entrega',
    seccion: 'pendiente-entrega',
    filas: lista,
    q,
    col,
    dir,
    filtros,
    valores,
    total,
    pagina,
    paginas,
    menuOrden,
    menuFiltro,
    hrefLimpiar: '/ventas/pendiente-entrega',
    hayFiltro: Boolean(q) || Object.keys(filtros).length > 0,
    paginacion: paginar(pagina, paginas, q, extra),
  });
}));

async function armarResumenPendiente(body) {
  const ids = idsLineaPendiente(body);
  if (!ids.length) return { error: 'Elegí al menos un renglón para imprimir el resumen.' };
  const elegidos = new Set(ids);
  const filas = (await listarPendienteEntrega()).filter((fila) => elegidos.has(Number(fila.lineaId)));
  if (!filas.length) return { error: 'Esos renglones ya no tienen cantidad pendiente.' };
  try { await aplicarEpcPendiente(filas); } catch (err) { filas.forEach((fila) => { fila.epc = 0; fila.epcOrdenes = []; }); }
  const grupos = agruparResumenPendiente(filas);
  await aplicarComprasAGrupos(grupos);
  return generarPdfResumenPendiente({ grupos });
}

router.post('/ventas/pendiente-entrega/resumen', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  try {
    const armado = await armarResumenPendiente(req.body);
    if (armado.error) {
      avisar(req, 'error', armado.error);
      return res.redirect('/ventas/pendiente-entrega');
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${armado.nombre}"`);
    return res.send(armado.buffer);
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo imprimir el resumen.'));
    return res.redirect('/ventas/pendiente-entrega');
  }
}));

router.post('/ventas/pendiente-entrega/excel', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  try {
    const ids = idsLineaPendiente(req.body);
    if (!ids.length) {
      avisar(req, 'error', 'Elegí al menos un renglón para el Excel.');
      return res.redirect('/ventas/pendiente-entrega');
    }
    const elegidos = new Set(ids);
    const filas = (await listarPendienteEntrega())
      .filter((fila) => elegidos.has(Number(fila.lineaId)))
      .sort((a, b) => {
        const orden = String(b.numero || '').localeCompare(String(a.numero || ''), 'es', { sensitivity: 'base', numeric: true });
        if (orden) return orden;
        return (Number(a.lineaId) || 0) - (Number(b.lineaId) || 0);
      });
    if (!filas.length) {
      avisar(req, 'error', 'Esos renglones ya no tienen cantidad pendiente.');
      return res.redirect('/ventas/pendiente-entrega');
    }
    await aplicarComprasPendientes(filas);
    try { await aplicarEpcPendiente(filas); } catch (err) { filas.forEach((fila) => { fila.epc = 0; fila.epcOrdenes = []; }); }
    const armado = generarExcelPendiente(filas);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${armado.nombre}"`);
    return res.send(armado.buffer);
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo generar el Excel.'));
    return res.redirect('/ventas/pendiente-entrega');
  }
}));

router.post('/ventas/pendiente-entrega/whatsapp', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  const volver = '/ventas/pendiente-entrega';
  try {
    const usuario = await User.findById(req.session.user.id).select('nombre email nivel whatsapp whatsappCanon').lean();
    const telefono = telefonoDeUsuario(usuario);
    if (!telefono) {
      avisar(req, 'error', 'Tu usuario no tiene un WhatsApp cargado.');
      return res.redirect(volver);
    }
    if (estadoSesion().estado !== 'conectado') {
      avisar(req, 'error', 'El bot de WhatsApp no está conectado.');
      return res.redirect(volver);
    }
    const armado = await armarResumenPendiente(req.body);
    if (armado.error) {
      avisar(req, 'error', armado.error);
      return res.redirect(volver);
    }
    await enviarDocumento(telefono, armado.buffer, armado.nombre);
    await enviarTexto(telefono, 'Te mando el PDF del resumen pendiente a entrega.');
    await guardarMensajeBot({
      clave: `web:pendiente-entrega:${Date.now()}:enviado`,
      telefonoCanon: telefono,
      usuario,
      direccion: 'enviado',
      texto: 'PDF del resumen pendiente a entrega',
      tokens: 0,
    });
    avisar(req, 'ok', 'Te mandé el PDF a tu WhatsApp.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo enviar el PDF por WhatsApp.'));
  }
  return res.redirect(volver);
}));

router.get('/ventas', requireAlgunaSeccion(['ventas', 'ordenesVenta', 'ingenieria', 'compras', 'produccion', 'manufactura', 'stock', 'administracion']), asyncRoute(async (req, res) => {
  const sector = accesoVentas(req, res);
  if (sector == null) return;
  const q = String(req.query.q || '');
  const col = Object.prototype.hasOwnProperty.call(ORDEN, req.query.col) ? req.query.col : '';
  const dir = req.query.dir === 'asc' ? 'asc' : 'desc';
  let aviso = '';
  let ventas = [];
  try {
    try { await asegurarVentasAlDia(); } catch (err) { /* La lista local sigue disponible si Odoo no responde. */ }
    ventas = await leerVentasLocal();
    if (!ventas.length) {
      await sincronizarVentas();
      ventas = await leerVentasLocal();
    }
  } catch (err) {
    aviso = err.status ? err.message : 'No se pudieron leer las ventas.';
    if (!ventas.length) {
      try { ventas = await leerVentasLocal(); } catch (lectura) { ventas = []; }
    }
  }
  const terminos = terminosBusqueda(q);
  let lista = ventas.filter((venta) => (!sector || !venta.esCotizacion) && coincideBusqueda(venta.texto, terminos));
  if (sector === 'expedicion') {
    lista.forEach((venta) => {
      const estado = ESTADOS_DESPACHO[venta.estadoDespacho] ? venta.estadoDespacho : 'por-completar';
      venta.estadoDespacho = estado;
      venta.estadoDespachoEtiqueta = ESTADOS_DESPACHO[estado];
    });
  }
  const total = lista.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  lista.sort(comparar(col || 'numero', col ? dir : 'desc'));
  lista = lista.slice((pagina - 1) * PAGE_SIZE, pagina * PAGE_SIZE);
  if (sector === 'expedicion') await marcarEstadoDespacho(lista);
  const hrefColumna = (clave) => {
    const params = new URLSearchParams();
    if (sector) params.set('desde', sector);
    if (q) params.set('q', q);
    params.set('col', clave);
    params.set('dir', col === clave && dir === 'asc' ? 'desc' : 'asc');
    return `/ventas?${params}`;
  };
  const extra = {};
  if (sector) extra.desde = sector;
  if (col) {
    extra.col = col;
    extra.dir = dir;
  }
  res.render('ventas-odoo', {
    title: sector === 'expedicion' ? 'Expedición Odoo' : (sector ? 'Órdenes de venta' : 'Ventas'),
    seccion: sector === 'expedicion' ? 'expedicion-odoo' : (sector === 'administracion' ? 'ventas-admin' : (sector || 'ventas')),
    desde: sector,
    verPrecios: !sector,
    ventas: lista,
    q,
    col,
    dir: col ? dir : 'desc',
    aviso,
    total,
    pagina,
    paginas,
    hrefColumna,
    paginacion: paginar(pagina, paginas, q, extra),
    claseCuerpo: 'lista-fit',
  });
}));

router.get('/ventas/:id/actividad', requireAlgunaSeccion(['ventas', 'ordenesVenta', 'administracion']), asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  if (!id) return res.status(404).json({ error: 'La venta no existe.' });
  try {
    const actividades = await leerChatter('sale.order', id);
    return res.json({ actividades });
  } catch (err) {
    const locales = await listar(id, { venta: true });
    if (locales.length) return res.json({ actividades: locales });
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo leer la actividad.') });
  }
}));

router.get('/ventas/:id/adjuntos', requireAlgunaSeccion(['ventas', 'ordenesVenta', 'administracion']), asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  if (!id) return res.status(404).json({ error: 'La venta no existe.' });
  try {
    return res.json({ adjuntos: await leerAdjuntosOdoo('sale.order', id) });
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudieron leer los adjuntos.') });
  }
}));

router.post('/ventas/:id/adjuntos', requireAlgunaSeccion(['ventas', 'ordenesVenta']), recibirAdjunto, asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  if (!id) return res.status(404).json({ error: 'La venta no existe.' });
  try {
    const adjunto = await subirAdjuntoOdoo('sale.order', id, req.file);
    return res.json({ adjunto });
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo subir el adjunto.') });
  }
}));

router.get('/ventas/:id/adjuntos/:adjuntoId', requireAlgunaSeccion(['ventas', 'ordenesVenta', 'administracion']), asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  if (!id) return res.status(404).json({ error: 'La venta no existe.' });
  try {
    return enviarAdjunto(res, await bajarAdjuntoOdoo('sale.order', id, req.params.adjuntoId));
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo abrir el adjunto.') });
  }
}));

router.delete('/ventas/:id/adjuntos/:adjuntoId', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  if (!id) return res.status(404).json({ error: 'La venta no existe.' });
  try {
    await borrarAdjuntoOdoo('sale.order', id, req.params.adjuntoId);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo borrar el adjunto.') });
  }
}));

router.post('/ventas/:id/actividad', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  if (!id) return res.status(404).json({ error: 'La venta no existe.' });
  const tipo = req.body.tipo === 'nota' ? 'nota' : req.body.tipo === 'mensaje' ? 'mensaje' : '';
  const texto = clip(req.body.texto, 5000);
  if (!tipo || !texto) return res.status(400).json({ error: 'Escribí el mensaje o la nota.' });
  try {
    const actividad = await publicarChatter('sale.order', id, {
      tipo,
      texto,
      email: req.session.user.email,
      nombre: req.session.user.nombre || req.session.user.email,
    });
    return res.json({ actividad });
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo publicar en Odoo.') });
  }
}));

router.post('/ventas/:id/forzar-compra', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  if (!id) return res.status(404).json({ error: 'La venta no existe.' });
  const cantidad = cantidadForzar(req.body && req.body.cantidad);
  if (cantidad == null) return res.status(400).json({ error: 'La cantidad no es válida.' });
  const lineaId = Number(req.body && req.body.lineaId);
  const productoId = Number(req.body && req.body.productoId);
  if (!Number.isInteger(lineaId) || lineaId <= 0 || !Number.isInteger(productoId) || productoId <= 0) {
    return res.status(400).json({ error: 'Elegí el producto de la cotización.' });
  }
  const venta = await OrdenVenta.findOne({ odooId: id }).select('numero lineas estado').lean();
  if (!venta) return res.status(404).json({ error: 'La venta no existe.' });
  const linea = (venta.lineas || []).find((item) => item.id === lineaId && item.productoId === productoId);
  if (!linea) return res.status(400).json({ error: 'Esa línea no está en la cotización.' });
  const ficha = await ProductoStock.findOne({ odooId: productoId }).select('importacion').lean();
  if (!ficha || !ficha.importacion) return res.status(400).json({ error: 'Solo se puede forzar un producto de importación.' });
  const puesta = await CompraForzada.findOne({ ventaId: id, lineaId, volcada: true }).select('_id').lean();
  if (puesta) return res.status(400).json({ error: 'Ese ítem ya está en la orden de Compras KM.' });
  const urgente = Boolean(req.body && (req.body.urgente === true || req.body.urgente === '1' || req.body.urgente === 'on'));
  const usuario = req.session.user || {};
  await CompraForzada.deleteMany({ ventaId: id, lineaId, volcada: { $ne: true } });
  await CompraForzada.create({
    ventaId: id,
    ventaNumero: venta.numero || '',
    lineaId,
    productoId,
    producto: linea.producto || '',
    cantidad,
    urgente,
    usuarioId: usuario.id ? String(usuario.id) : '',
    usuario: usuario.nombre || usuario.email || '',
  });
  const texto = cantidad.toLocaleString('es-AR', { maximumFractionDigits: 3 });
  let mensaje = `Se forzó la compra de ${linea.producto || 'el producto'}: ${texto} (${urgente ? 'urgente' : 'normal'}).`;
  let volcada = false;
  if (venta.estado === 'sale') {
    try {
      const resultado = await volcarForzadas(id);
      volcada = resultado.agregadas > 0;
      mensaje += fraseVolcado(resultado);
    } catch (error) {
      return res.status(error.status || 502).json({ error: error.message || 'No se pudo cargar el ítem en Compras KM.' });
    }
  }
  res.json({ ok: true, urgente, volcada, mensaje });
}));

router.post('/ventas/:id/quitar-forzar', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  if (!id) return res.status(404).json({ error: 'La venta no existe.' });
  const lineaId = Number(req.body && req.body.lineaId);
  if (!Number.isInteger(lineaId) || lineaId <= 0) return res.status(400).json({ error: 'Elegí el producto de la cotización.' });
  const puesta = await CompraForzada.findOne({ ventaId: id, lineaId }).sort({ createdAt: -1 }).lean();
  if (puesta) {
    try {
      await retirarForzada(puesta);
    } catch (error) {
      return res.status(error.status || 502).json({ error: error.message || 'No se pudo sacar el ítem de Compras KM.' });
    }
  }
  await CompraForzada.deleteMany({ ventaId: id, lineaId });
  res.json({ ok: true });
}));

router.get('/ventas/:id/pdf', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  if (!id) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La venta no existe.' });
  try {
    const { buffer, nombre } = await generarPdfCotizacion(id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${nombre}"`);
    return res.send(buffer);
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo imprimir la cotización.'));
    return res.redirect(`/ventas/${id}`);
  }
}));

router.post('/ventas/:id/whatsapp', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  if (!id) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La venta no existe.' });
  try {
    const usuario = await User.findById(req.session.user.id).select('nombre email nivel whatsapp whatsappCanon').lean();
    const telefono = telefonoDeUsuario(usuario);
    if (!telefono) {
      avisar(req, 'error', 'Tu usuario no tiene un WhatsApp cargado.');
      return res.redirect(`/ventas/${id}`);
    }
    if (estadoSesion().estado !== 'conectado') {
      avisar(req, 'error', 'El bot de WhatsApp no está conectado.');
      return res.redirect(`/ventas/${id}`);
    }
    const orden = await OrdenVenta.findOne({ odooId: id }).select('numero').lean();
    const { buffer, nombre } = await generarPdfCotizacion(id);
    await enviarDocumento(telefono, buffer, nombre);
    const numero = (orden && orden.numero) || String(id);
    await enviarTexto(telefono, `Te mando el PDF de ${numero}.`);
    await guardarMensajeBot({
      clave: `web:${id}:${Date.now()}:enviado`,
      telefonoCanon: telefono,
      usuario,
      direccion: 'enviado',
      texto: `PDF de ${numero}`,
      tokens: 0,
    });
    avisar(req, 'ok', 'Te mandé el PDF a tu WhatsApp.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo enviar el PDF por WhatsApp.'));
  }
  return res.redirect(`/ventas/${id}`);
}));

router.post('/ventas/:id/remito', requireAlgunaSeccion(['ventas', 'ordenesVenta', 'stock']), asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  const volver = id ? `/ventas/${id}` : '/ventas';
  const orden = id ? await OrdenVenta.findOne({ odooId: id }).select('odooId numero estado entregaEtiqueta').lean() : null;
  const capturaId = /^[a-f0-9]{24}$/i.test(String(req.body && req.body.captura || '')) ? String(req.body.captura) : '';
  const doc = capturaId ? await Captura.findById(capturaId).select('-imagen') : null;
  if (!orden || orden.estado !== 'sale' || !orden.entregaEtiqueta || !doc || doc.tipo !== 'remito' || doc.clase !== 'comun') {
    avisar(req, 'error', 'Elegí un remito común.');
    return res.redirect(volver);
  }
  await asignarRemitoAOrden(doc, { id: orden.odooId, numero: orden.numero || '', tipo: 'entrega' });
  avisar(req, 'ok', 'Se asignó el remito a la orden.');
  return res.redirect(volver);
}));

router.post('/ventas/:id/remito/:capturaId/quitar', requireAlgunaSeccion(['ventas', 'ordenesVenta', 'stock']), asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  const volver = id ? `/ventas/${id}` : '/ventas';
  const capturaId = /^[a-f0-9]{24}$/i.test(String(req.params.capturaId || '')) ? String(req.params.capturaId) : '';
  const doc = capturaId ? await Captura.findById(capturaId).select('ordenCargadaId clase tipo') : null;
  if (!doc || doc.tipo !== 'remito' || doc.clase !== 'comun' || Number(doc.ordenCargadaId) !== id) {
    avisar(req, 'error', 'Ese remito no está en esta orden.');
    return res.redirect(volver);
  }
  await quitarRemitoDeOrden(doc);
  avisar(req, 'ok', 'Se quitó el remito de la orden.');
  return res.redirect(volver);
}));

router.post('/ventas/:id/despachar', requireAlgunaSeccion(['stock']), asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  const volver = id ? `/ventas/${id}?desde=expedicion` : '/ventas?desde=expedicion';
  if (!veSeccion(req.session.user, 'stock')) {
    avisar(req, 'error', 'Solo Stock puede despachar.');
    return res.redirect(volver);
  }
  if (!id) return res.redirect('/ventas?desde=expedicion');
  let orden;
  try {
    orden = await leerOrden(id);
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo abrir la orden.'));
    return res.redirect(volver);
  }
  if (!orden) {
    avisar(req, 'error', 'La venta no existe.');
    return res.redirect('/ventas?desde=expedicion');
  }
  const lineaId = Number(req.body.lineaId);
  const linea = (orden.lineas || []).find((item) => Number(item.id) === lineaId && !item.tipo);
  const pedida = leerCantidadDespacho(req.body.cantidad);
  const ya = (await despachadoPorLinea(id)).get(lineaId) || 0;
  const total = Math.round((Number(linea && linea.cantidad) || 0) * 1000) / 1000;
  const pendiente = Math.round((total - ya) * 1000) / 1000;
  const porEntregar = Math.round((Number(linea && linea.porEntregar) || 0) * 1000) / 1000;
  if (!linea || !linea.productoId) {
    avisar(req, 'error', 'Esa línea no se puede despachar.');
    return res.redirect(volver);
  }
  if (pedida == null) {
    avisar(req, 'error', 'Indicá cuánto despachás.');
    return res.redirect(volver);
  }
  if (pedida - total > 0.0001 || pedida - pendiente > 0.0001 || pedida - porEntregar > 0.0001) {
    avisar(req, 'error', 'No podés despachar más que la cantidad pendiente.');
    return res.redirect(volver);
  }
  if (orden.estado !== 'sale') {
    avisar(req, 'error', 'Solo se puede despachar una orden de venta.');
    return res.redirect(volver);
  }
  try {
    const resultado = await despacharVenta({
      ventaId: id,
      lineaId,
      productoId: linea.productoId,
      producto: linea.producto,
      cantidad: pedida,
      clienteId: orden.clienteId,
      cliente: orden.cliente,
      numero: orden.numero,
    });
    const texto = resultado.numero
      ? `Se despachó ${formatCantidad(pedida)}. Quedó la entrega ${resultado.numero}.`
      : `Se despachó ${formatCantidad(pedida)}.`;
    avisar(req, resultado.aviso ? 'error' : 'ok', resultado.aviso ? `${texto} ${resultado.aviso}` : texto);
    await guardarEstadoDespacho(id, orden.lineas);
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo generar la entrega.'));
  }
  return res.redirect(volver);
}));

router.get('/ventas/:id/clonar', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  if (!id) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'Esa cotización no existe.' });
  const orden = await leerOrden(id);
  if (!orden) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'Esa cotización no existe.' });
  const local = await OrdenVenta.findOne({ odooId: id }).select('equipo repuesto requiereIva requiereIngenieria agregarFoto').lean();
  const lineas = (orden.lineas || [])
    .filter((linea) => linea && !linea.tipo && (linea.productoId || String(linea.producto || '').trim()))
    .map((linea) => ({
      producto: linea.producto || '',
      productoId: linea.productoId || '',
      detalle: linea.detalle && linea.detalle !== linea.producto ? String(linea.detalle).replace(/\r\n/g, '\n').replace(/\r/g, '\n') : '',
      cantidad: linea.cantidadTexto || '1',
      precio: linea.precioTexto || '',
      descuento: linea.descuentoTexto || '',
    }));
  return res.render('venta-nueva', {
    title: 'Nueva cotización',
    seccion: 'ventas',
    datos: {
      empresa: orden.empresa === 'ec2' ? 'ec2' : 'ec',
      cliente: orden.cliente || '',
      clienteId: orden.clienteId || '',
      titulo: orden.titulo || '',
      entrega: orden.entregaDia || '',
      referencia: orden.referencia || '',
      vendedor: orden.vendedorId || '',
      vendedores: orden.vendedores || [],
      plazo: orden.plazo || '',
      equipo: Boolean(local && local.equipo),
      repuesto: Boolean(local && local.repuesto),
      requiereIva: !local || local.requiereIva !== false,
      requiereIngenieria: Boolean(local && local.requiereIngenieria),
      agregarFoto: Boolean(local && local.agregarFoto),
      producto: '',
      productoId: '',
      cantidad: '1',
      precio: '',
      descuento: '',
      lineas,
      clon: true,
      origen: orden.numero || '',
      condiciones: Boolean(String(orden.nota || '').trim()),
      condicionesTexto: orden.nota || '',
      condicionesDefecto: CONDICIONES_VENTA,
    },
  });
}));

router.get('/ventas/:id', requireAlgunaSeccion(['ventas', 'ordenesVenta', 'ingenieria', 'compras', 'produccion', 'manufactura', 'stock', 'administracion']), asyncRoute(async (req, res) => {
  const sector = accesoVentas(req, res);
  if (sector == null) return;
  const id = idVenta(req.params.id);
  if (!id) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La venta no existe.' });
  let orden;
  try {
    orden = await leerOrden(id);
  } catch (err) {
    return res.status(err.status || 502).render('error', {
      title: 'Ventas',
      mensaje: mensajeError(err, 'No se pudo abrir la venta.'),
    });
  }
  if (!orden) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La venta no existe.' });
  if (!sector && orden.estado === 'sale') {
    try {
      const resultado = await volcarForzadas(id);
      const frase = fraseVolcado(resultado);
      if (frase) {
        const previo = res.locals.flash && res.locals.flash.mensaje ? `${res.locals.flash.mensaje} ` : '';
        res.locals.flash = { tipo: 'ok', mensaje: `${previo}${frase.trim()}` };
      }
    } catch (error) {
      const previo = res.locals.flash && res.locals.flash.mensaje ? `${res.locals.flash.mensaje} ` : '';
      res.locals.flash = { tipo: 'error', mensaje: `${previo}No se pudo cargar el ítem en Compras KM: ${error.message}` };
    }
  }
  if (!sector && orden.estado === 'cancel') {
    try {
      const resultado = await retirarVenta(id);
      if (resultado.quitadas) {
        const previo = res.locals.flash && res.locals.flash.mensaje ? `${res.locals.flash.mensaje} ` : '';
        const frase = resultado.quitadas === 1
          ? 'Se sacó el ítem forzado de Compras KM.'
          : `Se sacaron ${resultado.quitadas} ítems forzados de Compras KM.`;
        res.locals.flash = { tipo: 'ok', mensaje: `${previo}${frase}` };
      }
    } catch (error) {
      const previo = res.locals.flash && res.locals.flash.mensaje ? `${res.locals.flash.mensaje} ` : '';
      res.locals.flash = { tipo: 'error', mensaje: `${previo}No se pudo sacar el ítem de Compras KM: ${error.message}` };
    }
  }
  const ids = [...new Set(orden.lineas.map((linea) => Number(linea.productoId)).filter(Boolean))];
  const [movimientos, locales, compras] = await Promise.all([
    resumenMovimientos(ids),
    ProductoStock.find({ odooId: { $in: ids } }).select('odooId codigo nombre minReposicion existencia importacion fap stk rv opdf iva').lean(),
    comprasPorProducto(ids),
  ]);
  const localesPorId = new Map(locales.map((producto) => [producto.odooId, producto]));
  const fabricacion = await fabricacionAbierta(ids.map((productoId) => {
    const local = localesPorId.get(productoId);
    const linea = orden.lineas.find((item) => Number(item.productoId) === productoId);
    return {
      odooId: productoId,
      codigo: local && local.codigo || '',
      nombre: (local && local.nombre) || (linea && linea.producto) || '',
    };
  }));
  const forzadas = await CompraForzada.find({ ventaId: id }).sort({ createdAt: -1 }).select('lineaId urgente volcada').lean();
  const porLinea = new Map();
  forzadas.forEach((forzada) => {
    if (!porLinea.has(forzada.lineaId)) porLinea.set(forzada.lineaId, forzada);
  });
  const [copia, genericos, despieces] = await Promise.all([
    OrdenVenta.findOne({ odooId: id }).select('equipo repuesto marcasLinea proyectoId uno cambio via2 requiereIva requiereIngenieria agregarFoto planPagos lineasUno').lean(),
    ProductoGenerico.find({}).select('productoId nombre').lean(),
    despiecesDeVenta(id, orden.lineas.filter((linea) => !linea.tipo)),
  ]);
  const idsGenericos = new Set(genericos.map((item) => Number(item.productoId)).filter(Boolean));
  const nombresGenericos = new Set(genericos.map((item) => fold(item.nombre)).filter(Boolean));
  const esGenerico = (linea) => {
    if (!linea || linea.tipo) return false;
    return idsGenericos.has(Number(linea.productoId)) || nombresGenericos.has(fold(linea.producto));
  };
  orden.equipo = Boolean(copia && copia.equipo);
  orden.repuesto = Boolean(copia && copia.repuesto);
  orden.requiereIngenieria = Boolean(copia && copia.requiereIngenieria);
  orden.agregarFoto = Boolean(copia && copia.agregarFoto);
  orden.planPagos = Array.isArray(copia && copia.planPagos) ? copia.planPagos : [];
  orden.uno = copia && copia.uno != null && Number.isFinite(Number(copia.uno)) ? Number(copia.uno) : null;
  orden.cambio = copia && copia.cambio != null && Number.isFinite(Number(copia.cambio)) ? Number(copia.cambio) : null;
  orden.via2 = Boolean(copia && copia.via2);
  orden.requiereIva = !copia || copia.requiereIva !== false;
  orden.proyecto = Boolean(copia && copia.proyectoId);
  orden.proyectoId = copia && copia.proyectoId ? Number(copia.proyectoId) : null;
  const marcas = new Map(((copia && copia.marcasLinea) || []).map((marca) => [Number(marca.lineaId), marca]));
  const unos = new Map(((copia && copia.lineasUno) || []).map((fila) => [Number(fila.lineaId), fila]));
  orden.lineas.forEach((linea) => {
    const mov = movimientos.get(Number(linea.productoId)) || { vendidas: 0, ventas: [] };
    linea.comprometidas = mov.vendidas;
    linea.ventas = mov.ventas || [];
    const idProducto = Number(linea.productoId);
    linea.ocsSinAprobar = compras.sinAprobar.get(idProducto) || [];
    linea.ocsAprobadas = compras.aprobadaSinRecibir.get(idProducto) || [];
    linea.sinAprobar = linea.ocsSinAprobar.reduce((suma, oc) => suma + oc.cantidad, 0);
    linea.aprobadaSinRecibir = linea.ocsAprobadas.reduce((suma, oc) => suma + oc.cantidad, 0);
    const local = localesPorId.get(Number(linea.productoId));
    linea.minReposicion = !local || local.minReposicion == null ? null : local.minReposicion;
    linea.existencia = local ? Number(local.existencia) || 0 : null;
    const guardada = unos.get(Number(linea.id));
    linea.iva = guardada && guardada.iva != null && Number.isFinite(Number(guardada.iva))
      ? Number(guardada.iva)
      : (local && local.iva != null ? Number(local.iva) : 21);
    linea.unoPorc = guardada && Number.isFinite(Number(guardada.unoPorc)) ? Number(guardada.unoPorc) : 100;
    const subtotalLinea = Number(linea.subtotal) || 0;
    linea.precio1 = Math.round(subtotalLinea * linea.unoPorc) / 100;
    linea.imp = orden.requiereIva ? Math.round(linea.precio1 * linea.iva) / 100 : 0;
    linea.precio2 = Math.round(subtotalLinea * (100 - linea.unoPorc)) / 100;
    const abierta = fabricacion.get(idProducto);
    linea.enFabricacion = idProducto ? (abierta ? abierta.total : 0) : null;
    linea.ofs = abierta ? abierta.ordenes : [];
    linea.importacion = Boolean(local && local.importacion);
    linea.generico = esGenerico(linea);
    const opdf = local && (local.opdf === 'stk' || local.opdf === 'rv') ? local.opdf : 'fap';
    const marca = marcaDeLinea({
      verFap: linea.generico ? false : Boolean(local && local.fap !== false),
      verStk: linea.generico ? false : Boolean(local && local.stk !== false),
      verRv: linea.generico ? false : Boolean(local && local.rv !== false),
      opdf,
      guardada: marcas.get(Number(linea.id)),
    });
    linea.verFap = marca.verFap;
    linea.verStk = marca.verStk;
    linea.verRv = marca.verRv;
    linea.marcaFap = marca.marcaFap;
    linea.marcaStk = marca.marcaStk;
    linea.marcaRv = marca.marcaRv;
    linea.despiece = linea.generico ? (despieces.get(Number(linea.id)) || []) : [];
    linea.forzada = linea.importacion ? (porLinea.get(linea.id) || null) : null;
  });
  if (sector) {
    orden.consulta = true;
    orden.editable = false;
    orden.puedeConfirmar = false;
    orden.puedeCancelar = false;
    orden.puedeBorrador = false;
    orden.puedeEliminar = false;
    orden.puedeAgregar = false;
  }
  const despachado = await despachadoPorLinea(id);
  orden.lineas.forEach((linea) => {
    const hecho = despachado.get(Number(linea.id)) || 0;
    const total = Math.round((Number(linea.cantidad) || 0) * 1000) / 1000;
    linea.despachado = hecho;
    linea.pendiente = Math.max(0, Math.round((total - hecho) * 1000) / 1000);
  });
  if (sector === 'expedicion') {
    const estadoDespacho = await guardarEstadoDespacho(id, orden.lineas);
    orden.estadoDespacho = estadoDespacho;
    orden.estadoDespachoEtiqueta = ESTADOS_DESPACHO[estadoDespacho];
  }
  let cobrosError = '';
  if (!sector && orden.estado === 'sale') {
    let precio1 = 0;
    let precio2 = 0;
    let iva = 0;
    (orden.lineas || []).forEach((linea) => {
      if (!linea || linea.tipo) return;
      precio1 += Number(linea.precio1) || 0;
      precio2 += Number(linea.precio2) || 0;
      iva += Number(linea.imp) || 0;
    });
    const cobros = await cobrosDeOrdenes([{
      numero: orden.numero,
      precio1: Math.round(precio1 * 100) / 100,
      precio2: Math.round(precio2 * 100) / 100,
      iva: Math.round(iva * 100) / 100,
    }]);
    const fila = cobros.ordenes[0] || {};
    orden.facturas = fila.facturas || [];
    orden.pagos = fila.pagos || [];
    cobrosError = cobros.cobrosError || '';
  }
  const dolar = !sector ? await cotizacionOficial() : null;
  const remitosOrden = orden.estado === 'sale'
    ? await remitosDeOrden({ id, numero: orden.numero, tipo: 'entrega' })
    : [];
  remitosOrden.forEach((remito) => {
    remito.puedeVer = puedeAbrirCaptura(req.session.user, remito);
  });
  const llevaRemito = remitosOrden.length > 0 || (orden.estado === 'sale' && Boolean(orden.entregaEtiqueta));
  const puedeAsignar = orden.estado === 'sale' && sector !== 'administracion' && puedeAsignarRemito(req.session.user, { tipo: 'remito', clase: 'comun' });
  const remitosLibres = puedeAsignar ? await listarRemitosParaAsignar('comun') : [];
  res.render('venta', {
    title: orden.numero || 'Venta',
    seccion: sector === 'expedicion' ? 'expedicion-odoo' : (sector === 'administracion' ? 'ventas-admin' : (sector || 'ventas')),
    orden,
    remitosOrden,
    remitosLibres,
    llevaRemito,
    puedeAsignarRemito: puedeAsignar,
    asignarAction: `/ventas/${id}/remito`,
    quitarBase: `/ventas/${id}/remito`,
    dolarVenta: dolar && dolar.venta != null ? Number(dolar.venta) : null,
    verPrecios: !sector,
    cobrosError,
    condicionesDefecto: CONDICIONES_VENTA,
    idsGenericos: [...idsGenericos],
    editarDespiece: sector === 'ingenieria',
    despachar: sector === 'expedicion',
    puedePdfVenta: veSeccion(req.session.user, 'ventas') || veSeccion(req.session.user, 'ordenesVenta'),
    volver: sector ? `/ventas?desde=${sector}` : '/ventas',
    desde: sector || '',
    claseCuerpo: orden.consulta && sector !== 'administracion' ? 'detalle-venta' : 'con-actividad detalle-venta',
  });
}));

function volverVenta(id, req) {
  const pedido = String((req.body && req.body.desde) || '');
  const sector = sectorPedido(req.session.user, pedido);
  return `/ventas/${id}${sector ? `?desde=${sector}` : ''}`;
}

router.post('/ventas/:id/proyecto', requireAlgunaSeccion(['ingenieria']), asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  if (!id) return res.redirect('/ventas');
  const volver = volverVenta(id, req);
  if (!veSeccion(req.session.user, 'ingenieria')) {
    avisar(req, 'error', 'Solo Ingeniería puede crear el proyecto.');
    return res.redirect(volver);
  }
  const local = await OrdenVenta.findOne({ odooId: id }).select('estado numero cliente clienteId titulo proyectoId').lean();
  if (!local || local.estado !== 'sale') {
    avisar(req, 'error', 'El proyecto se crea en una orden de venta aprobada.');
    return res.redirect(volver);
  }
  if (local.proyectoId) return res.redirect(volver);
  if (req.body.proyecto !== '1' && req.body.proyecto !== 'on') return res.redirect(volver);
  try {
    const nombre = nombreProyectoOrden(`OV-${local.numero || id}`, [local.cliente, local.titulo]);
    const creado = await crearProyectoOrden({ nombre, clienteId: local.clienteId });
    await OrdenVenta.updateOne({ odooId: id }, { $set: { proyecto: true, proyectoId: creado.id } });
    avisar(req, creado.aviso ? 'error' : 'ok', creado.aviso ? `Se creó el proyecto. ${creado.aviso}` : 'Se creó el proyecto.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo crear el proyecto.'));
  }
  return res.redirect(volver);
}));

router.post('/ventas/:id/proyecto/borrar', requireAlgunaSeccion(['ingenieria', 'ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  if (!id) return res.redirect('/ventas');
  const volver = volverVenta(id, req);
  if (!req.session.user || req.session.user.nivel !== 'administrador') {
    avisar(req, 'error', 'Solo un administrador puede eliminar el proyecto.');
    return res.redirect(volver);
  }
  const local = await OrdenVenta.findOne({ odooId: id }).select('proyectoId').lean();
  if (!local || !local.proyectoId) return res.redirect(volver);
  try {
    await eliminarProyectoOrden(local.proyectoId);
    await OrdenVenta.updateOne({ odooId: id }, { $set: { proyecto: false, proyectoId: null } });
    avisar(req, 'ok', 'Se eliminó el proyecto.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo eliminar el proyecto.'));
  }
  return res.redirect(volver);
}));

router.post('/ventas/:id/linea/:lineaId/quitar', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  const lineaId = idVenta(req.params.lineaId);
  if (!id || !lineaId) return res.redirect('/ventas');
  try {
    await quitarProductoDeVenta(id, lineaId);
    avisar(req, 'ok', 'Se sacó el producto.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo sacar el producto.'));
  }
  return res.redirect(`/ventas/${id}`);
}));

router.post('/ventas/:id/guardar', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  if (!id) return res.redirect('/ventas');
  try {
    const resultado = await guardarOrden(id, req.body, req.session.user);
    const hechas = resultado && resultado.fabricaciones;
    const extra = hechas === 1
      ? ' Se creó la orden de manufactura.'
      : hechas > 1
        ? ` Se crearon ${hechas} órdenes de manufactura.`
        : '';
    avisar(req, 'ok', `Se guardó.${extra}`);
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo guardar.'));
  }
  return res.redirect(`/ventas/${id}`);
}));

router.post('/ventas/:id/accion', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  const accion = String(req.body.accion || '');
  if (!id) return res.redirect('/ventas');
  try {
    await accionOrden(id, accion);
    const textos = {
      confirmar: 'Aprobó la cotización y la pasó a orden de venta.',
      cancelar: 'Canceló la orden.',
      borrador: 'Volvió la orden a cotización.',
    };
    if (textos[accion]) {
      try {
        await anotar(id, req.session.user.id, { venta: true, tipo: 'cambio', cambios: [textos[accion]] });
      } catch (anotacion) {
        console.error('No se pudo registrar la actividad de la venta.');
      }
    }
    let mensaje = MENSAJES_ACCION[accion] || 'Listo.';
    if (accion === 'confirmar') {
      try {
        await registrarExpedicion(id);
      } catch (error) {
        console.error('No se pudo guardar la expedición.');
      }
      try {
        mensaje += fraseVolcado(await volcarForzadas(id, { aprobada: true }));
      } catch (error) {
        avisar(req, 'error', `${mensaje} No se pudo cargar el ítem forzado en Compras KM: ${error.message}`);
        return res.redirect(`/ventas/${id}`);
      }
    }
    if (accion === 'cancelar') {
      try {
        const resultado = await retirarVenta(id);
        if (resultado.quitadas === 1) mensaje += ' Se sacó el ítem forzado de Compras KM.';
        else if (resultado.quitadas > 1) mensaje += ` Se sacaron ${resultado.quitadas} ítems forzados de Compras KM.`;
      } catch (error) {
        avisar(req, 'error', `${mensaje} No se pudo sacar el ítem forzado de Compras KM: ${error.message}`);
        return res.redirect(`/ventas/${id}`);
      }
    }
    avisar(req, 'ok', mensaje);
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo completar la acción.'));
  }
  return res.redirect(`/ventas/${id}`);
}));

router.post('/ventas/:id/eliminar', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  if (!id) return res.redirect('/ventas');
  try {
    await eliminarOrden(id);
    avisar(req, 'ok', 'Se eliminó.');
    return res.redirect('/ventas');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo eliminar.'));
    return res.redirect(`/ventas/${id}`);
  }
}));

module.exports = router;
