const mongoose = require('mongoose');

const itemSchema = new mongoose.Schema({
  producto: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
  cantidad: { type: Number, default: 1 },
  precioVenta: { type: Number, default: null },
  modelo: { type: String, default: '' },
  nombre: { type: String, default: '' },
  familia: { type: String, default: '' },
  precioEst: { type: Number, default: null },
  descripcion: { type: String, default: '' },
});

const quoteSchema = new mongoose.Schema(
  {
    titulo: { type: String, default: 'Nueva cotización', trim: true },
    numero: { type: String, default: '', trim: true },
    cliente: { type: String, default: '', trim: true },
    nota: { type: String, default: '', trim: true },
    odooId: { type: Number, default: null },
    odooNombre: { type: String, default: '' },
    usuario: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    items: { type: [itemSchema], default: [] },
  },
  { timestamps: true }
);

quoteSchema.index({ usuario: 1, createdAt: -1 });

module.exports = mongoose.model('Quote', quoteSchema);
