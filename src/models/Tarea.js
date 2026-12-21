const mongoose = require('mongoose');
const { baseProyectos } = require('../db');

const tareaSchema = new mongoose.Schema(
  {
    odooId: { type: Number, required: true, unique: true },
    nombre: { type: String, default: '' },
    proyectoId: { type: Number, default: null, index: true },
    etapaId: { type: Number, default: null, index: true },
    etapa: { type: String, default: '' },
    prioridad: { type: String, default: '0' },
    estado: { type: String, default: '' },
    responsable: { type: String, default: '' },
    responsableId: { type: Number, default: null },
    tieneAvatar: { type: Boolean, default: false },
    cliente: { type: String, default: '' },
    limite: { type: String, default: '' },
    orden: { type: Number, default: 0 },
    activo: { type: Boolean, default: true },
    texto: { type: String, default: '' },
  },
  { collection: 'Tareas', timestamps: true }
);

module.exports = baseProyectos().model('Tarea', tareaSchema);
