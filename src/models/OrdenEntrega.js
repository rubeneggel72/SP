const mongoose = require('mongoose');

const ordenEntregaSchema = new mongoose.Schema(
  {
    seq: { type: Number, required: true, unique: true },
    numero: { type: String, required: true, unique: true },
    ventaId: { type: Number, required: true, index: true },
    ventaNumero: { type: String, default: '' },
    cliente: { type: String, default: '' },
    clienteId: { type: Number, default: null },
    lineaId: { type: Number, required: true },
    productoId: { type: Number, default: null },
    producto: { type: String, default: '' },
    cantidad: { type: Number, required: true },
    fecha: { type: Date, default: Date.now },
  },
  { collection: 'Ordenes de entrega', timestamps: true }
);

module.exports = mongoose.model('OrdenEntrega', ordenEntregaSchema);
