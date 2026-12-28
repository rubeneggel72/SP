const express = require('express');
const { requireSeccion } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { avisar } = require('../lib/flash');
const { pageNum, paginar } = require('../lib/paginacion');
const { fold, terminosBusqueda, coincideBusqueda } = require('../lib/texto');
const { formatDia, formatCantidad, formatPrecio } = require('../lib/format');
const OrdenVenta = require('../models/OrdenVenta');
const ProductoGenerico = require('../models/ProductoGenerico');
const ProductoStock = require('../models/ProductoStock');
const DespieceGenerico = require('../models/DespieceGenerico');
const OrdenManufactura = require('../models/OrdenManufactura');
const { asegurarGenericosIniciales } = require('./admin');
const { asegurarStock } = require('../lib/stock');
const { crearOrdenFabricacion } = require('../lib/manufactura');
const { filasEntrega, conExistencia, entregarExpedicion, devolverExpedicion, anotarExpediciones } = require('../lib/expedicion');
const Expedicion = require('../models/Expedicion');
const Remito = require('../models/Remito');
const Captura = require('../models/Captura');
const { puedeAbrirCaptura, puedeAsignarRemito, listarRemitosParaAsignar, asignarRemitoAOrden, quitarRemitoDeOrden, remitosDeOrden } = require('../lib/capturas');
const { generarPdfRemito } = require('../lib/pdfRemito');

const SECCIONES = [
  { ruta: '/calidad', title: 'Calidad', seccion: 'calidad' },
  { ruta: '/administracion', title: 'Administración', seccion: 'administracion' },
];

const router = express.Router();
const PAGE_SIZE = 20;
const ESTADOS_MO = {
  'sin-comenzar': 'Sin comenzar',
  comenzado: 'En proceso',
  pausado: 'Pausado',
  completado: 'Completado',
  'completo-parcial': 'Completo parcial',
  anulado: 'Anulado',
};
const COLUMNAS = {
  numero: (fila) => fila.numero,
  cliente: (fila) => fila.cliente,
  fecha: (fila) => fila.fechaMs || 0,
  producto: (fila) => fila.producto,
  descripcion: (fila) => fila.descripcion,
};

function compararFilas(col, dir) {
  const leer = COLUMNAS[col] || COLUMNAS.fecha;
  const signo = dir === 'asc' ? 1 : -1;
  return (a, b) => {
    const va = leer(a);
    const vb = leer(b);
    const vacioA = va == null || va === '';
    const vacioB = vb == null || vb === '';
    if (vacioA && vacioB) return 0;
    if (vacioA) return 1;
    if (vacioB) return -1;
    if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * signo;
    return String(va).localeCompare(String(vb), 'es', { sensitivity: 'base', numeric: true }) * signo;
  };
}

router.get('/ingenieria/productos-genericos', requireSeccion('ingenieria'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const col = Object.prototype.hasOwnProperty.call(COLUMNAS, req.query.col) ? req.query.col : '';
  const dir = req.query.dir === 'asc' ? 'asc' : 'desc';
  await asegurarGenericosIniciales();
  const genericos = await ProductoGenerico.find({}).select('productoId nombre').lean();
  const ids = new Set(genericos.map((item) => Number(item.productoId)).filter(Boolean));
  const nombres = new Map(genericos.map((item) => [fold(item.nombre), item.nombre]));
  let filas = [];
  if (ids.size || nombres.size) {
    const ordenes = await OrdenVenta.find({
      estado: 'sale',
      $or: [
        { 'lineas.productoId': { $in: [...ids] } },
        { 'lineas.producto': { $in: genericos.map((item) => item.nombre).filter(Boolean) } },
      ],
    }).select('odooId numero cliente fecha lineas.id lineas.productoId lineas.producto lineas.detalle lineas.tipo').lean();
    ordenes.forEach((orden) => {
      const fechaMs = orden.fecha ? new Date(orden.fecha).getTime() : 0;
      (orden.lineas || []).forEach((linea) => {
        if (linea.tipo) return;
        const id = Number(linea.productoId);
        const lineaId = Number(linea.id);
        const nombreLinea = fold(linea.producto);
        if (!lineaId || (!ids.has(id) && !nombres.has(nombreLinea))) return;
        filas.push({
          ventaId: orden.odooId,
          lineaId,
          numero: orden.numero || '',
          cliente: orden.cliente || '',
          fecha: orden.fecha || null,
          fechaTexto: formatDia(orden.fecha),
          fechaMs: Number.isNaN(fechaMs) ? 0 : fechaMs,
          producto: linea.producto || nombres.get(nombreLinea) || '',
          descripcion: linea.detalle || '',
        });
      });
    });
  }
  const terminos = terminosBusqueda(q);
  if (terminos.length) {
    filas = filas.filter((fila) => {
      const texto = fold([fila.numero, fila.cliente, fila.fechaTexto, fila.producto, fila.descripcion].join(' '));
      return coincideBusqueda(texto, terminos);
    });
  }
  filas.sort(compararFilas(col || 'fecha', col ? dir : 'desc'));
  const total = filas.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const paginaFilas = filas.slice((pagina - 1) * PAGE_SIZE, pagina * PAGE_SIZE);
  const hrefColumna = (clave) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    params.set('col', clave);
    params.set('dir', col === clave && dir === 'asc' ? 'desc' : 'asc');
    return `/ingenieria/productos-genericos?${params}`;
  };
  const limpiar = new URLSearchParams();
  if (col) {
    limpiar.set('col', col);
    limpiar.set('dir', dir);
  }
  const extra = {};
  if (col) {
    extra.col = col;
    extra.dir = dir;
  }
  res.render('ingenieria-genericos', {
    title: 'Productos genéricos',
    seccion: 'ingenieria',
    filas: paginaFilas,
    q,
    col,
    dir: col ? dir : 'desc',
    total,
    pagina,
    paginas,
    hrefColumna,
    hrefLimpiar: limpiar.toString() ? `/ingenieria/productos-genericos?${limpiar}` : '/ingenieria/productos-genericos',
    paginacion: paginar(pagina, paginas, q, extra),
    claseCuerpo: 'lista-fit',
  });
}));

function leerCantidad(valor) {
  const s = String(valor ?? '').trim();
  if (!s) return null;
  let limpio = s.replace(/\s/g, '');
  if (limpio.includes(',') && limpio.includes('.')) limpio = limpio.replace(/\./g, '').replace(',', '.');
  else if (limpio.includes(',')) limpio = limpio.replace(',', '.');
  const n = Number(limpio);
  if (!Number.isFinite(n) || n <= 0 || n > 1e6) return null;
  return Math.round(n * 1000) / 1000;
}

async function genericosPorId() {
  await asegurarGenericosIniciales();
  const genericos = await ProductoGenerico.find({}).select('productoId nombre').lean();
  return {
    ids: new Set(genericos.map((item) => Number(item.productoId)).filter(Boolean)),
    nombres: new Map(genericos.map((item) => [fold(item.nombre), item.nombre])),
  };
}

function esLineaGenerica(linea, ids, nombres) {
  if (!linea || linea.tipo) return false;
  const id = Number(linea.productoId);
  return ids.has(id) || nombres.has(fold(linea.producto));
}

function ultimoEstado(orden) {
  const lista = (orden && orden.estadosProduccion) || [];
  return lista.slice().sort((a, b) => new Date(b.creadoEn || 0) - new Date(a.creadoEn || 0))[0] || null;
}

async function presentarLineas(lineas) {
  const ids = [...new Set(lineas.map((linea) => Number(linea.ordenOdooId)).filter(Boolean))];
  const idsProducto = [...new Set(lineas.map((linea) => Number(linea.productoId)).filter(Boolean))];
  const [ordenes, productos] = await Promise.all([
    ids.length
      ? OrdenManufactura.find({ odooId: { $in: ids } })
        .select('odooId referencia fechaEstimadaInicio fechaEstimada estadosProduccion')
        .lean()
      : [],
    idsProducto.length
      ? ProductoStock.find({ odooId: { $in: idsProducto } }).select('odooId fap stk rv opdf').lean()
      : [],
  ]);
  const porId = new Map(ordenes.map((orden) => [orden.odooId, orden]));
  const porProducto = new Map(productos.map((producto) => [producto.odooId, producto]));
  return lineas.map((linea) => {
    const orden = linea.ordenOdooId ? porId.get(Number(linea.ordenOdooId)) : null;
    const estado = ultimoEstado(orden);
    const local = porProducto.get(Number(linea.productoId));
    const verFap = true;
    const verStk = !local || local.stk !== false;
    const verRv = !local || local.rv !== false;
    const pedida = linea.marca === 'fap' || linea.marca === 'stk' || linea.marca === 'rv' ? linea.marca : '';
    const elegida = (pedida === 'fap' && verFap) || (pedida === 'stk' && verStk) || (pedida === 'rv' && verRv)
      ? pedida
      : '';
    const marca = {
      verFap,
      verStk,
      verRv,
      marcaFap: elegida === 'fap',
      marcaStk: elegida === 'stk',
      marcaRv: elegida === 'rv',
    };
    return {
      productoId: linea.productoId,
      nombre: linea.nombre || '',
      cantidad: linea.cantidad,
      cantidadTexto: formatCantidad(linea.cantidad),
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
      verFap: marca.verFap,
      verStk: marca.verStk,
      verRv: marca.verRv,
      marcaFap: marca.marcaFap,
      marcaStk: marca.marcaStk,
      marcaRv: marca.marcaRv,
    };
  });
}

async function itemGenerico(ventaId, lineaId) {
  const orden = await OrdenVenta.findOne({ odooId: ventaId, estado: 'sale' })
    .select('odooId numero cliente titulo fecha entrega equipo lineas')
    .lean();
  if (!orden) return null;
  const { ids, nombres } = await genericosPorId();
  const linea = (orden.lineas || []).find((item) => Number(item.id) === lineaId && esLineaGenerica(item, ids, nombres));
  if (!linea) return null;
  const despiece = await DespieceGenerico.findOne({ ventaId, lineaId }).lean();
  return {
    ventaId: orden.odooId,
    lineaId,
    numero: orden.numero || '',
    cliente: orden.cliente || '',
    titulo: orden.titulo || '',
    fecha: orden.fecha || null,
    entrega: orden.entrega || null,
    equipo: Boolean(orden.equipo),
    fechaTexto: formatDia(orden.fecha),
    producto: linea.producto || '',
    descripcion: linea.detalle || '',
    lineas: await presentarLineas(despiece && despiece.lineas || []),
    guardadas: despiece && despiece.lineas || [],
  };
}

async function guardarDespiece(item, body, usuario) {
  const ids = [].concat(body.productoId || []);
  const cantidades = [].concat(body.cantidad || []);
  const descripciones = [].concat(body.descripcion || []);
  const marcas = [].concat(body.marca || []);
  const pedidas = [];
  const vistos = new Set();
  for (let i = 0; i < ids.length; i += 1) {
    const productoId = Number(ids[i]);
    if (!productoId) continue;
    if (vistos.has(productoId)) throw new Error('Un producto está repetido en la lista.');
    vistos.add(productoId);
    const cantidad = leerCantidad(cantidades[i]);
    if (cantidad == null) throw new Error('Indicá la cantidad de cada producto.');
    const marcaPedida = ['fap', 'stk', 'rv'].includes(marcas[i]) ? marcas[i] : '';
    pedidas.push({
      productoId,
      cantidad,
      descripcion: String(descripciones[i] || '').replace(/\s+/g, ' ').trim().slice(0, 240),
      marca: marcaPedida,
    });
  }
  const productos = pedidas.length
    ? await ProductoStock.find({
      odooId: { $in: pedidas.map((linea) => linea.productoId) },
      activo: { $ne: false },
    }).select('odooId nombre fap stk rv').lean()
    : [];
  const porProducto = new Map(productos.map((producto) => [producto.odooId, producto]));
  const anteriores = new Map((item.guardadas || []).map((linea) => [Number(linea.productoId), linea]));
  const vivas = new Set(item.lineas.filter((linea) => linea.ordenOdooId).map((linea) => Number(linea.productoId)));
  const pedidasIds = new Set(pedidas.map((linea) => linea.productoId));
  for (const id of vivas) {
    if (!pedidasIds.has(id)) throw new Error('No se puede quitar un producto que ya tiene orden de manufactura. Primero hay que borrar esa orden.');
  }
  const persistir = (lineas) => DespieceGenerico.updateOne(
    { ventaId: item.ventaId, lineaId: item.lineaId },
    { $set: { ventaId: item.ventaId, lineaId: item.lineaId, lineas } },
    { upsert: true }
  );
  const resultado = [];
  try {
    for (const pedida of pedidas) {
      const producto = porProducto.get(pedida.productoId);
      if (!producto) throw new Error('Ese producto no está en el catálogo.');
      const previa = anteriores.get(pedida.productoId);
      const viva = vivas.has(pedida.productoId);
      const visible = {
        fap: true,
        stk: producto.stk !== false,
        rv: producto.rv !== false,
      };
      const marca = visible[pedida.marca]
        ? pedida.marca
        : (previa && visible[previa.marca] ? previa.marca : '');
      const linea = {
        productoId: pedida.productoId,
        nombre: producto.nombre,
        cantidad: pedida.cantidad,
        descripcion: pedida.descripcion,
        autorId: previa && previa.autorId ? previa.autorId : (usuario && usuario.id) || null,
        autorNombre: previa && previa.autorNombre ? previa.autorNombre : (usuario && usuario.nombre) || '',
        autorAvatar: previa && previa.autorAvatar ? previa.autorAvatar : (usuario && usuario.avatar) || '',
        ordenOdooId: viva ? previa.ordenOdooId : null,
        marca,
      };
      if (!viva && marca === 'fap') {
        const textoProducto = pedida.descripcion ? `${producto.nombre}-${pedida.descripcion}` : producto.nombre;
        const creada = await crearOrdenFabricacion({
          productoId: pedida.productoId,
          cantidad: pedida.cantidad,
          origen: item.numero,
          equipo: item.equipo,
          productoTexto: textoProducto,
          cliente: item.cliente,
          titulo: item.titulo,
          fechaVenta: item.fecha,
          fechaEntrega: item.entrega,
        });
        linea.ordenOdooId = creada.odooId;
      }
      resultado.push(linea);
    }
    await persistir(resultado);
    return { creadas: resultado.filter((linea) => linea.ordenOdooId && !vivas.has(linea.productoId)).length };
  } catch (err) {
    const hechas = new Set(resultado.map((linea) => linea.productoId));
    const resto = (item.guardadas || []).filter((linea) => !hechas.has(Number(linea.productoId)));
    if (resultado.length || resto.length) await persistir(resultado.concat(resto));
    throw err;
  }
}

function volverGenerico(valor) {
  const volver = String(valor || '');
  if (/^\/ingenieria\/productos-genericos\/\d+\/\d+$/.test(volver)) return volver;
  return '/ingenieria/productos-genericos';
}

function compararEleccion(dir) {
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

function urlEleccionGenerico(cambios, actual) {
  const params = new URLSearchParams();
  const q = Object.prototype.hasOwnProperty.call(cambios, 'q') ? cambios.q : actual.q;
  const col = cambios.col || actual.col;
  const dir = cambios.dir || actual.dir;
  const page = cambios.page || '';
  if (actual.volver) params.set('volver', actual.volver);
  if (q) params.set('q', q);
  if (!(col === 'codigo' && dir === 'asc')) {
    params.set('col', col);
    params.set('dir', dir);
  }
  if (page && page !== 1) params.set('page', String(page));
  const consulta = params.toString();
  return consulta ? `/ingenieria/productos-genericos/elegir-productos?${consulta}` : '/ingenieria/productos-genericos/elegir-productos';
}

router.get('/ingenieria/productos-genericos/elegir-productos', requireSeccion('ingenieria'), asyncRoute(async (req, res) => {
  const volver = volverGenerico(req.query.volver);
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
    productos = await ProductoStock.find({ activo: { $ne: false } }).lean();
  } catch (err) {
    aviso = 'No se pudieron leer los productos.';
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
    return compararEleccion(dir)(columnas[col](a), columnas[col](b));
  });
  const paginas = Math.max(1, Math.ceil(lista.length / 40));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const paginaLista = lista.slice((pagina - 1) * 40, pagina * 40);
  const actual = { q, col, dir, volver };
  const extra = { volver };
  if (!(col === 'codigo' && dir === 'asc')) {
    extra.col = col;
    extra.dir = dir;
  }
  return res.render('elegir-lista', {
    title: 'Productos',
    seccion: 'ingenieria',
    accion: '/ingenieria/productos-genericos/elegir-productos',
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
      const flags = [
        `elegirProducto=${producto.odooId}`,
        `productoNombre=${encodeURIComponent(nombre)}`,
        `stk=${producto.stk === false ? '0' : '1'}`,
        `rv=${producto.rv === false ? '0' : '1'}`,
        `fap=${producto.fap === false ? '0' : '1'}`,
      ].join('&');
      return {
        codigo: producto.codigo || '—',
        nombre: producto.nombre || '—',
        categoria: producto.categoria || '—',
        unidad: producto.unidad || '—',
        precio: producto.precio == null ? '—' : formatPrecio(producto.precio),
        href: `${volver}?${flags}`,
      };
    }),
    total: lista.length,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q, extra),
    hrefColumna: (clave) => urlEleccionGenerico({ col: clave, dir: col === clave && dir === 'asc' ? 'desc' : 'asc' }, actual),
    hrefLimpiar: urlEleccionGenerico({ q: '' }, actual),
    aviso,
  });
}));

router.get('/ingenieria/productos-genericos/:ventaId/:lineaId', requireSeccion('ingenieria'), asyncRoute(async (req, res) => {
  const ventaId = Number(req.params.ventaId);
  const lineaId = Number(req.params.lineaId);
  const item = ventaId && lineaId ? await itemGenerico(ventaId, lineaId) : null;
  if (!item) {
    avisar(req, 'error', 'Ese ítem genérico no está en una orden de venta aprobada.');
    return res.redirect('/ingenieria/productos-genericos');
  }
  return res.render('ingenieria-generico', {
    title: item.numero || 'Producto genérico',
    seccion: 'ingenieria',
    item,
  });
}));

router.post('/ingenieria/productos-genericos/:ventaId/:lineaId/marca', requireSeccion('ingenieria'), asyncRoute(async (req, res) => {
  const ventaId = Number(req.params.ventaId);
  const lineaId = Number(req.params.lineaId);
  const productoId = Number(req.body && req.body.productoId);
  const marca = ['fap', 'stk', 'rv'].includes(req.body && req.body.marca) ? req.body.marca : '';
  const json = (req.get('Accept') || '').includes('application/json');
  const fallo = (mensaje) => (json ? res.status(400).json({ error: mensaje }) : res.redirect(`/ingenieria/productos-genericos/${ventaId}/${lineaId}`));
  if (!ventaId || !lineaId || !productoId) return fallo('Elegí el producto.');
  const item = await itemGenerico(ventaId, lineaId);
  if (!item) return fallo('Ese ítem genérico no está en una orden de venta aprobada.');
  const previa = (item.guardadas || []).find((linea) => Number(linea.productoId) === productoId);
  if (!previa) return fallo('Guardá el producto antes de cambiar la marca.');
  const producto = await ProductoStock.findOne({ odooId: productoId }).select('nombre stk rv').lean();
  const visible = {
    fap: true,
    stk: !producto || producto.stk !== false,
    rv: !producto || producto.rv !== false,
  };
  if (marca && !visible[marca]) return fallo('Ese producto no muestra esa marca.');
  let creada = null;
  if (marca === 'fap' && !previa.ordenOdooId) {
    const nombre = previa.nombre || (producto && producto.nombre) || '';
    try {
      creada = await crearOrdenFabricacion({
        productoId,
        cantidad: previa.cantidad,
        origen: item.numero,
        equipo: item.equipo,
        productoTexto: previa.descripcion ? `${nombre}-${previa.descripcion}` : nombre,
        cliente: item.cliente,
        titulo: item.titulo,
        fechaVenta: item.fecha,
        fechaEntrega: item.entrega,
      });
    } catch (err) {
      return fallo(err.message || 'No se pudo crear la orden de fabricación.');
    }
  }
  const campos = { 'lineas.$[linea].marca': marca };
  if (creada) campos['lineas.$[linea].ordenOdooId'] = creada.odooId;
  await DespieceGenerico.updateOne(
    { ventaId, lineaId },
    { $set: campos },
    { arrayFilters: [{ 'linea.productoId': productoId }] }
  );
  if (json) {
    if (!creada) return res.json({ ok: true });
    const local = await OrdenManufactura.findOne({ odooId: creada.odooId }).select('_id referencia').lean();
    return res.json({
      ok: true,
      ordenMongoId: local ? String(local._id) : '',
      referencia: (local && local.referencia) || creada.referencia || '',
    });
  }
  avisar(req, 'ok', 'Se actualizó la marca.');
  return res.redirect(`/ingenieria/productos-genericos/${ventaId}/${lineaId}`);
}));

router.post('/ingenieria/productos-genericos/:ventaId/:lineaId', requireSeccion('ingenieria'), asyncRoute(async (req, res) => {
  const ventaId = Number(req.params.ventaId);
  const lineaId = Number(req.params.lineaId);
  const volver = `/ingenieria/productos-genericos/${ventaId}/${lineaId}`;
  const item = ventaId && lineaId ? await itemGenerico(ventaId, lineaId) : null;
  if (!item) {
    avisar(req, 'error', 'Ese ítem genérico no está en una orden de venta aprobada.');
    return res.redirect('/ingenieria/productos-genericos');
  }
  try {
    const resumen = await guardarDespiece(item, req.body || {}, req.session.user);
    avisar(req, 'ok', resumen.creadas
      ? 'Se guardaron los productos. La orden de fabricación se creó en las líneas con FAP.'
      : 'Se guardaron los productos.');
    if ((req.get('Accept') || '').includes('application/json')) return res.json({ ok: true });
  } catch (err) {
    const mensaje = err.message || 'No se pudieron guardar los productos.';
    if ((req.get('Accept') || '').includes('application/json')) return res.status(400).json({ error: mensaje });
    avisar(req, 'error', mensaje);
  }
  return res.redirect(volver);
}));

router.get('/expedicion', requireSeccion('stock'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const terminos = terminosBusqueda(q);
  const filtro = terminos.length
    ? { $and: terminos.map((termino) => ({ texto: termRegexSeguro(termino) })) }
    : {};
  const total = await Expedicion.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = await Expedicion.find(filtro)
    .sort({ fecha: -1, numero: -1 })
    .skip((pagina - 1) * PAGE_SIZE)
    .limit(PAGE_SIZE)
    .lean();
  await anotarExpediciones(filas);
  res.render('expedicion', {
    title: 'Órdenes de entrega',
    seccion: 'expedicion',
    filas,
    q,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q),
  });
}));

router.get('/expedicion/:id', requireSeccion('stock'), asyncRoute(async (req, res) => {
  const ventaId = Number(req.params.id);
  const fila = Number.isInteger(ventaId) && ventaId > 0
    ? await Expedicion.findOne({ ventaId }).lean()
    : null;
  if (!fila) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'Esa orden de entrega no existe.' });
  const remitosOrden = await remitosDeOrden({ id: fila.ventaId, numero: fila.numero, tipo: 'entrega' });
  remitosOrden.forEach((remito) => {
    remito.tipo = 'remito';
    remito.ordenCargadaId = fila.ventaId;
    remito.ordenCargadaTipo = 'entrega';
    remito.puedeVer = puedeAbrirCaptura(req.session.user, remito);
  });
  const puedeAsignar = puedeAsignarRemito(req.session.user, { tipo: 'remito', clase: 'comun' });
  const remitosLibres = puedeAsignar ? await listarRemitosParaAsignar('comun') : [];
  return res.render('expedicion-detalle', {
    title: fila.numero || 'Órdenes de entrega',
    seccion: 'expedicion',
    fila,
    productos: await conExistencia(await filasEntrega(fila)),
    remitosOrden,
    remitosLibres,
    puedeAsignarRemito: puedeAsignar,
    asignarAction: `/expedicion/${fila.ventaId}/remito`,
    quitarBase: `/expedicion/${fila.ventaId}/remito`,
  });
}));

router.post('/expedicion/:id/remito', requireSeccion('stock'), asyncRoute(async (req, res) => {
  const ventaId = Number(req.params.id);
  const volver = Number.isInteger(ventaId) && ventaId > 0 ? `/expedicion/${ventaId}` : '/expedicion';
  const fila = Number.isInteger(ventaId) && ventaId > 0 ? await Expedicion.findOne({ ventaId }).select('ventaId numero').lean() : null;
  const capturaId = /^[a-f0-9]{24}$/i.test(String(req.body && req.body.captura || '')) ? String(req.body.captura) : '';
  const doc = capturaId ? await Captura.findById(capturaId).select('-imagen') : null;
  if (!fila || !doc || doc.tipo !== 'remito' || doc.clase !== 'comun') {
    avisar(req, 'error', 'Elegí un remito común.');
    return res.redirect(volver);
  }
  await asignarRemitoAOrden(doc, { id: fila.ventaId, numero: fila.numero || '', tipo: 'entrega' });
  avisar(req, 'ok', 'Se asignó el remito a la orden.');
  return res.redirect(volver);
}));

router.post('/expedicion/:id/remito/:capturaId/quitar', requireSeccion('stock'), asyncRoute(async (req, res) => {
  const ventaId = Number(req.params.id);
  const volver = Number.isInteger(ventaId) && ventaId > 0 ? `/expedicion/${ventaId}` : '/expedicion';
  const capturaId = /^[a-f0-9]{24}$/i.test(String(req.params.capturaId || '')) ? String(req.params.capturaId) : '';
  const doc = capturaId ? await Captura.findById(capturaId).select('ordenCargadaId clase tipo') : null;
  if (!doc || doc.tipo !== 'remito' || doc.clase !== 'comun' || Number(doc.ordenCargadaId) !== ventaId) {
    avisar(req, 'error', 'Ese remito no está en esta orden.');
    return res.redirect(volver);
  }
  await quitarRemitoDeOrden(doc);
  avisar(req, 'ok', 'Se quitó el remito de la orden.');
  return res.redirect(volver);
}));

router.post('/expedicion/:id/entregar', requireSeccion('stock'), asyncRoute(async (req, res) => {
  const ventaId = Number(req.params.id);
  const volver = Number.isInteger(ventaId) && ventaId > 0 ? `/expedicion/${ventaId}` : '/expedicion';
  try {
    const resultado = await entregarExpedicion(ventaId, req.body || {});
    const remito = resultado.numero ? ` Remito ${resultado.numero}.` : '';
    avisar(req, 'ok', `Se entregó ${formatCantidad(resultado.cantidad)}.${remito}`);
  } catch (err) {
    avisar(req, 'error', err.status ? err.message : 'No se pudo registrar la entrega.');
  }
  return res.redirect(volver);
}));

router.post('/expedicion/:id/devolver', requireSeccion('stock'), asyncRoute(async (req, res) => {
  const ventaId = Number(req.params.id);
  const volver = Number.isInteger(ventaId) && ventaId > 0 ? `/expedicion/${ventaId}` : '/expedicion';
  try {
    const cantidad = await devolverExpedicion(ventaId, req.body || {});
    avisar(req, 'ok', `Se devolvió ${formatCantidad(cantidad)}.`);
  } catch (err) {
    avisar(req, 'error', err.status ? err.message : 'No se pudo registrar la devolución.');
  }
  return res.redirect(volver);
}));

router.get('/entregas', requireSeccion('stock'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const terminos = terminosBusqueda(q);
  const filtro = terminos.length
    ? { $and: terminos.map((termino) => ({ texto: termRegexSeguro(termino) })) }
    : {};
  const total = await Remito.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = await Remito.find(filtro)
    .sort({ fecha: -1, numero: -1 })
    .skip((pagina - 1) * PAGE_SIZE)
    .limit(PAGE_SIZE)
    .lean();
  filas.forEach((fila) => {
    fila.empresa = fila.empresa === 'ec2' ? 'ec2' : 'ec';
  });
  res.render('entregas', {
    title: 'Entregas',
    seccion: 'entregas',
    filas,
    q,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q),
  });
}));

function idRemito(valor) {
  return /^[a-f0-9]{24}$/i.test(String(valor || '')) ? String(valor) : '';
}

router.get('/entregas/:id/pdf', requireSeccion('stock'), asyncRoute(async (req, res) => {
  if (!idRemito(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'Esa entrega no existe.' });
  }
  const remito = await Remito.findById(req.params.id).lean();
  if (!remito) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'Esa entrega no existe.' });
  const pdf = await generarPdfRemito(remito);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${pdf.nombre}"`);
  return res.send(pdf.buffer);
}));

router.get('/entregas/:id', requireSeccion('stock'), asyncRoute(async (req, res) => {
  if (!idRemito(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'Esa entrega no existe.' });
  }
  const remito = await Remito.findById(req.params.id).lean();
  if (!remito) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'Esa entrega no existe.' });
  remito.empresa = remito.empresa === 'ec2' ? 'ec2' : 'ec';
  return res.render('entrega', {
    title: `Remito ${remito.numero}`,
    seccion: 'entregas',
    remito,
  });
}));

function termRegexSeguro(termino) {
  const texto = fold(termino && typeof termino === 'object' ? termino.texto : termino)
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (termino && termino.prefijo) return { $regex: `(^|[^a-z0-9])${texto}` };
  return { $regex: texto };
}

router.get('/ingenieria', requireSeccion('ingenieria'), (req, res) => {
  res.render('seccion', { title: 'Ingeniería', seccion: 'ingenieria' });
});

SECCIONES.forEach((item) => {
  router.get(item.ruta, requireSeccion(item.seccion), (req, res) => {
    res.render('seccion', { title: item.title, seccion: item.seccion });
  });
});

module.exports = router;
