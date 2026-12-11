const mongoose = require('mongoose');

const registroSchema = new mongoose.Schema(
  {
    orden: { type: mongoose.Schema.Types.ObjectId, ref: 'OrdenManufactura', required: true },
    ordenReferencia: { type: String, default: '' },
    empleado: { type: mongoose.Schema.Types.ObjectId, ref: 'Empleado', required: true },
    empleadoNombre: { type: String, default: '' },
    precio: { type: Number, required: true },
    cotizacionDolar: { type: Number, default: null },
    fechaEstimada: { type: String, default: '' },
    fechaFinalizacion: { type: Date, default: null },
    estado: { type: String, required: true },
    nota: { type: String, default: '' },
    compraId: { type: Number, default: null },
    compraNumero: { type: String, default: '' },
    creadoPor: { type: String, default: '' },
  },
  { collection: 'Tercerizacion', timestamps: true }
);

registroSchema.index({ createdAt: -1 });
registroSchema.index({ orden: 1 });

module.exports = mongoose.model('RegistroTercerizacion', registroSchema);
