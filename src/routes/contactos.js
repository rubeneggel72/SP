const express = require('express');
const { asyncRoute } = require('../lib/asyncRoute');
const { requireSeccion } = require('../middleware/auth');
const { avisar } = require('../lib/flash');
const { terminarActualizacion } = require('../lib/actualizar');
const { pageNum, paginar } = require('../lib/paginacion');
const { terminosBusqueda, fold, coincideBusqueda } = require('../lib/texto');
const {
  sincronizarContactos,
  leerContactos,
  leerContacto,
  guardarContacto,
  crearContacto,
  borrarContacto,
} = require('../lib/contactos');

const PAGE_SIZE = 40;
const FILTROS = [
  { id: '', etiqueta: 'Todos' },
  { id: 'empresas', etiqueta: 'Empresas' },
  { id: 'personas', etiqueta: 'Personas' },
  { id: 'clientes', etiqueta: 'Clientes' },
  { id: 'proveedores', etiqueta: 'Proveedores' },
];

function idContacto(valor) {
  const id = Number(valor);
  if (!Number.isInteger(id) || id <= 0) return null;
  return id;
}

function mensajeError(err, respaldo) {
  return String((err && err.status && err.message) || respaldo).replace(/\s+/g, ' ').trim().slice(0, 400);
}

function pasaFiltro(contacto, filtro) {
  if (filtro === 'empresas') return contacto.esEmpresa;
  if (filtro === 'personas') return !contacto.esEmpresa;
  if (filtro === 'clientes') return contacto.cliente;
  if (filtro === 'proveedores') return contacto.proveedor;
  return true;
}

const ORDEN = {
  nombre: (contacto) => contacto.nombre,
  telefono: (contacto) => contacto.telefono,
  email: (contacto) => contacto.email,
  ciudad: (contacto) => contacto.ciudad,
  pais: (contacto) => contacto.pais,
  empresa: (contacto) => contacto.empresa,
  vendedor: (contacto) => contacto.vendedor,
};

function comparar(col, dir) {
  const valor = ORDEN[col] || ORDEN.nombre;
  return (a, b) => {
    const va = fold(valor(a));
    const vb = fold(valor(b));
    if (!va && !vb) return 0;
    if (!va) return 1;
    if (!vb) return -1;
    const cmp = va.localeCompare(vb, 'es', { sensitivity: 'base', numeric: true });
    return dir === 'desc' ? -cmp : cmp;
  };
}

const router = express.Router();

router.post('/contactos/actualizar', requireSeccion('contactos'), asyncRoute(async (req, res) => {
  try {
    const resumen = await sincronizarContactos();
    avisar(req, 'ok', resumen.mensaje);
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudieron actualizar los contactos.'));
  }
  return terminarActualizacion(req, res, '/contactos');
}));

router.post('/contactos/nuevo', requireSeccion('contactos'), asyncRoute(async (req, res) => {
  try {
    const id = await crearContacto(req.body);
    return res.redirect(`/contactos/${id}`);
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo crear el contacto.'));
    return res.redirect('/contactos');
  }
}));

router.get('/contactos', requireSeccion('contactos'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const filtro = FILTROS.some((item) => item.id === req.query.filtro) ? req.query.filtro : '';
  const col = Object.prototype.hasOwnProperty.call(ORDEN, req.query.col) ? req.query.col : 'nombre';
  const dir = req.query.dir === 'desc' ? 'desc' : 'asc';
  let aviso = '';
  let contactos = [];
  try {
    contactos = await leerContactos();
    if (!contactos.length) {
      await sincronizarContactos();
      contactos = await leerContactos();
    }
  } catch (err) {
    aviso = mensajeError(err, 'No se pudieron leer los contactos.');
    if (!contactos.length) {
      try { contactos = await leerContactos(); } catch (lectura) { contactos = []; }
    }
  }
  const terminos = terminosBusqueda(q);
  const lista = contactos.filter((contacto) => {
    if (!pasaFiltro(contacto, filtro)) return false;
    if (!terminos.length) return true;
    return coincideBusqueda(contacto.texto, terminos);
  });
  lista.sort(comparar(col, dir));
  const paginas = Math.max(1, Math.ceil(lista.length / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const paginaLista = lista.slice((pagina - 1) * PAGE_SIZE, pagina * PAGE_SIZE);
  const ordenVisible = !(col === 'nombre' && dir === 'asc');
  const armarUrl = (cambios) => {
    const params = new URLSearchParams();
    const qFinal = Object.prototype.hasOwnProperty.call(cambios, 'q') ? cambios.q : q;
    const filtroFinal = Object.prototype.hasOwnProperty.call(cambios, 'filtro') ? cambios.filtro : filtro;
    const colFinal = cambios.col || col;
    const dirFinal = cambios.dir || dir;
    if (qFinal) params.set('q', qFinal);
    if (filtroFinal) params.set('filtro', filtroFinal);
    if (!(colFinal === 'nombre' && dirFinal === 'asc')) {
      params.set('col', colFinal);
      params.set('dir', dirFinal);
    }
    const consulta = params.toString();
    return consulta ? `/contactos?${consulta}` : '/contactos';
  };
  const extra = {};
  if (filtro) extra.filtro = filtro;
  if (ordenVisible) {
    extra.col = col;
    extra.dir = dir;
  }
  return res.render('contactos', {
    title: 'Contactos',
    seccion: 'contacto',
    contactos: paginaLista,
    total: lista.length,
    q,
    filtro,
    col,
    dir,
    filtros: FILTROS.map((item) => ({
      ...item,
      activo: item.id === filtro,
      url: armarUrl({ filtro: item.id }),
    })),
    hrefColumna: (clave) => armarUrl({ col: clave, dir: col === clave && dir === 'asc' ? 'desc' : 'asc' }),
    hrefLimpiar: armarUrl({ q: '' }),
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q, extra),
    aviso,
  });
}));

router.get('/contactos/:id', requireSeccion('contactos'), asyncRoute(async (req, res) => {
  const id = idContacto(req.params.id);
  if (!id) return res.redirect('/contactos');
  const contacto = await leerContacto(id);
  if (!contacto) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'No se encontró el contacto.' });
  return res.render('contacto', {
    title: contacto.nombre || 'Contacto',
    seccion: 'contacto',
    contacto,
  });
}));

router.post('/contactos/:id/borrar', requireSeccion('contactos'), asyncRoute(async (req, res) => {
  const id = idContacto(req.params.id);
  if (!id) return res.redirect('/contactos');
  try {
    const resultado = await borrarContacto(id);
    avisar(req, 'ok', resultado.archivado
      ? 'El contacto quedó archivado porque Odoo no permite borrarlo.'
      : 'Contacto borrado.');
    return res.redirect('/contactos');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo borrar el contacto.'));
    return res.redirect(`/contactos/${id}`);
  }
}));

router.post('/contactos/:id/guardar', requireSeccion('contactos'), asyncRoute(async (req, res) => {
  const id = idContacto(req.params.id);
  if (!id) return res.redirect('/contactos');
  try {
    await guardarContacto(id, req.body);
    avisar(req, 'ok', 'Contacto guardado.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo guardar el contacto.'));
  }
  return res.redirect(`/contactos/${id}`);
}));

module.exports = router;
