const mongoose = require('mongoose');

const botWhatsappInstruccionSchema = new mongoose.Schema(
  {
    usuarioId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    usuarioNombre: { type: String, default: '', trim: true },
    origen: { type: String, enum: ['whatsapp', 'nota', 'ejemplo', 'instrucciones'], default: 'whatsapp' },
    notaId: { type: mongoose.Schema.Types.ObjectId, ref: 'BotWhatsappNota', default: null },
    original: { type: String, default: '', trim: true, maxlength: 4000 },
    texto: { type: String, default: '', trim: true, maxlength: 2000 },
  },
  { timestamps: true, collection: 'BotWhatsappInstrucciones' }
);

botWhatsappInstruccionSchema.index({ usuarioNombre: 1, createdAt: 1 });

module.exports = mongoose.model('BotWhatsappInstruccion', botWhatsappInstruccionSchema);
