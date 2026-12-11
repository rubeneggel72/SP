const mongoose = require('mongoose');

const plantillaSchema = new mongoose.Schema(
  {
    clave: { type: String, required: true, unique: true },
    pdf: Buffer,
    pdfNombre: { type: String, default: '' },
    logo: Buffer,
    logoTipo: { type: String, default: '' },
  },
  { collection: 'Plantillas' }
);

module.exports = mongoose.model('PlantillaPdf', plantillaSchema);
