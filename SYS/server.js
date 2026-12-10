
const express = require('express');
const app = express();
const path = require('path');
//const configFilePath = path.join('/opt/nil1729/book-store-app/backend.env');
require('dotenv').config();

const methodOverride = require('method-override');
const session = require('cookie-session');
const passport = require('passport');
const connectDB = require('./config/db');
const flash = require('connect-flash');
require('./config/passport')(passport);
const fileUpload=require('express-fileupload')
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const User = require('./models/User');

var ids_cliente=10000;
var ids_product=100000;
// global.ids = [{ "idcliente": 1000, "idorganizacion":1000}]
app.use(
  session({
    secret: process.env.SESSION_SECRET,
    resave: true,
    saveUninitialized: true
  })
);
app.use(methodOverride('_method'));
app.set('view engine', 'ejs');
app.use(express.urlencoded({ extended: true }));
const publicDirectoryPath = path.join(__dirname, './public');
const staticDirectory =  express.static(publicDirectoryPath);
app.use(staticDirectory);


app.use(passport.initialize());
app.use(passport.session());

app.use(flash());
app.use((req, res, next) => {
  res.locals.s_m = req.flash('success');
  res.locals.e_m = req.flash('error');
  next();
});

const ROL_SYS = {
  administrador: 'SIS',
  supervisor: 'GER',
  ventas: 'VEN',
  ingenieria: 'ING',
  administracion: 'ADM',
  compras: 'VEN',
  produccion: 'ING',
  calidad: 'VEN',
  usuario: 'VEN',
};

function origenSputnik() {
  return process.env.SPUTNIK_ORIGIN || 'http://127.0.0.1:3000';
}

function datosToken(token) {
  const texto = String(token || '');
  const corte = texto.lastIndexOf('.');
  if (corte <= 0) return null;
  const payload = texto.slice(0, corte);
  const firma = texto.slice(corte + 1);
  const secreto = process.env.SPUTNIK_SECRET || '';
  if (!secreto || !firma) return null;
  const esperada = crypto.createHmac('sha256', secreto).update(payload).digest('base64url');
  const a = Buffer.from(firma);
  const b = Buffer.from(esperada);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const datos = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!datos.email || !datos.exp || Number(datos.exp) < Date.now()) return null;
    return datos;
  } catch (err) {
    return null;
  }
}

app.use((req, res, next) => {
  if (req.path === '/entrar') return next();
  if (req.isAuthenticated && req.isAuthenticated()) return next();
  return res.redirect(`${origenSputnik()}/login`);
});

app.get('/entrar', async (req, res) => {
  const datos = datosToken(req.query.t);
  if (!datos) return res.redirect(`${origenSputnik()}/login`);
  const email = String(datos.email).trim().toLowerCase();
  const filtro = new RegExp(`^${email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
  let user = await User.findOne({ email: filtro });
  if (!user) {
    const nombre = String(datos.nombre || email.split('@')[0]).trim() || 'Usuario';
    user = await User.create({
      name: nombre,
      short: nombre.slice(0, 3).toUpperCase(),
      email,
      password: await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10),
      role: ROL_SYS[datos.nivel] || 'VEN',
    });
  }
  return req.login(user, (err) => {
    if (err) return res.redirect(`${origenSputnik()}/login`);
    return res.redirect('/cotizacion/index');
  });
});

app.get('/', (req, res) => {
  if (req.isAuthenticated && req.isAuthenticated()) return res.redirect('/cotizacion/index');
  return res.redirect(`${origenSputnik()}/login`);
});

app.use('/organizacion', require('./routes/organizacion'));
app.use('/cliente', require('./routes/cliente'));
app.use('/books', require('./routes/books'));
app.use('/users', require('./routes/users'));
app.use('/books/:id/comments', require('./routes/comments'));
app.use('/admin', require('./routes/admin'));
app.use('/itemcompra', require('./routes/itemcompra'));
app.use('/notaventa', require('./routes/notaventa'));
app.use('/cotizacion', require('./routes/cotizacion'));
app.use('/indicator', require('./routes/indicator'));
app.use('/ordencompra', require('./routes/ordencompra'));
app.use('/excel', require('./routes/excel'));
app.use('/ordentrabajo', require('./routes/ordentrabajo'));





// middleware
app.use(express.json());
app.use(express.urlencoded( { extended: false } )); // this is to handle URL encoded data
// app.use(upload());
app.use(fileUpload({
  useTempFiles : true,
  tempFileDir : '/tmp/'
}));




// HTTP POST
// upload image files to server
app.post("/upload", function(request, response) {
  console.log("Uploading  "+request.stringValue)
    var images = new Array();
    if(request.files) {
      console.log("Uploading-2")
        var arr;
        if(Array.isArray(request.files.filesfld)) {
            arr = request.files.filesfld;
        }
        else {
            arr = new Array(1);
            arr[0] = request.files.filesfld;
        }
        for(var i = 0; i < arr.length; i++) {
            var file = arr[i];
            
                  // if(file.mimetype.substring(0,5).toLowerCase() == "image")
            // {
            //     images[i] = Date.now()+"_$_" +file.name;
            //     file.mv("./public/upload_files/_$$_" + images[i], function (err) {
                  
            //     });
            // }

            images[i] = Date.now()+"_$_" +file.name;
                file.mv("./public/upload_files/_$$_" + images[i], function (err) {
                  
                });


            
        }
    }
    // give the server a second to write the files
    setTimeout(function(){response.json(images);}, 4000);
});

const PORT = process.env.PORT || 5050;
app.listen(PORT, async () => {
  await connectDB(process.env.MONGO_URI);
  console.log(`Server started on port ${PORT} on ${process.env.NODE_ENV} mode`);
});
