const mongoose = require('mongoose');

const compradorSchema = new mongoose.Schema(
  {
    odooId: { type: Number, required: true, unique: true },
    nombre: { type: String, default: '' },
    avatar: { type: Buffer, default: null },
  },
  { collection: 'Compradores', timestamps: true }
);

module.exports = mongoose.model('Comprador', compradorSchema);
