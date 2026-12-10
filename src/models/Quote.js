const mongoose = require('mongoose');

const itemSchema = new mongoose.Schema({
  producto: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
  cantidad: { type: Number, default: 1 },
  precioVenta: { type: Number, default: null },
  modelo: { type: String, default: '' },
  nombre: { type: String, default: '' },
  familia: { type: String, default: '' },
  precioEst: { type: Number, default: null },
  descripcion: { type: String, default: '' },
  dMontaje: { type: Number, default: null },
  opMontaje: { type: Number, default: null },
  automatico: { type: String, default: '' },
  precioManual: { type: Boolean, default: false },
});

const electricoSchema = new mongoose.Schema({
  item: { type: mongoose.Schema.Types.ObjectId, default: null },
  orden: { type: Number, default: 0 },
  cantidad: { type: Number, default: 1 },
  nombre: { type: String, default: '' },
  potencia: { type: String, default: '' },
  variador: { type: Boolean, default: false },
  arranqueSuave: { type: Boolean, default: false },
  largoCable: { type: Number, default: 40 },
  cantCables: { type: Number, default: null },
  manual: { type: Boolean, default: false },
  costoArrancador: { type: Number, default: null },
  costoCable: { type: Number, default: null },
});

const sensorSchema = new mongoose.Schema({
  item: { type: mongoose.Schema.Types.ObjectId, default: null },
  orden: { type: Number, default: 0 },
  grupo: { type: String, default: '' },
  sensorId: { type: String, default: '' },
  cantidad: { type: Number, default: 1 },
  nombre: { type: String, default: '' },
  sap: { type: String, default: '' },
  largoCable: { type: Number, default: 40 },
  cantCables: { type: Number, default: null },
  costoMat: { type: Number, default: null },
  costoCable: { type: Number, default: null },
});

const quoteSchema = new mongoose.Schema(
  {
    empresa: { type: String, default: 'ec' },
    titulo: { type: String, default: 'Nueva cotización', trim: true },
    numero: { type: String, default: '', trim: true },
    cliente: { type: String, default: '', trim: true },
    nota: { type: String, default: '', trim: true },
    montajeMecanico: { type: Boolean, default: false },
    montajeElectrico: { type: Boolean, default: false },
    cablesMontaje: { type: Boolean, default: false },
    tablerosPotencia: { type: Boolean, default: false },
    tableroHmi: { type: Boolean, default: false },
    plc: { type: Boolean, default: false },
    scada: { type: Boolean, default: false },
    ceroVelocidad: { type: Boolean, default: false },
    odooId: { type: Number, default: null },
    odooNombre: { type: String, default: '' },
    usuario: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    items: { type: [itemSchema], default: [] },
    electricos: { type: [electricoSchema], default: [] },
    sensores: { type: [sensorSchema], default: [] },
  },
  { timestamps: true }
);

quoteSchema.index({ usuario: 1, createdAt: -1 });

module.exports = mongoose.model('Quote', quoteSchema);
