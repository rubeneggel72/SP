const mongoose = require('mongoose');

const comprobanteSchema = new mongoose.Schema(
  {
    empresa: { type: String, required: true },
    tipo: { type: String, required: true },
    fecha: { type: String, required: true },
    fechaOrden: { type: Date, required: true },
    tipoComprobante: { type: String, default: '' },
    puntoVenta: { type: String, default: '' },
    numero: { type: String, default: '' },
    comprobante: { type: String, default: '' },
    cuit: { type: String, default: '' },
    razonSocial: { type: String, default: '' },
    tipoCodigo: { type: String, default: '' },
    codigoAutorizacion: { type: String, default: '' },
    netoGravado: { type: Number, default: null },
    netoNoGravado: { type: Number, default: null },
    opExentas: { type: Number, default: null },
    otrosTributos: { type: Number, default: null },
    totalIva: { type: Number, default: null },
    total: { type: Number, default: null },
    clave: { type: String, required: true, unique: true },
  },
  { collection: 'ComprobantesArca', timestamps: true }
);

comprobanteSchema.index({ empresa: 1, tipo: 1, fechaOrden: -1 });

module.exports = mongoose.model('ComprobanteArca', comprobanteSchema);
