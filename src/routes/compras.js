const express = require('express');
const { asyncRoute } = require('../lib/asyncRoute');
const { requireUser, requireSeccion, requireAlgunaSeccion } = require('../middleware/auth');
const { veSeccion } = require('../lib/navVisibilidad');
const { avisar } = require('../lib/flash');
const { terminarActualizacion } = require('../lib/actualizar');
const { pageNum, paginar } = require('../lib/paginacion');
const { terminosBusqueda, fold, termRegex, coincideBusqueda } = require('../lib/texto');
const { leerCompras, sincronizarCompras, asegurarComprasAlDia, olvidarCompras, asegurarAvatar, leerOrden, guardarOrden, accionOrden, subirFactura, crearPedido, buscarProveedores, buscarProductos, asignarMaterialesAOrden } = require('../lib/compras');
const { aplicarEpcCompras, aplicarEpcOrden, guardarEpcOrden, guardarEpcLista } = require('../lib/epc');
const { volverConDestino, renderElegirProductos } = require('../lib/elegirProductos');
const { listarMaterialesCompra, componentesSeleccionados, crearEntregasAlmacen, aprobarEntregaAlmacen, listarEntregasAlmacen } = require('../lib/materialesCompra');
const { listarOrdenesDeposito, aprobarOrdenDeposito } = require('../lib/produccionDeposito');
const Captura = require('../models/Captura');
const OrdenCompra = require('../models/OrdenCompra');
const ProductoStock = require('../models/ProductoStock');
const { ivaDe } = require('../lib/format');
const { asegurarImagen, etiquetaTipo, etiquetaClase, etiquetaCategoria, puedeVerCaptura, puedeAbrirCaptura, puedeAsignarRemito, listarRemitosParaAsignar, asignarRemitoAOrden, quitarRemitoDeOrden, remitosDeOrden, juntarVisibles } = require('../lib/capturas');
const { leerChatter, publicarChatter, marcarPropias, borrarNota } = require('../lib/chatter');
const { leerAdjuntosOdoo, bajarAdjuntoOdoo, subirAdjuntoOdoo, borrarAdjuntoOdoo, enviarAdjunto } = require('../lib/adjuntos');
const { recibirAdjunto } = require('../lib/subirAdjunto');
const { cotizacionOficial } = require('../lib/dolar');
const { generarPdfCompra } = require('../lib/pdfCompra');
const { generarExcelCompra } = require('../lib/excelCompra');
const User = require('../models/User');
const { estadoSesion } = require('../lib/botWhatsappSesion');
const { enviarDocumento, enviarTexto } = require('../lib/botWhatsappApi');
const { guardarMensajeBot, telefonoDeUsuario } = require('../lib/botWhatsapp');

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

function idCaptura(valor) {
  return /^[a-f0-9]{24}$/i.test(String(valor || '')) ? String(valor) : '';
}

function filtroCapturas(q, tipo, clase) {
  const partes = [];
  if (clase === 'servicios' || clase === 'proveedores' || clase === 'gastos' || clase === 'viaticos' || clase === 'recuperoiva' || clase === 'reciboadelanto') {
    partes.push({ tipo: 'factura', clase });
  } else if (tipo === 'remito' || tipo === 'factura' || tipo === 'cheque') {
    partes.push({ tipo });
  }
  terminosBusqueda(q).forEach((termino) => partes.push({ texto: termRegex(termino) }));
  if (!partes.length) return {};
  return { $and: partes };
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
  facturas: (compra) => compra.facturasCantidad,
  cobro: (compra) => compra.cobroEtiqueta,
  destino: (compra) => compra.destino,
  of: (compra) => compra.of,
  porc: (compra) => compra.porcOrden,
  epc: (compra) => compra.epcTexto || '',
};
const NUMERICAS = new Set(['confirmacion', 'llegada', 'total', 'porc', 'facturas']);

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
  return terminarActualizacion(req, res, '/compras');
}));

function consultaCompras(user) {
  return veSeccion(user, 'administracion') && !veSeccion(user, 'compras');
}

function desdeCompras(req) {
  if (req.query.desde === 'administracion' && veSeccion(req.session.user, 'administracion')) return 'administracion';
  if (consultaCompras(req.session.user)) return 'administracion';
  return '';
}

router.get('/compras', requireAlgunaSeccion(['compras', 'administracion']), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const col = Object.prototype.hasOwnProperty.call(ORDEN, req.query.col) ? req.query.col : '';
  const dir = req.query.dir === 'asc' ? 'asc' : 'desc';
  let aviso = '';
  let compras = [];
  try {
    try { await asegurarComprasAlDia(); } catch (err) { /* La lista local sigue disponible si Odoo no responde. */ }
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
  const terminos = terminosBusqueda(q);
  let lista = compras.filter((compra) => coincideBusqueda(compra.texto, terminos));
  try { await aplicarEpcCompras(lista); } catch (err) { /* La columna EPC queda vacía si no se pueden leer las cantidades guardadas. */ }
  const total = lista.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  lista.sort(comparar(col || 'numero', col ? dir : 'desc'));
  lista = lista.slice((pagina - 1) * PAGE_SIZE, pagina * PAGE_SIZE);
  const desde = desdeCompras(req);
  const hrefColumna = (clave) => {
    const params = new URLSearchParams();
    if (desde) params.set('desde', desde);
    if (q) params.set('q', q);
    params.set('col', clave);
    params.set('dir', col === clave && dir === 'asc' ? 'desc' : 'asc');
    return `/compras?${params}`;
  };
  const extra = {};
  if (desde) extra.desde = desde;
  if (col) {
    extra.col = col;
    extra.dir = dir;
  }
  res.render('compras', {
    title: desde === 'administracion' ? 'Órdenes de compra' : 'Compras',
    seccion: desde === 'administracion' ? 'compras-admin' : 'compras',
    desde,
    consulta: consultaCompras(req.session.user) || desde === 'administracion',
    puedeEpc: veSeccion(req.session.user, 'compras') && !(consultaCompras(req.session.user) || desde === 'administracion'),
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

router.get('/compras/elegir-productos', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const volver = volverConDestino(req.query.volver, (ruta) => ruta === '/compras/nueva' || /^\/compras\/\d+$/.test(ruta), '/compras/nueva');
  return renderElegirProductos(req, res, {
    seccion: 'compras',
    accion: '/compras/elegir-productos',
    volver,
    filtro: { activo: { $ne: false }, compra: { $ne: false } },
  });
}));

router.get('/compras/producto-iva', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const id = Number(req.query.id);
  if (!Number.isInteger(id) || id <= 0) return res.json({ iva: 21 });
  const producto = await ProductoStock.findOne({ odooId: id }).select('iva').lean();
  return res.json({ iva: producto && producto.iva != null ? ivaDe(producto.iva) : 21 });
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
  const terminos = terminosBusqueda(q);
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
      return coincideBusqueda(texto, terminos);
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

function filaDeposito(doc) {
  return {
    id: doc.id,
    sentido: 'deposito',
    creadoEn: doc.creadoEn || null,
    origen: doc.origen || '',
    referencia: doc.referencia || '',
    cliente: doc.cliente || '',
    titulo: doc.titulo || '',
    fechaVenta: doc.fechaVenta || null,
    fechaEntrega: doc.fechaEntrega || null,
    cantidad: doc.cantidad,
    parcial: doc.parcial === true,
    producto: doc.producto || '',
    devolucion: false,
    estado: doc.estado,
    componentes: [{
      nombre: doc.producto || '',
      unidad: '',
      porUsar: doc.cantidad,
      entregada: doc.cantidad,
      existenciaAntes: doc.existenciaAntes,
      existenciaDespues: doc.existenciaDespues,
      hayStock: true,
      texto: doc.producto || '',
    }],
  };
}

router.get('/compras/produccion-deposito', requireAlgunaSeccion(['compras', 'manufactura']), (req, res) => {
  res.redirect('/compras/almacen-produccion');
});

router.post('/compras/produccion-deposito/:id/aprobar', requireAlgunaSeccion(['compras', 'manufactura']), asyncRoute(async (req, res) => {
  if (!puedeAprobarDeposito(req.session.user)) {
    avisar(req, 'error', 'Solo Almacén puede aprobar una transferencia de producción a almacén.');
    return res.redirect('/compras/almacen-produccion');
  }
  try {
    await aprobarOrdenDeposito(req.params.id, req.session.user);
    avisar(req, 'ok', 'Se aprobó la transferencia y se ingresó el producto al almacén.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo aprobar la orden.'));
  }
  return res.redirect('/compras/almacen-produccion');
}));

router.get('/compras/almacen-produccion', requireAlgunaSeccion(['compras', 'manufactura']), asyncRoute(async (req, res) => {
  let filas = [];
  let aviso = '';
  try {
    const [almacen, deposito] = await Promise.all([
      listarEntregasAlmacen(),
      listarOrdenesDeposito().catch(() => []),
    ]);
    filas = almacen.concat(deposito.map(filaDeposito));
    filas.sort((a, b) => new Date(b.creadoEn || 0) - new Date(a.creadoEn || 0));
  } catch (err) {
    aviso = 'No se pudieron leer las órdenes de transferencia.';
  }
  res.render('compras-almacen', {
    title: 'Ordenes transferencia almacen/produccion',
    seccion: veSeccion(req.session.user, 'compras') ? 'compras' : 'produccion',
    filas,
    aviso,
    puedeAprobarProduccion: puedeAprobarAlmacen(req.session.user),
    puedeAprobarAlmacen: puedeAprobarDeposito(req.session.user),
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

router.get('/compras/:id/pdf', requireAlgunaSeccion(['compras', 'tercerizacion', 'administracion']), asyncRoute(async (req, res) => {
  const id = idCompra(req.params.id);
  if (!id) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  try {
    const { buffer, nombre } = await generarPdfCompra(id, req.query);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${nombre}"`);
    return res.send(buffer);
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo imprimir la orden de compra.'));
    return res.redirect(`/compras/${id}`);
  }
}));

router.post('/compras/:id/whatsapp', requireAlgunaSeccion(['compras', 'tercerizacion']), asyncRoute(async (req, res) => {
  const id = idCompra(req.params.id);
  const volver = id
    ? `/compras/${id}${req.body && req.body.desde === 'tercerizacion' ? '?desde=tercerizacion' : ''}`
    : '/compras';
  if (!id) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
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
    const { buffer, nombre } = await generarPdfCompra(id, req.body);
    await enviarDocumento(telefono, buffer, nombre);
    const numero = String(nombre || '').replace(/\.pdf$/i, '') || String(id);
    const orden = await OrdenCompra.findOne({ odooId: id }).select('numero').lean();
    const etiqueta = (orden && orden.numero) || numero;
    await enviarTexto(telefono, `Te mando el PDF de ${etiqueta}.`);
    await guardarMensajeBot({
      clave: `web:compra:${id}:${Date.now()}:enviado`,
      telefonoCanon: telefono,
      usuario,
      direccion: 'enviado',
      texto: `PDF de ${etiqueta}`,
      tokens: 0,
    });
    avisar(req, 'ok', 'Te mandé el PDF a tu WhatsApp.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo enviar el PDF por WhatsApp.'));
  }
  return res.redirect(volver);
}));

router.get('/compras/:id/excel', requireAlgunaSeccion(['compras', 'tercerizacion', 'administracion']), asyncRoute(async (req, res) => {
  const id = idCompra(req.params.id);
  if (!id) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  try {
    const { buffer, nombre } = await generarExcelCompra(id, req.query);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${nombre}"`);
    return res.send(buffer);
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo generar el Excel de la orden de compra.'));
    return res.redirect(`/compras/${id}`);
  }
}));

router.get('/compras/:id', requireAlgunaSeccion(['compras', 'tercerizacion', 'administracion']), asyncRoute(async (req, res) => {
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
  try { await aplicarEpcOrden(orden); } catch (err) { /* La columna EPC queda vacía si no se pueden leer las cantidades guardadas. */ }
  const desdeTercerizacion = req.query.desde === 'tercerizacion';
  const desdeAdministracion = desdeCompras(req) === 'administracion';
  if (!veSeccion(req.session.user, 'compras') || desdeAdministracion) {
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
  const facturasOrden = await Captura.find({ tipo: 'factura', clase: 'proveedores', ordenCargadaId: id })
    .select('razonSocial numero precio moneda createdAt usuarioId subidoPorId clase tipo ordenCargadaId').sort({ updatedAt: -1 }).lean();
  facturasOrden.forEach((factura) => {
    factura.puedeVer = puedeAbrirCaptura(req.session.user, factura);
  });
  const remitosOrden = await remitosDeOrden({ id, numero: orden.numero, tipo: 'compra' });
  remitosOrden.forEach((remito) => {
    remito.tipo = 'remito';
    remito.ordenCargadaId = id;
    remito.ordenCargadaTipo = 'compra';
    remito.puedeVer = puedeAbrirCaptura(req.session.user, remito);
  });
  const llevaRemito = remitosOrden.length > 0 || (orden.estado === 'purchase' && orden.recibeMercaderia);
  const puedeAsignar = orden.estado === 'purchase' && !desdeAdministracion && veSeccion(req.session.user, 'compras') && puedeAsignarRemito(req.session.user, { tipo: 'remito', clase: 'proveedor' });
  const remitosLibres = puedeAsignar ? await listarRemitosParaAsignar('proveedor') : [];
  const dolar = await cotizacionOficial();
  orden.puedeEpc = veSeccion(req.session.user, 'compras') && !desdeAdministracion;
  res.render('compra', {
    title: orden.numero || 'Orden de compra',
    seccion: desdeTercerizacion ? 'produccion' : (desdeAdministracion ? 'compras-admin' : 'compras'),
    desde: desdeTercerizacion ? 'tercerizacion' : (desdeAdministracion ? 'administracion' : ''),
    orden,
    facturasOrden,
    remitosOrden,
    remitosLibres,
    llevaRemito,
    puedeAsignarRemito: puedeAsignar,
    asignarAction: `/compras/${id}/remito`,
    quitarBase: `/compras/${id}/remito`,
    dolarVenta: dolar && dolar.venta != null ? Number(dolar.venta) : null,
    claseCuerpo: 'con-actividad',
  });
}));

router.post('/compras/epc', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const volver = String(req.body.volver || '/compras');
  const destino = volver.startsWith('/compras') ? volver : '/compras';
  try {
    await guardarEpcLista(req.body || {});
    avisar(req, 'ok', 'Se guardaron las cantidades EPC.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudieron guardar las cantidades EPC.'));
  }
  return res.redirect(destino);
}));

router.post('/compras/:id/epc', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const id = idCompra(req.params.id);
  if (!id) return res.redirect('/compras');
  try {
    await guardarEpcOrden(id, req.body || {});
    avisar(req, 'ok', 'Se guardaron las cantidades EPC.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudieron guardar las cantidades EPC.'));
  }
  return res.redirect(`/compras/${id}`);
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

router.get('/compras/:id/facturas-buscar', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const id = idCompra(req.params.id);
  if (!id) return res.status(404).send('');
  const q = String(req.query.q || '');
  const tipo = String(req.query.tipo || '');
  const clase = String(req.query.clase || '');
  const filtro = juntarVisibles(filtroCapturas(q, tipo, clase), req.session.user);
  const total = await Captura.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / 20));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = await Captura.find(filtro).select('-imagen')
    .sort({ createdAt: -1 })
    .skip((pagina - 1) * 20)
    .limit(20)
    .lean();
  return res.render('partials/tabla-documentos', {
    elegir: true,
    filas,
    q,
    tipo,
    clase,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q, { tipo: clase ? '' : (tipo || ''), clase: clase || '' }),
    etiquetaTipo,
    etiquetaClase,
    etiquetaCategoria,
  });
}));

router.post('/compras/:id/factura', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const id = idCompra(req.params.id);
  const capturaId = idCaptura(req.body && req.body.captura);
  if (!id) return res.redirect('/compras');
  if (!capturaId) {
    avisar(req, 'error', 'Elegí una factura que ya esté cargada.');
    return res.redirect(`/compras/${id}`);
  }
  const doc = await Captura.findById(capturaId);
  if (!puedeVerCaptura(req.session.user, doc) || doc.tipo !== 'factura' || doc.clase !== 'proveedores') {
    avisar(req, 'error', 'Esa factura no está cargada.');
    return res.redirect(`/compras/${id}`);
  }
  if (doc.ordenCargadaId && Number(doc.ordenCargadaId) !== id) {
    avisar(req, 'error', 'Esa factura ya está en otra orden. Quitála de ahí si la querés mover.');
    return res.redirect(`/compras/${id}`);
  }
  if (Number(doc.ordenCargadaId) === id) {
    avisar(req, 'ok', 'Esa factura ya está en esta orden.');
    return res.redirect(`/compras/${id}`);
  }
  try {
    const bytes = await asegurarImagen(doc);
    if (!bytes) {
      const error = new Error('No está la foto de la factura.');
      error.status = 400;
      throw error;
    }
    await subirFactura(id, {
      buffer: bytes,
      originalname: `factura-${doc.numero || 'foto'}.jpg`,
      mimetype: 'image/jpeg',
    });
    olvidarCompras();
    const local = await OrdenCompra.findOne({ odooId: id }).select('numero').lean();
    doc.ordenCargadaId = id;
    doc.ordenCargadaNumero = (local && local.numero) || '';
    doc.ordenCargaError = '';
    await doc.save();
    const quien = [doc.razonSocial, doc.numero].filter(Boolean).join(' ');
    try {
      await publicarChatter('purchase.order', id, {
        tipo: 'nota',
        texto: quien ? `Se cargó la factura de ${quien}.` : 'Se cargó una factura.',
        email: req.session.user.email,
        nombre: req.session.user.nombre || req.session.user.email,
      });
    } catch (err) {
      // La factura ya quedó en la orden.
    }
    avisar(req, 'ok', 'Se cargó la factura en la orden.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo cargar la factura.'));
  }
  return res.redirect(`/compras/${id}`);
}));

router.post('/compras/:id/remito', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const id = idCompra(req.params.id);
  const capturaId = idCaptura(req.body && req.body.captura);
  if (!id) return res.redirect('/compras');
  let orden = null;
  try { orden = await leerOrden(id); } catch (err) { orden = null; }
  const doc = capturaId ? await Captura.findById(capturaId).select('-imagen') : null;
  if (!orden || orden.estado !== 'purchase' || !orden.recibeMercaderia || !doc || doc.tipo !== 'remito' || doc.clase !== 'proveedor') {
    avisar(req, 'error', 'Elegí un remito de proveedor.');
    return res.redirect(`/compras/${id}`);
  }
  await asignarRemitoAOrden(doc, { id, numero: orden.numero || '', tipo: 'compra' });
  avisar(req, 'ok', 'Se asignó el remito a la orden.');
  return res.redirect(`/compras/${id}`);
}));

router.post('/compras/:id/remito/:capturaId/quitar', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const id = idCompra(req.params.id);
  const capturaId = idCaptura(req.params.capturaId);
  if (!id || !capturaId) return res.redirect(id ? `/compras/${id}` : '/compras');
  const doc = await Captura.findById(capturaId).select('ordenCargadaId clase tipo');
  if (!doc || doc.tipo !== 'remito' || doc.clase !== 'proveedor' || Number(doc.ordenCargadaId) !== id) {
    avisar(req, 'error', 'Ese remito no está en esta orden.');
    return res.redirect(`/compras/${id}`);
  }
  await quitarRemitoDeOrden(doc);
  avisar(req, 'ok', 'Se quitó el remito de la orden.');
  return res.redirect(`/compras/${id}`);
}));

router.post('/compras/:id/factura/:capturaId/quitar', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const id = idCompra(req.params.id);
  const capturaId = idCaptura(req.params.capturaId);
  if (!id || !capturaId) return res.redirect(id ? `/compras/${id}` : '/compras');
  const doc = await Captura.findById(capturaId).select('ordenCargadaId clase tipo');
  if (!doc || doc.tipo !== 'factura' || Number(doc.ordenCargadaId) !== id) {
    avisar(req, 'error', 'Esa factura no está en esta orden.');
    return res.redirect(`/compras/${id}`);
  }
  doc.ordenCargadaId = null;
  doc.ordenCargadaNumero = '';
  doc.ordenCargadaTipo = '';
  doc.ordenCargaError = '';
  doc.ordenCargaManual = true;
  await doc.save();
  avisar(req, 'ok', 'Se quitó la factura de la orden. La foto sigue en Documentos.');
  return res.redirect(`/compras/${id}`);
}));

router.get('/compras/:id/actividad', requireAlgunaSeccion(['compras', 'tercerizacion', 'administracion']), asyncRoute(async (req, res) => {
  const id = idCompra(req.params.id);
  if (!id) return res.status(404).json({ error: 'La orden no existe.' });
  try {
    const leidas = await leerChatter('purchase.order', id);
    const actividades = await marcarPropias('purchase.order', id, leidas, req.session.user.email);
    return res.json({ actividades });
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo leer la actividad.') });
  }
}));

router.post('/compras/:id/actividad', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const id = idCompra(req.params.id);
  if (!id) return res.status(404).json({ error: 'La orden no existe.' });
  const texto = String(req.body.texto || '').trim().slice(0, 5000);
  if (!texto) return res.status(400).json({ error: 'Escribí la nota.' });
  try {
    const actividad = await publicarChatter('purchase.order', id, {
      tipo: 'nota',
      texto,
      email: req.session.user.email,
      nombre: req.session.user.nombre || req.session.user.email,
    });
    return res.json({ actividad });
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo publicar en Odoo.') });
  }
}));

router.get('/compras/:id/adjuntos', requireAlgunaSeccion(['compras', 'tercerizacion', 'administracion']), asyncRoute(async (req, res) => {
  const id = idCompra(req.params.id);
  if (!id) return res.status(404).json({ error: 'La orden no existe.' });
  try {
    return res.json({ adjuntos: await leerAdjuntosOdoo('purchase.order', id) });
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudieron leer los adjuntos.') });
  }
}));

router.post('/compras/:id/adjuntos', requireSeccion('compras'), recibirAdjunto, asyncRoute(async (req, res) => {
  const id = idCompra(req.params.id);
  if (!id) return res.status(404).json({ error: 'La orden no existe.' });
  try {
    const adjunto = await subirAdjuntoOdoo('purchase.order', id, req.file);
    return res.json({ adjunto });
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo subir el adjunto.') });
  }
}));

router.get('/compras/:id/adjuntos/:adjuntoId', requireAlgunaSeccion(['compras', 'tercerizacion', 'administracion']), asyncRoute(async (req, res) => {
  const id = idCompra(req.params.id);
  if (!id) return res.status(404).json({ error: 'La orden no existe.' });
  try {
    return enviarAdjunto(res, await bajarAdjuntoOdoo('purchase.order', id, req.params.adjuntoId));
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo abrir el adjunto.') });
  }
}));

router.delete('/compras/:id/adjuntos/:adjuntoId', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const id = idCompra(req.params.id);
  if (!id) return res.status(404).json({ error: 'La orden no existe.' });
  try {
    await borrarAdjuntoOdoo('purchase.order', id, req.params.adjuntoId);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo borrar el adjunto.') });
  }
}));

router.delete('/compras/:id/actividad/:mensajeId', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const id = idCompra(req.params.id);
  if (!id) return res.status(404).json({ error: 'La orden no existe.' });
  try {
    await borrarNota('purchase.order', id, req.params.mensajeId, req.session.user.email);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo borrar la nota.') });
  }
}));

module.exports = router;
