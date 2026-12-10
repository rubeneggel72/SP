const mongoose = require('mongoose');

const compraForzadaSchema = new mongoose.Schema(
  {
    ventaId: { type: Number, required: true, index: true },
    ventaNumero: { type: String, default: '' },
    lineaId: { type: Number, default: null },
    productoId: { type: Number, required: true },
    producto: { type: String, default: '' },
    cantidad: { type: Number, required: true },
    urgente: { type: Boolean, default: false },
    volcada: { type: Boolean, default: false },
    compraId: { type: Number, default: null },
    lineaCompraId: { type: Number, default: null },
    usuarioId: { type: String, default: '' },
    usuario: { type: String, default: '' },
  },
  { collection: 'Compras forzadas', timestamps: true }
);

module.exports = mongoose.model('CompraForzada', compraForzadaSchema);
