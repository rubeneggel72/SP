const mongoose = require('mongoose');

const botWhatsappNumeroSchema = new mongoose.Schema(
  {
    telefono: { type: String, required: true, trim: true },
    telefonoCanon: { type: String, required: true, unique: true },
    usuarioId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    activo: { type: Boolean, default: true },
  },
  { timestamps: true, collection: 'BotWhatsappNumeros' }
);

module.exports = mongoose.model('BotWhatsappNumero', botWhatsappNumeroSchema);
