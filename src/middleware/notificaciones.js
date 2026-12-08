const Notificacion = require('../models/Notificacion');
const { aplicarPerfilEnAvisos } = require('../lib/perfil');
const { contarPendientes } = require('../lib/chat');

async function cargarNotificaciones(req, res, next) {
  res.locals.notificaciones = [];
  res.locals.notificacionesNuevas = 0;
  res.locals.chatPendientes = 0;
  if (!req.session || !req.session.user) return next();
  try {
    res.locals.chatPendientes = await contarPendientes(req.session.user);
    const destinatario = String(req.session.user.id);
    const enCampana = { destinatario, enCampana: { $ne: false } };
    const [lista, nuevas] = await Promise.all([
      Notificacion.find(enCampana).sort({ createdAt: -1 }).limit(15).lean(),
      Notificacion.countDocuments({ ...enCampana, leida: false }),
    ]);
    await aplicarPerfilEnAvisos(lista);
    res.locals.notificaciones = lista;
    res.locals.notificacionesNuevas = nuevas;
  } catch (err) {
    console.error('No se pudieron leer las notificaciones.');
  }
  return next();
}

module.exports = { cargarNotificaciones };
