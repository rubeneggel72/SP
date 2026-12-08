const mongoose = require('mongoose');
const { baseProyectos } = require('../db');

const etapaProyectoSchema = new mongoose.Schema(
  {
    odooId: { type: Number, required: true, unique: true },
    nombre: { type: String, default: '' },
    secuencia: { type: Number, default: 0 },
    plegada: { type: Boolean, default: false },
  },
  { collection: 'Etapas', timestamps: true }
);

module.exports = baseProyectos().model('EtapaProyecto', etapaProyectoSchema);
