const mongoose = require('mongoose');

const conversacionSchema = new mongoose.Schema(
  {
    clave: { type: String, required: true, unique: true },
    tipo: { type: String, enum: ['sector', 'directo'], required: true },
    sector: { type: String, default: '' },
    participantes: { type: [mongoose.Schema.Types.ObjectId], ref: 'User', default: [] },
    ultimo: { type: String, default: '' },
    ultimoEn: { type: Date, default: null },
  },
  { collection: 'Conversaciones', timestamps: true }
);

module.exports = mongoose.model('Conversacion', conversacionSchema);
