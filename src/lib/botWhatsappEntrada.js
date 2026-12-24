const crypto = require('crypto');
const BotWhatsappCharla = require('../models/BotWhatsappCharla');
const BotWhatsappMensaje = require('../models/BotWhatsappMensaje');
const { leerConfig, usuarioDeTelefono, guardarMensajeBot } = require('./botWhatsapp');
const { bajarMedia, bajarDocumento, bajarImagen, enviarTexto, enviarAudio } = require('./botWhatsappApi');
const {
  recibirAdelanto,
  seguirAdelanto,
  sigueAdelanto,
} = require('./botWhatsappAdelanto');
const {
  preguntaTipo,
  preguntaClase,
  esVolver,
  eligeAdelanto,
  listoParaGuardar,
  recibirArchivo,
  empezarEscaneo,
  seguirDocumento,
  sigueEscaneo,
} = require('./botWhatsappDocumento');
const { transcribir, hablar, responder } = require('./botWhatsappGrok');

function firmaValida(raw, encabezado, secret) {
  if (!secret) return true;
  const firma = String(encabezado || '');
  const esperada = `sha256=${crypto.createHmac('sha256', secret).update(raw || '').digest('hex')}`;
  const a = Buffer.from(firma);
  const b = Buffer.from(esperada);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function mensajesDe(body) {
  const salida = [];
  (body && body.entry ? body.entry : []).forEach((entrada) => {
    (entrada.changes || []).forEach((cambio) => {
      const valor = cambio.value || {};
      (valor.messages || []).forEach((mensaje) => salida.push(mensaje));
    });
  });
  return salida;
}

function esSi(texto) {
  const limpio = String(texto || '').trim().replace(/\s+/g, ' ');
  return /^(s[ií]|confirmo|confirmar|confirmado|confirmada|dale|ok|de acuerdo)[.!]?$/i.test(limpio)
    || /^(s[ií],?\s+)?confirmad[oa][.!]?$/i.test(limpio)
    || /^(s[ií]|dale|ok|de acuerdo)[,.]?\s+(confirmar|confirmo|confirmado|confirmada)([.!].*)?$/i.test(limpio);
}

function ultimoBotPidioConfirmar(charla) {
  const mensajes = (charla && charla.mensajes) || [];
  for (let i = mensajes.length - 1; i >= 0; i -= 1) {
    if (mensajes[i] && mensajes[i].rol === 'assistant') {
      const texto = String(mensajes[i].texto || '');
      return /\bCONFIRMAR\b/.test(texto) || /respond[eé]\s+confirmar/i.test(texto);
    }
  }
  return false;
}

function diceQueCreo(texto) {
  const limpio = String(texto || '');
  if (/\bconfirmar\b/i.test(limpio)) return false;
  return /(gener[eé]|cre[eé]).{0,60}(pre-?cotizaci[oó]n|pre-?edici[oó]n|cotizaci[oó]n)/i.test(limpio);
}

function pideRespuestaConfirmar(texto) {
  const limpio = String(texto || '');
  return /\bCONFIRMAR\b/.test(limpio) || /respond[eé]\s+confirmar/i.test(limpio);
}

function esNo(texto) {
  return /^(no|cancelar|cancelá)[.!]?$/i.test(String(texto || '').trim());
}

function pidePdf(texto) {
  const limpio = String(texto || '');
  return /\bpdf\b/i.test(limpio) || /\benviarme por whatsapp\b/i.test(limpio);
}

function pedidoAprende(texto) {
  const limpio = String(texto || '').trim();
  const hallado = limpio.match(/^[¡!¿?\s]*aprend[eé]\s+esto\b\s*[:.,;-]?\s*([\s\S]*)$/i);
  if (!hallado) return null;
  return hallado[1].trim();
}

function pideEscanear(texto) {
  const limpio = String(texto || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (/\bno\b/.test(limpio) && /\b(escane\w*|scane\w*|scanneo|scanner|scan)\b/.test(limpio)) return false;
  return /\b(escane\w*|scane\w*|scanneo|scanner|scan)\b/.test(limpio);
}

function nombreCorto(usuario) {
  const nombre = String((usuario && (usuario.nombre || usuario.email)) || '').trim();
  return nombre.split(/\s+/)[0] || '';
}

function saludoDe(usuario) {
  const hora = Number(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Argentina/Buenos_Aires',
    hour: '2-digit',
    hour12: false,
  }).format(new Date()));
  let saludo = 'Hola';
  if (hora < 12) saludo = 'Buen día';
  else if (hora < 20) saludo = 'Buenas tardes';
  else saludo = 'Buenas noches';
  const nombre = nombreCorto(usuario);
  return nombre ? `${saludo} ${nombre}.` : `${saludo}.`;
}

function preguntaEscanear(usuario) {
  return `${saludoDe(usuario)} ¿Querés escanear algo? También podés preguntarme por una orden o un dato que ya puedas ver.`;
}

function esSoloSaludo(texto) {
  const limpio = String(texto || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
  return /^(hola|buen dia|buenos dias|buenas|buenas tardes|buenas noches)$/.test(limpio);
}

function ultimoPreguntoEscanear(charla) {
  const mensajes = (charla && charla.mensajes) || [];
  for (let i = mensajes.length - 1; i >= 0; i -= 1) {
    if (mensajes[i] && mensajes[i].rol === 'assistant') {
      return /quer[eé]s escanear algo/i.test(String(mensajes[i].texto || ''));
    }
  }
  return false;
}

function numeroCotizacion(texto) {
  const hallado = String(texto || '').toUpperCase().match(/\bS\d{4,}\b/);
  return hallado ? hallado[0] : '';
}

function ultimaCotizacion(mensajes) {
  const lista = Array.isArray(mensajes) ? mensajes : [];
  for (let i = lista.length - 1; i >= 0; i -= 1) {
    const numero = numeroCotizacion(lista[i] && lista[i].texto);
    if (numero) return numero;
  }
  return '';
}

async function cotizacionPedida(texto, telefonoCanon, mensajes) {
  const dicha = numeroCotizacion(texto);
  if (dicha) return dicha;
  const deCharla = ultimaCotizacion(mensajes);
  if (deCharla) return deCharla;
  const recientes = await BotWhatsappMensaje.find({ telefonoCanon }).sort({ en: -1 }).limit(40).select('texto').lean();
  return ultimaCotizacion(recientes.slice().reverse());
}

async function recordarCharla(telefonoCanon, usuarioTexto, botTexto) {
  const charla = await BotWhatsappCharla.findOne({ telefonoCanon }).select('mensajes').lean();
  const mensajes = ((charla && charla.mensajes) || []).concat([
    { rol: 'user', texto: usuarioTexto, en: new Date() },
    { rol: 'assistant', texto: botTexto, en: new Date() },
  ]).slice(-16);
  await BotWhatsappCharla.updateOne(
    { telefonoCanon },
    { $set: { mensajes }, $setOnInsert: { telefonoCanon } },
    { upsert: true }
  );
}

async function corregirUltimaRespuesta(telefonoCanon, texto) {
  const charla = await BotWhatsappCharla.findOne({ telefonoCanon }).select('mensajes').lean();
  const mensajes = (charla && charla.mensajes) || [];
  if (!mensajes.length) return;
  const ultimo = mensajes[mensajes.length - 1];
  if (!ultimo || ultimo.rol !== 'assistant') return;
  ultimo.texto = texto;
  await BotWhatsappCharla.updateOne({ telefonoCanon }, { $set: { mensajes } });
}

async function yaVisto(telefonoCanon, id) {
  if (!id) return false;
  const charla = await BotWhatsappCharla.findOne({ telefonoCanon }).select('vistos').lean();
  return Boolean(charla && (charla.vistos || []).includes(id));
}

async function marcarVisto(telefonoCanon, id) {
  if (!id) return;
  await BotWhatsappCharla.updateOne(
    { telefonoCanon },
    { $push: { vistos: { $each: [id], $slice: -40 } }, $setOnInsert: { telefonoCanon } },
    { upsert: true }
  );
}

async function textoDelMensaje(mensaje) {
  if (mensaje.type === 'text') return { texto: String(mensaje.text && mensaje.text.body || '').trim(), audio: false };
  if (mensaje.type === 'audio' && mensaje.crudo) {
    const media = await bajarMedia(mensaje);
    const texto = await transcribir(media.buffer, media.mime);
    return { texto, audio: true };
  }
  if (mensaje.type === 'document') {
    const caption = String(mensaje.document && mensaje.document.caption || '').trim();
    const nombre = String(mensaje.document && mensaje.document.nombre || '').trim();
    return { texto: caption || `(pdf) ${nombre || 'documento'}`, audio: false, documento: true };
  }
  if (mensaje.type === 'image') {
    const caption = String(mensaje.image && mensaje.image.caption || '').trim();
    return { texto: caption || '(imagen)', audio: false, imagen: true };
  }
  return { texto: '', audio: false };
}

async function registrar(registrado, mensaje, direccion, texto, tokens) {
  const base = String(mensaje.id || `${registrado.telefonoCanon}:${Date.now()}`);
  await guardarMensajeBot({
    clave: `${base}:${direccion}`,
    telefonoCanon: registrado.telefonoCanon,
    usuario: registrado.usuario,
    direccion,
    texto,
    tokens,
  });
}

async function mandarRespuesta(de, registrado, mensaje, respuesta, tokens, audio) {
  if (audio) {
    try {
      const config = await leerConfig();
      const voz = await hablar(respuesta, config.voz);
      await enviarAudio(de, voz);
      await registrar(registrado, mensaje, 'enviado', respuesta, tokens);
      return;
    } catch (err) {
      // Si el audio falla, igual llega el texto.
    }
  }
  await enviarTexto(de, respuesta);
  await registrar(registrado, mensaje, 'enviado', respuesta, tokens);
}

async function atenderMensaje(mensaje) {
  const de = mensaje.from;
  const registrado = await usuarioDeTelefono(de);
  if (!registrado) return;
  if (await yaVisto(registrado.telefonoCanon, mensaje.id)) return;
  await marcarVisto(registrado.telefonoCanon, mensaje.id);

  let contenido;
  try {
    contenido = await textoDelMensaje(mensaje);
  } catch (err) {
    await registrar(registrado, mensaje, 'recibido', mensaje.type === 'audio' ? '(audio)' : '', 0);
    const aviso = 'No pude completar eso. Probá de nuevo en un rato.';
    await enviarTexto(de, aviso);
    await registrar(registrado, mensaje, 'enviado', aviso, 0);
    return;
  }

  if (!contenido.texto) return;

  await registrar(registrado, mensaje, 'recibido', contenido.texto, 0);

  if (contenido.imagen || contenido.documento) {
    let respuestaDoc;
    try {
      const media = contenido.imagen ? await bajarImagen(mensaje) : await bajarDocumento(mensaje);
      if (!contenido.imagen) {
        if (!media.caption && mensaje.document && mensaje.document.caption) media.caption = mensaje.document.caption;
        if (!media.nombre && mensaje.document && mensaje.document.nombre) media.nombre = mensaje.document.nombre;
        if (!media.mime && mensaje.document && mensaje.document.mime) media.mime = mensaje.document.mime;
      }
      const recibido = await recibirArchivo(registrado.telefonoCanon, media);
      if (recibido.error) {
        respuestaDoc = recibido.error;
      } else if (recibido.pendiente && recibido.pendiente.paso === 'listo' && recibido.pendiente.tipoDoc && recibido.pendiente.archivo) {
        await enviarTexto(de, 'Leyendo...');
        await registrar(registrado, mensaje, 'enviado', 'Leyendo...', 0);
        const seguido = await seguirDocumento(
          registrado.telefonoCanon,
          recibido.pendiente,
          '',
          registrado.usuario
        );
        respuestaDoc = seguido.texto;
      } else if (recibido.pendiente && recibido.pendiente.paso === 'clase' && recibido.pendiente.tipoDoc) {
        respuestaDoc = preguntaClase(recibido.pendiente.tipoDoc);
      } else {
        respuestaDoc = preguntaTipo(registrado.usuario);
      }
    } catch (err) {
      respuestaDoc = contenido.imagen ? 'No pude bajar la imagen. Mandala de nuevo.' : 'No pude bajar el archivo. Mandalo de nuevo.';
    }
    await recordarCharla(registrado.telefonoCanon, contenido.texto, respuestaDoc);
    await enviarTexto(de, respuestaDoc);
    await registrar(registrado, mensaje, 'enviado', respuestaDoc, 0);
    return;
  }

  const charlaDoc = await BotWhatsappCharla.findOne({ telefonoCanon: registrado.telefonoCanon }).select('pendiente').lean();
  if (charlaDoc && charlaDoc.pendiente && charlaDoc.pendiente.tipo === 'adelanto' && sigueAdelanto(charlaDoc.pendiente, contenido.texto)) {
    if (esVolver(contenido.texto)) {
      const pendienteDoc = {
        tipo: 'documento',
        paso: 'tipo',
        archivo: charlaDoc.pendiente.archivo || '',
        nombre: charlaDoc.pendiente.nombre || charlaDoc.pendiente.archivo || '',
        tipoDoc: '',
        clase: '',
        anterior: charlaDoc.pendiente.anterior || null,
      };
      await BotWhatsappCharla.updateOne(
        { telefonoCanon: registrado.telefonoCanon },
        { $set: { pendiente: pendienteDoc } }
      );
      const respuestaVolver = preguntaTipo(registrado.usuario);
      await recordarCharla(registrado.telefonoCanon, contenido.texto, respuestaVolver);
      await enviarTexto(de, respuestaVolver);
      await registrar(registrado, mensaje, 'enviado', respuestaVolver, 0);
      return;
    }
    let respuestaDoc;
    try {
      const seguido = await seguirAdelanto(
        registrado.telefonoCanon,
        charlaDoc.pendiente,
        contenido.texto,
        registrado.usuario
      );
      respuestaDoc = seguido.texto;
    } catch (err) {
      respuestaDoc = 'No pude guardar el recibo. Probá de nuevo.';
    }
    await recordarCharla(registrado.telefonoCanon, contenido.texto, respuestaDoc);
    await enviarTexto(de, respuestaDoc);
    await registrar(registrado, mensaje, 'enviado', respuestaDoc, 0);
    return;
  }
  if (charlaDoc && charlaDoc.pendiente && charlaDoc.pendiente.tipo === 'documento' && (eligeAdelanto(charlaDoc.pendiente, contenido.texto) || sigueEscaneo(charlaDoc.pendiente, contenido.texto))) {
    if (eligeAdelanto(charlaDoc.pendiente, contenido.texto)) {
      let respuestaDoc;
      try {
        await enviarTexto(de, 'Leyendo...');
        await registrar(registrado, mensaje, 'enviado', 'Leyendo...', 0);
        const nombre = require('path').basename(charlaDoc.pendiente.archivo || '');
        const ruta = require('path').join(__dirname, '../../data/whatsapp-docs', nombre);
        const buffer = await require('fs').promises.readFile(ruta);
        const pdf = nombre.toLowerCase().endsWith('.pdf');
        const recibido = await recibirAdelanto(registrado.telefonoCanon, {
          buffer,
          mime: pdf ? 'application/pdf' : 'image/jpeg',
          nombre,
        }, charlaDoc.pendiente.anterior || null);
        respuestaDoc = recibido.error || recibido.texto;
      } catch (err) {
        respuestaDoc = 'No pude leer el recibo. Mandalo de nuevo.';
      }
      await recordarCharla(registrado.telefonoCanon, contenido.texto, respuestaDoc);
      await enviarTexto(de, respuestaDoc);
      await registrar(registrado, mensaje, 'enviado', respuestaDoc, 0);
      return;
    }
    let respuestaDoc;
    try {
      if (listoParaGuardar(charlaDoc.pendiente, contenido.texto)) {
        await enviarTexto(de, 'Leyendo...');
        await registrar(registrado, mensaje, 'enviado', 'Leyendo...', 0);
      }
      const seguido = await seguirDocumento(
        registrado.telefonoCanon,
        charlaDoc.pendiente,
        contenido.texto,
        registrado.usuario
      );
      respuestaDoc = seguido.texto;
    } catch (err) {
      respuestaDoc = 'No pude guardar el archivo. Probá de nuevo.';
    }
    await recordarCharla(registrado.telefonoCanon, contenido.texto, respuestaDoc);
    await enviarTexto(de, respuestaDoc);
    await registrar(registrado, mensaje, 'enviado', respuestaDoc, 0);
    return;
  }

  if (pideEscanear(contenido.texto)) {
    await empezarEscaneo(registrado.telefonoCanon);
    const respuestaScan = preguntaTipo(registrado.usuario);
    await recordarCharla(registrado.telefonoCanon, contenido.texto, respuestaScan);
    await enviarTexto(de, respuestaScan);
    await registrar(registrado, mensaje, 'enviado', respuestaScan, 0);
    return;
  }

  const charla = await BotWhatsappCharla.findOne({ telefonoCanon: registrado.telefonoCanon }).select('mensajes').lean();
  if (ultimoPreguntoEscanear(charla) && esSi(contenido.texto)) {
    await empezarEscaneo(registrado.telefonoCanon);
    const respuestaScan = preguntaTipo(registrado.usuario);
    await recordarCharla(registrado.telefonoCanon, contenido.texto, respuestaScan);
    await enviarTexto(de, respuestaScan);
    await registrar(registrado, mensaje, 'enviado', respuestaScan, 0);
    return;
  }
  if (ultimoPreguntoEscanear(charla) && esNo(contenido.texto)) {
    const respuestaNo = 'Cuando quieras escanear algo, escribime hola. Si necesitás un dato, preguntame.';
    await recordarCharla(registrado.telefonoCanon, contenido.texto, respuestaNo);
    await enviarTexto(de, respuestaNo);
    await registrar(registrado, mensaje, 'enviado', respuestaNo, 0);
    return;
  }
  if (esSoloSaludo(contenido.texto)) {
    const respuestaHola = preguntaEscanear(registrado.usuario);
    await recordarCharla(registrado.telefonoCanon, contenido.texto, respuestaHola);
    await enviarTexto(de, respuestaHola);
    await registrar(registrado, mensaje, 'enviado', respuestaHola, 0);
    return;
  }
  let respuesta = 'No pude completar esa consulta. Probá de nuevo en un rato.';
  let tokens = 0;
  let audio = false;
  try {
    const salida = await responder({
      usuario: registrado.usuario,
      telefonoCanon: registrado.telefonoCanon,
      texto: contenido.texto,
      vinoAudio: contenido.audio,
    });
    respuesta = salida.texto;
    tokens = salida.tokens || 0;
    audio = Boolean(salida.audio);
  } catch (err) {
    respuesta = 'No pude completar esa consulta. Probá de nuevo en un rato.';
  }
  await mandarRespuesta(de, registrado, mensaje, respuesta, tokens, audio);
}

async function atenderWebhook(body) {
  const config = await leerConfig();
  if (!config.activo) return;
  const mensajes = mensajesDe(body);
  for (const mensaje of mensajes) {
    try {
      await atenderMensaje(mensaje);
    } catch (err) {
      console.error('No se pudo atender un mensaje de WhatsApp.');
      if (mensaje.from) {
        try { await enviarTexto(mensaje.from, 'No pude completar eso. Probá de nuevo en un rato.'); } catch (envio) { /* el aviso no puede frenar el webhook */ }
      }
    }
  }
}

module.exports = { firmaValida, atenderWebhook, atenderMensaje };
