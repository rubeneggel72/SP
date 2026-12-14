const mongoose = require('mongoose');

const lineaSchema = new mongoose.Schema(
  {
    productoId: { type: Number, default: null },
    nombre: { type: String, default: '' },
    codigo: { type: String, default: '' },
    unidad: { type: String, default: '' },
    porUsar: { type: Number, default: 0 },
    descontada: { type: Number, default: 0 },
  },
  { _id: false }
);

const ordenSchema = new mongoose.Schema(
  {
    ordenId: { type: mongoose.Schema.Types.ObjectId, default: null },
    origen: { type: String, default: '' },
    referencia: { type: String, default: '' },
    cliente: { type: String, default: '' },
    titulo: { type: String, default: '' },
    fechaVenta: { type: Date, default: null },
    fechaEntrega: { type: Date, default: null },
    cantidad: { type: Number, default: 0 },
    parcial: { type: Boolean, default: false },
    productoId: { type: Number, default: null },
    producto: { type: String, default: '' },
    existenciaAntes: { type: Number, default: null },
    existenciaDespues: { type: Number, default: null },
    estado: { type: String, default: 'no-aprobado' },
    aprobadoNombre: { type: String, default: '' },
    aprobadoEn: { type: Date, default: null },
    lineas: { type: [lineaSchema], default: [] },
  },
  { collection: 'Ordenes Produccion a Deposito', timestamps: { createdAt: 'creadoEn', updatedAt: false } }
);

module.exports = mongoose.model('OrdenProduccionDeposito', ordenSchema);
