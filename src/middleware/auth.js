const User = require('../models/User');
const { etiquetaNivel } = require('../lib/roles');
const { fotoVisible } = require('../lib/foto');
const { navDe, veSeccion } = require('../lib/navVisibilidad');
const { leerUso, vacio: usoVacio } = require('../lib/usoGrok');

function tieneRol(user, rol) {
  return !!user && (user.nivel === rol || user.nivel === 'administrador' || user.nivel === 'supervisor');
}

function inicioDe(user) {
  if (!user) return '/login';
  return '/';
}

function aplicarPermisos(req, res) {
  const user = req.session && req.session.user;
  const nav = navDe(user);
  res.locals.nav = nav;
  res.locals.veVentas = !!(nav.ventas || nav.crm || nav.ordenesVenta || nav.preeditor);
  res.locals.veIngenieria = !!nav.ingenieria;
  res.locals.veProyectos = !!nav.proyectos;
  res.locals.veCompras = !!nav.compras;
  res.locals.veProduccion = !!(nav.produccion || nav.actualizar || nav.manufactura || nav.ventasProduccion || nav.cortes || nav.documentos || nav.asignacion || nav.personal || nav.tercerizacion);
  res.locals.veCalidad = !!nav.calidad;
  res.locals.veAdministracion = !!(nav.administracion || nav.contabilidad);
  res.locals.inicio = inicioDe(user);
}

function attachUser(req, res, next) {
  res.locals.currentUser = req.session.user || null;
  res.locals.esAdmin = !!(req.session.user && req.session.user.nivel === 'administrador');
  res.locals.usoGrok = null;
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
      res.locals.esAdmin = user.nivel === 'administrador';
      aplicarPermisos(req, res);
    }
  } catch (err) {
    console.error('No se pudo leer el perfil.');
  }
  if (req.session && req.session.user && req.session.user.nivel === 'administrador') {
    try {
      res.locals.usoGrok = await leerUso();
    } catch (err) {
      res.locals.usoGrok = usoVacio();
    }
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

function negarSeccion(req, res) {
  if (quiereJson(req)) return res.status(403).json({ error: 'Esta sección no está habilitada para tu rol.' });
  return res.status(403).render('error', {
    title: 'Acceso denegado',
    mensaje: 'Esta sección no está habilitada para tu rol.',
  });
}

function requireSeccion(id) {
  return (req, res, next) => {
    if (!req.session.user) {
      if (quiereJson(req)) return res.status(401).json({ error: 'Tenés que iniciar sesión.' });
      return res.redirect('/login');
    }
    if (!veSeccion(req.session.user, id)) return negarSeccion(req, res);
    return next();
  };
}

function requireAlgunaSeccion(ids) {
  return (req, res, next) => {
    if (!req.session.user) {
      if (quiereJson(req)) return res.status(401).json({ error: 'Tenés que iniciar sesión.' });
      return res.redirect('/login');
    }
    if (!ids.some((id) => veSeccion(req.session.user, id))) return negarSeccion(req, res);
    return next();
  };
}

function seccionProduccion(path) {
  if (path.startsWith('/produccion/actualizar')) return 'actualizar';
  if (path.startsWith('/produccion/ventas')) return 'ventasProduccion';
  if (path.startsWith('/produccion/cortes')) return 'cortes';
  if (path.startsWith('/produccion/documentos')) return 'documentos';
  if (path.startsWith('/produccion/asignacion')) return 'asignacion';
  if (path.startsWith('/produccion/personal')) return 'personal';
  if (path.startsWith('/produccion/tercerizacion')) return 'tercerizacion';
  if (path.startsWith('/produccion/ordenes')) return 'manufactura';
  return 'produccion';
}

function requireProduccionNav(req, res, next) {
  return requireSeccion(seccionProduccion(req.path))(req, res, next);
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
  requireSeccion,
  requireAlgunaSeccion,
  requireProduccionNav,
  tieneRol,
  inicioDe,
  quiereJson,
  veTodas,
};
