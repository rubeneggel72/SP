const mongoose = require('mongoose');

const capturaSchema = new mongoose.Schema(
  {
    tipo: { type: String, enum: ['remito', 'factura', 'cheque'], required: true },
    archivo: { type: String, required: true },
    ancho: { type: Number, default: 0 },
    alto: { type: Number, default: 0 },
    peso: { type: Number, default: 0 },
    usuarioId: { type: String, default: '' },
    usuario: { type: String, default: '' },
    razonSocial: { type: String, default: '' },
    cuit: { type: String, default: '' },
    numero: { type: String, default: '' },
    precio: { type: Number, default: null },
    moneda: { type: String, default: '' },
    lectura: { type: String, default: '' },
    lecturaError: { type: String, default: '' },
    texto: { type: String, default: '' },
  },
  { collection: 'Capturas', timestamps: true }
);

capturaSchema.index({ texto: 1 });
capturaSchema.index({ tipo: 1, createdAt: -1 });

module.exports = mongoose.model('Captura', capturaSchema);
