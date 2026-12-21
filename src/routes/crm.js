const express = require('express');
const { asyncRoute } = require('../lib/asyncRoute');
const { requireSeccion, quiereJson } = require('../middleware/auth');
const { avisar } = require('../lib/flash');
const { terminarActualizacion } = require('../lib/actualizar');
const {
  sincronizarCrm,
  leerTablero,
  moverEtapa,
  cambiarPrioridad,
  leerFicha,
  guardarOportunidad,
  crearOportunidad,
} = require('../lib/crm');

const router = express.Router();

function idOpp(valor) {
  const id = Number(valor);
  if (!Number.isInteger(id) || id <= 0) return null;
  return id;
}

function mensajeError(err, respaldo) {
  const texto = err && err.status ? err.message : respaldo;
  return String(texto || respaldo).replace(/\s+/g, ' ').trim().slice(0, 400);
}

function responder(req, res, id, dato) {
  if (quiereJson(req)) return res.json({ ok: true, oportunidad: dato || null });
  return res.redirect(id ? `/ventas/crm/${id}` : '/ventas/crm');
}

function barra(tarjetas) {
  const total = tarjetas.length || 1;
  const contar = (estado) => tarjetas.filter((tarjeta) => tarjeta.actividad === estado).length;
  return {
    planned: (contar('planned') / total) * 100,
    today: (contar('today') / total) * 100,
    overdue: (contar('overdue') / total) * 100,
  };
}

router.post('/ventas/crm/actualizar', requireSeccion('crm'), asyncRoute(async (req, res) => {
  try {
    const resumen = await sincronizarCrm();
    avisar(req, 'ok', resumen.mensaje);
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo sincronizar el CRM.'));
  }
  return terminarActualizacion(req, res, '/ventas/crm');
}));

router.get('/ventas/crm', requireSeccion('crm'), asyncRoute(async (req, res) => {
  let aviso = '';
  let etapas = [];
  let oportunidades = [];
  try {
    ({ etapas, oportunidades } = await leerTablero());
    if (!etapas.length) {
      await sincronizarCrm();
      ({ etapas, oportunidades } = await leerTablero());
    }
  } catch (err) {
    aviso = mensajeError(err, 'No se pudo leer el CRM.');
  }
  const columnas = etapas.map((etapa) => {
    const tarjetas = oportunidades.filter((item) => item.etapaId === etapa.odooId);
    const ingreso = tarjetas.reduce((suma, tarjeta) => suma + (Number(tarjeta.ingreso) || 0), 0);
    return {
      ...etapa,
      tarjetas,
      ingreso,
      total: tarjetas.length,
      barra: barra(tarjetas),
      moneda: (tarjetas.find((tarjeta) => tarjeta.moneda) || {}).moneda || '',
    };
  });
  res.render('crm', {
    title: 'CRM',
    seccion: 'crm',
    claseCuerpo: 'crm',
    columnas,
    total: oportunidades.length,
    aviso,
  });
}));

router.post('/ventas/crm', requireSeccion('crm'), asyncRoute(async (req, res) => {
  try {
    await crearOportunidad(req.body);
    avisar(req, 'ok', 'Se creó la oportunidad.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo crear la oportunidad.'));
  }
  return res.redirect('/ventas/crm');
}));

router.post('/ventas/crm/:id/etapa', requireSeccion('crm'), asyncRoute(async (req, res) => {
  const id = idOpp(req.params.id);
  if (!id) return quiereJson(req) ? res.status(404).json({ ok: false }) : res.redirect('/ventas/crm');
  try {
    const oportunidad = await moverEtapa(id, req.body.etapa);
    return responder(req, res, null, oportunidad);
  } catch (err) {
    if (quiereJson(req)) return res.status(err.status || 502).json({ ok: false, error: mensajeError(err, 'No se pudo mover.') });
    avisar(req, 'error', mensajeError(err, 'No se pudo mover la oportunidad.'));
    return res.redirect('/ventas/crm');
  }
}));

router.post('/ventas/crm/:id/prioridad', requireSeccion('crm'), asyncRoute(async (req, res) => {
  const id = idOpp(req.params.id);
  if (!id) return quiereJson(req) ? res.status(404).json({ ok: false }) : res.redirect('/ventas/crm');
  try {
    const oportunidad = await cambiarPrioridad(id, req.body.prioridad);
    return responder(req, res, null, oportunidad);
  } catch (err) {
    if (quiereJson(req)) return res.status(err.status || 502).json({ ok: false, error: mensajeError(err, 'No se pudo cambiar la prioridad.') });
    avisar(req, 'error', mensajeError(err, 'No se pudo cambiar la prioridad.'));
    return res.redirect('/ventas/crm');
  }
}));

router.get('/ventas/crm/:id', requireSeccion('crm'), asyncRoute(async (req, res) => {
  const id = idOpp(req.params.id);
  if (!id) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La oportunidad no existe.' });
  let ficha;
  try {
    ficha = await leerFicha(id);
  } catch (err) {
    return res.status(err.status || 502).render('error', {
      title: 'CRM',
      mensaje: mensajeError(err, 'No se pudo abrir la oportunidad.'),
    });
  }
  if (!ficha) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La oportunidad no existe.' });
  res.render('crm-ficha', {
    title: ficha.oportunidad.nombre || 'Oportunidad',
    seccion: 'crm',
    oportunidad: ficha.oportunidad,
    etapas: ficha.etapas,
    vendedores: ficha.vendedores,
  });
}));

router.post('/ventas/crm/:id', requireSeccion('crm'), asyncRoute(async (req, res) => {
  const id = idOpp(req.params.id);
  if (!id) return res.redirect('/ventas/crm');
  try {
    await guardarOportunidad(id, req.body);
    avisar(req, 'ok', 'Se guardó.');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo guardar.'));
  }
  return res.redirect(`/ventas/crm/${id}`);
}));

module.exports = router;
