require('dotenv').config();
const path = require('path');
const express = require('express');
const session = require('express-session');
const MongoStore = require('connect-mongo');
const { connectDB } = require('./src/db');
const { attachUser } = require('./src/middleware/auth');
const { formatPrecio, formatFecha, formatDia, formatCantidad } = require('./src/lib/format');
const { ROLES, etiquetaNivel } = require('./src/lib/roles');
const authRoutes = require('./src/routes/auth');
const userRoutes = require('./src/routes/users');
const productRoutes = require('./src/routes/products');
const quoteRoutes = require('./src/routes/quotes');
const produccionRoutes = require('./src/routes/produccion');
const adminRoutes = require('./src/routes/admin');
const { aplicarClaveGuardada } = require('./src/lib/claveOdoo');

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
app.use(authRoutes);
app.use(userRoutes);
app.use(productRoutes);
app.use(quoteRoutes);
app.use(produccionRoutes);
app.use(adminRoutes);

app.get('/', (req, res) => {
  res.redirect(req.session.user ? '/cotizaciones' : '/login');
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

connectDB(MONGO_URI)
  .then(async () => {
    await aplicarClaveGuardada();
    app.listen(PORT, () => {
      console.log(`Sputnik listo en http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error(`No se pudo conectar a MongoDB en ${MONGO_URI}`);
    console.error(err.message);
    console.error('Instalá MongoDB y dejalo corriendo, o cambiá MONGO_URI en el archivo .env.');
    process.exit(1);
  });
