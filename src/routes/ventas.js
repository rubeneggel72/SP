const express = require('express');
const { asyncRoute } = require('../lib/asyncRoute');
const { requireAlgunaSeccion } = require('../middleware/auth');
const { avisar } = require('../lib/flash');
const { pageNum, paginar } = require('../lib/paginacion');
const { clip, formatDia, formatCantidad } = require('../lib/format');
const { anotar, listar } = require('../lib/actividadCotizacion');
const { leerChatter, publicarChatter } = require('../lib/chatter');
const { terminosBusqueda, fold } = require('../lib/texto');
const {
  leerVentasLocal,
  sincronizarVentas,
  leerOrden,
  guardarOrden,
  crearCotizacion,
  accionOrden,
  buscarClientes,
  buscarProductos,
} = require('../lib/ventas');
const { resumenMovimientos, fabricacionAbierta } = require('../lib/stock');
const ProductoStock = require('../models/ProductoStock');
const ProductoGenerico = require('../models/ProductoGenerico');
const DespieceGenerico = require('../models/DespieceGenerico');
const OrdenManufactura = require('../models/OrdenManufactura');
const OrdenVenta = require('../models/OrdenVenta');
const CompraForzada = require('../models/CompraForzada');
const { volcarForzadas, fraseVolcado, retirarForzada, retirarVenta } = require('../lib/comprasKm');
const { comprasPorProducto } = require('../lib/materialesCompra');
const { veSeccion } = require('../lib/navVisibilidad');
const { generarPdfCotizacion } = require('../lib/pdfCotizacion');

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
  return '';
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
  return res.redirect('/ventas');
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

router.get('/ventas/nueva', requireAlgunaSeccion(['ventas', 'ordenesVenta']), (req, res) => {
  res.render('venta-nueva', {
    title: 'Nueva cotización',
    seccion: 'ventas',
    datos: { empresa: 'ec', cliente: '', clienteId: '', titulo: '', entrega: '', producto: '', productoId: '', cantidad: '1', precio: '', descuento: '' },
  });
});

router.post('/ventas/nueva', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  try {
    const id = await crearCotizacion(req.body);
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
      datos: {
        empresa: String(req.body.empresa || '').toLowerCase() === 'ec2' ? 'ec2' : 'ec',
        cliente: String(req.body.cliente || ''),
        clienteId: String(req.body.clienteId || ''),
        titulo: String(req.body.titulo || ''),
        entrega: String(req.body.entrega || ''),
        producto: String(req.body.producto || ''),
        productoId: String(req.body.productoId || ''),
        cantidad: String(req.body.cantidad || '1'),
        precio: String(req.body.precio || ''),
        descuento: String(req.body.descuento || ''),
      },
    });
  }
}));

router.get('/ventas', requireAlgunaSeccion(['ventas', 'ordenesVenta', 'ingenieria', 'compras', 'produccion', 'manufactura']), asyncRoute(async (req, res) => {
  const sector = accesoVentas(req, res);
  if (sector == null) return;
  const q = String(req.query.q || '');
  const col = Object.prototype.hasOwnProperty.call(ORDEN, req.query.col) ? req.query.col : '';
  const dir = req.query.dir === 'asc' ? 'asc' : 'desc';
  let aviso = '';
  let ventas = [];
  try {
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
  const terminos = terminosBusqueda(q).map((termino) => fold(termino));
  let lista = ventas.filter((venta) => (!sector || !venta.esCotizacion) && terminos.every((termino) => venta.texto.includes(termino)));
  const total = lista.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  lista.sort(comparar(col || 'numero', col ? dir : 'desc'));
  lista = lista.slice((pagina - 1) * PAGE_SIZE, pagina * PAGE_SIZE);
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
    title: sector ? 'Órdenes de venta' : 'Ventas',
    seccion: sector || 'ventas',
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

router.get('/ventas/:id/actividad', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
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

router.get('/ventas/:id', requireAlgunaSeccion(['ventas', 'ordenesVenta', 'ingenieria', 'compras', 'produccion', 'manufactura']), asyncRoute(async (req, res) => {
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
    ProductoStock.find({ odooId: { $in: ids } }).select('odooId codigo nombre minReposicion existencia importacion fap stk rv opdf').lean(),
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
    OrdenVenta.findOne({ odooId: id }).select('equipo marcasLinea').lean(),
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
  const marcas = new Map(((copia && copia.marcasLinea) || []).map((marca) => [Number(marca.lineaId), marca]));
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
    const abierta = fabricacion.get(idProducto);
    linea.enFabricacion = idProducto ? (abierta ? abierta.total : 0) : null;
    linea.ofs = abierta ? abierta.ordenes : [];
    linea.importacion = Boolean(local && local.importacion);
    linea.verFap = Boolean(local && local.fap !== false);
    linea.verStk = Boolean(local && local.stk !== false);
    linea.verRv = Boolean(local && local.rv !== false);
    const opdf = local && (local.opdf === 'stk' || local.opdf === 'rv') ? local.opdf : 'fap';
    const guardada = marcas.get(Number(linea.id));
    const marcasLinea = guardada
      ? { fap: Boolean(guardada.fap), stk: Boolean(guardada.stk), rv: Boolean(guardada.rv) }
      : { fap: opdf === 'fap', stk: opdf === 'stk', rv: opdf === 'rv' };
    const visibles = ['fap', 'stk', 'rv'].filter((marca) => marcasLinea[marca] && (
      (marca === 'fap' && linea.verFap) || (marca === 'stk' && linea.verStk) || (marca === 'rv' && linea.verRv)
    ));
    const elegida = (visibles.includes(opdf) ? opdf : visibles[0])
      || (linea.verFap && opdf === 'fap' ? 'fap' : '')
      || (linea.verStk && opdf === 'stk' ? 'stk' : '')
      || (linea.verRv && opdf === 'rv' ? 'rv' : '')
      || (linea.verFap ? 'fap' : linea.verStk ? 'stk' : linea.verRv ? 'rv' : '');
    linea.marcaFap = elegida === 'fap';
    linea.marcaStk = elegida === 'stk';
    linea.marcaRv = elegida === 'rv';
    linea.generico = esGenerico(linea);
    linea.despiece = linea.generico ? (despieces.get(Number(linea.id)) || []) : [];
    linea.forzada = linea.importacion ? (porLinea.get(linea.id) || null) : null;
  });
  if (sector) {
    orden.consulta = true;
    orden.editable = false;
    orden.puedeConfirmar = false;
    orden.puedeCancelar = false;
    orden.puedeBorrador = false;
    orden.puedeAgregar = false;
  }
  res.render('venta', {
    title: orden.numero || 'Venta',
    seccion: sector || 'ventas',
    orden,
    verPrecios: !sector,
    editarDespiece: sector === 'ingenieria',
    volver: sector ? `/ventas?desde=${sector}` : '/ventas',
  });
}));

router.post('/ventas/:id/guardar', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
  const id = idVenta(req.params.id);
  if (!id) return res.redirect('/ventas');
  try {
    await guardarOrden(id, req.body, req.session.user.id);
    avisar(req, 'ok', 'Se guardó.');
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

module.exports = router;
