const mongoose = require('mongoose');
const { baseCrm } = require('../db');

const etapaCrmSchema = new mongoose.Schema(
  {
    odooId: { type: Number, required: true, unique: true },
    nombre: { type: String, default: '' },
    secuencia: { type: Number, default: 0 },
    ganada: { type: Boolean, default: false },
  },
  { collection: 'Etapas CRM', timestamps: true }
);

module.exports = baseCrm().model('EtapaCrm', etapaCrmSchema);
