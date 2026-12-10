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

app.get('/', (req, res) => {
  res.redirect('/users/login');
});

app.use('/organizacion', require('./routes/organizacion'));
app.use('/cliente', require('./routes/cliente'));
app.use('/books', require('./routes/books'));
app.use('/users', require('./routes/users'));
app.use('/books/:id/comments', require('./routes/comments'));
app.use('/admin', require('./routes/admin'));
app.use('/itemcompra', require('./routes/itemcompra'));
app.use('/notaventa', require('./routes/notaventa'));
app.use('/indicator', require('./routes/indicator'));
app.use('/ordencompra', require('./routes/ordencompra'));
app.use('/excel', require('./routes/excel'));
app.use('/estadistica', require('./routes/estadistica'));
app.use('/whatsapp', require('./routes/whatsapp'));

// middleware
// app.use(express.json());
// app.use(express.urlencoded( { extended: false } )); // this is to handle URL encoded data
// app.use(upload());

// HTTP POST
// upload image files to server
app.post("/upload", function(request, response) {
    var images = new Array();
    if(request.files) {
      console.log("Uploading")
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
            {
                images[i] = Date.now()+"_$_" +file.name;
                file.mv("./public/upload_files/_$$_" + images[i], function (err) {

                });
                console.log("./public/upload_files/_$$_" + images[i], function (err) {  })
            }
        }
    }
    // give the server a second to write the files
    setTimeout(function(){response.json(images);}, 4000);
});

const { Client } = require('whatsapp-web.js');
const client = new Client();
client.on('qr', (qr) => {
    // Generate and scan this code with your phone
    console.log('QR RECEIVED', qr);
});

client.on('ready', () => {
    console.log('Client is ready!');
});

client.on('message', msg => {
    if (msg.body == '!ping') {
        msg.reply('pong');
    }
});

client.initialize();

//////////WHATSAPP//////////
//////////WHATSAPP//////////
//////////WHATSAPP//////////
//////////WHATSAPP//////////
//////////WHATSAPP//////////

const {
  default: makeWASocket,
  MessageType,
  MessageOptions,
  Mimetype,
  DisconnectReason,
  BufferJSON,
  AnyMessageContent,
  delay,
  fetchLatestBaileysVersion,
  isJidBroadcast,
  makeCacheableSignalKeyStore,
  makeInMemoryStore,
  MessageRetryMap,
  useMultiFileAuthState,
  msgRetryCounterMap,
} = require("@whiskeysockets/baileys");

const log = (pino = require("pino"));

const { Boom } = require("@hapi/boom");

const fs = require("fs");

const fileUpload = require("express-fileupload");
const cors = require("cors");
const bodyParser = require("body-parser");

// enable files upload
app.use(
  fileUpload({
    createParentPath: true,
  })
);

app.use(cors());
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));
const server = require("http").createServer(app);
const io = require("socket.io")(server);

const qrcode = require("qrcode");

app.use("/assets", express.static(__dirname + "/client/assets"));

app.get("/scan", (req, res) => {
  res.sendFile("./client/index.html", {
    root: __dirname,
  });
});



let sock;
let qrDinamic;
let soket;

async function connectToWhatsApp() {
  const { state, saveCreds } = await useMultiFileAuthState("session_auth_info");

  sock = makeWASocket({
    printQRInTerminal: true,
    auth: state,
    logger: log({ level: "silent" }),
  });

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect, qr } = update;
    qrDinamic = qr;
    if (connection === "close") {
      let reason = new Boom(lastDisconnect.error).output.statusCode;
      if (reason === DisconnectReason.badSession) {
        console.log(
          `Bad Session File, Please Delete ${session} and Scan Again`
        );
        sock.logout();
      } else if (reason === DisconnectReason.connectionClosed) {
        console.log("Conexión cerrada, reconectando....");
        connectToWhatsApp();
      } else if (reason === DisconnectReason.connectionLost) {
        console.log("Conexión perdida del servidor, reconectando...");
        connectToWhatsApp();
      } else if (reason === DisconnectReason.connectionReplaced) {
        console.log(
          "Conexión reemplazada, otra nueva sesión abierta, cierre la sesión actual primero"
        );
        sock.logout();
      } else if (reason === DisconnectReason.loggedOut) {
        console.log(
          `Dispositivo cerrado, elimínelo ${session} y escanear de nuevo.`
        );
        sock.logout();
      } else if (reason === DisconnectReason.restartRequired) {
        console.log("Se requiere reinicio, reiniciando...");
        connectToWhatsApp();
      } else if (reason === DisconnectReason.timedOut) {
        console.log("Se agotó el tiempo de conexión, conectando...");
        connectToWhatsApp();
      } else {
        sock.end(
          `Motivo de desconexión desconocido: ${reason}|${lastDisconnect.error}`
        );
      }
    } else if (connection === "open") {
      console.log("conexión abierta");
      return;
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    try {
      if (type === "notify") {
        if (!messages[0]?.key.fromMe) {
          const captureMessage = messages[0]?.message?.conversation;
          const numberWa = messages[0]?.key?.remoteJid;

          const compareMessage = captureMessage.toLocaleLowerCase();

          if (compareMessage === "ping") {
            await sock.sendMessage(
              numberWa,
              {
                text: "Pong",
              },
              {
                quoted: messages[0],
              }
            );
          } else {
            await sock.sendMessage(
              numberWa,
              {
                text: "Soy un robot",
              },
              {
                quoted: messages[0],
              }
            );
          }
        }
      }
    } catch (error) {
      console.log("error ", error);
    }
  });

  sock.ev.on("creds.update", saveCreds);
}

const isConnected = () => {
  return sock?.user ? true : false;
};

app.get("/send-message", async (req, res) => {
  console.log("send mensaje")
  // const tempMessage = req.query.message;
  // const number = req.query.number;
  const tempMessage = 'hola fadsfasdf';
  const number = 3492582575;



  let numberWA;
  try {
    if (!number) {
      res.status(500).json({
        status: false,
        response: "El numero no existe",
      });
    } else {
      numberWA = "549" + number + "@s.whatsapp.net";
      if (isConnected()) {

        const exist = await sock.onWhatsApp(numberWA);
        if (exist?.jid || (exist && exist[0]?.jid)) {
          sock
            .sendMessage(exist.jid || exist[0].jid, {
              text: tempMessage,
            })
            .then((result) => {
              res.status(200).json({
                status: true,
                response: result,
              });
            })
            .catch((err) => {
              res.status(500).json({
                status: false,
                response: err,
              });
            });
        }
      } else {
        res.status(500).json({
          status: false,
          response: "Aun no estas conectado",
        });
      }
    }
  } catch (err) {
    res.status(500).send(err);
  }
});

io.on("connection", async (socket) => {
  soket = socket;
  if (isConnected()) {
    updateQR("connected");
  } else if (qrDinamic) {
    updateQR("qr");
  }
});

const updateQR = (data) => {
  switch (data) {
    case "qr":
      qrcode.toDataURL(qrDinamic, (err, url) => {
        soket?.emit("qr", url);
        soket?.emit("log", "QR recibido , scan");
      });
      break;
    case "connected":
      soket?.emit("qrstatus", "./assets/check.svg");
      soket?.emit("log", " usaario conectado");
      const { id, name } = sock?.user;
      var userinfo = id + " " + name;
      soket?.emit("user", userinfo);

      break;
    case "loading":
      soket?.emit("qrstatus", "./assets/loader.gif");
      soket?.emit("log", "Cargando ....");

      break;
    default:
      break;
  }
};

connectToWhatsApp().catch((err) => console.log("unexpected error: " + err)); // catch any errors
const port = process.env.PORT || 5050;
server.listen(port, async() => {
  await connectDB(process.env.MONGO_URI);
  console.log(`Server started on port ${port} on ${process.env.NODE_ENV} mode`);
  console.log("Server Run Port : " + port);
});


//////////FIN WHATSAPP//////////
//////////FIN WHATSAPP//////////
//////////FIN WHATSAPP//////////
//////////FIN WHATSAPP//////////


// const PORT = process.env.PORT || 5050;
// app.listen(PORT, async () => {
//   await connectDB(process.env.MONGO_URI);
//   console.log(`Server started on port ${PORT} on ${process.env.NODE_ENV} mode`);
// });
