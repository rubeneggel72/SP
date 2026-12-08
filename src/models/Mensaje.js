const mongoose = require('mongoose');

const mensajeSchema = new mongoose.Schema(
  {
    conversacion: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversacion', required: true, index: true },
    autor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    texto: { type: String, required: true, maxlength: 2000 },
  },
  { collection: 'Mensajes', timestamps: true }
);

mensajeSchema.index({ conversacion: 1, createdAt: 1 });

module.exports = mongoose.model('Mensaje', mensajeSchema);
