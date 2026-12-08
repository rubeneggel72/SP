const mongoose = require('mongoose');

const tableroOdooSchema = new mongoose.Schema(
  {
    odooId: { type: Number, required: true, unique: true },
    nombre: { type: String, default: '' },
    grupo: { type: String, default: '' },
    grupoId: { type: Number, default: null },
    secuencia: { type: Number, default: 0 },
    datos: { type: String, default: '' },
  },
  { collection: 'Tableros de Odoo', timestamps: true }
);

module.exports = mongoose.model('TableroOdoo', tableroOdooSchema);
