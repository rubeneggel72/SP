const express = require('express');
const { asyncRoute } = require('../lib/asyncRoute');
const { requireSeccion } = require('../middleware/auth');
const { avisar } = require('../lib/flash');
const { terminarActualizacion } = require('../lib/actualizar');
const { pageNum, paginar } = require('../lib/paginacion');
const { terminosBusqueda, coincideBusqueda } = require('../lib/texto');
const mongoose = require('mongoose');
const {
  TIPOS,
  sincronizarContabilidad,
  leerMovimientos,
  leerImpagas,
  leerMovimiento,
  guardarMovimiento,
  accionMovimiento,
  buscarContactos,
} = require('../lib/contabilidad');
const {
  datosPago,
  crearBorrador,
  ordenVisible,
  ordenGuardada,
  guardarOrden,
  borrarBorrador,
  vistaOrden,
  listarAdjuntosPago,
  subirAdjuntoPago,
  bajarAdjuntoPago,
  borrarAdjuntoPago,
} = require('../lib/pagoContabilidad');
const { enviarAdjunto } = require('../lib/adjuntos');
const { recibirAdjunto } = require('../lib/subirAdjunto');
const { listarProveedores, detalleProveedor } = require('../lib/contabilidad2');

const PAGE_SIZE = 20;
const FILTROS = [
  { id: '', etiqueta: 'Todos' },
  { id: 'out_invoice', etiqueta: 'Facturas de cliente' },
  { id: 'in_invoice', etiqueta: 'Facturas de proveedor' },
  { id: 'out_refund', etiqueta: 'NC de cliente' },
  { id: 'in_refund', etiqueta: 'NC de proveedor' },
  { id: 'entry', etiqueta: 'Asientos' },
];

const ORDEN = {
  numero: (mov) => mov.numero,
  tipo: (mov) => mov.tipoEtiqueta,
  contacto: (mov) => mov.contacto,
  fecha: (mov) => mov.fechaMs,
  vencimiento: (mov) => mov.vencimientoMs,
  diario: (mov) => mov.diario,
  referencia: (mov) => mov.referencia,
  total: (mov) => mov.total,
  residual: (mov) => mov.residual,
  estado: (mov) => mov.estadoEtiqueta,
  pago: (mov) => mov.pagoEtiqueta,
};
const NUMERICAS = new Set(['fecha', 'vencimiento', 'total', 'residual']);

function idMovimiento(valor) {
  const id = Number(valor);
  if (!Number.isInteger(id) || id <= 0) return null;
  return id;
}

function mensajeError(err, respaldo) {
  const texto = err && err.status ? err.message : respaldo;
  return String(texto || respaldo).replace(/\s+/g, ' ').trim().slice(0, 400);
}

function comparar(col, dir) {
  const valor = ORDEN[col] || ORDEN.fecha;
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

function abrirError(res, err, respaldo) {
  const status = err && err.status ? err.status : 500;
  return res.status(status).render('error', {
    title: status === 404 ? 'No encontrado' : 'Error',
    mensaje: mensajeError(err, respaldo),
  });
}

const router = express.Router();

router.get('/administracion/contabilidad/contactos', requireSeccion('contabilidad'), asyncRoute(async (req, res) => {
  try {
    const contactos = await buscarContactos(req.query.q);
    return res.json(contactos);
  } catch (err) {
    return res.status(err.status || 502).json([]);
  }
}));

router.post('/administracion/contabilidad/actualizar', requireSeccion('contabilidad'), asyncRoute(async (req, res) => {
  try {
    const resumen = await sincronizarContabilidad();
    avisar(req, 'ok', resumen.mensaje);
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo sincronizar la contabilidad.'));
  }
  return terminarActualizacion(req, res, '/administracion/contabilidad');
}));

router.get('/administracion/contabilidad/impagas', requireSeccion('contabilidad'), asyncRoute(async (req, res) => {
  try {
    const facturas = await leerImpagas(req.query.contacto, req.query.tipo);
    return res.json({ facturas });
  } catch (err) {
    return res.status(err.status || 502).json({ error: 'No se pudieron leer las facturas impagas.', facturas: [] });
  }
}));

router.get('/administracion/contabilidad/pago-datos', requireSeccion('contabilidad'), asyncRoute(async (req, res) => {
  try {
    return res.json(await datosPago());
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo leer el próximo número de orden de pago.') });
  }
}));

router.post('/administracion/contabilidad/pagos/borrador', requireSeccion('contabilidad'), asyncRoute(async (req, res) => {
  try {
    const usuario = (req.session.user && (req.session.user.nombre || req.session.user.email)) || '';
    return res.json(await crearBorrador(req.body && req.body.contacto, usuario));
  } catch (err) {
    return res.status(err.status || 500).json({ error: mensajeError(err, 'No se pudo preparar la orden de pago.') });
  }
}));

router.post('/administracion/contabilidad/pagos', requireSeccion('contabilidad'), asyncRoute(async (req, res) => {
  try {
    const usuario = (req.session.user && (req.session.user.nombre || req.session.user.email)) || '';
    return res.json(await guardarOrden(req.body && req.body.id, req.body || {}, usuario));
  } catch (err) {
    return res.status(err.status || 500).json({ error: mensajeError(err, 'No se pudo guardar la orden de pago.') });
  }
}));

router.get('/administracion/contabilidad/pagos/:id', requireSeccion('contabilidad'), asyncRoute(async (req, res) => {
  try {
    const orden = await ordenGuardada(req.params.id);
    return res.render('contabilidad-pago', {
      title: `O/P ${orden.puntoOp}-${orden.numeroOp}`,
      seccion: 'contabilidad',
      orden: vistaOrden(orden),
      imprimir: req.query.imprimir === '1',
    });
  } catch (err) {
    return abrirError(res, err, 'No se pudo abrir la orden de pago.');
  }
}));

router.delete('/administracion/contabilidad/pagos/:id', requireSeccion('contabilidad'), asyncRoute(async (req, res) => {
  try {
    await borrarBorrador(req.params.id);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(err.status || 500).json({ error: mensajeError(err, 'No se pudo descartar la orden de pago.') });
  }
}));

router.get('/administracion/contabilidad/pagos/:id/adjuntos', requireSeccion('contabilidad'), asyncRoute(async (req, res) => {
  try {
    const orden = await ordenVisible(req.params.id);
    return res.json({ adjuntos: await listarAdjuntosPago(orden._id) });
  } catch (err) {
    return res.status(err.status || 500).json({ error: mensajeError(err, 'No se pudieron leer los adjuntos.') });
  }
}));

router.post('/administracion/contabilidad/pagos/:id/adjuntos', requireSeccion('contabilidad'), recibirAdjunto, asyncRoute(async (req, res) => {
  try {
    const orden = await ordenVisible(req.params.id);
    const usuario = (req.session.user && (req.session.user.nombre || req.session.user.email)) || '';
    const adjunto = await subirAdjuntoPago(orden._id, req.file, usuario);
    return res.json({ adjunto });
  } catch (err) {
    return res.status(err.status || 500).json({ error: mensajeError(err, 'No se pudo subir el adjunto.') });
  }
}));

router.get('/administracion/contabilidad/pagos/:id/adjuntos/:adjuntoId', requireSeccion('contabilidad'), asyncRoute(async (req, res) => {
  try {
    const orden = await ordenVisible(req.params.id);
    if (!mongoose.isValidObjectId(req.params.adjuntoId)) return res.status(404).json({ error: 'El adjunto no existe.' });
    return enviarAdjunto(res, await bajarAdjuntoPago(orden._id, req.params.adjuntoId));
  } catch (err) {
    const mensaje = err.status ? err.message : 'No se pudo abrir el adjunto.';
    return res.status(err.status || 500).json({ error: mensaje });
  }
}));

router.delete('/administracion/contabilidad/pagos/:id/adjuntos/:adjuntoId', requireSeccion('contabilidad'), asyncRoute(async (req, res) => {
  try {
    const orden = await ordenVisible(req.params.id);
    if (!mongoose.isValidObjectId(req.params.adjuntoId)) return res.status(404).json({ error: 'El adjunto no existe.' });
    await borrarAdjuntoPago(orden._id, req.params.adjuntoId);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(err.status || 500).json({ error: mensajeError(err, 'No se pudo borrar el adjunto.') });
  }
}));

router.get('/administracion/contabilidad', requireSeccion('contabilidad'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const tipo = Object.prototype.hasOwnProperty.call(TIPOS, req.query.tipo) ? req.query.tipo : '';
  const col = Object.prototype.hasOwnProperty.call(ORDEN, req.query.col) ? req.query.col : '';
  const dir = req.query.dir === 'asc' ? 'asc' : 'desc';
  let aviso = '';
  let movimientos = [];
  try {
    movimientos = await leerMovimientos();
    if (!movimientos.length) {
      await sincronizarContabilidad();
      movimientos = await leerMovimientos();
    }
  } catch (err) {
    aviso = mensajeError(err, 'No se pudo leer la contabilidad.');
    if (!movimientos.length) {
      try { movimientos = await leerMovimientos(); } catch (lectura) { movimientos = []; }
    }
  }
  const terminos = terminosBusqueda(q);
  let lista = movimientos.filter((mov) => {
    if (tipo && mov.tipo !== tipo) return false;
    return coincideBusqueda(mov.texto, terminos);
  });
  const total = lista.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  lista.sort(comparar(col || 'fecha', col ? dir : 'desc'));
  lista = lista.slice((pagina - 1) * PAGE_SIZE, pagina * PAGE_SIZE);
  const hrefColumna = (clave) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (tipo) params.set('tipo', tipo);
    params.set('col', clave);
    params.set('dir', col === clave && dir === 'asc' ? 'desc' : 'asc');
    return `/administracion/contabilidad?${params}`;
  };
  const hrefTipo = (clave) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (clave) params.set('tipo', clave);
    if (col) {
      params.set('col', col);
      params.set('dir', dir);
    }
    const consulta = params.toString();
    return consulta ? `/administracion/contabilidad?${consulta}` : '/administracion/contabilidad';
  };
  const extra = {};
  if (tipo) extra.tipo = tipo;
  if (col) {
    extra.col = col;
    extra.dir = dir;
  }
  res.render('contabilidad', {
    title: 'Contabilidad',
    seccion: 'contabilidad',
    movimientos: lista,
    q,
    tipo,
    col,
    dir: col ? dir : 'desc',
    aviso,
    total,
    pagina,
    paginas,
    filtros: FILTROS.map((filtro) => ({ ...filtro, url: hrefTipo(filtro.id), activo: filtro.id === tipo })),
    hrefColumna,
    paginacion: paginar(pagina, paginas, q, extra),
    claseCuerpo: 'lista-fit',
  });
}));

router.get('/administracion/contabilidad-2', requireSeccion('contabilidad'), asyncRoute(async (req, res) => {
  let proveedores = [];
  let aviso = '';
  try {
    proveedores = await listarProveedores();
  } catch (err) {
    aviso = mensajeError(err, 'No se pudieron leer los proveedores de Colppy.');
  }
  res.render('contabilidad2', {
    title: 'Contabilidad 2',
    seccion: 'contabilidad2',
    proveedores,
    aviso,
  });
}));

router.get('/administracion/contabilidad-2/proveedores/:id', requireSeccion('contabilidad'), asyncRoute(async (req, res) => {
  try {
    return res.json(await detalleProveedor(req.params.id));
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo leer el proveedor.') });
  }
}));

router.get('/administracion/contabilidad/:id', requireSeccion('contabilidad'), asyncRoute(async (req, res) => {
  const id = idMovimiento(req.params.id);
  if (!id) return res.redirect('/administracion/contabilidad');
  try {
    const movimiento = await leerMovimiento(id);
    return res.render('contabilidad-ficha', {
      title: movimiento.numero || 'Comprobante',
      seccion: 'contabilidad',
      movimiento,
    });
  } catch (err) {
    return abrirError(res, err, 'No se pudo abrir el comprobante.');
  }
}));

router.post('/administracion/contabilidad/:id/guardar', requireSeccion('contabilidad'), asyncRoute(async (req, res) => {
  const id = idMovimiento(req.params.id);
  if (!id) return res.redirect('/administracion/contabilidad');
  try {
    await guardarMovimiento(id, req.body || {});
    avisar(req, 'ok', 'Se guardó el comprobante en Odoo y en Sputnik.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo guardar el comprobante.'));
  }
  return res.redirect(`/administracion/contabilidad/${id}`);
}));

router.post('/administracion/contabilidad/:id/accion', requireSeccion('contabilidad'), asyncRoute(async (req, res) => {
  const id = idMovimiento(req.params.id);
  if (!id) return res.redirect('/administracion/contabilidad');
  try {
    const mensaje = await accionMovimiento(id, String(req.body.accion || ''));
    avisar(req, 'ok', mensaje);
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo aplicar la acción.'));
  }
  return res.redirect(`/administracion/contabilidad/${id}`);
}));

module.exports = router;
