const mongoose = require('mongoose');

const botWhatsappNotaSchema = new mongoose.Schema(
  {
    tipo: { type: String, enum: ['nota', 'ejemplo'], default: 'nota' },
    titulo: { type: String, default: '', trim: true, maxlength: 120 },
    texto: { type: String, default: '', trim: true, maxlength: 2000 },
    respuesta: { type: String, default: '', trim: true, maxlength: 2000 },
  },
  { timestamps: true, collection: 'BotWhatsappNotas' }
);

module.exports = mongoose.model('BotWhatsappNota', botWhatsappNotaSchema);
