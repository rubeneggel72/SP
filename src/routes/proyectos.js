const express = require('express');
const { asyncRoute } = require('../lib/asyncRoute');
const { requireSeccion, quiereJson } = require('../middleware/auth');
const { avisar } = require('../lib/flash');
const { terminarActualizacion } = require('../lib/actualizar');
const Tarea = require('../models/Tarea');
const {
  sincronizarProyectos,
  leerTablero,
  leerProyecto,
  refrescarProyecto,
  datosEdicion,
  moverProyecto,
  moverTarea,
  reordenarProyectos,
  reordenarTareas,
  cambiarPrioridad,
  crearProyecto,
  crearTarea,
  guardarProyecto,
  guardarTarea,
  eliminarTarea,
  eliminarTareasProyecto,
} = require('../lib/proyectos');

const router = express.Router();

router.use(requireSeccion('proyectos'));

function idNum(valor) {
  const id = Number(valor);
  if (!Number.isInteger(id) || id <= 0) return null;
  return id;
}

function mensajeError(err, respaldo) {
  const texto = err && err.status ? err.message : respaldo;
  return String(texto || respaldo).replace(/\s+/g, ' ').trim().slice(0, 400);
}

function responder(req, res, dato) {
  if (quiereJson(req)) return res.json({ ok: true, oportunidad: dato || null });
  return res.redirect(req.get('Referrer') || '/proyectos');
}

function diaVisible(iso) {
  if (!iso || iso.length < 10) return '';
  const [anio, mes, dia] = iso.slice(0, 10).split('-');
  if (!anio || !mes || !dia) return '';
  return `${dia}/${mes}/${anio}`;
}

const BARRA_PROYECTO = ['on_track', 'done', 'at_risk', 'on_hold', 'off_track'];
const BARRA_TAREA = ['01_in_progress', '03_approved', '1_done', '02_changes_requested', '04_waiting_normal', '1_canceled'];

function barra(tarjetas, claves) {
  const total = tarjetas.length || 1;
  const out = {};
  claves.forEach((estado) => {
    out[estado] = (tarjetas.filter((tarjeta) => tarjeta.estado === estado).length / total) * 100;
  });
  return out;
}

function columnasDe(etapas, tarjetas, clave, clavesBarra) {
  return etapas.map((etapa) => {
    const propias = tarjetas.filter((item) => item[clave] === etapa.odooId);
    return { ...etapa, tarjetas: propias, total: propias.length, barra: barra(propias, clavesBarra) };
  });
}

function volverSeguro(valor) {
  const texto = String(valor || '');
  if (texto === '/proyectos' || /^\/proyectos\/\d+$/.test(texto)) return texto;
  return '/proyectos';
}

router.post('/proyectos/actualizar', asyncRoute(async (req, res) => {
  try {
    const resumen = await sincronizarProyectos();
    avisar(req, 'ok', resumen.mensaje);
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo sincronizar los proyectos.'));
  }
  return terminarActualizacion(req, res, volverSeguro(req.body.volver));
}));

router.get('/proyectos', asyncRoute(async (req, res) => {
  let aviso = '';
  let etapas = [];
  let proyectos = [];
  try {
    ({ etapas, proyectos } = await leerTablero());
    if (!etapas.length) {
      await sincronizarProyectos();
      ({ etapas, proyectos } = await leerTablero());
    }
  } catch (err) {
    aviso = mensajeError(err, 'No se pudo leer los proyectos.');
  }
  res.render('proyectos', {
    title: 'Proyectos',
    seccion: 'proyectos',
    claseCuerpo: 'proyectos',
    columnas: columnasDe(etapas, proyectos, 'etapaId', BARRA_PROYECTO),
    total: proyectos.length,
    aviso,
    diaVisible,
  });
}));

router.post('/proyectos', asyncRoute(async (req, res) => {
  try {
    await crearProyecto(req.body);
    avisar(req, 'ok', 'Se creó el proyecto.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo crear el proyecto.'));
  }
  return res.redirect('/proyectos');
}));

router.post('/proyectos/orden', asyncRoute(async (req, res) => {
  try {
    await reordenarProyectos(req.body.ids);
    if (quiereJson(req)) return res.json({ ok: true });
    return res.redirect('/proyectos');
  } catch (err) {
    if (quiereJson(req)) return res.status(err.status || 502).json({ ok: false, error: mensajeError(err, 'No se pudo ordenar.') });
    avisar(req, 'error', mensajeError(err, 'No se pudo ordenar.'));
    return res.redirect('/proyectos');
  }
}));

router.post('/proyectos/tareas/orden', asyncRoute(async (req, res) => {
  try {
    await reordenarTareas(req.body.ids);
    if (quiereJson(req)) return res.json({ ok: true });
    return res.redirect(req.get('Referrer') || '/proyectos');
  } catch (err) {
    if (quiereJson(req)) return res.status(err.status || 502).json({ ok: false, error: mensajeError(err, 'No se pudo ordenar.') });
    avisar(req, 'error', mensajeError(err, 'No se pudo ordenar.'));
    return res.redirect(req.get('Referrer') || '/proyectos');
  }
}));

router.post('/proyectos/tareas/:id/guardar', asyncRoute(async (req, res) => {
  const id = idNum(req.params.id);
  const tarea = id ? await Tarea.findOne({ odooId: id }).select('proyectoId').lean() : null;
  const volver = tarea && tarea.proyectoId ? `/proyectos/${tarea.proyectoId}` : '/proyectos';
  if (!id) return res.redirect(volver);
  try {
    await guardarTarea(id, req.body);
    avisar(req, 'ok', 'Se guardó la tarea.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo guardar la tarea.'));
  }
  return res.redirect(volver);
}));

router.post('/proyectos/tareas/:id/borrar', asyncRoute(async (req, res) => {
  const id = idNum(req.params.id);
  const tarea = id ? await Tarea.findOne({ odooId: id }).select('proyectoId').lean() : null;
  const volver = tarea && tarea.proyectoId ? `/proyectos/${tarea.proyectoId}` : '/proyectos';
  if (!id) return res.redirect(volver);
  try {
    await eliminarTarea(id);
    avisar(req, 'ok', 'Se borró la tarea.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo borrar la tarea.'));
  }
  return res.redirect(volver);
}));

router.post('/proyectos/tareas/:id/etapa', asyncRoute(async (req, res) => {
  const id = idNum(req.params.id);
  if (!id) return quiereJson(req) ? res.status(404).json({ ok: false }) : res.redirect('/proyectos');
  try {
    const tarea = await moverTarea(id, req.body.etapa);
    return responder(req, res, tarea);
  } catch (err) {
    if (quiereJson(req)) return res.status(err.status || 502).json({ ok: false, error: mensajeError(err, 'No se pudo mover.') });
    avisar(req, 'error', mensajeError(err, 'No se pudo mover la tarea.'));
    return res.redirect('/proyectos');
  }
}));

router.post('/proyectos/tareas/:id/prioridad', asyncRoute(async (req, res) => {
  const id = idNum(req.params.id);
  if (!id) return quiereJson(req) ? res.status(404).json({ ok: false }) : res.redirect('/proyectos');
  try {
    const tarea = await cambiarPrioridad(id, req.body.prioridad);
    return responder(req, res, tarea);
  } catch (err) {
    if (quiereJson(req)) return res.status(err.status || 502).json({ ok: false, error: mensajeError(err, 'No se pudo cambiar la prioridad.') });
    avisar(req, 'error', mensajeError(err, 'No se pudo cambiar la prioridad.'));
    return res.redirect('/proyectos');
  }
}));

router.post('/proyectos/:id/tareas/borrar', asyncRoute(async (req, res) => {
  const id = idNum(req.params.id);
  if (!id) return res.redirect('/proyectos');
  try {
    const resultado = await eliminarTareasProyecto(id, req.body.etapa);
    const cantidad = resultado.cantidad;
    avisar(req, 'ok', cantidad === 1
      ? `Se borró 1 tarea de ${resultado.columna}.`
      : `Se borraron ${cantidad} tareas de ${resultado.columna}.`);
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudieron borrar las tareas.'));
  }
  return res.redirect(`/proyectos/${id}`);
}));

router.post('/proyectos/:id/tareas', asyncRoute(async (req, res) => {
  const id = idNum(req.params.id);
  if (!id) return res.redirect('/proyectos');
  try {
    await crearTarea(id, req.body);
    avisar(req, 'ok', 'Se creó la tarea.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo crear la tarea.'));
  }
  return res.redirect(`/proyectos/${id}`);
}));

router.post('/proyectos/:id/etapa', asyncRoute(async (req, res) => {
  const id = idNum(req.params.id);
  if (!id) return quiereJson(req) ? res.status(404).json({ ok: false }) : res.redirect('/proyectos');
  try {
    const proyecto = await moverProyecto(id, req.body.etapa);
    return responder(req, res, proyecto);
  } catch (err) {
    if (quiereJson(req)) return res.status(err.status || 502).json({ ok: false, error: mensajeError(err, 'No se pudo mover.') });
    avisar(req, 'error', mensajeError(err, 'No se pudo mover el proyecto.'));
    return res.redirect('/proyectos');
  }
}));

router.post('/proyectos/:id/guardar', asyncRoute(async (req, res) => {
  const id = idNum(req.params.id);
  if (!id) return res.redirect('/proyectos');
  try {
    await guardarProyecto(id, req.body);
    avisar(req, 'ok', 'Se guardó el proyecto.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo guardar el proyecto.'));
  }
  return res.redirect(`/proyectos/${id}`);
}));

router.get('/proyectos/:id', asyncRoute(async (req, res) => {
  const id = idNum(req.params.id);
  if (!id) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'El proyecto no existe.' });
  let ficha;
  try {
    try {
      await refrescarProyecto(id);
    } catch (err) {
      // Si Odoo no responde, la ficha se abre con la última copia.
    }
    ficha = await leerProyecto(id);
    if (!ficha) {
      await sincronizarProyectos();
      ficha = await leerProyecto(id);
    }
  } catch (err) {
    return res.status(err.status || 502).render('error', {
      title: 'Proyectos',
      mensaje: mensajeError(err, 'No se pudo abrir el proyecto.'),
    });
  }
  if (!ficha) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'El proyecto no existe.' });
  let edicion = { etapas: [], usuarios: [] };
  try {
    edicion = await datosEdicion();
  } catch (err) {
    edicion = { etapas: [], usuarios: [] };
  }
  const usuarios = edicion.usuarios.slice();
  if (ficha.proyecto.responsableId && !usuarios.some((usuario) => usuario.id === ficha.proyecto.responsableId)) {
    usuarios.unshift({ id: ficha.proyecto.responsableId, nombre: ficha.proyecto.responsable || 'Responsable' });
  }
  res.render('proyecto', {
    title: ficha.proyecto.nombre || 'Proyecto',
    seccion: 'proyectos',
    claseCuerpo: 'proyectos',
    proyecto: ficha.proyecto,
    etapasProyecto: edicion.etapas,
    usuarios,
    columnas: columnasDe(ficha.etapas, ficha.tareas, 'etapaId', BARRA_TAREA),
    total: ficha.tareas.length,
    diaVisible,
  });
}));

module.exports = router;
