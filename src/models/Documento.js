const mongoose = require('mongoose');

const documentoSchema = new mongoose.Schema(
  {
    numero: { type: Number, required: true, unique: true },
    orden: { type: mongoose.Schema.Types.ObjectId, ref: 'OrdenManufactura', required: true, index: true },
    link: { type: String, default: '' },
    nombre: { type: String, default: '' },
    nota: { type: String, default: '' },
    rol: { type: String, default: '' },
    creadoPor: { type: String, default: '' },
    porcentaje: { type: Number, default: 0 },
    porcentajeCompras: { type: Number, default: 0 },
    porcentajeProduccion: { type: Number, default: 0 },
    porcentajeCalidad: { type: Number, default: 0 },
    porcentajeIngenieria: { type: Number, default: 0 },
    compras: { type: Boolean, default: false },
    produccion: { type: Boolean, default: false },
    calidad: { type: Boolean, default: false },
    ingenieria: { type: Boolean, default: false },
    textoFold: { type: String, default: '' },
  },
  { collection: 'Documentos', timestamps: true }
);

module.exports = mongoose.model('Documento', documentoSchema);
