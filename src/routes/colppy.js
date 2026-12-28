const express = require('express');
const { requireSeccion } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { formatPrecio } = require('../lib/format');
const { paginar } = require('../lib/paginacion');
const { terminarActualizacion } = require('../lib/actualizar');
const { empresaDe, rangoPorDefecto, aniosConsulta, formatFechaAr, ayerLocal } = require('../lib/arca');
const { estadoColppy, listarComprobantesColppy, sincronizarColppy } = require('../lib/colppy');
const { enlazarGastosColppy } = require('../lib/enlaceColppy');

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
  return `/administracion/colppy/${empresaId}/${tipo}${query ? `?${query}` : ''}`;
}

router.get('/administracion/colppy', requireSeccion('administracion'), (req, res) => {
  res.redirect('/administracion/colppy/ec/recibidas');
});

router.post('/administracion/colppy/:empresa/:tipo/actualizar', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const empresa = empresaDe(req.params.empresa);
  const tipo = req.params.tipo === 'emitidas' ? 'emitidas' : req.params.tipo === 'recibidas' ? 'recibidas' : '';
  if (!empresa || !tipo) return res.redirect('/administracion/colppy/ec/recibidas');
  const desde = String(req.body.desde || '');
  const hasta = String(req.body.hasta || '');
  const q = String(req.body.q || '').trim().slice(0, 80);
  try {
    await sincronizarColppy({ forzar: true });
    await enlazarGastosColppy();
  } catch {
    // La pantalla de listado vuelve a consultar y muestra el error.
  }
  return terminarActualizacion(req, res, destinoLista(empresa.id, tipo, desde, hasta, q));
}));

router.get('/administracion/colppy/:empresa/:tipo', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const empresa = empresaDe(req.params.empresa);
  const tipo = req.params.tipo === 'emitidas' ? 'emitidas' : req.params.tipo === 'recibidas' ? 'recibidas' : '';
  if (!empresa || !tipo) return res.redirect('/administracion/colppy/ec/recibidas');

  const porDefecto = rangoPorDefecto();
  const desde = String(req.query.desde || porDefecto.desde);
  const hasta = String(req.query.hasta || porDefecto.hasta);
  const q = String(req.query.q || '').trim().slice(0, 80);
  const estado = await estadoColppy();
  let error = '';
  let aviso = '';
  let filas = [];
  let rango = { desde, hasta };

  if (!estado.listas) {
    error = 'Faltan las credenciales de Colppy. Un administrador las carga en Administrador, API Colppy.';
  } else {
    try {
      const consulta = await listarComprobantesColppy(empresa.id, tipo, desde, hasta);
      rango = { desde: consulta.desde, hasta: consulta.hasta };
      filas = consulta.filas.filter((fila) => coincide(fila, q));
      aviso = consulta.aviso || '';
      if (empresa.id === 'ecu' && !filas.length && !aviso) {
        aviso = 'Colppy no tiene una empresa ECU. Los comprobantes de EC están en EC.';
      }
    } catch (err) {
      error = err.message || 'No se pudieron leer los comprobantes de Colppy.';
    }
  }

  const ver = String(req.query.ver || '');
  const total = filas.length;
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  const indiceVer = ver ? filas.findIndex((fila) => fila.id === ver) : -1;
  const paginaPedida = indiceVer >= 0 ? Math.floor(indiceVer / POR_PAGINA) + 1 : (Number.parseInt(req.query.page, 10) || 1);
  const pagina = Math.min(paginas, Math.max(1, paginaPedida));
  const visibles = filas.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA);
  const suma = filas.reduce((acc, fila) => acc + (Number(fila.total) || 0), 0);
  const tituloTipo = tipo === 'emitidas' ? 'Facturas emitidas' : 'Facturas recibidas';

  res.render('colppy-facturas', {
    title: `${empresa.nombre} · ${tituloTipo}`,
    seccion: 'colppy',
    empresa,
    tipo,
    tituloTipo,
    desde: rango.desde,
    hasta: rango.hasta,
    ayer: formatFechaAr(ayerLocal()),
    anios: aniosConsulta(),
    q,
    ver,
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
