const crypto = require('crypto');
const BotWhatsappCharla = require('../models/BotWhatsappCharla');
const BotWhatsappMensaje = require('../models/BotWhatsappMensaje');
const { leerConfig, usuarioDeTelefono, guardarMensajeBot, guardarInstrucciones, pedidoNika } = require('./botWhatsapp');
const { bajarMedia, bajarDocumento, bajarImagen, enviarTexto, enviarAudio } = require('./botWhatsappApi');
const {
  esReciboAdelanto,
  esImagen,
  recibirAdelanto,
  seguirAdelanto,
} = require('./botWhatsappAdelanto');
const {
  preguntaTipo,
  preguntaClase,
  listoParaGuardar,
  recibirPdf,
  seguirDocumento,
} = require('./botWhatsappDocumento');
const { responder, transcribir, hablar, interpretarEnsenanza } = require('./botWhatsappGrok');
const { confirmarCotizacion, cancelarPendiente, enviarPdfCotizacion, preguntasPasar } = require('./botWhatsappHerramientas');
const Quote = require('../models/Quote');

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
      await enviarTexto(de, 'Leyendo...');
      await registrar(registrado, mensaje, 'enviado', 'Leyendo...', 0);
      if (contenido.imagen) {
        const media = await bajarImagen(mensaje);
        const recibido = await recibirAdelanto(registrado.telefonoCanon, media);
        respuestaDoc = recibido.error || recibido.texto;
        await recordarCharla(registrado.telefonoCanon, contenido.texto, respuestaDoc);
        await enviarTexto(de, respuestaDoc);
        await registrar(registrado, mensaje, 'enviado', respuestaDoc, 0);
        return;
      }
      const media = await bajarDocumento(mensaje);
      if (!media.caption && mensaje.document && mensaje.document.caption) media.caption = mensaje.document.caption;
      if (!media.nombre && mensaje.document && mensaje.document.nombre) media.nombre = mensaje.document.nombre;
      if (!media.mime && mensaje.document && mensaje.document.mime) media.mime = mensaje.document.mime;
      if (esReciboAdelanto(media.caption || '') || esImagen(media.mime, media.nombre)) {
        const recibidoAdelanto = await recibirAdelanto(registrado.telefonoCanon, media);
        respuestaDoc = recibidoAdelanto.error || recibidoAdelanto.texto;
        await recordarCharla(registrado.telefonoCanon, contenido.texto, respuestaDoc);
        await enviarTexto(de, respuestaDoc);
        await registrar(registrado, mensaje, 'enviado', respuestaDoc, 0);
        return;
      }
      const recibido = await recibirPdf(registrado.telefonoCanon, media);
      if (recibido.error) {
        respuestaDoc = recibido.error;
      } else if (recibido.pendiente.paso === 'listo') {
        const seguido = await seguirDocumento(registrado.telefonoCanon, recibido.pendiente, '', registrado.usuario);
        respuestaDoc = seguido.texto;
      } else if (recibido.pendiente.paso === 'clase') {
        respuestaDoc = preguntaClase(recibido.pendiente.tipoDoc);
      } else {
        respuestaDoc = preguntaTipo();
      }
    } catch (err) {
      respuestaDoc = contenido.imagen ? 'No pude bajar la imagen. Mandala de nuevo.' : 'No pude bajar el PDF. Mandalo de nuevo.';
    }
    await recordarCharla(registrado.telefonoCanon, contenido.texto, respuestaDoc);
    await enviarTexto(de, respuestaDoc);
    await registrar(registrado, mensaje, 'enviado', respuestaDoc, 0);
    return;
  }

  const charlaDoc = await BotWhatsappCharla.findOne({ telefonoCanon: registrado.telefonoCanon }).select('pendiente').lean();
  if (charlaDoc && charlaDoc.pendiente && charlaDoc.pendiente.tipo === 'adelanto') {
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
  if (charlaDoc && charlaDoc.pendiente && charlaDoc.pendiente.tipo === 'documento') {
    if (charlaDoc.pendiente.paso === 'tipo' && esReciboAdelanto(contenido.texto)) {
      let respuestaDoc;
      try {
        await enviarTexto(de, 'Leyendo...');
        await registrar(registrado, mensaje, 'enviado', 'Leyendo...', 0);
        const ruta = require('path').join(__dirname, '../../data/whatsapp-docs', require('path').basename(charlaDoc.pendiente.archivo || ''));
        const buffer = await require('fs').promises.readFile(ruta);
        const recibido = await recibirAdelanto(registrado.telefonoCanon, {
          buffer,
          mime: 'application/pdf',
          nombre: charlaDoc.pendiente.archivo,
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
      respuestaDoc = 'No pude guardar el PDF. Probá de nuevo.';
    }
    await recordarCharla(registrado.telefonoCanon, contenido.texto, respuestaDoc);
    await enviarTexto(de, respuestaDoc);
    await registrar(registrado, mensaje, 'enviado', respuestaDoc, 0);
    return;
  }

  const restoNika = pedidoNika(contenido.texto);
  const textoPedido = restoNika !== null ? (restoNika || 'Hola') : contenido.texto;
  const configPedido = restoNika !== null ? await leerConfig() : null;
  const modeloPedido = configPedido ? configPedido.modeloNika : '';

  const charla = await BotWhatsappCharla.findOne({ telefonoCanon: registrado.telefonoCanon }).lean();
  const pendiente = charla && charla.pendiente && (charla.pendiente.tipo === 'cotizacion' || charla.pendiente.tipo === 'precotizacion' || charla.pendiente.tipo === 'pasar_precotizacion');
  const afirma = esSi(textoPedido);
  const pidioConfirmar = ultimoBotPidioConfirmar(charla);
  let respuesta;
  let tokens = 0;
  let viaGrok = false;
  let textoGrok = '';
  try {
    const ensenanza = pedidoAprende(textoPedido);
    if (ensenanza !== null) {
      if (!ensenanza) {
        respuesta = 'Escribí qué tengo que aprender después de Aprende esto.';
      } else {
        try {
          const interpretada = await interpretarEnsenanza(ensenanza, modeloPedido || undefined);
          const lineas = await guardarInstrucciones({
            usuario: registrado.usuario,
            origen: 'whatsapp',
            original: ensenanza,
            lineas: interpretada.lineas,
          });
          tokens = interpretada.tokens || 0;
          respuesta = `Aprendí esto:\n${lineas.map((linea) => `- ${linea}`).join('\n')}`;
        } catch (err) {
          try {
            const lineas = await guardarInstrucciones({
              usuario: registrado.usuario,
              origen: 'whatsapp',
              original: ensenanza,
              lineas: [ensenanza],
            });
            respuesta = `Aprendí esto:\n${lineas.map((linea) => `- ${linea}`).join('\n')}`;
          } catch (guardar) {
            respuesta = 'No pude guardar eso para aprenderlo. Probá de nuevo.';
          }
        }
      }
    } else if (pendiente && afirma && !(pendiente.tipo === 'pasar_precotizacion' && preguntasPasar(pendiente).length)) {
      const creada = await confirmarCotizacion(registrado.usuario, registrado.telefonoCanon);
      respuesta = creada.error
        ? creada.error
        : (creada.aviso || `Listo. Creé la cotización ${creada.numero}.`);
    } else if (pendiente && esNo(textoPedido) && !(pendiente.tipo === 'pasar_precotizacion' && preguntasPasar(pendiente).length)) {
      await cancelarPendiente(registrado.telefonoCanon);
      respuesta = pendiente.tipo === 'precotizacion'
        ? 'Listo, no creé la pre-edición.'
        : 'Listo, no creé la cotización.';
    } else if (!pendiente && afirma && pidioConfirmar) {
      respuesta = 'No quedó nada pendiente para crear. Pedime de nuevo la precotización con el cliente y los equipos.';
    } else if (pidePdf(textoPedido)) {
      const numero = await cotizacionPedida(textoPedido, registrado.telefonoCanon, charla && charla.mensajes);
      if (!numero) {
        respuesta = 'Decime el número de cotización, por ejemplo enviarme pdf S00856.';
      } else {
        const enviado = await enviarPdfCotizacion(numero, registrado.usuario, registrado.telefonoCanon);
        respuesta = enviado.error ? enviado.error : `Te mandé el PDF de ${enviado.numero}.`;
      }
    } else {
      const salida = await responder({
        usuario: registrado.usuario,
        telefonoCanon: registrado.telefonoCanon,
        texto: textoPedido,
        vinoAudio: contenido.audio,
        modelo: modeloPedido || undefined,
      });
      viaGrok = true;
      textoGrok = salida.texto;
      respuesta = salida.texto;
      tokens = salida.tokens || 0;
      if (pideRespuestaConfirmar(respuesta)) {
        const ahora = await BotWhatsappCharla.findOne({ telefonoCanon: registrado.telefonoCanon }).select('pendiente').lean();
        if (!(ahora && ahora.pendiente)) {
          respuesta = 'No pude dejarla lista para crear. Pedime de nuevo el cliente y los equipos.';
        }
      }
      if (diceQueCreo(respuesta)) {
        const ahora = await BotWhatsappCharla.findOne({ telefonoCanon: registrado.telefonoCanon }).select('pendiente').lean();
        if (ahora && ahora.pendiente) {
          respuesta = 'Todavía no la creé. Respondé CONFIRMAR para guardarla.';
        } else {
          const usuarioId = registrado.usuario._id || registrado.usuario.id;
          const reciente = usuarioId
            ? await Quote.findOne({
              usuario: usuarioId,
              createdAt: { $gte: new Date(Date.now() - 2 * 60 * 1000) },
            }).select('_id cliente').lean()
            : null;
          if (!reciente) {
            respuesta = 'No llegué a guardarla. Pedime de nuevo la precotización y confirmá cuando te lo pida.';
          }
        }
      }
      if (salida.audio) {
        if (respuesta !== textoGrok) await corregirUltimaRespuesta(registrado.telefonoCanon, respuesta);
        await mandarRespuesta(de, registrado, mensaje, respuesta, tokens, true);
        return;
      }
    }

    if (viaGrok) {
      if (respuesta !== textoGrok) await corregirUltimaRespuesta(registrado.telefonoCanon, respuesta);
    } else {
      await recordarCharla(registrado.telefonoCanon, contenido.texto, respuesta);
    }

    const config = await leerConfig();
    const mandarAudio = config.respuesta === 'audio' || (config.respuesta === 'auto' && contenido.audio);
    await mandarRespuesta(de, registrado, mensaje, respuesta, tokens, mandarAudio);
  } catch (err) {
    console.error('No se pudo atender un mensaje de WhatsApp.', err && err.message ? err.message : err);
    const aviso = 'No pude completar eso. Probá de nuevo en un rato.';
    try {
      await enviarTexto(de, aviso);
      await registrar(registrado, mensaje, 'enviado', aviso, tokens);
    } catch (envio) { /* el aviso no puede frenar el mensaje */ }
  }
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
