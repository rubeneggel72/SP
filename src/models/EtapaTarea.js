const mongoose = require('mongoose');
const { baseProyectos } = require('../db');

const etapaTareaSchema = new mongoose.Schema(
  {
    odooId: { type: Number, required: true, unique: true },
    nombre: { type: String, default: '' },
    secuencia: { type: Number, default: 0 },
    plegada: { type: Boolean, default: false },
    proyectoIds: { type: [Number], default: [] },
  },
  { collection: 'Etapas de tarea', timestamps: true }
);

module.exports = baseProyectos().model('EtapaTarea', etapaTareaSchema);
