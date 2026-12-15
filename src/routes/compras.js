const express = require('express');
const multer = require('multer');
const { asyncRoute } = require('../lib/asyncRoute');
const { requireUser, requireSeccion, requireAlgunaSeccion } = require('../middleware/auth');
const { veSeccion } = require('../lib/navVisibilidad');
const { avisar } = require('../lib/flash');
const { pageNum, paginar } = require('../lib/paginacion');
const { terminosBusqueda, fold } = require('../lib/texto');
const { leerCompras, sincronizarCompras, olvidarCompras, asegurarAvatar, leerOrden, guardarOrden, accionOrden, subirFactura, crearPedido, buscarProveedores, buscarProductos, asignarMaterialesAOrden } = require('../lib/compras');
const { listarMaterialesCompra, componentesSeleccionados, crearEntregasAlmacen, aprobarEntregaAlmacen, listarEntregasAlmacen } = require('../lib/materialesCompra');
const { listarOrdenesDeposito, aprobarOrdenDeposito } = require('../lib/produccionDeposito');

const facturaUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/^application\/pdf$|^image\/(png|jpeg|webp)$/.test(file.mimetype)) return cb(null, true);
    return cb(new Error('La factura tiene que ser un PDF o una imagen.'));
  },
});

function idCompra(valor) {
  const id = Number(valor);
  if (!Number.isInteger(id) || id <= 0) return null;
  return id;
}

function puedeAprobarAlmacen(user) {
  const nivel = user && user.nivel;
  return nivel === 'produccion' || nivel === 'administrador' || nivel === 'supervisor';
}

function puedeAprobarDeposito(user) {
  const nivel = user && user.nivel;
  return nivel === 'compras' || nivel === 'administrador' || nivel === 'supervisor';
}

function mensajeError(err, respaldo) {
  const texto = err && err.status ? err.message : respaldo;
  return String(texto || respaldo).replace(/\s+/g, ' ').trim().slice(0, 400);
}

function subirFacturaArchivo(req, res, next) {
  facturaUpload.single('factura')(req, res, (err) => {
    if (!err) return next();
    const id = idCompra(req.params.id);
    const mensaje = err.code === 'LIMIT_FILE_SIZE' ? 'La factura supera los 15 MB.' : (err.message || 'No se pudo leer la factura.');
    avisar(req, 'error', mensaje);
    return res.redirect(id ? `/compras/${id}` : '/compras');
  });
}

const PAGE_SIZE = 20;
const ORDEN = {
  numero: (compra) => compra.numero,
  comprador: (compra) => compra.comprador,
  proveedor: (compra) => compra.proveedor,
  titulo: (compra) => compra.titulo,
  confirmacion: (compra) => compra.confirmacionMs,
  llegada: (compra) => compra.llegadaMs,
  total: (compra) => compra.total,
  recepcion: (compra) => compra.recepcionEtiqueta,
  facturacion: (compra) => compra.facturacionEtiqueta,
  facturas: (compra) => compra.facturas,
  cobro: (compra) => compra.cobroEtiqueta,
  destino: (compra) => compra.destino,
  of: (compra) => compra.of,
  porc: (compra) => compra.porcOrden,
};
const NUMERICAS = new Set(['confirmacion', 'llegada', 'total', 'porc']);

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

const router = express.Router();

router.post('/compras/actualizar', requireSeccion('compras'), asyncRoute(async (req, res) => {
  try {
    const resumen = await sincronizarCompras();
    avisar(req, 'ok', resumen.mensaje);
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudieron sincronizar las compras.'));
  }
  return res.redirect('/compras');
}));

router.get('/compras', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const col = Object.prototype.hasOwnProperty.call(ORDEN, req.query.col) ? req.query.col : '';
  const dir = req.query.dir === 'asc' ? 'asc' : 'desc';
  let aviso = '';
  let compras = [];
  try {
    compras = await leerCompras();
    if (!compras.length) {
      await sincronizarCompras();
      compras = await leerCompras();
    }
  } catch (err) {
    aviso = err.status ? err.message : 'No se pudieron leer las órdenes de compra.';
    if (!compras.length) {
      try { compras = await leerCompras(); } catch (lectura) { compras = []; }
    }
  }
  const terminos = terminosBusqueda(q).map((termino) => fold(termino));
  let lista = compras.filter((compra) => terminos.every((termino) => compra.texto.includes(termino)));
  const total = lista.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  lista.sort(comparar(col || 'numero', col ? dir : 'desc'));
  lista = lista.slice((pagina - 1) * PAGE_SIZE, pagina * PAGE_SIZE);
  const hrefColumna = (clave) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    params.set('col', clave);
    params.set('dir', col === clave && dir === 'asc' ? 'desc' : 'asc');
    return `/compras?${params}`;
  };
  const extra = {};
  if (col) {
    extra.col = col;
    extra.dir = dir;
  }
  res.render('compras', {
    title: 'Compras',
    seccion: 'compras',
    compras: lista,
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

const MENSAJES_ACCION = {
  recibir: 'Se recibió la mercadería.',
  enviar: 'Se envió la orden al proveedor.',
  confirmar: 'Se convirtió el pedido en orden de compra.',
  aprobar: 'Se aprobó la orden.',
  cancelar: 'Se canceló la orden.',
  borrador: 'La orden volvió a solicitud.',
};

router.get('/compras/avatar/:id', requireUser, asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  const imagen = await asegurarAvatar(id);
  if (!imagen) return res.status(404).end();
  res.set('Content-Type', 'image/png');
  res.set('Cache-Control', 'private, max-age=300');
  return res.send(imagen);
}));

router.get('/compras/productos', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  try {
    res.json(await buscarProductos(q));
  } catch (err) {
    res.status(err.status || 502).json([]);
  }
}));

router.get('/compras/proveedores', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  try {
    res.json(await buscarProveedores(q));
  } catch (err) {
    res.status(err.status || 502).json([]);
  }
}));

router.get('/compras/nueva', requireSeccion('compras'), (req, res) => {
  res.render('compra-nueva', {
    title: 'Nuevo pedido',
    seccion: 'compras',
    datos: { empresa: 'ec', proveedor: '', proveedorId: '', titulo: '', llegada: '', producto: '', productoId: '', cantidad: '1', precio: '' },
  });
});

router.post('/compras/nueva', requireSeccion('compras'), asyncRoute(async (req, res) => {
  try {
    const id = await crearPedido(req.body);
    olvidarCompras();
    avisar(req, 'ok', 'Se creó el pedido de cotización.');
    return res.redirect(`/compras/${id}`);
  } catch (err) {
    res.locals.flash = { tipo: 'error', mensaje: mensajeError(err, 'No se pudo crear el pedido.') };
    return res.render('compra-nueva', {
      title: 'Nuevo pedido',
      seccion: 'compras',
      datos: {
        empresa: String(req.body.empresa || '').toLowerCase() === 'ec2' ? 'ec2' : 'ec',
        proveedor: String(req.body.proveedor || ''),
        proveedorId: String(req.body.proveedorId || ''),
        titulo: String(req.body.titulo || ''),
        llegada: String(req.body.llegada || ''),
        producto: String(req.body.producto || ''),
        productoId: String(req.body.productoId || ''),
        cantidad: String(req.body.cantidad || '1'),
        precio: String(req.body.precio || ''),
      },
    });
  }
}));

router.get('/compras/materiales', requireAlgunaSeccion(['compras', 'ingenieria']), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const pedido = String(req.query.desde || '');
  const desde = pedido === 'ingenieria' && veSeccion(req.session.user, 'ingenieria')
    ? 'ingenieria'
    : (veSeccion(req.session.user, 'compras') ? '' : 'ingenieria');
  const terminos = terminosBusqueda(q).map((termino) => fold(termino));
  let filas = [];
  let aviso = '';
  try {
    filas = await listarMaterialesCompra();
  } catch (err) {
    aviso = 'No se pudieron leer las listas de materiales.';
  }
  if (terminos.length) {
    filas = filas.filter((fila) => {
      const texto = fold([
        fila.origen,
        fila.referencia,
        fila.cliente,
        fila.titulo,
        fila.producto,
        fila.productoGenerico,
        fila.descripcionGenerico,
        ...fila.componentes.map((linea) => `${linea.nombre} ${linea.codigo}`),
      ].join(' '));
      return terminos.every((termino) => texto.includes(termino));
    });
  }
  res.render('compras-materiales', {
    title: 'Lista de materiales',
    seccion: desde === 'ingenieria' ? 'ingenieria' : 'compras',
    filas,
    q,
    aviso,
    desde,
    puedeOperar: desde !== 'ingenieria',
  });
}));

router.post('/compras/materiales/entrega', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const ordenes = [].concat(req.body.ordenes || []).slice(0, 40);
  if (!ordenes.length) return res.status(400).json({ error: 'Marcá al menos un producto para la entrega.' });
  try {
    const resultado = await crearEntregasAlmacen(ordenes, false, req.session.user);
    return res.json(resultado);
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo registrar la entrega.') });
  }
}));

router.post('/compras/materiales/devolucion', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const ordenes = [].concat(req.body.ordenes || []).slice(0, 40);
  if (!ordenes.length) return res.status(400).json({ error: 'Marcá al menos un producto para la devolución.' });
  try {
    const resultado = await crearEntregasAlmacen(ordenes, true, req.session.user);
    return res.json(resultado);
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo registrar la devolución.') });
  }
}));

router.get('/compras/produccion-deposito', requireAlgunaSeccion(['compras', 'manufactura']), asyncRoute(async (req, res) => {
  let filas = [];
  let aviso = '';
  try {
    filas = await listarOrdenesDeposito();
  } catch (err) {
    aviso = 'No se pudieron leer las órdenes de producción a depósito.';
  }
  res.render('compras-deposito', {
    title: 'Ordenes Produccion a Deposito',
    seccion: veSeccion(req.session.user, 'compras') ? 'compras' : 'produccion',
    filas,
    aviso,
    puedeAprobar: puedeAprobarDeposito(req.session.user),
  });
}));

router.post('/compras/produccion-deposito/:id/aprobar', requireAlgunaSeccion(['compras', 'manufactura']), asyncRoute(async (req, res) => {
  if (!puedeAprobarDeposito(req.session.user)) {
    avisar(req, 'error', 'Solo Compras puede aprobar una orden de producción a depósito.');
    return res.redirect('/compras/produccion-deposito');
  }
  try {
    await aprobarOrdenDeposito(req.params.id, req.session.user);
    avisar(req, 'ok', 'Se aprobó la orden y se ingresó el producto al depósito.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo aprobar la orden.'));
  }
  return res.redirect('/compras/produccion-deposito');
}));

router.get('/compras/almacen-produccion', requireAlgunaSeccion(['compras', 'manufactura']), asyncRoute(async (req, res) => {
  let filas = [];
  let aviso = '';
  try {
    filas = await listarEntregasAlmacen();
  } catch (err) {
    aviso = 'No se pudieron leer las órdenes de almacén a producción.';
  }
  res.render('compras-almacen', {
    title: 'Ordenes Almacen a Produccion',
    seccion: veSeccion(req.session.user, 'compras') ? 'compras' : 'produccion',
    filas,
    aviso,
    puedeAprobar: puedeAprobarAlmacen(req.session.user),
  });
}));

router.post('/compras/almacen-produccion/:id/aprobar', requireAlgunaSeccion(['compras', 'manufactura']), asyncRoute(async (req, res) => {
  if (!puedeAprobarAlmacen(req.session.user)) {
    avisar(req, 'error', 'Solo Producción puede aprobar una orden de almacén a producción.');
    return res.redirect('/compras/almacen-produccion');
  }
  try {
    await aprobarEntregaAlmacen(req.params.id, req.session.user);
    avisar(req, 'ok', 'Se aprobó la orden y se movió el stock.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo aprobar la orden.'));
  }
  return res.redirect('/compras/almacen-produccion');
}));

router.post('/compras/materiales/generar', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const lineas = [].concat(req.body.lineas || []).slice(0, 400);
  if (!lineas.length) return res.status(400).json({ error: 'Seleccioná al menos un producto.' });
  try {
    const componentes = await componentesSeleccionados(lineas);
    const resultado = await asignarMaterialesAOrden(req.body.codigo, componentes);
    return res.json(resultado);
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudieron cargar los materiales.') });
  }
}));

router.get('/compras/:id', requireAlgunaSeccion(['compras', 'tercerizacion']), asyncRoute(async (req, res) => {
  const id = idCompra(req.params.id);
  if (!id) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  let orden;
  try {
    orden = await leerOrden(id);
  } catch (err) {
    return res.status(err.status || 502).render('error', {
      title: 'Compras',
      mensaje: mensajeError(err, 'No se pudo abrir la orden de compra.'),
    });
  }
  if (!orden) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  const desdeTercerizacion = req.query.desde === 'tercerizacion';
  if (!veSeccion(req.session.user, 'compras')) {
    orden.editable = false;
    orden.puedeRecibir = false;
    orden.puedeFactura = false;
    orden.puedeConfirmar = false;
    orden.puedeAprobar = false;
    orden.puedeEnviar = false;
    orden.puedeCancelar = false;
    orden.puedeBorrador = false;
    orden.puedeAgregar = false;
  }
  res.render('compra', {
    title: orden.numero || 'Orden de compra',
    seccion: desdeTercerizacion ? 'produccion' : 'compras',
    desde: desdeTercerizacion ? 'tercerizacion' : '',
    orden,
  });
}));

router.post('/compras/:id/guardar', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const id = idCompra(req.params.id);
  if (!id) return res.redirect('/compras');
  try {
    await guardarOrden(id, req.body);
    olvidarCompras();
    avisar(req, 'ok', 'Se guardó la orden.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo guardar la orden.'));
  }
  return res.redirect(`/compras/${id}`);
}));

router.post('/compras/:id/accion', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const id = idCompra(req.params.id);
  const accion = String(req.body.accion || '');
  if (!id) return res.redirect('/compras');
  try {
    await accionOrden(id, accion);
    olvidarCompras();
    avisar(req, 'ok', MENSAJES_ACCION[accion] || 'Listo.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo completar la acción.'));
  }
  return res.redirect(`/compras/${id}`);
}));

router.post('/compras/:id/factura', requireSeccion('compras'), subirFacturaArchivo, asyncRoute(async (req, res) => {
  const id = idCompra(req.params.id);
  if (!id) return res.redirect('/compras');
  try {
    await subirFactura(id, req.file);
    olvidarCompras();
    avisar(req, 'ok', 'Se subió la factura.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo subir la factura.'));
  }
  return res.redirect(`/compras/${id}`);
}));

module.exports = router;
