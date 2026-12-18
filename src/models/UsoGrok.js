const mongoose = require('mongoose');

const usoGrokSchema = new mongoose.Schema(
  {
    clave: { type: String, required: true, unique: true },
    llamadas: { type: Number, default: 0 },
    tokensEntrada: { type: Number, default: 0 },
    tokensSalida: { type: Number, default: 0 },
    tokens: { type: Number, default: 0 },
    ticks: { type: Number, default: 0 },
    cargadoTicks: { type: Number, default: null },
  },
  { collection: 'UsoGrok' }
);

module.exports = mongoose.model('UsoGrok', usoGrokSchema);
