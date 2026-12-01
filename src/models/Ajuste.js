const mongoose = require('mongoose');

const ajusteSchema = new mongoose.Schema(
  {
    clave: { type: String, required: true, unique: true },
    valor: { type: String, default: '' },
  },
  { collection: 'Ajustes' }
);

module.exports = mongoose.model('Ajuste', ajusteSchema);
