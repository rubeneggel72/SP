const mongoose = require('mongoose');

const notificacionSchema = new mongoose.Schema(
  {
    tipo: { type: String, default: 'corte' },
    destinatario: { type: String, required: true, index: true },
    autor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    autorEmail: { type: String, default: '' },
    autorNombre: { type: String, default: '' },
    autorAvatar: { type: String, default: '' },
    titulo: { type: String, default: '' },
    orden: { type: mongoose.Schema.Types.ObjectId, ref: 'OrdenManufactura' },
    corte: { type: mongoose.Schema.Types.ObjectId, ref: 'Corte' },
    documento: { type: mongoose.Schema.Types.ObjectId, ref: 'Documento' },
    compraId: { type: Number, default: null },
    ventaId: { type: Number, default: null },
    leida: { type: Boolean, default: false },
    enCampana: { type: Boolean, default: true },
  },
  { collection: 'Notificaciones', timestamps: true }
);

module.exports = mongoose.model('Notificacion', notificacionSchema);
