require('dotenv').config();
const path = require('path');
const { spawn } = require('child_process');
const express = require('express');
const session = require('express-session');
const MongoStore = require('connect-mongo');
const { connectDB } = require('./src/db');
const { attachUser, refrescarPerfil, inicioDe } = require('./src/middleware/auth');
const { cargarNotificaciones } = require('./src/middleware/notificaciones');
const { formatPrecio, formatFecha, formatDia, formatCantidad } = require('./src/lib/format');
const { ROLES, etiquetaNivel } = require('./src/lib/roles');
const authRoutes = require('./src/routes/auth');
const userRoutes = require('./src/routes/users');
const productRoutes = require('./src/routes/products');
const stockRoutes = require('./src/routes/stock');
const tableroRoutes = require('./src/routes/tableros');
const tableroOdooRoutes = require('./src/routes/tablerosOdoo');
const contactoRoutes = require('./src/routes/contactos');
const sensorRoutes = require('./src/routes/sensores');
const quoteRoutes = require('./src/routes/quotes');
const produccionRoutes = require('./src/routes/produccion');
const compraRoutes = require('./src/routes/compras');
const crmRoutes = require('./src/routes/crm');
const proyectoRoutes = require('./src/routes/proyectos');
const ventaRoutes = require('./src/routes/ventas');
const contabilidadRoutes = require('./src/routes/contabilidad');
const seccionRoutes = require('./src/routes/secciones');
const adminRoutes = require('./src/routes/admin');
const notificacionRoutes = require('./src/routes/notificaciones');
const chatRoutes = require('./src/routes/chat');
const { vigilarComprasKm } = require('./src/lib/comprasKm');
const sysRoutes = require('./src/routes/sys');
const { aplicarClaveGuardada } = require('./src/lib/claveOdoo');
const { cargarNav } = require('./src/lib/navVisibilidad');
const TiempoProduccion = require('./src/models/TiempoProduccion');
const ValorHora = require('./src/models/ValorHora');
const RegistroTercerizacion = require('./src/models/RegistroTercerizacion');

const app = express();
const PORT = process.env.PORT || 3000;
const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/sputnik';
const Store = MongoStore.default || MongoStore;

app.disable('x-powered-by');
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.locals.formatPrecio = formatPrecio;
app.locals.formatDia = formatDia;
app.locals.formatFecha = formatFecha;
app.locals.formatCantidad = formatCantidad;
app.locals.roles = ROLES;
app.locals.etiquetaNivel = etiquetaNivel;

app.use(express.urlencoded({ extended: true }));
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

app.use(session({
  name: 'sputnik.sid',
  secret: process.env.SESSION_SECRET || 'sputnik-dev-secret',
  resave: false,
  saveUninitialized: false,
  store: Store.create({ mongoUrl: MONGO_URI }),
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 1000 * 60 * 60 * 12,
  },
}));

app.use(attachUser);
app.use(refrescarPerfil);
app.use(cargarNotificaciones);
app.use(authRoutes);
app.use(userRoutes);
app.use(productRoutes);
app.use(stockRoutes);
app.use(tableroRoutes);
app.use(tableroOdooRoutes);
app.use(contactoRoutes);
app.use(sensorRoutes);
app.use(quoteRoutes);
app.use(produccionRoutes);
app.use(compraRoutes);
app.use(crmRoutes);
app.use(proyectoRoutes);
app.use(ventaRoutes);
app.use(contabilidadRoutes);
app.use(seccionRoutes);
app.use(adminRoutes);
app.use(notificacionRoutes);
app.use(chatRoutes);
app.use(sysRoutes);

app.get('/', (req, res) => {
  if (!req.session.user) return res.redirect('/login');
  res.locals.seccion = 'inicio';
  return res.render('inicio', { title: 'Inicio' });
});

app.use((req, res) => {
  res.status(404).render('error', {
    title: 'No encontrado',
    mensaje: 'La página no existe.',
  });
});

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  const wantsJson = (req.get('Accept') || '').includes('application/json');
  if (wantsJson) return res.status(500).json({ error: 'Ocurrió un error inesperado.' });
  return res.status(500).render('error', {
    title: 'Error',
    mensaje: 'Ocurrió un error inesperado.',
  });
});

function iniciarSys() {
  const env = { ...process.env, PORT: process.env.SYS_PORT || '5050' };
  delete env.MONGO_URI;
  env.SPUTNIK_ORIGIN = `http://127.0.0.1:${PORT}`;
  env.SPUTNIK_SECRET = process.env.SESSION_SECRET || 'sputnik-dev-secret';
  const hijo = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, 'SYS'),
    env,
    stdio: 'inherit',
  });
  hijo.on('exit', (code) => {
    if (code) console.error(`SYS se cerró (${code}).`);
  });
}

connectDB(MONGO_URI)
  .then(async () => {
    await aplicarClaveGuardada();
    await cargarNav();
    try {
      await TiempoProduccion.createCollection();
    } catch (err) {
      if (err.code !== 48 && err.codeName !== 'NamespaceExists') throw err;
    }
    await TiempoProduccion.syncIndexes();
    try {
      await ValorHora.createCollection();
    } catch (err) {
      if (err.code !== 48 && err.codeName !== 'NamespaceExists') throw err;
    }
    await ValorHora.syncIndexes();
    try {
      await RegistroTercerizacion.createCollection();
    } catch (err) {
      if (err.code !== 48 && err.codeName !== 'NamespaceExists') throw err;
    }
    await RegistroTercerizacion.syncIndexes();
    app.listen(PORT, () => {
      console.log(`Sputnik listo en http://localhost:${PORT}`);
      vigilarComprasKm();
      iniciarSys();
    });
  })
  .catch((err) => {
    console.error(`No se pudo conectar a MongoDB en ${MONGO_URI}`);
    console.error(err.message);
    console.error('Instalá MongoDB y dejalo corriendo, o cambiá MONGO_URI en el archivo .env.');
    process.exit(1);
  });
