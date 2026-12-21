const mongoose = require('mongoose');

const botWhatsappCharlaSchema = new mongoose.Schema(
  {
    telefonoCanon: { type: String, required: true, unique: true },
    mensajes: {
      type: [{
        rol: { type: String, enum: ['user', 'assistant'], required: true },
        texto: { type: String, default: '' },
        en: { type: Date, default: Date.now },
      }],
      default: [],
    },
    pendiente: { type: mongoose.Schema.Types.Mixed, default: null },
    vistos: { type: [String], default: [] },
  },
  { timestamps: true, collection: 'BotWhatsappCharlas' }
);

module.exports = mongoose.model('BotWhatsappCharla', botWhatsappCharlaSchema);
