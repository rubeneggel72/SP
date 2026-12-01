const mongoose = require('mongoose');

const ordenSchema = new mongoose.Schema(
  {
    odooId: { type: Number, required: true, unique: true },
    referencia: { type: String, default: '' },
    equipo: { type: Boolean, default: false },
    cantidad: { type: Number, default: 0 },
    producto: { type: String, default: '' },
    listaMateriales: { type: String, default: '' },
    bomId: { type: Number, default: null },
    responsable: { type: String, default: '' },
    origen: { type: String, default: '' },
    cliente: { type: String, default: '' },
    titulo: { type: String, default: '' },
    fechaVenta: { type: Date, default: null },
    fechaEntrega: { type: Date, default: null },
    fechaCreacion: { type: Date, default: null },
    vendedor: { type: String, default: '' },
    textoFold: { type: String, default: '' },
    oculto: { type: Boolean, default: false },
  },
  { collection: 'Ordenes Manufactura', timestamps: true }
);

module.exports = mongoose.model('OrdenManufactura', ordenSchema);
