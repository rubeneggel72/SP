const mongoose = require('mongoose');

const avisoRolSchema = new mongoose.Schema(
  {
    rol: { type: String, required: true, unique: true },
    tipos: { type: [String], default: [] },
  },
  { collection: 'Avisos por rol' }
);

module.exports = mongoose.model('AvisoRol', avisoRolSchema);
