const mongoose = require('mongoose');

const actividadSchema = new mongoose.Schema(
  {
    quote: { type: mongoose.Schema.Types.ObjectId, ref: 'Quote', index: true },
    venta: { type: Number, index: true },
    tipo: { type: String, enum: ['mensaje', 'nota', 'cambio'], required: true },
    texto: { type: String, default: '', maxlength: 5000 },
    cambios: [{ texto: { type: String, maxlength: 300 } }],
    usuario: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

actividadSchema.index({ quote: 1, createdAt: -1 });
actividadSchema.index({ venta: 1, createdAt: -1 });
actividadSchema.pre('validate', function validarDestino(next) {
  if (!this.quote && !this.venta) return next(new Error('La actividad necesita una cotización o una venta.'));
  return next();
});

module.exports = mongoose.model('ActividadCotizacion', actividadSchema);
