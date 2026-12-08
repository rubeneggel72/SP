const mongoose = require('mongoose');

const contactoSchema = new mongoose.Schema(
  {
    odooId: { type: Number, required: true, unique: true },
    nombre: { type: String, default: '' },
    esEmpresa: { type: Boolean, default: false },
    tipo: { type: String, default: '' },
    tipoEtiqueta: { type: String, default: '' },
    empresa: { type: String, default: '' },
    empresaId: { type: Number, default: null },
    calle: { type: String, default: '' },
    calle2: { type: String, default: '' },
    ciudad: { type: String, default: '' },
    cp: { type: String, default: '' },
    provincia: { type: String, default: '' },
    provinciaId: { type: Number, default: null },
    pais: { type: String, default: '' },
    paisId: { type: Number, default: null },
    telefono: { type: String, default: '' },
    email: { type: String, default: '' },
    web: { type: String, default: '' },
    puesto: { type: String, default: '' },
    fiscal: { type: String, default: '' },
    notas: { type: String, default: '' },
    vendedor: { type: String, default: '' },
    vendedorId: { type: Number, default: null },
    cliente: { type: Boolean, default: false },
    proveedor: { type: Boolean, default: false },
    etiquetas: { type: [String], default: [] },
    activo: { type: Boolean, default: true },
    texto: { type: String, default: '' },
  },
  { collection: 'Contactos', timestamps: true }
);

module.exports = mongoose.model('Contacto', contactoSchema);
