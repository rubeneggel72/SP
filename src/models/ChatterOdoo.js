const mongoose = require('mongoose');

const chatterSchema = new mongoose.Schema(
  {
    odooId: { type: Number, required: true },
    modelo: { type: String, required: true },
    documento: { type: Number, required: true },
    tipo: { type: String, default: 'mensaje' },
    texto: { type: String, default: '' },
    cambios: { type: [String], default: [] },
    nombre: { type: String, default: '' },
    fecha: { type: String, default: '' },
    dueno: { type: String, default: '' },
  },
  { collection: 'Chatter', timestamps: true }
);

chatterSchema.index({ modelo: 1, documento: 1, odooId: 1 }, { unique: true });

module.exports = mongoose.model('ChatterOdoo', chatterSchema);
