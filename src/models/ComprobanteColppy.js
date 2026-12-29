const mongoose = require('mongoose');

const comprobanteSchema = new mongoose.Schema(
  {
    empresa: { type: String, required: true },
    tipo: { type: String, default: 'recibidas' },
    idEmpresa: { type: String, required: true },
    idFactura: { type: String, required: true },
    idProveedor: { type: String, default: '' },
    idCliente: { type: String, default: '' },
    fecha: { type: String, required: true },
    fechaOrden: { type: Date, required: true },
    tipoComprobante: { type: String, default: '' },
    comprobante: { type: String, default: '' },
    cuit: { type: String, default: '' },
    razonSocial: { type: String, default: '' },
    neto: { type: Number, default: null },
    iva: { type: Number, default: null },
    ivas: {
      type: [{
        alicuota: { type: Number, default: null },
        neto: { type: Number, default: null },
        importe: { type: Number, default: null },
      }],
      default: [],
    },
    ivasBuscados: { type: Boolean, default: false },
    percepcionIibb: { type: Number, default: null },
    percepcionIva: { type: Number, default: null },
    total: { type: Number, default: null },
    clave: { type: String, required: true, unique: true },
  },
  { collection: 'ComprobantesColppy', timestamps: true }
);

comprobanteSchema.index({ empresa: 1, tipo: 1, fechaOrden: -1 });
comprobanteSchema.index({ cuit: 1, comprobante: 1 });

module.exports = mongoose.model('ComprobanteColppy', comprobanteSchema);
