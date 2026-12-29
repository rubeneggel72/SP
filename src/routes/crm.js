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
  buscarEmpresas,
  datosEmpresaNueva,
  provinciasDe,
  guardarEmpresa,
  pasarACotizacion,
  borrarOportunidad,
  renombrarEtapa,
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
  const nuevaId = Number(req.query.nueva);
  const columnas = etapas.map((etapa) => {
    const tarjetas = oportunidades.filter((item) => item.etapaId === etapa.odooId);
    if (Number.isInteger(nuevaId) && nuevaId > 0) {
      tarjetas.sort((a, b) => Number(b.odooId === nuevaId) - Number(a.odooId === nuevaId));
    }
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
    nuevaId: Number.isInteger(nuevaId) && nuevaId > 0 ? nuevaId : null,
  });
}));

router.get('/ventas/crm/empresas', requireSeccion('crm'), asyncRoute(async (req, res) => {
  try {
    res.json(await buscarEmpresas(req.query.q));
  } catch (err) {
    res.status(err.status || 502).json([]);
  }
}));

router.get('/ventas/crm/empresas/datos', requireSeccion('crm'), asyncRoute(async (req, res) => {
  try {
    res.json(await datosEmpresaNueva({ nombre: req.query.nombre, duns: req.query.duns }));
  } catch (err) {
    res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudieron leer los datos de la empresa.') });
  }
}));

router.get('/ventas/crm/empresas/provincias', requireSeccion('crm'), asyncRoute(async (req, res) => {
  try {
    res.json(await provinciasDe(req.query.pais));
  } catch (err) {
    res.status(err.status || 502).json([]);
  }
}));

router.post('/ventas/crm/empresas', requireSeccion('crm'), asyncRoute(async (req, res) => {
  try {
    const empresa = await guardarEmpresa(req.body || {});
    res.json({ ok: true, empresa });
  } catch (err) {
    res.status(err.status || 502).json({ ok: false, error: mensajeError(err, 'No se pudo guardar la empresa.') });
  }
}));

router.post('/ventas/crm/columnas/:id', requireSeccion('crm'), asyncRoute(async (req, res) => {
  const id = idOpp(req.params.id);
  if (!id) return res.status(404).json({ ok: false, error: 'Esa etapa no existe.' });
  try {
    const etapa = await renombrarEtapa(id, req.body && req.body.nombre);
    return res.json({ ok: true, etapa });
  } catch (err) {
    return res.status(err.status || 502).json({ ok: false, error: mensajeError(err, 'No se pudo cambiar el nombre.') });
  }
}));

router.post('/ventas/crm', requireSeccion('crm'), asyncRoute(async (req, res) => {
  try {
    const id = await crearOportunidad(req.body);
    avisar(req, 'ok', 'Se creó la oportunidad.');
    return res.redirect(`/ventas/crm?nueva=${id}`);
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo crear la oportunidad.'));
    return res.redirect('/ventas/crm');
  }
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
    cotizacionId: ficha.cotizacionId,
  });
}));

router.post('/ventas/crm/:id/cotizacion', requireSeccion('crm'), asyncRoute(async (req, res) => {
  const id = idOpp(req.params.id);
  if (!id) return res.redirect('/ventas/crm');
  try {
    const cotizacionId = await pasarACotizacion(id);
    avisar(req, 'ok', 'La oportunidad pasó a cotización.');
    return res.redirect(`/ventas/${cotizacionId}`);
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo pasar la oportunidad a cotización.'));
    return res.redirect(`/ventas/crm/${id}`);
  }
}));

router.post('/ventas/crm/:id/borrar', requireSeccion('crm'), asyncRoute(async (req, res) => {
  const id = idOpp(req.params.id);
  if (!id) return res.redirect('/ventas/crm');
  try {
    await borrarOportunidad(id);
    avisar(req, 'ok', 'Se borró la oportunidad.');
    return res.redirect('/ventas/crm');
  } catch (err) {
    avisar(req, 'error', mensajeError(err, 'No se pudo borrar la oportunidad.'));
    return res.redirect(`/ventas/crm/${id}`);
  }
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
