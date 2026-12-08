const mongoose = require('mongoose');

const campoSchema = new mongoose.Schema(
  {
    nombre: String,
    valor: String,
  },
  { _id: false }
);

const sensorSchema = new mongoose.Schema(
  {
    codigo: { type: String, required: true, unique: true },
    modelo: { type: String, default: '' },
    nombre: { type: String, default: '' },
    familia: { type: String, default: '' },
    precioEst: { type: Number, default: null },
    descripcion: { type: String, default: '' },
    campos: { type: [campoSchema], default: [] },
    modeloFold: { type: String, default: '' },
    nombreFold: { type: String, default: '' },
    familiaFold: { type: String, default: '' },
  },
  { timestamps: true }
);

sensorSchema.index({ nombreFold: 1 });
sensorSchema.index({ familiaFold: 1 });
sensorSchema.index({ modeloFold: 1 });

module.exports = mongoose.model('Sensor', sensorSchema, 'sensoresSolenoides');
