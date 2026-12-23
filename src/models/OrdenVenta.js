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
    uno: { type: Number, default: null },
    cambio: { type: Number, default: null },
    via2: { type: Boolean, default: false },
    requiereIva: { type: Boolean, default: true },
    neto: { type: Number, default: null },
    estado: { type: String, default: '', index: true },
    estadoEtiqueta: { type: String, default: '' },
    entregaEtiqueta: { type: String, default: '' },
    entregaClase: { type: String, default: '' },
    texto: { type: String, default: '' },
    lineas: { type: [mongoose.Schema.Types.Mixed], default: [] },
    empresa: { type: String, default: 'ec' },
    equipo: { type: Boolean, default: false },
    repuesto: { type: Boolean, default: false },
    requiereIngenieria: { type: Boolean, default: false },
    agregarFoto: { type: Boolean, default: false },
    proyecto: { type: Boolean, default: false },
    proyectoId: { type: Number, default: null },
    estadoDespacho: { type: String, enum: ['por-completar', 'parcial', 'completado'], default: 'por-completar' },
    despachos: {
      type: [new mongoose.Schema({
        lineaId: { type: Number, required: true },
        productoId: { type: Number, default: null },
        cantidad: { type: Number, default: 0 },
        entregaId: { type: String, default: '' },
        entregaOdooId: { type: Number, default: null },
        numero: { type: String, default: '' },
      }, { _id: false })],
      default: [],
    },
    planPagos: {
      type: [new mongoose.Schema({
        concepto: { type: String, default: '' },
        pago1: { type: Number, default: 0 },
        pago2: { type: Number, default: 0 },
        fecha: { type: String, default: '' },
      }, { _id: false })],
      default: [],
    },
    lineasUno: {
      type: [new mongoose.Schema({
        lineaId: { type: Number, required: true },
        unoPorc: { type: Number, default: 100 },
        iva: { type: Number, default: null },
      }, { _id: false })],
      default: [],
    },
    marcasLinea: {
      type: [new mongoose.Schema({
        lineaId: { type: Number, required: true },
        fap: { type: Boolean, default: false },
        stk: { type: Boolean, default: false },
        rv: { type: Boolean, default: false },
        ordenOdooId: { type: Number, default: null },
      }, { _id: false })],
      default: [],
    },
  },
  { collection: 'Ordenes de venta', timestamps: true }
);

module.exports = mongoose.model('OrdenVenta', ordenVentaSchema);
