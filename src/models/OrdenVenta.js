const mongoose = require('mongoose');

const ordenVentaSchema = new mongoose.Schema(
  {
    odooId: { type: Number, required: true, unique: true },
    numero: { type: String, default: '' },
    cliente: { type: String, default: '' },
    clienteId: { type: Number, default: null },
    titulo: { type: String, default: '' },
    referencia: { type: String, default: '' },
    vendedor: { type: String, default: '' },
    vendedorId: { type: Number, default: null },
    tieneAvatar: { type: Boolean, default: false },
    esCotizacion: { type: Boolean, default: false },
    fecha: { type: Date, default: null },
    entrega: { type: Date, default: null },
    plazo: { type: String, default: '' },
    entregaDia: { type: String, default: '' },
    total: { type: Number, default: null },
    moneda: { type: String, default: '' },
    estado: { type: String, default: '', index: true },
    estadoEtiqueta: { type: String, default: '' },
    entregaEtiqueta: { type: String, default: '' },
    entregaClase: { type: String, default: '' },
    texto: { type: String, default: '' },
    lineas: { type: [mongoose.Schema.Types.Mixed], default: [] },
    empresa: { type: String, default: 'ec' },
    equipo: { type: Boolean, default: false },
    marcasLinea: {
      type: [new mongoose.Schema({
        lineaId: { type: Number, required: true },
        fap: { type: Boolean, default: false },
        stk: { type: Boolean, default: false },
        rv: { type: Boolean, default: false },
      }, { _id: false })],
      default: [],
    },
  },
  { collection: 'Ordenes de venta', timestamps: true }
);

module.exports = mongoose.model('OrdenVenta', ordenVentaSchema);
