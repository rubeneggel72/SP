function attachUser(req, res, next) {
  res.locals.currentUser = req.session.user || null;
  res.locals.seccion = '';
  res.locals.simple = false;
  res.locals.encabezado = '';
  if (req.session && req.session.flash) {
    res.locals.flash = req.session.flash;
    delete req.session.flash;
  } else {
    res.locals.flash = null;
  }
  next();
}

function quiereJson(req) {
  return (req.get('Accept') || '').includes('application/json');
}

function requireUser(req, res, next) {
  if (req.session.user) return next();
  if (quiereJson(req)) return res.status(401).json({ error: 'Tenés que iniciar sesión.' });
  return res.redirect('/login');
}

function veTodas(user) {
  return !!user && (user.nivel === 'administrador' || user.nivel === 'supervisor');
}

function requireAdmin(req, res, next) {
  if (!req.session.user) {
    if (quiereJson(req)) return res.status(401).json({ error: 'Tenés que iniciar sesión.' });
    return res.redirect('/login');
  }
  if (req.session.user.nivel !== 'administrador') {
    if (quiereJson(req)) return res.status(403).json({ error: 'Esta sección es solo para administradores.' });
    return res.status(403).render('error', {
      title: 'Acceso denegado',
      mensaje: 'Esta sección es solo para administradores.',
    });
  }
  return next();
}

module.exports = { attachUser, requireUser, requireAdmin, quiereJson, veTodas };
