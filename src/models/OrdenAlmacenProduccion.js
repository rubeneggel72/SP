const mongoose = require('mongoose');

const lineaSchema = new mongoose.Schema(
  {
    productoId: { type: Number, default: null },
    nombre: { type: String, default: '' },
    codigo: { type: String, default: '' },
    unidad: { type: String, default: '' },
    porUsar: { type: Number, default: 0 },
    entregada: { type: Number, default: 0 },
    existenciaAntes: { type: Number, default: null },
    existenciaDespues: { type: Number, default: null },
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
    producto: { type: String, default: '' },
    lineas: { type: [lineaSchema], default: [] },
    devolucion: { type: Boolean, default: false },
    descontado: { type: Boolean, default: false },
    estado: { type: String, default: 'no-aprobado' },
    aprobadoNombre: { type: String, default: '' },
    aprobadoEn: { type: Date, default: null },
  },
  { collection: 'Ordenes Almacen a Produccion', timestamps: { createdAt: 'creadoEn', updatedAt: false } }
);

module.exports = mongoose.model('OrdenAlmacenProduccion', ordenSchema);
