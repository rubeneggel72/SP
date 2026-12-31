const express = require('express');
const { requireSeccion, requireAlgunaSeccion } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { avisar } = require('../lib/flash');
const { terminarActualizacion } = require('../lib/actualizar');
const { pageNum, paginar } = require('../lib/paginacion');
const ProductoStock = require('../models/ProductoStock');
const OperacionStock = require('../models/OperacionStock');
const OrdenEntrega = require('../models/OrdenEntrega');
const {
  sincronizarStock,
  asegurarStock,
  almacenes,
  buscarProductos,
  buscarContactos,
  crearOperacion,
  prepararRecepcion,
  aceptarRecepcion,
  devolverRecepcion,
  prepararEntrega,
  aceptarEntrega,
  devolverEntrega,
  opcionesProducto,
  leerFichaProducto,
  guardarProducto,
  leerListasMaterial,
  guardarListaMaterial,
  borrarListaMaterial,
  usosDelProducto,
  datosProducto,
  guardarAjustesLista,
  asegurarOpdfInicial,
  resumenMovimientos,
  fabricacionAbierta,
  filtroTexto,
  filtroProducto,
  dia,
  cantidad,
  etiquetaEstado,
} = require('../lib/stock');
const { formatPrecio } = require('../lib/format');
const { cotizacionOficial } = require('../lib/dolar');
const { volverConDestino, renderElegirProductos } = require('../lib/elegirProductos');
const { etiquetaProducto } = require('../lib/etiquetaProducto');
const { generarPdfStockLista } = require('../lib/pdfStockLista');
const { comprasPorProducto } = require('../lib/materialesCompra');
const router = express.Router();
const verStock = requireSeccion('stock');
const verProducto = requireAlgunaSeccion(['stock', 'compras', 'ingenieria', 'manufactura', 'produccion', 'ventas', 'ordenesVenta', 'preeditor', 'crm']);

function listaProductosUrl(query) {
  const q = String((query && query.q) || '').trim();
  const pagina = pageNum(query && query.page);
  const almacen = Number(query && query.almacen) || '';
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (pagina > 1) params.set('page', String(pagina));
  if (almacen) params.set('almacen', String(almacen));
  const texto = params.toString();
  return texto ? `/stock/productos?${texto}` : '/stock/productos';
}

function volverListaProductos(valor) {
  const texto = String(valor || '').trim();
  if (texto === '/stock/productos') return texto;
  if (!texto.startsWith('/stock/productos?')) return '/stock/productos';
  try {
    const url = new URL(texto, 'http://sputnik.local');
    if (url.pathname !== '/stock/productos') return '/stock/productos';
    return listaProductosUrl({
      q: url.searchParams.get('q'),
      page: url.searchParams.get('page'),
      almacen: url.searchParams.get('almacen'),
    });
  } catch (err) {
    return '/stock/productos';
  }
}

function colaListaProductos(query) {
  const lista = listaProductosUrl(query);
  const corte = lista.indexOf('?');
  return corte >= 0 ? lista.slice(corte) : '';
}
const POR_PAGINA = 40;

function mensaje(err) {
  return (err && err.message) || 'No se pudo completar.';
}

function lineasDe(body) {
  const ids = [].concat(body.productoId || []);
  const cantidades = [].concat(body.cantidad || []);
  return ids.map((productoId, i) => ({
    productoId: Number(productoId),
    cantidad: Number(String(cantidades[i] || '').replace(',', '.')),
  })).filter((linea) => linea.productoId && linea.cantidad > 0);
}

async function listarOperaciones(req, res, tipo) {
  await asegurarStock();
  const q = String(req.query.q || '').trim();
  const almacenId = Number(req.query.almacen) || '';
  const extra = { tipo };
  if (almacenId) extra.almacenId = almacenId;
  const filtro = filtroTexto(q, extra);
  const total = await OperacionStock.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const operaciones = await OperacionStock.find(filtro)
    .sort({ fecha: -1, odooId: -1 })
    .skip((pagina - 1) * POR_PAGINA)
    .limit(POR_PAGINA)
    .lean();
  const titulo = tipo === 'outgoing' ? 'Entregas Odoo' : 'Recepciones';
  const propias = tipo === 'outgoing'
    ? await OrdenEntrega.find({}).sort({ fecha: -1, seq: -1 }).limit(200).lean()
    : [];
  res.render(tipo === 'outgoing' ? 'stock-operaciones' : 'stock-operaciones', {
    title: titulo,
    seccion: tipo === 'outgoing' ? 'expedicion-odoo' : 'stock',
    titulo,
    tipo,
    operaciones,
    propias,
    total,
    q,
    almacenId,
    almacenes: await almacenes(),
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q, { almacen: almacenId || '' }),
    dia,
    cantidad,
    etiquetaEstado,
  });
}

router.post('/stock/actualizar', verStock, asyncRoute(async (req, res) => {
  const volver = String(req.body.volver || '/stock/productos');
  const destino = volver.startsWith('/stock') ? volver : '/stock/productos';
  try {
    const resultado = await sincronizarStock();
    avisar(req, 'ok', `Stock actualizado: ${resultado.productos} productos, ${resultado.recepciones} recepciones y ${resultado.entregas} entregas.`);
  } catch (err) {
    avisar(req, 'error', mensaje(err));
  }
  return terminarActualizacion(req, res, destino);
}));

router.get('/stock', verStock, (req, res) => {
  res.redirect('/stock/productos');
});

router.get('/stock/reponer', verStock, asyncRoute(async (req, res) => {
  await asegurarStock();
  const q = String(req.query.q || '').trim();
  const filtro = filtroProducto(q, {
    stk: { $ne: false },
    rv: { $ne: false },
    minReposicion: { $ne: null },
  });
  const candidatos = await ProductoStock.find(filtro)
    .sort({ codigo: 1, nombre: 1 })
    .select('odooId codigo nombre unidad existencia minReposicion stk')
    .lean();
  const movimientos = await resumenMovimientos(candidatos.map((producto) => producto.odooId));
  const todos = [];
  candidatos.forEach((producto) => {
    const movimiento = movimientos.get(producto.odooId) || { vendidas: 0, entregadas: 0 };
    const existencia = Number(producto.existencia) || 0;
    const comprometidas = Math.max(0, (Number(movimiento.vendidas) || 0) - (Number(movimiento.entregadas) || 0));
    const disponible = Math.round((existencia - comprometidas) * 1000) / 1000;
    const minimo = Number(producto.minReposicion);
    if (!Number.isFinite(minimo) || disponible >= minimo) return;
    todos.push({
      odooId: producto.odooId,
      codigo: producto.codigo || '',
      nombre: producto.nombre || '',
      unidad: producto.unidad || '',
      existencia,
      comprometidas,
      disponible,
      minReposicion: minimo,
    });
  });
  const total = todos.length;
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const productos = todos.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA);
  res.render('stock-reposicion', {
    title: 'Stock a reponer',
    seccion: 'stock-reponer',
    productos,
    total,
    q,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q),
    cantidad,
  });
}));

function idsPedidos(valor) {
  return [...new Set([].concat(valor || []).map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))].slice(0, 4000);
}

function stockDe(producto, almacenId) {
  if (!almacenId) return Number(producto.existencia) || 0;
  const base = (producto.bases || []).find((item) => Number(item.almacenId) === Number(almacenId));
  return base ? Number(base.cantidad) || 0 : 0;
}

async function productosParaPdf(req) {
  await asegurarStock();
  const q = String((req.body && req.body.q) || req.query.q || '').trim();
  const almacenId = Number((req.body && req.body.almacen) || req.query.almacen) || '';
  const ids = idsPedidos((req.body && req.body.id) || req.query.id);
  const extra = {};
  if (almacenId) extra['bases.almacenId'] = almacenId;
  const filtro = ids.length ? { activo: { $ne: false }, odooId: { $in: ids } } : filtroProducto(q, extra);
  const productos = await ProductoStock.find(filtro).select('odooId codigo nombre unidad existencia bases').sort({ nombre: 1, codigo: 1 }).lean();
  const lista = await almacenes();
  const almacen = almacenId ? lista.find((item) => Number(item.odooId) === Number(almacenId)) : null;
  return {
    q,
    almacen: almacen ? (almacen.codigo || almacen.nombre || '') : '',
    productos: productos.map((producto) => ({
      codigo: producto.codigo,
      nombre: producto.nombre,
      unidad: producto.unidad,
      stock: stockDe(producto, almacenId),
    })),
  };
}

async function enviarPdfStock(req, res) {
  const datos = await productosParaPdf(req);
  const pdf = await generarPdfStockLista(datos);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${pdf.nombre}"`);
  res.send(pdf.buffer);
}

router.get('/stock/productos/ids', verProducto, asyncRoute(async (req, res) => {
  await asegurarStock();
  const q = String(req.query.q || '').trim();
  const almacenId = Number(req.query.almacen) || '';
  const extra = {};
  if (almacenId) extra['bases.almacenId'] = almacenId;
  const productos = await ProductoStock.find(filtroProducto(q, extra)).select('odooId').sort({ nombre: 1, codigo: 1 }).lean();
  res.json({ ids: productos.map((producto) => producto.odooId) });
}));

router.get('/stock/productos/pdf', verProducto, asyncRoute(enviarPdfStock));
router.post('/stock/productos/pdf', verProducto, asyncRoute(enviarPdfStock));

router.get('/stock/elegir-productos', verProducto, asyncRoute(async (req, res) => {
  const volver = volverConDestino(
    req.query.volver,
    (ruta) => ruta === '/stock/recepciones/nueva' || ruta === '/stock/entregas/nueva' || /^\/ventas\/\d+$/.test(ruta),
    '/stock/productos',
  );
  return renderElegirProductos(req, res, {
    seccion: /^\/ventas\//.test(volver) ? 'ventas' : 'stock',
    accion: '/stock/elegir-productos',
    volver,
    filtro: { activo: { $ne: false } },
  });
}));

router.get('/stock/productos/buscar', verProducto, asyncRoute(async (req, res) => {
  const productos = await buscarProductos(req.query.q);
  res.json(productos.map((producto) => ({
    id: producto.odooId,
    codigo: producto.codigo,
    nombre: producto.nombre,
    unidad: producto.unidad,
    unidadId: producto.unidadId,
    fap: producto.fap !== false,
    stk: producto.stk !== false,
    rv: producto.rv !== false,
    opdf: producto.opdf === 'stk' || producto.opdf === 'rv' ? producto.opdf : 'fap',
  })));
}));

router.get('/stock/contactos', verStock, asyncRoute(async (req, res) => {
  try {
    res.json(await buscarContactos(req.query.q, req.query.tipo));
  } catch (err) {
    res.status(502).json({ error: mensaje(err) });
  }
}));

router.get('/stock/productos', verProducto, asyncRoute(async (req, res) => {
  await asegurarStock();
  await asegurarOpdfInicial();
  const q = String(req.query.q || '').trim();
  const almacenId = Number(req.query.almacen) || '';
  const extra = {};
  if (almacenId) extra['bases.almacenId'] = almacenId;
  const filtro = filtroProducto(q, extra);
  const total = await ProductoStock.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const productos = await ProductoStock.find(filtro)
    .sort({ codigo: 1, nombre: 1 })
    .skip((pagina - 1) * POR_PAGINA)
    .limit(POR_PAGINA)
    .lean();
  const ids = productos.map((producto) => producto.odooId);
  const [movimientos, compras, fabricacion] = await Promise.all([
    resumenMovimientos(ids),
    comprasPorProducto(ids),
    fabricacionAbierta(productos),
  ]);
  const suma = (lista) => (lista || []).reduce((total, item) => total + item.cantidad, 0);
  const detalle = (lista) => (lista || []).map((item) => `${item.numero} ${cantidad(item.cantidad)}`).join(' · ');
  productos.forEach((producto) => {
    const movimiento = movimientos.get(producto.odooId) || { vendidas: 0, entregadas: 0, ventas: [], entregas: [] };
    producto.vendidas = movimiento.vendidas;
    producto.ventas = movimiento.ventas;
    producto.entregadas = movimiento.entregadas;
    producto.entregas = movimiento.entregas;
    producto.ocsSinAprobar = compras.sinAprobar.get(producto.odooId) || [];
    producto.sinAprobar = suma(producto.ocsSinAprobar);
    producto.detalleSinAprobar = detalle(producto.ocsSinAprobar);
    producto.ocsAprobadas = compras.aprobadaSinRecibir.get(producto.odooId) || [];
    producto.aprobadaSinRecibir = suma(producto.ocsAprobadas);
    producto.detalleAprobada = detalle(producto.ocsAprobadas);
    const abierta = fabricacion.get(producto.odooId) || { total: 0, ordenes: [] };
    producto.enFabricacion = abierta.total;
    producto.detalleFabricacion = detalle(abierta.ordenes);
  });
  res.render('stock-productos', {
    title: 'Productos',
    seccion: 'stock',
    puedeExistencia: req.session.user && req.session.user.nivel === 'administrador',
    productos,
    total,
    q,
    almacenId,
    almacenes: await almacenes(),
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q, { almacen: almacenId || '' }),
    cantidad,
    colaLista: colaListaProductos({ q, page: pagina, almacen: almacenId }),
  });
}));

function compraEnPesos(usos) {
  const compras = (usos && usos.compras) || [];
  const fila = compras.find((item) => Number(item.precio) > 0) || null;
  if (!fila) return false;
  const moneda = String(fila.moneda || 'ARS').trim().toUpperCase();
  return moneda === 'ARS' || moneda === 'AR$' || moneda === '$AR';
}

async function formularioProducto(res, producto, volver) {
  const opciones = await opcionesProducto();
  const [listas, usos, dolar] = await Promise.all([
    producto ? leerListasMaterial(producto) : [],
    producto ? usosDelProducto(producto) : null,
    producto ? cotizacionOficial() : null,
  ]);
  res.render('stock-producto', {
    title: producto ? 'Editar producto' : 'Crear producto',
    seccion: 'stock',
    producto,
    listas,
    usos,
    categorias: opciones.categorias,
    unidades: opciones.unidades,
    formatPrecio,
    compraPesos: compraEnPesos(usos),
    dolarVenta: dolar && dolar.venta != null ? Number(dolar.venta) : null,
    volver: volverListaProductos(volver),
  });
}

router.get('/stock/productos/nuevo', verProducto, asyncRoute(async (req, res) => {
  await formularioProducto(res, null, listaProductosUrl(req.query));
}));

router.post('/stock/productos', verProducto, asyncRoute(async (req, res) => {
  try {
    const ficha = await guardarProducto(null, datosProducto(req.body));
    avisar(req, 'ok', `${ficha.nombre} creado.`);
    res.redirect('/stock/productos');
  } catch (err) {
    avisar(req, 'error', mensaje(err));
    res.redirect('/stock/productos/nuevo');
  }
}));

router.post('/stock/productos/ajustes', verProducto, asyncRoute(async (req, res) => {
  try {
    const puedeExistencia = req.session.user && req.session.user.nivel === 'administrador';
    res.json(await guardarAjustesLista(req.body && req.body.cambios, { puedeExistencia }));
  } catch (err) {
    res.status(err.status || 400).json({ error: mensaje(err) });
  }
}));

router.get('/stock/productos/:id/etiqueta', verProducto, asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(404).type('text').send('El producto no existe.');
  let producto = await ProductoStock.findOne({ odooId: id }).select('odooId codigo nombre barcode').lean();
  if (!producto) {
    try {
      producto = await leerFichaProducto(id);
    } catch (err) {
      producto = null;
    }
  }
  if (!producto) return res.status(404).type('text').send('El producto no existe.');
  const tipo = req.query.tipo === 'barra' || req.query.tipo === 'qr' ? req.query.tipo : '';
  const pedidoFilas = req.query.filas != null && req.query.filas !== '';
  const pedidoColumnas = req.query.columnas != null && req.query.columnas !== '';
  const filas = pedidoFilas ? Number(req.query.filas) : null;
  const columnas = pedidoColumnas ? Number(req.query.columnas) : null;
  if ((pedidoFilas || pedidoColumnas) && (!Number.isInteger(filas) || !Number.isInteger(columnas))) {
    return res.status(400).type('text').send('Indicá filas y columnas enteras.');
  }
  try {
    const pdf = await etiquetaProducto(producto, { tipo, filas, columnas });
    const base = String(producto.codigo || id).replace(/[^\w.-]+/g, '_');
    const nombre = `${filas ? 'etiquetas' : 'etiqueta'}-${base}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${nombre}"`);
    res.send(pdf);
  } catch (err) {
    res.status(err.status || 400).type('text').send(mensaje(err));
  }
}));

router.get('/stock/productos/:id', verProducto, asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  const volver = listaProductosUrl(req.query);
  if (!id) return res.redirect(volver);
  try {
    const producto = await leerFichaProducto(id);
    if (producto) {
      const local = await ProductoStock.findOne({ odooId: id }).select('minReposicion importacion iva fap stk rv opdf').lean();
      producto.minReposicion = local && local.minReposicion != null ? local.minReposicion : null;
      producto.importacion = Boolean(local && local.importacion);
      producto.iva = local && local.iva != null ? local.iva : 21;
      producto.fap = !local || local.fap !== false;
      producto.stk = !local || local.stk !== false;
      producto.rv = !local || local.rv !== false;
      producto.opdf = local && (local.opdf === 'stk' || local.opdf === 'rv') ? local.opdf : 'fap';
    }
    if (!producto) {
      avisar(req, 'error', 'Ese producto no está en Odoo.');
      return res.redirect(volver);
    }
    await formularioProducto(res, producto, volver);
  } catch (err) {
    avisar(req, 'error', mensaje(err));
    res.redirect(volver);
  }
}));

router.post('/stock/productos/:id/listas/borrar', verProducto, asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  try {
    const producto = await leerFichaProducto(id);
    if (!producto) return res.status(404).json({ error: 'Ese producto no está en Odoo.' });
    await borrarListaMaterial(producto, req.body && req.body.bomId);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: mensaje(err) });
  }
}));

router.post('/stock/productos/:id/listas', verProducto, asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  try {
    const producto = await leerFichaProducto(id);
    if (!producto) return res.status(404).json({ error: 'Ese producto no está en Odoo.' });
    const lista = await guardarListaMaterial(producto, req.body || {});
    res.json(lista);
  } catch (err) {
    res.status(400).json({ error: mensaje(err) });
  }
}));

router.post('/stock/productos/:id', verProducto, asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  const volver = volverListaProductos(req.body && req.body.volver);
  try {
    await guardarProducto(id, datosProducto(req.body));
    avisar(req, 'ok', 'Producto actualizado.');
    res.redirect(volver);
  } catch (err) {
    avisar(req, 'error', mensaje(err));
    const cola = volver.startsWith('/stock/productos?') ? volver.slice('/stock/productos'.length) : '';
    res.redirect(id ? `/stock/productos/${id}${cola}` : volver);
  }
}));

router.get('/stock/recepciones/nueva', verStock, asyncRoute(async (req, res) => {
  await asegurarStock();
  res.render('stock-nueva', {
    title: 'Nueva recepción',
    seccion: 'stock',
    titulo: 'Nueva recepción',
    tipo: 'incoming',
    accion: '/stock/recepciones',
    contactoLabel: 'Proveedor',
    almacenes: await almacenes(),
  });
}));

router.post('/stock/recepciones', verStock, asyncRoute(async (req, res) => {
  try {
    const resultado = await crearOperacion({
      tipo: 'incoming',
      almacenId: req.body.almacenId,
      contactoId: req.body.contactoId,
      origen: req.body.origen,
      lineas: lineasDe(req.body),
    });
    avisar(req, resultado.aviso ? 'error' : 'ok', resultado.aviso
      ? `${resultado.numero} quedó creada en Odoo, pero no se pudo validar: ${resultado.aviso}`
      : `${resultado.numero} recibida.`);
  } catch (err) {
    avisar(req, 'error', mensaje(err));
    return res.redirect('/stock/recepciones/nueva');
  }
  res.redirect('/stock/recepciones');
}));

router.get('/stock/entregas/nueva', verStock, asyncRoute(async (req, res) => {
  await asegurarStock();
  res.render('stock-nueva', {
    title: 'Nueva entrega',
    seccion: 'expedicion-odoo',
    titulo: 'Nueva entrega',
    tipo: 'outgoing',
    accion: '/stock/entregas',
    contactoLabel: 'Cliente',
    almacenes: await almacenes(),
  });
}));

router.post('/stock/entregas', verStock, asyncRoute(async (req, res) => {
  try {
    const resultado = await crearOperacion({
      tipo: 'outgoing',
      almacenId: req.body.almacenId,
      contactoId: req.body.contactoId,
      origen: req.body.origen,
      lineas: lineasDe(req.body),
    });
    avisar(req, resultado.aviso ? 'error' : 'ok', resultado.aviso
      ? `${resultado.numero} quedó creada en Odoo, pero no se pudo validar: ${resultado.aviso}`
      : `${resultado.numero} entregada.`);
  } catch (err) {
    avisar(req, 'error', mensaje(err));
    return res.redirect('/stock/entregas/nueva');
  }
  res.redirect('/stock/entregas');
}));

router.post('/stock/recepciones/:id/aceptar', verStock, asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  try {
    await aceptarRecepcion(id, req.body || {});
    avisar(req, 'ok', 'Se aceptó la recepción.');
  } catch (err) {
    avisar(req, 'error', mensaje(err));
  }
  res.redirect(`/stock/recepciones/${id}`);
}));

router.post('/stock/recepciones/:id/devolver', verStock, asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  try {
    await devolverRecepcion(id, req.body || {});
    avisar(req, 'ok', 'Se devolvió la mercadería.');
  } catch (err) {
    avisar(req, 'error', mensaje(err));
  }
  res.redirect(`/stock/recepciones/${id}`);
}));

router.post('/stock/entregas/:id/aceptar', verStock, asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  try {
    await aceptarEntrega(id, req.body || {});
    avisar(req, 'ok', 'Se aceptó la entrega.');
  } catch (err) {
    avisar(req, 'error', mensaje(err));
  }
  res.redirect(`/stock/entregas/${id}`);
}));

router.post('/stock/entregas/:id/devolver', verStock, asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  try {
    await devolverEntrega(id, req.body || {});
    avisar(req, 'ok', 'Se devolvió la mercadería.');
  } catch (err) {
    avisar(req, 'error', mensaje(err));
  }
  res.redirect(`/stock/entregas/${id}`);
}));

router.get('/stock/recepciones', verStock, asyncRoute((req, res) => listarOperaciones(req, res, 'incoming')));
router.get('/stock/entregas', verStock, asyncRoute((req, res) => listarOperaciones(req, res, 'outgoing')));

router.get('/stock/:tipo/:id', verStock, asyncRoute(async (req, res) => {
  const tipo = req.params.tipo === 'entregas' ? 'outgoing' : req.params.tipo === 'recepciones' ? 'incoming' : '';
  if (!tipo) return res.redirect('/stock/productos');
  let operacion = null;
  try {
    operacion = await (tipo === 'outgoing' ? prepararEntrega : prepararRecepcion)(Number(req.params.id));
  } catch (err) {
    operacion = null;
  }
  if (!operacion) {
    operacion = await OperacionStock.findOne({ odooId: Number(req.params.id), tipo, activo: { $ne: false } }).lean();
  }
  if (!operacion) return res.redirect(tipo === 'outgoing' ? '/stock/entregas' : '/stock/recepciones');
  const abierta = operacion.estado !== 'done' && operacion.estado !== 'cancel';
  const conLineas = (operacion.lineas || []).some((linea) => linea && linea.moveId);
  res.render('stock-operacion', {
    title: operacion.numero || 'Operación',
    seccion: tipo === 'outgoing' ? 'expedicion-odoo' : 'stock',
    operacion,
    volver: tipo === 'outgoing' ? '/stock/entregas' : '/stock/recepciones',
    puedeAceptar: abierta && conLineas,
    puedeDevolver: operacion.estado === 'done' && conLineas,
    dia,
    cantidad,
    etiquetaEstado,
  });
}));

module.exports = router;
