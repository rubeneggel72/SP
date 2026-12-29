const express = require('express');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const ProductoStock = require('../models/ProductoStock');
const Recepcion = require('../models/Recepcion');
const Expedicion = require('../models/Expedicion');
const Remito = require('../models/Remito');
const { asyncRoute } = require('../lib/asyncRoute');
const { requireUser, requireSeccion, requireAlgunaSeccion } = require('../middleware/auth');
const { navDe, SECCIONES_NAV } = require('../lib/navVisibilidad');
const { etiquetaNivel } = require('../lib/roles');
const { pageNum } = require('../lib/paginacion');
const { fold, terminosBusqueda, termRegex } = require('../lib/texto');
const { formatDia, formatCantidad, formatPrecio } = require('../lib/format');
const { tipoDe, claseDeTipo, etiquetaTipo, etiquetaClase, etiquetaCategoria, crearCaptura, crearReciboAdelanto, leerReciboAdelanto, precioDe, importesFactura, normalizar, cargarOrdenDetectada, cargarRemitoDetectado, juntarVisibles, completarPatente } = require('../lib/capturas');
const Captura = require('../models/Captura');
const { filtroTexto, filtroProducto, asegurarStock, asegurarOpdfInicial, cantidad } = require('../lib/stock');
const { resolverEtiqueta, fichaPorId } = require('../lib/etiquetaLectura');
const { filasRecepcion, anotarRecepciones, recibirRecepcion } = require('../lib/recepcion');
const { filasEntrega, conExistencia, anotarExpediciones } = require('../lib/expedicion');
const { abrirSesion } = require('./auth');
const { apiActiva } = require('../lib/claveSpmovil');

const router = express.Router();
router.use((req, res, next) => {
  if (apiActiva()) return next();
  return res.status(403).json({ error: 'API SPmovil está apagada.' });
});
const verStock = requireSeccion('stock');
const verProducto = requireAlgunaSeccion([
  'stock', 'compras', 'ingenieria', 'manufactura', 'produccion',
  'ventas', 'ordenesVenta', 'preeditor', 'crm',
]);
const PAGE = 20;
const PAGE_PRODUCTOS = 40;

function filtroBusqueda(q) {
  const terminos = terminosBusqueda(q);
  if (!terminos.length) return {};
  return { $and: terminos.map((termino) => ({ texto: termRegex(termino) })) };
}

function corte(total, pedido, tamano) {
  const paginas = Math.max(1, Math.ceil(total / tamano));
  const pagina = Math.min(pageNum(pedido), paginas);
  return { total, pagina, paginas, skip: (pagina - 1) * tamano, tamano };
}

function empresaDe(valor) {
  return valor === 'ec2'
    ? { id: 'ec2', etiqueta: 'ECU' }
    : { id: 'ec', etiqueta: 'EC' };
}

function diaDe(valor) {
  return valor ? formatDia(valor) : '';
}

function cantDe(valor) {
  if (valor == null || valor === '') return '';
  return formatCantidad(valor);
}

function veProductos(nav) {
  return ['stock', 'compras', 'ingenieria', 'manufactura', 'produccion', 'ventas', 'ordenesVenta', 'preeditor', 'crm']
    .some((id) => nav[id]);
}

function sesionDe(user) {
  const nav = navDe(user);
  const activos = [
    { id: 'captura', titulo: 'Subir documentos', grupo: 'Remitos, facturas, cheques y etiquetas' },
  ];
  if (veProductos(nav)) {
    activos.push({ id: 'productos', titulo: 'Productos', grupo: 'Logística' });
  }
  if (nav.stock) {
    activos.push(
      { id: 'recepcion', titulo: 'Recepción', grupo: 'Logística' },
      { id: 'expedicion', titulo: 'Órdenes de entrega', grupo: 'Logística' },
      { id: 'entregas', titulo: 'Entregas', grupo: 'Logística' },
    );
  }
  const cubiertos = new Set(nav.stock ? ['stock'] : []);
  const web = SECCIONES_NAV
    .filter((item) => nav[item.id] && !cubiertos.has(item.id))
    .map((item) => item.etiqueta);
  return {
    usuario: {
      id: user.id,
      email: user.email,
      nombre: user.nombre || '',
      nivel: user.nivel,
      nivelEtiqueta: etiquetaNivel(user.nivel),
    },
    modulos: activos,
    web,
  };
}

function envioDe(envio) {
  const datos = envio || {};
  const lineas = [];
  if (datos.modo === 'cliente') lineas.push({ etiqueta: 'Entrega', valor: 'Retira cliente' });
  if (datos.modo === 'domicilio') {
    lineas.push({ etiqueta: 'Entrega', valor: 'Se entrega en domicilio del cliente' });
    lineas.push({ etiqueta: 'Quién lleva', valor: datos.quienLleva || '' });
  }
  if (datos.modo === 'transporte') {
    lineas.push({ etiqueta: 'Entrega', valor: 'Retira transporte' });
    lineas.push({ etiqueta: 'Datos del transporte', valor: datos.datosTransporte || '' });
    lineas.push({
      etiqueta: 'A cargo',
      valor: datos.cargo === 'cliente' ? 'A cargo del cliente' : (datos.cargo === 'ec' ? 'A cargo EC' : ''),
    });
  }
  if (datos.redespacho) {
    lineas.push({ etiqueta: 'Redespacho', valor: 'Con redespacho' });
    lineas.push({ etiqueta: 'Datos del redespacho', valor: datos.datosRedespacho || '' });
  }
  return lineas;
}

function recepcionLista(fila) {
  return {
    id: fila.compraId,
    numero: fila.numero || '',
    proveedor: fila.proveedor || '',
    titulo: fila.titulo || '',
    empresa: empresaDe(fila.empresa),
    fecha: diaDe(fila.fecha),
    llegada: diaDe(fila.llegada),
    estado: fila.estadoRecepcion,
    estadoEtiqueta: fila.estadoRecepcionEtiqueta,
  };
}

function recepcionDetalle(fila) {
  return {
    ...recepcionLista(fila),
    comprador: fila.comprador || '',
    productos: filasRecepcion(fila).map((linea) => ({
      lineaId: linea.lineaId,
      productoId: linea.productoId,
      producto: linea.producto || '',
      detalle: linea.detalle && linea.detalle !== linea.producto ? linea.detalle : '',
      cantidad: linea.cantidad,
      cantidadTexto: cantDe(linea.cantidad),
      recibida: linea.recibida,
      recibidaTexto: cantDe(linea.recibida),
      pendiente: linea.pendiente,
      pendienteTexto: cantDe(linea.pendiente),
    })),
  };
}

function productoLista(producto) {
  return {
    id: producto.odooId,
    codigo: producto.codigo || '',
    nombre: producto.nombre || '',
    categoria: producto.categoria || '',
    unidad: producto.unidad || '',
    existencia: Number(producto.existencia) || 0,
    existenciaTexto: cantidad(producto.existencia),
    minimo: producto.minReposicion == null ? null : Number(producto.minReposicion),
    minimoTexto: producto.minReposicion == null ? '' : cantidad(producto.minReposicion),
  };
}

router.post('/login', asyncRoute(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const user = await User.findOne({ email }).select('+password');
  const ok = user && await bcrypt.compare(password, user.password);
  if (!ok) return res.status(401).json({ error: 'Email o contraseña incorrectos.' });
  await abrirSesion(req, user);
  req.session.user.nombre = user.nombre || '';
  req.session.user.nivel = user.nivel;
  return res.json(sesionDe(req.session.user));
}));

router.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('sputnik.sid');
    res.json({ ok: true });
  });
});

router.get('/sesion', requireUser, (req, res) => {
  res.json(sesionDe(req.session.user));
});

router.get('/productos', verProducto, asyncRoute(async (req, res) => {
  await asegurarStock();
  await asegurarOpdfInicial();
  const q = String(req.query.q || '').trim();
  const filtro = filtroProducto(q, {});
  const total = await ProductoStock.countDocuments(filtro);
  const pag = corte(total, req.query.page, PAGE_PRODUCTOS);
  const productos = await ProductoStock.find(filtro)
    .sort({ codigo: 1, nombre: 1 })
    .skip(pag.skip)
    .limit(PAGE_PRODUCTOS)
    .select('odooId codigo nombre categoria unidad existencia minReposicion')
    .lean();
  res.json({
    q,
    total: pag.total,
    pagina: pag.pagina,
    paginas: pag.paginas,
    items: productos.map(productoLista),
  });
}));

router.get('/productos/:id/ficha', verProducto, asyncRoute(async (req, res) => {
  const ficha = await fichaPorId(req.params.id);
  if (!ficha) return res.status(404).json({ error: 'Ese producto no existe.' });
  res.json(ficha);
}));

router.post('/etiquetas', verProducto, recibirFoto, asyncRoute(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Falta la foto de la etiqueta.' });
  res.json(await resolverEtiqueta(req.file.buffer));
}));

router.get('/productos/:id', verProducto, asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  const producto = Number.isInteger(id) && id > 0
    ? await ProductoStock.findOne({ odooId: id }).lean()
    : null;
  if (!producto) return res.status(404).json({ error: 'Ese producto no existe.' });
  res.json({
    ...productoLista(producto),
    barcode: producto.barcode || '',
    descripcion: producto.descripcion || '',
    bases: (producto.bases || []).map((base) => ({
      almacen: base.almacen || '',
      cantidad: Number(base.cantidad) || 0,
      cantidadTexto: cantidad(base.cantidad),
    })),
  });
}));

router.get('/recepciones', verStock, asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const filtro = filtroBusqueda(q);
  const total = await Recepcion.countDocuments(filtro);
  const pag = corte(total, req.query.page, PAGE);
  const filas = await Recepcion.find(filtro)
    .sort({ fecha: -1, numero: -1 })
    .skip(pag.skip)
    .limit(PAGE)
    .lean();
  anotarRecepciones(filas);
  res.json({
    q,
    total: pag.total,
    pagina: pag.pagina,
    paginas: pag.paginas,
    items: filas.map(recepcionLista),
  });
}));

router.get('/recepciones/:id', verStock, asyncRoute(async (req, res) => {
  const compraId = Number(req.params.id);
  const fila = Number.isInteger(compraId) && compraId > 0
    ? await Recepcion.findOne({ compraId }).lean()
    : null;
  if (!fila) return res.status(404).json({ error: 'Esa recepción no existe.' });
  anotarRecepciones([fila]);
  res.json(recepcionDetalle(fila));
}));

router.post('/recepciones/:id/recibir', verStock, asyncRoute(async (req, res) => {
  const compraId = Number(req.params.id);
  try {
    const recibida = await recibirRecepcion(compraId, req.body || {});
    const fila = await Recepcion.findOne({ compraId }).lean();
    if (!fila) {
      return res.json({
        ok: true,
        cantidad: recibida,
        cantidadTexto: formatCantidad(recibida),
      });
    }
    anotarRecepciones([fila]);
    res.json({
      ok: true,
      cantidad: recibida,
      cantidadTexto: formatCantidad(recibida),
      recepcion: recepcionDetalle(fila),
    });
  } catch (err) {
    const status = err.status || 500;
    if (!err.status) throw err;
    res.status(status).json({ error: err.message });
  }
}));

router.get('/expediciones', verStock, asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const filtro = filtroBusqueda(q);
  const total = await Expedicion.countDocuments(filtro);
  const pag = corte(total, req.query.page, PAGE);
  const filas = await Expedicion.find(filtro)
    .sort({ fecha: -1, numero: -1 })
    .skip(pag.skip)
    .limit(PAGE)
    .lean();
  await anotarExpediciones(filas);
  res.json({
    q,
    total: pag.total,
    pagina: pag.pagina,
    paginas: pag.paginas,
    items: filas.map((fila) => ({
      id: fila.ventaId,
      numero: fila.numero || '',
      cliente: fila.cliente || '',
      titulo: fila.titulo || '',
      empresa: empresaDe(fila.empresa),
      fecha: diaDe(fila.fecha),
      entrega: diaDe(fila.entrega),
      listo: fila.listoTexto || '',
      luz: fila.listoLuz || '',
      luzTexto: fila.listoLuzTexto || '',
      estado: fila.estadoEntrega,
      estadoEtiqueta: fila.estadoEntregaEtiqueta,
    })),
  });
}));

router.get('/expediciones/:id', verStock, asyncRoute(async (req, res) => {
  const ventaId = Number(req.params.id);
  const fila = Number.isInteger(ventaId) && ventaId > 0
    ? await Expedicion.findOne({ ventaId }).lean()
    : null;
  if (!fila) return res.status(404).json({ error: 'Esa orden de entrega no existe.' });
  await anotarExpediciones([fila]);
  const productos = await conExistencia(await filasEntrega(fila));
  res.json({
    id: fila.ventaId,
    numero: fila.numero || '',
    cliente: fila.cliente || '',
    titulo: fila.titulo || '',
    vendedor: fila.vendedor || '',
    empresa: empresaDe(fila.empresa),
    fecha: diaDe(fila.fecha),
    entrega: diaDe(fila.entrega),
    listo: fila.listoTexto || '',
    estado: fila.estadoEntrega,
    estadoEtiqueta: fila.estadoEntregaEtiqueta,
    envio: envioDe(fila.envio),
    productos: productos.map((linea) => ({
      lineaId: linea.lineaId,
      productoId: linea.productoId,
      producto: linea.producto || '',
      detalle: linea.detalle && linea.detalle !== linea.producto ? linea.detalle : '',
      hijo: Boolean(linea.hijo),
      generico: Boolean(linea.generico),
      cantidad: linea.cantidad,
      cantidadTexto: linea.cantidad == null ? '' : cantDe(linea.cantidad),
      entregada: linea.entregada,
      entregadaTexto: linea.entregada == null ? '' : cantDe(linea.entregada),
      pendiente: linea.pendiente,
      pendienteTexto: linea.pendiente == null ? '' : cantDe(linea.pendiente),
      existencia: linea.existencia,
      existenciaTexto: linea.existencia == null ? '' : cantDe(linea.existencia),
    })),
  });
}));

function entregaLista(fila) {
  return {
    id: String(fila._id),
    seq: fila.seq || null,
    numero: fila.numero || '',
    orden: fila.ventaNumero || '',
    cliente: fila.cliente || '',
    titulo: fila.titulo || '',
    empresa: empresaDe(fila.empresa),
    fecha: diaDe(fila.fecha),
  };
}

router.get('/entregas', verStock, asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const filtro = filtroBusqueda(q);
  const total = await Remito.countDocuments(filtro);
  const pag = corte(total, req.query.page, PAGE);
  const filas = await Remito.find(filtro)
    .sort({ fecha: -1, numero: -1 })
    .skip(pag.skip)
    .limit(PAGE)
    .lean();
  res.json({
    q,
    total: pag.total,
    pagina: pag.pagina,
    paginas: pag.paginas,
    items: filas.map(entregaLista),
  });
}));

router.get('/entregas/:id', verStock, asyncRoute(async (req, res) => {
  const id = /^[a-f0-9]{24}$/i.test(String(req.params.id || '')) ? String(req.params.id) : '';
  const remito = id ? await Remito.findById(id).lean() : null;
  if (!remito) return res.status(404).json({ error: 'Esa entrega no existe.' });
  res.json({
    ...entregaLista(remito),
    vendedor: remito.vendedor || '',
    envio: envioDe(remito.envio),
    productos: (remito.productos || []).map((linea) => ({
      producto: linea.producto || '',
      detalle: linea.detalle && linea.detalle !== linea.producto ? linea.detalle : '',
      cantidad: linea.cantidad,
      cantidadTexto: cantDe(linea.cantidad),
    })),
  });
}));

const fotoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/^image\/(jpeg|png|webp)$/.test(file.mimetype)) return cb(null, true);
    return cb(new Error('La foto tiene que ser una imagen JPG, PNG o WebP.'));
  },
});

function recibirFoto(req, res, next) {
  fotoUpload.single('foto')(req, res, (err) => {
    if (!err) return next();
    const mensaje = err.code === 'LIMIT_FILE_SIZE'
      ? 'La foto supera los 12 MB.'
      : (err.message || 'No se pudo leer la foto.');
    return res.status(400).json({ error: mensaje });
  });
}

function capturaDe(doc) {
  const importes = importesFactura(doc);
  return {
    id: String(doc._id),
    tipo: doc.tipo,
    tipoEtiqueta: etiquetaTipo(doc.tipo),
    clase: doc.clase || '',
    claseEtiqueta: etiquetaCategoria(doc.tipo, doc.clase),
    ancho: doc.ancho,
    alto: doc.alto,
    peso: doc.peso,
    usuario: doc.usuario || '',
    razonSocial: doc.razonSocial || '',
    cuit: doc.cuit || '',
    numero: doc.numero || '',
    tipoFactura: doc.tipoFactura || '',
    tipoComprobante: doc.tipoComprobante || '',
    fechaFactura: doc.fechaFactura || '',
    condicionIva: doc.condicionIva || '',
    alicuotaIva: doc.alicuotaIva == null ? null : doc.alicuotaIva,
    jurisdiccionIibb: doc.jurisdiccionIibb || '',
    percepcionIibb: doc.percepcionIibb == null ? null : doc.percepcionIibb,
    percepcionIva: doc.percepcionIva == null ? null : doc.percepcionIva,
    patente: doc.patente || '',
    ordenCompra: doc.ordenCompra || '',
    ordenEntrega: doc.ordenEntrega || '',
    cliente: doc.cliente || '',
    ordenCargadaNumero: doc.ordenCargadaNumero || '',
    ordenCargadaTipo: doc.ordenCargadaTipo || '',
    precio: importes.total,
    precioTexto: importes.total == null ? '' : formatPrecio(importes.total),
    neto: importes.neto,
    netoTexto: importes.neto == null ? '' : formatPrecio(importes.neto),
    iva: importes.iva,
    ivaTexto: importes.iva == null ? '' : formatPrecio(importes.iva),
    otrosImpuestos: importes.otrosImpuestos,
    otrosImpuestosTexto: importes.otrosImpuestos == null ? '' : formatPrecio(importes.otrosImpuestos),
    moneda: doc.moneda || '',
    lectura: doc.lectura || '',
    lecturaError: doc.lecturaError || '',
    fecha: doc.createdAt ? formatDia(doc.createdAt) : '',
  };
}

router.get('/documentos', requireUser, asyncRoute(async (req, res) => {
  const filas = await Captura.find(juntarVisibles({}, req.session.user)).select('-imagen').sort({ createdAt: -1 }).limit(40).lean();
  await Promise.all(filas.map((fila) => completarPatente(fila)));
  res.json({ items: filas.map(capturaDe) });
}));

async function buscarUsuarioAdelanto(nombre) {
  const buscado = fold(nombre).replace(/\s+/g, ' ').trim();
  if (buscado.length < 2) return null;
  const usuarios = await User.find().select('nombre email').lean();
  const exactos = usuarios.filter((usuario) => fold(usuario.nombre) === buscado || fold(usuario.email) === buscado);
  if (exactos.length === 1) return exactos[0];
  const parciales = usuarios.filter((usuario) => {
    const actual = fold(usuario.nombre);
    return actual.length >= 3 && (actual.includes(buscado) || buscado.includes(actual));
  });
  if (parciales.length === 1) return parciales[0];
  return null;
}

function respuestaAdelanto(usuario, monto, persona) {
  if (!usuario || monto == null) {
    return {
      listo: false,
      persona: persona || '',
      monto,
      montoTexto: monto == null ? '' : formatPrecio(monto),
      usuarioId: '',
      usuarioNombre: '',
      pregunta: 'No se pudo leer el nombre o el monto. Indicá para quién es y el monto.',
    };
  }
  const nombre = usuario.nombre || usuario.email || '';
  return {
    listo: true,
    persona: persona || nombre,
    monto,
    montoTexto: formatPrecio(monto),
    usuarioId: String(usuario._id),
    usuarioNombre: nombre,
    pregunta: `¿Es para ${nombre} y es ${formatPrecio(monto)}?`,
  };
}

router.post('/adelantos/leer', requireUser, recibirFoto, asyncRoute(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Falta la foto.' });
  let imagen;
  try {
    imagen = await normalizar(req.file.buffer);
  } catch (err) {
    return res.status(400).json({ error: 'La foto no se pudo leer.' });
  }
  const leido = await leerReciboAdelanto(imagen.buffer);
  const usuario = leido.persona ? await buscarUsuarioAdelanto(leido.persona) : null;
  res.json(respuestaAdelanto(usuario, leido.monto, leido.persona));
}));

router.post('/adelantos/verificar', requireUser, asyncRoute(async (req, res) => {
  const nombre = String(req.body && req.body.nombre || '').trim();
  const monto = precioDe(req.body && req.body.monto);
  const usuario = nombre ? await buscarUsuarioAdelanto(nombre) : null;
  if (!usuario) return res.status(400).json({ error: 'Esa persona no es un usuario de Sputnik.' });
  if (monto == null) return res.status(400).json({ error: 'Indicá el monto.' });
  res.json(respuestaAdelanto(usuario, monto, nombre));
}));

router.post('/adelantos', requireUser, recibirFoto, asyncRoute(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Falta la foto.' });
  const usuarioId = String(req.body && req.body.usuarioId || '');
  const monto = precioDe(req.body && req.body.monto);
  const usuario = /^[a-f0-9]{24}$/i.test(usuarioId)
    ? await User.findById(usuarioId).select('nombre email').lean()
    : null;
  if (!usuario) return res.status(400).json({ error: 'Esa persona no es un usuario de Sputnik.' });
  if (monto == null) return res.status(400).json({ error: 'Indicá el monto.' });
  let doc;
  try {
    doc = await crearReciboAdelanto([req.file.buffer], {
      id: String(usuario._id),
      nombre: usuario.nombre || '',
      email: usuario.email || '',
    }, monto, req.session.user);
  } catch (err) {
    if (err && err.status === 400) return res.status(400).json({ error: err.message });
    throw err;
  }
  res.json(capturaDe(doc));
}));

router.post('/documentos', requireUser, recibirFoto, asyncRoute(async (req, res) => {
  const tipo = tipoDe(req.body && req.body.tipo);
  if (!tipo) return res.status(400).json({ error: 'Elegí remito, factura o cheque.' });
  const clase = claseDeTipo(tipo, req.body && req.body.clase);
  if (tipo === 'factura' && clase === 'reciboadelanto') return res.status(400).json({ error: 'El recibo de adelanto se sube aparte.' });
  if (tipo === 'factura' && !clase) return res.status(400).json({ error: 'Elegí Servicios, Proveedores, Gastos, Viáticos o Recupero IVA.' });
  if (tipo === 'remito' && !clase) return res.status(400).json({ error: 'Elegí De proveedor o Común.' });
  if (!req.file) return res.status(400).json({ error: 'Falta la foto.' });
  let doc;
  try {
    doc = await crearCaptura(tipo, req.file.buffer, req.session.user, clase);
  } catch (err) {
    if (err && err.status === 400) return res.status(400).json({ error: err.message });
    throw err;
  }
  const json = capturaDe(doc);
  if (doc.clase === 'proveedores') {
    const carga = await cargarOrdenDetectada(doc, req.session.user);
    if (carga.elegida) {
      json.ordenNumero = carga.elegida.numero || '';
      json.ordenProveedor = carga.elegida.proveedor || '';
    }
    json.ordenCargada = Boolean(carga.cargada);
    if (carga.error) json.ordenCargaError = carga.error;
  } else if (doc.tipo === 'remito') {
    const carga = doc.ordenCargadaId
      ? { cargada: true, elegida: { numero: doc.ordenCargadaNumero }, tipo: doc.ordenCargadaTipo }
      : await cargarRemitoDetectado(doc);
    if (carga.elegida) json.ordenNumero = carga.elegida.numero || '';
    json.ordenCargada = Boolean(carga.cargada);
    json.ordenCargadaTipo = carga.tipo || doc.ordenCargadaTipo || '';
    json.ordenCargadaNumero = (carga.elegida && carga.elegida.numero) || doc.ordenCargadaNumero || '';
  }
  res.json(json);
}));

router.use((req, res) => {
  res.status(404).json({ error: 'No existe.' });
});

module.exports = router;
