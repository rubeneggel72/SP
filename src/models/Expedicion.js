const mongoose = require('mongoose');

const productoSchema = new mongoose.Schema(
  {
    lineaId: { type: Number, default: null },
    productoId: { type: Number, default: null },
    producto: { type: String, default: '' },
    detalle: { type: String, default: '' },
    cantidad: { type: Number, default: 0 },
  },
  { _id: false }
);

const entregaSchema = new mongoose.Schema(
  {
    lineaId: { type: Number, required: true },
    productoId: { type: Number, default: null },
    hijo: { type: Boolean, default: false },
    devolucion: { type: Boolean, default: false },
    cantidad: { type: Number, required: true },
    fecha: { type: Date, default: Date.now },
  },
  { _id: false }
);

const expedicionSchema = new mongoose.Schema(
  {
    ventaId: { type: Number, required: true, unique: true },
    numero: { type: String, default: '' },
    cliente: { type: String, default: '' },
    titulo: { type: String, default: '' },
    vendedor: { type: String, default: '' },
    empresa: { type: String, default: 'ec' },
    fecha: { type: Date, default: null },
    entrega: { type: Date, default: null },
    productos: { type: [productoSchema], default: [] },
    entregas: { type: [entregaSchema], default: [] },
    texto: { type: String, default: '' },
  },
  { collection: 'Expediciones', timestamps: true }
);

module.exports = mongoose.model('Expedicion', expedicionSchema);
