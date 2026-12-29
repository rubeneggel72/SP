const express = require('express');
const mongoose = require('mongoose');
const Notificacion = require('../models/Notificacion');
const Corte = require('../models/Corte');
const Documento = require('../models/Documento');
const { requireUser, inicioDe } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { avisar } = require('../lib/flash');
const { pageNum, paginar } = require('../lib/paginacion');
const { aplicarPerfilEnAvisos } = require('../lib/perfil');
const { textoNotificacion } = require('../lib/notificar');

const PAGE_SIZE = 20;
const router = express.Router();

router.get('/notificaciones', requireUser, asyncRoute(async (req, res) => {
  const destinatario = String(req.session.user.id);
  const total = await Notificacion.countDocuments({ destinatario });
  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const avisos = await Notificacion.find({ destinatario })
    .sort({ createdAt: -1 })
    .skip((pagina - 1) * PAGE_SIZE)
    .limit(PAGE_SIZE)
    .lean();
  await aplicarPerfilEnAvisos(avisos);
  res.render('notificaciones', {
    title: 'Notificaciones',
    seccion: '',
    avisos,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, ''),
  });
}));

function volver(req) {
  const ref = req.get('referer') || '';
  try {
    const url = new URL(ref);
    if (url.host === req.get('host')) return `${url.pathname}${url.search}`;
  } catch (err) {
    return '/cotizaciones';
  }
  return '/cotizaciones';
}

router.get('/notificaciones/recientes', requireUser, asyncRoute(async (req, res) => {
  const destinatario = String(req.session.user.id);
  const enCampana = { destinatario, enCampana: { $ne: false } };
  const [lista, nuevas] = await Promise.all([
    Notificacion.find(enCampana).sort({ createdAt: -1 }).lean(),
    Notificacion.countDocuments({ ...enCampana, leida: false }),
  ]);
  await aplicarPerfilEnAvisos(lista);
  res.json({
    nuevas,
    avisos: lista.map((aviso) => {
      const quien = aviso.autorNombre || aviso.autorEmail || 'Alguien';
      return {
        id: String(aviso._id),
        texto: textoNotificacion(aviso),
        titulo: aviso.titulo || 'Sin título',
        autorNombre: quien,
        autorAvatar: aviso.autorAvatar || '',
        autorInicial: quien.charAt(0).toUpperCase(),
        leida: Boolean(aviso.leida),
      };
    }),
  });
}));

router.post('/notificaciones/campana', requireUser, asyncRoute(async (req, res) => {
  await Notificacion.updateMany(
    { destinatario: String(req.session.user.id), enCampana: { $ne: false } },
    { $set: { enCampana: false } }
  );
  return res.redirect(volver(req));
}));

router.post('/notificaciones/vistas', requireUser, asyncRoute(async (req, res) => {
  await Notificacion.updateMany(
    { destinatario: String(req.session.user.id), leida: false },
    { $set: { leida: true } }
  );
  res.json({ ok: true });
}));

router.post('/notificaciones/leidas', requireUser, asyncRoute(async (req, res) => {
  const ids = [].concat(req.body.ids || []).filter((id) => mongoose.isValidObjectId(id));
  const leida = req.body.leida !== '0';
  const pagina = pageNum(req.body.page);
  const volver = pagina > 1 ? `/notificaciones?page=${pagina}` : '/notificaciones';
  if (!ids.length) {
    avisar(req, 'error', 'Elegí al menos una notificación.');
    return res.redirect(volver);
  }
  await Notificacion.updateMany(
    { _id: { $in: ids }, destinatario: String(req.session.user.id) },
    { $set: { leida } }
  );
  avisar(req, 'ok', leida ? 'Quedaron marcadas como leídas.' : 'Quedaron marcadas como no leídas.');
  return res.redirect(volver);
}));

router.get('/notificaciones/:id', requireUser, asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.redirect(inicioDe(req.session.user));
  const aviso = await Notificacion.findOne({
    _id: req.params.id,
    destinatario: String(req.session.user.id),
  });
  if (!aviso) return res.redirect(inicioDe(req.session.user));
  if (!aviso.leida) {
    aviso.leida = true;
    await aviso.save();
  }
  if (aviso.tipo === 'almacenProduccion' || aviso.tipo === 'produccionDeposito') return res.redirect('/compras/almacen-produccion');
  if (aviso.tipo === 'comprasKm' && aviso.compraId) return res.redirect(`/compras/${aviso.compraId}`);
  if (aviso.tipo === 'requiereIngenieria' && aviso.ventaId) return res.redirect(`/ventas/${aviso.ventaId}?desde=ingenieria`);
  if (aviso.tipo === 'documento') {
    if (!aviso.documento || !mongoose.isValidObjectId(aviso.documento)) return res.redirect('/produccion/documentos');
    const documento = await Documento.findById(aviso.documento).select('numero').lean();
    const params = new URLSearchParams({ documento: String(aviso.documento) });
    if (documento) {
      const anteriores = await Documento.countDocuments({ numero: { $gt: documento.numero } });
      const paginaDoc = Math.floor(anteriores / 20) + 1;
      if (paginaDoc > 1) params.set('page', String(paginaDoc));
    }
    return res.redirect(`/produccion/documentos?${params}`);
  }
  if (!aviso.corte || !mongoose.isValidObjectId(aviso.corte)) return res.redirect('/produccion/cortes');
  const corte = await Corte.findById(aviso.corte).select('numero').lean();
  const params = new URLSearchParams({ corte: String(aviso.corte) });
  if (corte) {
    const anteriores = await Corte.countDocuments({ numero: { $gt: corte.numero } });
    const paginaCorte = Math.floor(anteriores / 20) + 1;
    if (paginaCorte > 1) params.set('page', String(paginaCorte));
  }
  return res.redirect(`/produccion/cortes?${params}`);
}));

module.exports = router;
