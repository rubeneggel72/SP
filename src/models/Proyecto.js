const mongoose = require('mongoose');
const { baseProyectos } = require('../db');

const proyectoSchema = new mongoose.Schema(
  {
    odooId: { type: Number, required: true, unique: true },
    nombre: { type: String, default: '' },
    cliente: { type: String, default: '' },
    clienteId: { type: Number, default: null },
    responsable: { type: String, default: '' },
    responsableId: { type: Number, default: null },
    tieneAvatar: { type: Boolean, default: false },
    etapaId: { type: Number, default: null, index: true },
    etapa: { type: String, default: '' },
    tareas: { type: Number, default: 0 },
    abiertas: { type: Number, default: 0 },
    inicio: { type: String, default: '' },
    fin: { type: String, default: '' },
    estado: { type: String, default: '' },
    orden: { type: Number, default: 0 },
    activo: { type: Boolean, default: true },
    deOrden: { type: Boolean, default: false },
    mostrar: { type: Boolean, default: false },
    texto: { type: String, default: '' },
  },
  { collection: 'Proyectos', timestamps: true }
);

module.exports = baseProyectos().model('Proyecto', proyectoSchema);
