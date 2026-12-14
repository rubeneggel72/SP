const mongoose = require('mongoose');

const lineaSchema = new mongoose.Schema(
  {
    lineaId: { type: Number, required: true },
    productoId: { type: Number, required: true },
    usado: { type: Number, default: 0 },
  },
  { _id: false }
);

const listaSchema = new mongoose.Schema(
  {
    bomId: { type: Number, required: true, unique: true },
    numero: { type: Number, unique: true, sparse: true },
    nombre: { type: String, default: '' },
    productoId: { type: Number, required: true },
    orden: { type: Number, default: 0 },
    lineas: { type: [lineaSchema], default: [] },
  },
  { collection: 'Listas de material' }
);

listaSchema.index({ productoId: 1, orden: 1 });

module.exports = mongoose.model('ListaMaterial', listaSchema);
