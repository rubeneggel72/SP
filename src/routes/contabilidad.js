const express = require('express');
const { asyncRoute } = require('../lib/asyncRoute');
const { requireSeccion } = require('../middleware/auth');
const { avisar } = require('../lib/flash');
const { terminarActualizacion } = require('../lib/actualizar');
const { pageNum, paginar } = require('../lib/paginacion');
const { terminosBusqueda, coincideBusqueda } = require('../lib/texto');
const {
  TIPOS,
  sincronizarContabilidad,
  leerMovimientos,
  leerMovimiento,
  guardarMovimiento,
  accionMovimiento,
  buscarContactos,
} = require('../lib/contabilidad');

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
