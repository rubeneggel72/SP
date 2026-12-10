const mongoose = require('mongoose');

const almacenSchema = new mongoose.Schema(
  {
    odooId: { type: Number, required: true, unique: true },
    nombre: { type: String, default: '' },
    codigo: { type: String, default: '' },
    recepcionTipoId: { type: Number, default: null },
    entregaTipoId: { type: Number, default: null },
    recepcionOrigenId: { type: Number, default: null },
    recepcionDestinoId: { type: Number, default: null },
    entregaOrigenId: { type: Number, default: null },
    entregaDestinoId: { type: Number, default: null },
  },
  { collection: 'Almacenes' }
);

module.exports = mongoose.model('AlmacenStock', almacenSchema);
