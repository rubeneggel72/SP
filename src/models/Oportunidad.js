const mongoose = require('mongoose');
const { baseCrm } = require('../db');

const oportunidadSchema = new mongoose.Schema(
  {
    odooId: { type: Number, required: true, unique: true },
    nombre: { type: String, default: '' },
    cliente: { type: String, default: '' },
    clienteId: { type: Number, default: null },
    contacto: { type: String, default: '' },
    empresa: { type: String, default: '' },
    ingreso: { type: Number, default: 0 },
    probabilidad: { type: Number, default: 0 },
    moneda: { type: String, default: '' },
    etapaId: { type: Number, default: null, index: true },
    etapa: { type: String, default: '' },
    ganada: { type: Boolean, default: false },
    vendedor: { type: String, default: '' },
    vendedorId: { type: Number, default: null },
    tieneAvatar: { type: Boolean, default: false },
    prioridad: { type: String, default: '0' },
    actividad: { type: String, default: '' },
    etiquetas: { type: [mongoose.Schema.Types.Mixed], default: [] },
    email: { type: String, default: '' },
    telefono: { type: String, default: '' },
    activo: { type: Boolean, default: true },
    texto: { type: String, default: '' },
  },
  { collection: 'Oportunidades', timestamps: true }
);

module.exports = baseCrm().model('Oportunidad', oportunidadSchema);
