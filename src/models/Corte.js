const mongoose = require('mongoose');

const corteSchema = new mongoose.Schema(
  {
    numero: { type: Number, required: true, unique: true },
    orden: { type: mongoose.Schema.Types.ObjectId, ref: 'OrdenManufactura', required: true, index: true },
    link: { type: String, default: '' },
    nombre: { type: String, default: '' },
    cantidad: { type: Number, default: 1 },
    cantidadRecibida: { type: Number, default: null },
    fechaEsperada: { type: Date, default: null },
    proveedor: { type: String, default: '' },
    ordenCompra: { type: String, default: '' },
    confirmada: { type: Boolean, default: null },
    fechaCompra: { type: Date, default: null },
    nota: { type: String, default: '' },
    textoFold: { type: String, default: '' },
    autor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { collection: 'Cortes', timestamps: true }
);

module.exports = mongoose.model('Corte', corteSchema);
