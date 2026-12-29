const express = require('express');
const { asyncRoute } = require('../lib/asyncRoute');
const { requireSeccion } = require('../middleware/auth');
const { listarTableros, abrirTablero, detalleTablero } = require('../lib/tablerosOdoo');

function idTablero(valor) {
  const id = Number(valor);
  if (!Number.isInteger(id) || id <= 0) return null;
  return id;
}

const router = express.Router();

router.get('/tableros', requireSeccion('tableros'), asyncRoute(async (req, res) => {
  const grupos = await listarTableros();
  const primero = grupos.flatMap((grupo) => grupo.tableros)[0];
  if (!primero) {
    return res.render('tableros-odoo', {
      title: 'Tableros',
      seccion: 'tablero',
      grupos: [],
      tablero: null,
      aviso: 'No hay tableros publicados en Odoo.',
    });
  }
  return res.redirect(`/tableros/${primero.id}`);
}));

router.get('/tableros/:id/detalle', requireSeccion('tableros'), asyncRoute(async (req, res) => {
  const id = idTablero(req.params.id);
  const figura = Number(req.query.figura);
  const punto = req.query.punto === undefined || req.query.punto === '' ? null : Number(req.query.punto);
  const pagina = Number(req.query.pagina) || 1;
  if (!id || !Number.isInteger(figura) || figura < 0) {
    return res.status(400).json({ error: 'Pedido incompleto.' });
  }
  if (punto != null && !Number.isInteger(punto)) {
    return res.status(400).json({ error: 'Pedido incompleto.' });
  }
  try {
    const relaciones = {};
    Object.keys(req.query || {}).forEach((clave) => {
      if (clave.startsWith('r_')) relaciones[clave.slice(2)] = req.query[clave];
    });
    const data = await detalleTablero(id, req.query.periodo, figura, punto, pagina, relaciones);
    return res.json(data);
  } catch (err) {
    return res.status(err.status || 500).json({
      error: err.status ? err.message : 'No se pudo leer el detalle en Odoo.',
    });
  }
}));

router.get('/tableros/:id', requireSeccion('tableros'), asyncRoute(async (req, res) => {
  const id = idTablero(req.params.id);
  if (!id) return res.redirect('/tableros');
  const grupos = await listarTableros();
  try {
    const relaciones = {};
    Object.keys(req.query || {}).forEach((clave) => {
      if (clave.startsWith('r_')) relaciones[clave.slice(2)] = req.query[clave];
    });
    const tablero = await abrirTablero(id, req.query.periodo, relaciones);
    return res.render('tableros-odoo', {
      title: tablero.nombre || 'Tableros',
      seccion: 'tablero',
      grupos,
      tablero,
      aviso: '',
    });
  } catch (err) {
    return res.status(err.status || 500).render('tableros-odoo', {
      title: 'Tableros',
      seccion: 'tablero',
      grupos,
      tablero: null,
      aviso: err.status ? err.message : 'No se pudo abrir el tablero.',
    });
  }
}));

module.exports = router;
