const mongoose = require('mongoose');

const lineaSchema = new mongoose.Schema(
  {
    productoId: { type: Number, required: true },
    codigo: { type: String, default: '' },
    nombre: { type: String, default: '' },
    unidad: { type: String, default: '' },
    cantidad: { type: Number, default: 1 },
  },
  { _id: false }
);

const manufacturaSchema = new mongoose.Schema(
  {
    productoId: { type: Number, required: true },
    nombre: { type: String, default: '' },
    cantidad: { type: Number, default: 0 },
    odooId: { type: Number, default: null },
    referencia: { type: String, default: '' },
    descontado: { type: Boolean, default: false },
    cantidadDevuelta: { type: Number, default: 0 },
  },
  { _id: false }
);

const ordenRetrabajoSchema = new mongoose.Schema(
  {
    secuencia: { type: Number, required: true, unique: true },
    numero: { type: String, required: true, unique: true },
    estado: { type: String, enum: ['confeccion', 'aprobada', 'borrador'], default: 'confeccion' },
    descripcion: { type: String, default: '' },
    lineas: { type: [lineaSchema], default: [] },
    manufacturas: { type: [manufacturaSchema], default: [] },
    manufacturaOdooId: { type: Number, default: null },
    manufacturaRef: { type: String, default: '' },
    texto: { type: String, default: '' },
  },
  { timestamps: true, collection: 'Ordenes de retrabajo' }
);

module.exports = mongoose.model('OrdenRetrabajo', ordenRetrabajoSchema);
