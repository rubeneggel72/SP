const mongoose = require('mongoose');

const valorHoraSchema = new mongoose.Schema(
  {
    ambito: { type: String, enum: ['indice', 'tercerizacion'], required: true },
    rol: {
      type: String,
      enum: ['torneria', 'armado', 'pintura', 'electricidad', 'montajeMecanico', 'montajeElectrico', 'puestaEnMarcha'],
      required: true,
    },
    valor: { type: Number, default: 0 },
  },
  { collection: 'Valores hora', timestamps: true }
);

valorHoraSchema.index({ ambito: 1, rol: 1 }, { unique: true });

module.exports = mongoose.model('ValorHora', valorHoraSchema);
