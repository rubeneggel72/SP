const mongoose = require('mongoose');

const baseSchema = new mongoose.Schema(
  {
    almacenId: { type: Number, default: null },
    almacen: { type: String, default: '' },
    cantidad: { type: Number, default: 0 },
  },
  { _id: false }
);

const productoStockSchema = new mongoose.Schema(
  {
    odooId: { type: Number, required: true, unique: true },
    codigo: { type: String, default: '' },
    nombre: { type: String, default: '' },
    codigoFold: { type: String, default: '' },
    nombreFold: { type: String, default: '' },
    categoria: { type: String, default: '' },
    unidad: { type: String, default: '' },
    unidadId: { type: Number, default: null },
    categoriaId: { type: Number, default: null },
    barcode: { type: String, default: '' },
    precio: { type: Number, default: 0 },
    costo: { type: Number, default: 0 },
    iva: { type: Number, default: 21 },
    descripcion: { type: String, default: '' },
    venta: { type: Boolean, default: true },
    compra: { type: Boolean, default: true },
    existencia: { type: Number, default: 0 },
    minReposicion: { type: Number, default: null },
    importacion: { type: Boolean, default: false },
    fap: { type: Boolean, default: false },
    stk: { type: Boolean, default: true },
    rv: { type: Boolean, default: true },
    opdf: { type: String, enum: ['fap', 'stk', 'rv'], default: 'fap' },
    bases: { type: [baseSchema], default: [] },
    activo: { type: Boolean, default: true },
    texto: { type: String, default: '' },
  },
  { collection: 'Productos' }
);

productoStockSchema.index({ texto: 1 });

module.exports = mongoose.model('ProductoStock', productoStockSchema);
