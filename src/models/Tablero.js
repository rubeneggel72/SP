const mongoose = require('mongoose');

const campoSchema = new mongoose.Schema(
  {
    nombre: String,
    valor: String,
  },
  { _id: false }
);

const tableroSchema = new mongoose.Schema(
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

tableroSchema.index({ nombreFold: 1 });
tableroSchema.index({ familiaFold: 1 });
tableroSchema.index({ modeloFold: 1 });

module.exports = mongoose.model('TableroPotencia', tableroSchema, 'tablerosPotencia');
