const mongoose = require('mongoose');

const botWhatsappMensajeSchema = new mongoose.Schema(
  {
    clave: { type: String, required: true, unique: true },
    telefonoCanon: { type: String, required: true, index: true },
    usuarioId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    usuarioNombre: { type: String, default: '' },
    direccion: { type: String, enum: ['recibido', 'enviado'], required: true },
    texto: { type: String, default: '' },
    tokens: { type: Number, default: null },
    en: { type: Date, default: Date.now, index: true },
  },
  { collection: 'BotWhatsappMensajes' }
);

module.exports = mongoose.model('BotWhatsappMensaje', botWhatsappMensajeSchema);
