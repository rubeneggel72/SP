const mongoose = require('mongoose');

const movimientoSchema = new mongoose.Schema(
  {
    odooId: { type: Number, required: true, unique: true },
    numero: { type: String, default: '' },
    tipo: { type: String, default: '', index: true },
    tipoEtiqueta: { type: String, default: '' },
    estado: { type: String, default: '', index: true },
    estadoEtiqueta: { type: String, default: '' },
    estadoClase: { type: String, default: '' },
    pago: { type: String, default: '' },
    pagoEtiqueta: { type: String, default: '' },
    pagoClase: { type: String, default: '' },
    contacto: { type: String, default: '' },
    contactoId: { type: Number, default: null },
    diario: { type: String, default: '' },
    diarioId: { type: Number, default: null },
    fecha: { type: Date, default: null },
    vencimiento: { type: Date, default: null },
    referencia: { type: String, default: '' },
    origen: { type: String, default: '' },
    total: { type: Number, default: null },
    residual: { type: Number, default: null },
    moneda: { type: String, default: '' },
    notas: { type: String, default: '' },
    texto: { type: String, default: '' },
    lineas: { type: [mongoose.Schema.Types.Mixed], default: [] },
  },
  { collection: 'Contabilidad', timestamps: true }
);

module.exports = mongoose.model('MovimientoContable', movimientoSchema);
