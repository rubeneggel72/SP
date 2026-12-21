const mongoose = require('mongoose');

const adjuntoSchema = new mongoose.Schema(
  {
    quote: { type: mongoose.Schema.Types.ObjectId, ref: 'Quote', required: true, index: true },
    nombre: { type: String, required: true, maxlength: 180 },
    tipo: { type: String, default: 'application/octet-stream' },
    peso: { type: Number, default: 0 },
    archivo: { type: String, required: true },
    usuario: { type: String, default: '' },
  },
  { timestamps: true }
);

adjuntoSchema.index({ quote: 1, createdAt: -1 });

module.exports = mongoose.model('AdjuntoCotizacion', adjuntoSchema);
