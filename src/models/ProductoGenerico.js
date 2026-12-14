const mongoose = require('mongoose');

const productoGenericoSchema = new mongoose.Schema(
  {
    productoId: { type: Number, required: true, unique: true },
    nombre: { type: String, default: '' },
  },
  { collection: 'Productos genericos' }
);

module.exports = mongoose.model('ProductoGenerico', productoGenericoSchema);
