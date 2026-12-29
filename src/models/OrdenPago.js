const mongoose = require('mongoose');

const facturaSchema = new mongoose.Schema(
  {
    numero: { type: String, default: '' },
    tipo: { type: String, default: '' },
    fecha: { type: String, default: '' },
    total: { type: Number, default: 0 },
    aplicado: { type: Number, default: 0 },
    saldoAnterior: { type: Number, default: 0 },
    estePago: { type: Number, default: 0 },
    saldo: { type: Number, default: 0 },
    aplicar: { type: Boolean, default: false },
  },
  { _id: false }
);

const medioSchema = new mongoose.Schema(
  {
    medioPago: { type: String, default: '' },
    origenFondo: { type: String, default: '' },
    numero: { type: String, default: '' },
    fecha: { type: String, default: '' },
    importe: { type: Number, default: 0 },
  },
  { _id: false }
);

const ordenPagoSchema = new mongoose.Schema(
  {
    contacto: { type: String, default: '', index: true },
    puntoOp: { type: String, default: '' },
    numeroOp: { type: String, default: '' },
    fechaPago: { type: String, default: '' },
    estadoPago: { type: String, default: 'Aprobado' },
    descripcion: { type: String, default: '' },
    retGanancias: { type: String, default: '' },
    retGananciasEtiqueta: { type: String, default: '' },
    retGananciasImporte: { type: Number, default: 0 },
    retIibb: { type: Number, default: 0 },
    anticipo: { type: Number, default: 0 },
    descuentos: { type: Number, default: 0 },
    intereses: { type: Number, default: 0 },
    diferenciaCambio: { type: Number, default: 0 },
    totalEstePago: { type: Number, default: 0 },
    saldoFacturas: { type: Number, default: 0 },
    totalPagar: { type: Number, default: 0 },
    totalPagado: { type: Number, default: 0 },
    facturas: { type: [facturaSchema], default: [] },
    medios: { type: [medioSchema], default: [] },
    estado: { type: String, default: 'borrador', index: true },
    usuario: { type: String, default: '' },
  },
  { collection: 'OrdenesPago', timestamps: true }
);

module.exports = mongoose.model('OrdenPago', ordenPagoSchema);
