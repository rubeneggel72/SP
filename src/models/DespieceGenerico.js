const mongoose = require('mongoose');

const lineaSchema = new mongoose.Schema(
  {
    productoId: { type: Number, required: true },
    nombre: { type: String, default: '' },
    cantidad: { type: Number, default: 0 },
    descripcion: { type: String, default: '' },
    autorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    autorNombre: { type: String, default: '' },
    autorAvatar: { type: String, default: '' },
    ordenOdooId: { type: Number, default: null },
    marca: { type: String, enum: ['', 'fap', 'stk', 'rv'], default: '' },
  },
  { _id: false }
);

const despieceSchema = new mongoose.Schema(
  {
    ventaId: { type: Number, required: true },
    lineaId: { type: Number, required: true },
    lineas: { type: [lineaSchema], default: [] },
  },
  { collection: 'Despieces genericos' }
);

despieceSchema.index({ ventaId: 1, lineaId: 1 }, { unique: true });

module.exports = mongoose.model('DespieceGenerico', despieceSchema);
