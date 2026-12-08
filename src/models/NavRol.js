const mongoose = require('mongoose');

const navRolSchema = new mongoose.Schema(
  {
    rol: { type: String, required: true, unique: true },
    secciones: { type: [String], default: [] },
  },
  { collection: 'Visibilidad del menú' }
);

module.exports = mongoose.model('NavRol', navRolSchema);
