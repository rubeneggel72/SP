const express = require('express');
const { requireSeccion } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { pageNum, paginar } = require('../lib/paginacion');
const { terminosBusqueda, coincideBusqueda } = require('../lib/texto');
const { listarClientes, detalleCliente } = require('../lib/clientesAdmin');

const router = express.Router();
const PAGE_SIZE = 40;

const ORDEN_LISTA = {
  cliente: (fila) => fila.nombre,
  ordenes: (fila) => fila.ordenes,
  total: (fila) => fila.total,
};

const ORDEN_DETALLE = {
  numero: (fila) => fila.numero,
  titulo: (fila) => fila.titulo,
  fecha: (fila) => fila.fechaMs || 0,
  entrega: (fila) => fila.entregaMs || 0,
  moneda: (fila) => fila.moneda,
  precio1: (fila) => fila.precio1,
  iva: (fila) => fila.iva,
  precio2: (fila) => fila.precio2,
  total: (fila) => fila.total,
};

function comparar(columnas, col, dir) {
  const leer = columnas[col];
  const signo = dir === 'desc' ? -1 : 1;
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

function idCliente(valor) {
  const id = Number(valor);
  return Number.isInteger(id) && id > 0 ? id : null;
}

router.get('/administracion/clientes', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const col = Object.prototype.hasOwnProperty.call(ORDEN_LISTA, req.query.col) ? req.query.col : 'cliente';
  const dir = req.query.dir === 'desc' ? 'desc' : 'asc';
  const terminos = terminosBusqueda(q);
  let lista = await listarClientes();
  if (terminos.length) {
    lista = lista.filter((cliente) => coincideBusqueda([cliente.nombre, cliente.cuit].join(' '), terminos));
  }
  lista.sort(comparar(ORDEN_LISTA, col, dir));
  const total = lista.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const clientes = lista.slice((pagina - 1) * PAGE_SIZE, pagina * PAGE_SIZE);
  const armarUrl = (cambios) => {
    const params = new URLSearchParams();
    const qFinal = Object.prototype.hasOwnProperty.call(cambios, 'q') ? cambios.q : q;
    const colFinal = cambios.col || col;
    const dirFinal = cambios.dir || dir;
    if (qFinal) params.set('q', qFinal);
    if (!(colFinal === 'cliente' && dirFinal === 'asc')) {
      params.set('col', colFinal);
      params.set('dir', dirFinal);
    }
    const consulta = params.toString();
    return consulta ? `/administracion/clientes?${consulta}` : '/administracion/clientes';
  };
  const extra = {};
  if (!(col === 'cliente' && dir === 'asc')) {
    extra.col = col;
    extra.dir = dir;
  }
  return res.render('clientes-admin', {
    title: 'Clientes',
    seccion: 'clientes',
    clientes,
    total,
    q,
    col,
    dir,
    hrefColumna: (clave) => armarUrl({ col: clave, dir: col === clave && dir === 'asc' ? 'desc' : 'asc' }),
    hrefLimpiar: armarUrl({ q: '' }),
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q, extra),
  });
}));

router.get('/administracion/clientes/:id', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const id = idCliente(req.params.id);
  if (!id) return res.redirect('/administracion/clientes');
  const cliente = await detalleCliente(id);
  if (!cliente) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'No se encontró el cliente.' });
  const col = Object.prototype.hasOwnProperty.call(ORDEN_DETALLE, req.query.col) ? req.query.col : 'fecha';
  const dir = req.query.dir === 'asc' ? 'asc' : 'desc';
  const ordenes = cliente.ordenes.slice().sort(comparar(ORDEN_DETALLE, col, dir));
  const hrefColumna = (clave) => {
    const params = new URLSearchParams();
    params.set('col', clave);
    params.set('dir', col === clave && dir === 'asc' ? 'desc' : 'asc');
    return `/administracion/clientes/${id}?${params}`;
  };
  return res.render('cliente-admin', {
    title: cliente.nombre || 'Cliente',
    seccion: 'clientes',
    cliente,
    ordenes,
    cobrosError: cliente.cobrosError || '',
    col,
    dir,
    hrefColumna,
  });
}));

module.exports = router;
