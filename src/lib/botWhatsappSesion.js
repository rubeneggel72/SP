const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const { telefonoCanon } = require('./botWhatsapp');

const CARPETA = path.join(__dirname, '../../data/whatsapp-bot');

let sock = null;
let iniciando = null;
let estado = 'desconectado';
let qrTexto = '';
let qrImagen = '';
let numero = '';
let cerrarPedido = false;
const jids = new Map();

function haySesion() {
  return fs.existsSync(path.join(CARPETA, 'creds.json'));
}

function estadoSesion() {
  return {
    estado,
    qr: qrImagen,
    numero,
    haySesion: haySesion(),
  };
}

async function cargarBaileys() {
  const mod = await import('@whiskeysockets/baileys');
  return {
    makeWASocket: mod.default || mod.makeWASocket,
    useMultiFileAuthState: mod.useMultiFileAuthState,
    downloadMediaMessage: mod.downloadMediaMessage,
    DisconnectReason: mod.DisconnectReason,
  };
}

function contenidoMensaje(message) {
  if (!message) return null;
  if (message.ephemeralMessage) return contenidoMensaje(message.ephemeralMessage.message);
  if (message.viewOnceMessage) return contenidoMensaje(message.viewOnceMessage.message);
  if (message.viewOnceMessageV2) return contenidoMensaje(message.viewOnceMessageV2.message);
  if (message.documentWithCaptionMessage) return contenidoMensaje(message.documentWithCaptionMessage.message);
  return message;
}

function telefonoDeMensaje(msg) {
  const key = msg.key || {};
  const candidatos = [key.senderPn, key.remoteJidAlt, key.participantPn, key.remoteJid, key.participant];
  for (const jid of candidatos) {
    const texto = String(jid || '');
    if (!texto || texto.endsWith('@g.us') || texto.endsWith('@lid') || texto === 'status@broadcast') continue;
    const digitos = texto.split('@')[0].split(':')[0].replace(/\D/g, '');
    if (digitos.length >= 10) return digitos;
  }
  return '';
}

function jidDeEnvio(telefono) {
  const canon = telefonoCanon(telefono) || String(telefono || '').replace(/\D/g, '');
  return jids.get(canon) || `${canon}@s.whatsapp.net`;
}

async function guardarQr(texto) {
  qrTexto = texto || '';
  qrImagen = qrTexto ? await QRCode.toDataURL(qrTexto, { margin: 1, width: 280 }) : '';
}

function limpiarQr() {
  qrTexto = '';
  qrImagen = '';
}

async function atenderEntrante(msg) {
  if (!msg || !msg.message || msg.key && msg.key.fromMe) return;
  const remoto = String(msg.key && msg.key.remoteJid || '');
  if (!remoto || remoto.endsWith('@g.us') || remoto === 'status@broadcast') return;
  const telefono = telefonoDeMensaje(msg);
  if (!telefono) return;
  const canon = telefonoCanon(telefono) || telefono;
  jids.set(canon, remoto);

  const cuerpo = contenidoMensaje(msg.message);
  let normalizado = null;
  if (cuerpo && (cuerpo.conversation || (cuerpo.extendedTextMessage && cuerpo.extendedTextMessage.text))) {
    normalizado = {
      id: msg.key.id,
      from: telefono,
      type: 'text',
      text: { body: cuerpo.conversation || cuerpo.extendedTextMessage.text },
    };
  } else if (cuerpo && cuerpo.audioMessage) {
    normalizado = {
      id: msg.key.id,
      from: telefono,
      type: 'audio',
      audio: { mime: cuerpo.audioMessage.mimetype || 'audio/ogg' },
      crudo: msg,
    };
  } else if (cuerpo && cuerpo.imageMessage) {
    normalizado = {
      id: msg.key.id,
      from: telefono,
      type: 'image',
      image: {
        mime: cuerpo.imageMessage.mimetype || 'image/jpeg',
        caption: cuerpo.imageMessage.caption || '',
      },
      crudo: msg,
    };
  } else if (cuerpo && cuerpo.documentMessage) {
    normalizado = {
      id: msg.key.id,
      from: telefono,
      type: 'document',
      document: {
        mime: cuerpo.documentMessage.mimetype || '',
        nombre: cuerpo.documentMessage.fileName || '',
        caption: cuerpo.documentMessage.caption || '',
      },
      crudo: msg,
    };
  } else {
    return;
  }

  const { atenderMensaje } = require('./botWhatsappEntrada');
  const { leerConfig } = require('./botWhatsapp');
  const config = await leerConfig();
  if (!config.activo) return;
  await atenderMensaje(normalizado);
}

async function conectar() {
  if (sock || iniciando) return iniciando;
  cerrarPedido = false;
  iniciando = (async () => {
    estado = 'conectando';
    fs.mkdirSync(CARPETA, { recursive: true });
    const baileys = await cargarBaileys();
    const { state, saveCreds } = await baileys.useMultiFileAuthState(CARPETA);
    const logger = {
      level: 'silent',
      child() { return logger; },
      trace() {},
      debug() {},
      info() {},
      warn() {},
      error() {},
    };
    const actual = baileys.makeWASocket({
      auth: state,
      logger,
      printQRInTerminal: false,
      syncFullHistory: false,
      markOnlineOnConnect: false,
    });
    sock = actual;
    actual.ev.on('creds.update', saveCreds);
    actual.ev.on('connection.update', async (update) => {
      if (update.qr) {
        estado = 'qr';
        await guardarQr(update.qr);
      }
      if (update.connection === 'open') {
        estado = 'conectado';
        limpiarQr();
        const propio = actual.user && (actual.user.id || actual.user.lid) || '';
        numero = String(propio).split('@')[0].split(':')[0];
      }
      if (update.connection === 'close') {
        const codigo = update.lastDisconnect && update.lastDisconnect.error && update.lastDisconnect.error.output
          ? update.lastDisconnect.error.output.statusCode
          : 0;
        sock = null;
        numero = '';
        if (cerrarPedido || codigo === baileys.DisconnectReason.loggedOut) {
          estado = 'desconectado';
          limpiarQr();
          if (codigo === baileys.DisconnectReason.loggedOut) {
            fs.rmSync(CARPETA, { recursive: true, force: true });
          }
          return;
        }
        estado = 'conectando';
        setTimeout(() => { conectar().catch(() => { estado = 'desconectado'; }); }, 1500);
      }
    });
    actual.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const msg of messages || []) {
        try {
          await atenderEntrante(msg);
        } catch (err) {
          console.error('No se pudo atender un mensaje de WhatsApp.');
        }
      }
    });
  })();
  try {
    await iniciando;
  } finally {
    iniciando = null;
  }
}

async function iniciarSesionWhatsapp() {
  if (haySesion()) await conectar();
}

async function pedirQr() {
  if (estado === 'conectado') return estadoSesion();
  await conectar();
  return estadoSesion();
}

async function desconectarSesion() {
  cerrarPedido = true;
  const actual = sock;
  sock = null;
  estado = 'desconectado';
  numero = '';
  limpiarQr();
  if (actual) {
    try { await actual.logout(); } catch (err) {
      try { actual.end(); } catch (cierre) { /* la sesión ya estaba cerrada */ }
    }
  }
  fs.rmSync(CARPETA, { recursive: true, force: true });
}

function socketListo() {
  if (!sock || estado !== 'conectado') {
    const error = new Error('WhatsApp no está conectado. Escaneá el QR en BOT Whatsapp.');
    error.status = 400;
    throw error;
  }
  return sock;
}

async function enviarTextoSesion(telefono, texto) {
  const actual = socketListo();
  await actual.sendMessage(jidDeEnvio(telefono), { text: String(texto || '').slice(0, 4000) });
}

async function enviarAudioSesion(telefono, buffer) {
  const actual = socketListo();
  await actual.sendMessage(jidDeEnvio(telefono), {
    audio: buffer,
    mimetype: 'audio/mpeg',
    ptt: false,
  });
}

async function enviarDocumentoSesion(telefono, buffer, nombre) {
  const actual = socketListo();
  await actual.sendMessage(jidDeEnvio(telefono), {
    document: buffer,
    mimetype: 'application/pdf',
    fileName: String(nombre || 'cotizacion.pdf').slice(0, 120),
  });
}

async function bajarAudioSesion(mensaje) {
  const actual = socketListo();
  const baileys = await cargarBaileys();
  const buffer = await baileys.downloadMediaMessage(mensaje, 'buffer', {}, {
    reuploadRequest: actual.updateMediaMessage,
  });
  return {
    buffer,
    mime: mensaje.message && mensaje.message.audioMessage && mensaje.message.audioMessage.mimetype || 'audio/ogg',
  };
}

async function bajarImagenSesion(mensaje) {
  const actual = socketListo();
  const baileys = await cargarBaileys();
  const buffer = await baileys.downloadMediaMessage(mensaje, 'buffer', {}, {
    reuploadRequest: actual.updateMediaMessage,
  });
  const cuerpo = contenidoMensaje(mensaje && mensaje.message);
  const imagen = cuerpo && cuerpo.imageMessage || {};
  return {
    buffer,
    mime: imagen.mimetype || 'image/jpeg',
    nombre: 'recibo.jpg',
    caption: imagen.caption || '',
  };
}

async function bajarDocumentoSesion(mensaje) {
  const actual = socketListo();
  const baileys = await cargarBaileys();
  const buffer = await baileys.downloadMediaMessage(mensaje, 'buffer', {}, {
    reuploadRequest: actual.updateMediaMessage,
  });
  const cuerpo = contenidoMensaje(mensaje && mensaje.message);
  const documento = cuerpo && cuerpo.documentMessage || {};
  return {
    buffer,
    mime: documento.mimetype || '',
    nombre: documento.fileName || '',
    caption: documento.caption || '',
  };
}

module.exports = {
  estadoSesion,
  iniciarSesionWhatsapp,
  pedirQr,
  desconectarSesion,
  enviarTextoSesion,
  enviarAudioSesion,
  enviarDocumentoSesion,
  bajarAudioSesion,
  bajarDocumentoSesion,
  bajarImagenSesion,
};
