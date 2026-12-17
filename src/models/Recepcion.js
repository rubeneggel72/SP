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

const movimientoSchema = new mongoose.Schema(
  {
    lineaId: { type: Number, required: true },
    productoId: { type: Number, default: null },
    cantidad: { type: Number, required: true },
    fecha: { type: Date, default: Date.now },
  },
  { _id: false }
);

const recepcionSchema = new mongoose.Schema(
  {
    compraId: { type: Number, required: true, unique: true },
    numero: { type: String, default: '' },
    proveedor: { type: String, default: '' },
    titulo: { type: String, default: '' },
    comprador: { type: String, default: '' },
    empresa: { type: String, default: 'ec' },
    fecha: { type: Date, default: null },
    llegada: { type: Date, default: null },
    productos: { type: [productoSchema], default: [] },
    recepciones: { type: [movimientoSchema], default: [] },
    texto: { type: String, default: '' },
  },
  { collection: 'Recepciones', timestamps: true }
);

module.exports = mongoose.model('Recepcion', recepcionSchema);
