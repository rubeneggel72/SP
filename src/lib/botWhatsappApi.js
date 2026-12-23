const {
  enviarTextoSesion,
  enviarAudioSesion,
  enviarDocumentoSesion,
  bajarAudioSesion,
  bajarDocumentoSesion,
} = require('./botWhatsappSesion');

async function bajarMedia(mensaje) {
  if (!mensaje || !mensaje.crudo) throw new Error('No se pudo bajar el audio de WhatsApp.');
  return bajarAudioSesion(mensaje.crudo);
}

async function bajarDocumento(mensaje) {
  if (!mensaje || !mensaje.crudo) throw new Error('No se pudo bajar el PDF de WhatsApp.');
  return bajarDocumentoSesion(mensaje.crudo);
}

async function enviarTexto(telefono, texto) {
  await enviarTextoSesion(telefono, texto);
}

async function enviarAudio(telefono, buffer) {
  await enviarAudioSesion(telefono, buffer);
}

async function enviarDocumento(telefono, buffer, nombre) {
  await enviarDocumentoSesion(telefono, buffer, nombre);
}

module.exports = { bajarMedia, bajarDocumento, enviarTexto, enviarAudio, enviarDocumento };
