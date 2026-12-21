const mongoose = require('mongoose');

const estadoProduccionSchema = new mongoose.Schema(
  {
    estado: { type: String, required: true },
    autor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    autorNombre: { type: String, default: '' },
    autorAvatar: { type: String, default: '' },
    creadoEn: { type: Date, default: Date.now },
  },
  { _id: false }
);

const lineaMaterialOrdenSchema = new mongoose.Schema(
  {
    productoId: { type: Number, default: null },
    nombre: { type: String, default: '' },
    codigo: { type: String, default: '' },
    unidad: { type: String, default: '' },
    porUsar: { type: Number, default: 0 },
    usado: { type: Number, default: 0 },
  },
  { _id: false }
);

const lineaExtraOrdenSchema = new mongoose.Schema(
  {
    listaId: { type: Number, default: null },
    productoId: { type: Number, default: null },
    nombre: { type: String, default: '' },
    codigo: { type: String, default: '' },
    unidad: { type: String, default: '' },
    porUsar: { type: Number, default: 0 },
    usado: { type: Number, default: 0 },
  },
  { _id: false }
);

const listaOrdenSchema = new mongoose.Schema(
  {
    titulo: { type: String, default: '' },
    lineas: { type: [lineaMaterialOrdenSchema], default: [] },
  },
  { _id: false }
);

const listasMaterialSchema = new mongoose.Schema(
  {
    productoId: { type: Number, default: null },
    productoNombre: { type: String, default: '' },
    productoCodigo: { type: String, default: '' },
    listas: { type: [listaOrdenSchema], default: [] },
  },
  { _id: false }
);

const ordenSchema = new mongoose.Schema(
  {
    odooId: { type: Number, required: true, unique: true },
    referencia: { type: String, default: '' },
    equipo: { type: Boolean, default: false },
    proyecto: { type: Boolean, default: false },
    proyectoId: { type: Number, default: null },
    cantidad: { type: Number, default: 0 },
    producto: { type: String, default: '' },
    productoId: { type: Number, default: null },
    productoManual: { type: Boolean, default: false },
    listaMateriales: { type: String, default: '' },
    bomId: { type: Number, default: null },
    responsable: { type: String, default: '' },
    origen: { type: String, default: '' },
    cliente: { type: String, default: '' },
    titulo: { type: String, default: '' },
    fechaVenta: { type: Date, default: null },
    fechaEntrega: { type: Date, default: null },
    fechaEstimadaInicio: { type: Date, default: null },
    fechaEstimada: { type: Date, default: null },
    fechaCreacion: { type: Date, default: null },
    vendedor: { type: String, default: '' },
    textoFold: { type: String, default: '' },
    oculto: { type: Boolean, default: false },
    estadosProduccion: { type: [estadoProduccionSchema], default: [] },
    listasMaterial: { type: listasMaterialSchema, default: null },
    listaElegidaId: { type: Number, default: null },
    lineasExtra: { type: [lineaExtraOrdenSchema], default: [] },
  },
  { collection: 'Ordenes Manufactura', timestamps: true }
);

module.exports = mongoose.model('OrdenManufactura', ordenSchema);
