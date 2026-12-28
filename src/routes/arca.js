const express = require('express');
const { requireAdmin, requireSeccion } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { formatPrecio } = require('../lib/format');
const { paginar } = require('../lib/paginacion');
const { terminarActualizacion } = require('../lib/actualizar');
const {
  EMPRESAS,
  empresaDe,
  estadoEmpresas,
  guardarCredenciales,
  credencialesDe,
  listarComprobantes,
  rangoPorDefecto,
  aniosConsulta,
  formatFechaAr,
  ayerLocal,
} = require('../lib/arca');

const router = express.Router();
const POR_PAGINA = 40;

function coincide(fila, q) {
  if (!q) return true;
  const texto = [fila.fecha, fila.tipo, fila.comprobante, fila.cuit, fila.razonSocial, fila.total]
    .map((v) => String(v ?? '').toLowerCase())
    .join(' ');
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((parte) => texto.includes(parte));
}

function destinoLista(empresaId, tipo, desde, hasta, q) {
  const params = new URLSearchParams();
  if (desde) params.set('desde', desde);
  if (hasta) params.set('hasta', hasta);
  if (q) params.set('q', q);
  const query = params.toString();
  return `/administracion/arca/${empresaId}/${tipo}${query ? `?${query}` : ''}`;
}

router.get('/administrador/arca', requireAdmin, asyncRoute(async (req, res) => {
  res.render('arca-config', {
    title: 'ARCA',
    seccion: 'administrador',
    empresas: await estadoEmpresas(),
    error: '',
    ok: req.query.ok === '1',
  });
}));

router.post('/administrador/arca', requireAdmin, asyncRoute(async (req, res) => {
  try {
    for (const empresa of Object.values(EMPRESAS)) {
      await guardarCredenciales(empresa.id, {
        cuit: req.body[`cuit_${empresa.id}`],
        cuitIngreso: req.body[`cuitIngreso_${empresa.id}`],
        clave: req.body[`clave_${empresa.id}`],
      });
    }
    res.redirect('/administrador/arca?ok=1');
  } catch (err) {
    res.status(400).render('arca-config', {
      title: 'ARCA',
      seccion: 'administrador',
      empresas: await estadoEmpresas(),
      error: err.message || 'No se pudieron guardar los datos.',
      ok: false,
    });
  }
}));

router.get('/administracion/arca', requireSeccion('administracion'), (req, res) => {
  res.redirect('/administracion/arca/ec/recibidas');
});

router.post('/administracion/arca/:empresa/:tipo/actualizar', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const empresa = empresaDe(req.params.empresa);
  const tipo = req.params.tipo === 'emitidas' ? 'emitidas' : req.params.tipo === 'recibidas' ? 'recibidas' : '';
  if (!empresa || !tipo) return res.redirect('/administracion/arca/ec/recibidas');
  const desde = String(req.body.desde || '');
  const hasta = String(req.body.hasta || '');
  const q = String(req.body.q || '').trim().slice(0, 80);
  try {
    await listarComprobantes(empresa.id, tipo, desde, hasta, { forzar: true });
  } catch {
    // La pantalla de listado vuelve a consultar y muestra el error.
  }
  return terminarActualizacion(req, res, destinoLista(empresa.id, tipo, desde, hasta, q));
}));

router.get('/administracion/arca/:empresa/:tipo', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const empresa = empresaDe(req.params.empresa);
  const tipo = req.params.tipo === 'emitidas' ? 'emitidas' : req.params.tipo === 'recibidas' ? 'recibidas' : '';
  if (!empresa || !tipo) return res.redirect('/administracion/arca/ec/recibidas');

  const porDefecto = rangoPorDefecto();
  const desde = String(req.query.desde || porDefecto.desde);
  const hasta = String(req.query.hasta || porDefecto.hasta);
  const q = String(req.query.q || '').trim().slice(0, 80);
  const cred = await credencialesDe(empresa.id);
  let error = '';
  let aviso = '';
  let filas = [];
  let rango = { desde, hasta };

  if (!cred || !cred.cuit || !cred.clave) {
    error = `Falta el CUIT o la clave de ${empresa.nombre}. Un administrador los carga en Administrador, ARCA.`;
  } else {
    try {
      const consulta = await listarComprobantes(empresa.id, tipo, desde, hasta);
      rango = { desde: consulta.desde, hasta: consulta.hasta };
      filas = consulta.filas.filter((fila) => coincide(fila, q));
      aviso = consulta.aviso || '';
    } catch (err) {
      error = err.message || 'No se pudieron leer los comprobantes de ARCA.';
    }
  }

  const total = filas.length;
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  const pagina = Math.min(paginas, Math.max(1, Number.parseInt(req.query.page, 10) || 1));
  const visibles = filas.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA);
  const suma = filas.reduce((acc, fila) => acc + (Number(fila.total) || 0), 0);
  const tituloTipo = tipo === 'emitidas' ? 'Facturas emitidas' : 'Facturas recibidas';

  res.render('arca-facturas', {
    title: `${empresa.nombre} · ${tituloTipo}`,
    seccion: 'arca',
    empresa,
    tipo,
    tituloTipo,
    desde: rango.desde,
    hasta: rango.hasta,
    ayer: formatFechaAr(ayerLocal()),
    anios: aniosConsulta(),
    q,
    error,
    aviso,
    filas: visibles,
    total,
    totalTodo: formatPrecio(suma),
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q, { desde: rango.desde, hasta: rango.hasta }),
    esAdmin: req.session.user && req.session.user.nivel === 'administrador',
  });
}));

module.exports = router;
