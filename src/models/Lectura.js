const mongoose = require('mongoose');

const lecturaSchema = new mongoose.Schema(
  {
    usuario: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    conversacion: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversacion', required: true },
    leidoEn: { type: Date, default: () => new Date() },
  },
  { collection: 'Lecturas' }
);

lecturaSchema.index({ usuario: 1, conversacion: 1 }, { unique: true });

module.exports = mongoose.model('Lectura', lecturaSchema);
