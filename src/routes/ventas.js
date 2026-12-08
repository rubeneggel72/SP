const express = require('express');
const { asyncRoute } = require('../lib/asyncRoute');
const { requireAlgunaSeccion } = require('../middleware/auth');
const { avisar } = require('../lib/flash');
const { pageNum, paginar } = require('../lib/paginacion');
const { clip } = require('../lib/format');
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

function idVenta(valor) {
  const id = Number(valor);
  if (!Number.isInteger(id) || id <= 0) return null;
  return id;
}

function mensajeError(err, respaldo) {
  const texto = err && err.status ? err.message : respaldo;
  return String(texto || respaldo).replace(/\s+/g, ' ').trim().slice(0, 400);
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
};
const NUMERICAS = new Set(['fecha', 'entrega', 'total']);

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
    datos: { cliente: '', clienteId: '', titulo: '', entrega: '', producto: '', productoId: '', cantidad: '1', precio: '' },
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
        cliente: String(req.body.cliente || ''),
        clienteId: String(req.body.clienteId || ''),
        titulo: String(req.body.titulo || ''),
        entrega: String(req.body.entrega || ''),
        producto: String(req.body.producto || ''),
        productoId: String(req.body.productoId || ''),
        cantidad: String(req.body.cantidad || '1'),
        precio: String(req.body.precio || ''),
      },
    });
  }
}));

router.get('/ventas', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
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
  let lista = ventas.filter((venta) => terminos.every((termino) => venta.texto.includes(termino)));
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
    return `/ventas?${params}`;
  };
  const extra = {};
  if (col) {
    extra.col = col;
    extra.dir = dir;
  }
  res.render('ventas-odoo', {
    title: 'Ventas',
    seccion: 'ventas',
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

router.get('/ventas/:id', requireAlgunaSeccion(['ventas', 'ordenesVenta']), asyncRoute(async (req, res) => {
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
  res.render('venta', {
    title: orden.numero || 'Venta',
    seccion: 'ventas',
    orden,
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
    avisar(req, 'ok', MENSAJES_ACCION[accion] || 'Listo.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo completar la acción.'));
  }
  return res.redirect(`/ventas/${id}`);
}));

module.exports = router;
