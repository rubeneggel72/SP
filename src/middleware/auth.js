const User = require('../models/User');
const { etiquetaNivel } = require('../lib/roles');
const { fotoVisible } = require('../lib/foto');

function tieneRol(user, rol) {
  return !!user && (user.nivel === rol || user.nivel === 'administrador');
}

function inicioDe(user) {
  if (!user) return '/login';
  return '/';
}

function aplicarPermisos(req, res) {
  const user = req.session && req.session.user;
  res.locals.veVentas = tieneRol(user, 'ventas');
  res.locals.veIngenieria = tieneRol(user, 'ingenieria');
  res.locals.veProyectos = !!user;
  res.locals.veCompras = tieneRol(user, 'compras');
  res.locals.veProduccion = tieneRol(user, 'produccion');
  res.locals.veCalidad = tieneRol(user, 'calidad');
  res.locals.veAdministracion = tieneRol(user, 'administracion');
  res.locals.inicio = inicioDe(user);
}

function attachUser(req, res, next) {
  res.locals.currentUser = req.session.user || null;
  res.locals.seccion = '';
  res.locals.simple = false;
  res.locals.encabezado = '';
  aplicarPermisos(req, res);
  if (req.session && req.session.flash) {
    res.locals.flash = req.session.flash;
    delete req.session.flash;
  } else {
    res.locals.flash = null;
  }
  next();
}

async function refrescarPerfil(req, res, next) {
  if (!req.session || !req.session.user) return next();
  try {
    const user = await User.findById(req.session.user.id).select('nombre avatar email nivel').lean();
    if (user) {
      req.session.user.nombre = user.nombre || '';
      req.session.user.avatar = await fotoVisible(user);
      req.session.user.email = user.email;
      req.session.user.nivel = user.nivel;
      res.locals.currentUser = req.session.user;
      aplicarPermisos(req, res);
    }
  } catch (err) {
    console.error('No se pudo leer el perfil.');
  }
  return next();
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

function requireRol(rol) {
  const etiqueta = etiquetaNivel(rol);
  return (req, res, next) => {
    if (!req.session.user) {
      if (quiereJson(req)) return res.status(401).json({ error: 'Tenés que iniciar sesión.' });
      return res.redirect('/login');
    }
    if (!tieneRol(req.session.user, rol)) {
      if (quiereJson(req)) return res.status(403).json({ error: `Esta sección es solo para ${etiqueta}.` });
      return res.status(403).render('error', {
        title: 'Acceso denegado',
        mensaje: `Esta sección es solo para ${etiqueta}.`,
      });
    }
    return next();
  };
}

function requireAlguno(roles) {
  const etiqueta = roles.map(etiquetaNivel).join(' o ');
  return (req, res, next) => {
    if (!req.session.user) {
      if (quiereJson(req)) return res.status(401).json({ error: 'Tenés que iniciar sesión.' });
      return res.redirect('/login');
    }
    if (!roles.some((rol) => tieneRol(req.session.user, rol))) {
      if (quiereJson(req)) return res.status(403).json({ error: `Esta sección es solo para ${etiqueta}.` });
      return res.status(403).render('error', {
        title: 'Acceso denegado',
        mensaje: `Esta sección es solo para ${etiqueta}.`,
      });
    }
    return next();
  };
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

module.exports = {
  attachUser,
  refrescarPerfil,
  requireUser,
  requireAdmin,
  requireRol,
  requireAlguno,
  tieneRol,
  inicioDe,
  quiereJson,
  veTodas,
};
