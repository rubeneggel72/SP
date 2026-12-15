const mongoose = require('mongoose');

const lineaSchema = new mongoose.Schema(
  {
    moveId: { type: Number, default: null },
    productoId: { type: Number, default: null },
    codigo: { type: String, default: '' },
    producto: { type: String, default: '' },
    pedido: { type: Number, default: 0 },
    recibida: { type: Number, default: 0 },
    cantidad: { type: Number, default: 0 },
    unidad: { type: String, default: '' },
  },
  { _id: false }
);

const operacionSchema = new mongoose.Schema(
  {
    odooId: { type: Number, required: true, unique: true },
    tipo: { type: String, enum: ['incoming', 'outgoing'], index: true },
    numero: { type: String, default: '' },
    contacto: { type: String, default: '' },
    contactoId: { type: Number, default: null },
    almacenId: { type: Number, default: null, index: true },
    almacen: { type: String, default: '' },
    origen: { type: String, default: '' },
    estado: { type: String, default: '' },
    fecha: { type: String, default: '' },
    lineas: { type: [lineaSchema], default: [] },
    activo: { type: Boolean, default: true },
    texto: { type: String, default: '' },
  },
  { collection: 'Operaciones' }
);

operacionSchema.index({ texto: 1 });

module.exports = mongoose.model('OperacionStock', operacionSchema);
