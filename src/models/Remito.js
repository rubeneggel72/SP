const mongoose = require('mongoose');

const productoSchema = new mongoose.Schema(
  {
    productoId: { type: Number, default: null },
    producto: { type: String, default: '' },
    detalle: { type: String, default: '' },
    cantidad: { type: Number, required: true },
  },
  { _id: false }
);

const remitoSchema = new mongoose.Schema(
  {
    empresa: { type: String, default: 'ec' },
    seq: { type: Number, required: true },
    numero: { type: String, required: true },
    ventaId: { type: Number, default: null },
    ventaNumero: { type: String, default: '' },
    cliente: { type: String, default: '' },
    titulo: { type: String, default: '' },
    vendedor: { type: String, default: '' },
    productos: { type: [productoSchema], default: [] },
    fecha: { type: Date, default: Date.now },
    texto: { type: String, default: '' },
  },
  { collection: 'Remitos', timestamps: true }
);

remitoSchema.index({ empresa: 1, seq: 1 }, { unique: true });

module.exports = mongoose.model('Remito', remitoSchema);
