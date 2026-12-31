const mongoose = require('mongoose');

const ordenCompraSchema = new mongoose.Schema(
  {
    odooId: { type: Number, required: true, unique: true },
    empresa: { type: String, default: 'ec' },
    numero: { type: String, default: '' },
    proveedor: { type: String, default: '' },
    proveedorId: { type: Number, default: null },
    referencia: { type: String, default: '' },
    comprador: { type: String, default: '' },
    compradorId: { type: Number, default: null },
    tieneAvatar: { type: Boolean, default: false },
    esPedido: { type: Boolean, default: false },
    titulo: { type: String, default: '' },
    plazo: { type: String, default: '' },
    confirmacion: { type: Date, default: null },
    llegada: { type: Date, default: null },
    total: { type: Number, default: null },
    moneda: { type: String, default: '' },
    estado: { type: String, default: '', index: true },
    estadoEtiqueta: { type: String, default: '' },
    bloqueada: { type: Boolean, default: false },
    enviada: { type: Boolean, default: false },
    sinPrecios: { type: Boolean, default: false },
    links: { type: Boolean, default: false },
    ingles: { type: Boolean, default: false },
    via2: { type: Boolean, default: false },
    sinIva: { type: Boolean, default: false },
    recepcionEtiqueta: { type: String, default: '' },
    recepcionClase: { type: String, default: '' },
    facturacionEtiqueta: { type: String, default: '' },
    facturacionClase: { type: String, default: '' },
    facturas: { type: String, default: '' },
    facturasCantidad: { type: Number, default: 0 },
    cobroEtiqueta: { type: String, default: '' },
    cobroClase: { type: String, default: '' },
    destino: { type: String, default: '' },
    of: { type: String, default: '' },
    porc: { type: String, default: '' },
    porcOrden: { type: Number, default: null },
    texto: { type: String, default: '' },
    lineas: { type: [mongoose.Schema.Types.Mixed], default: [] },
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
        iva: { type: Number, default: 21 },
      }, { _id: false })],
      default: [],
    },
    lineasEpc: {
      type: [new mongoose.Schema({
        lineaId: { type: Number, required: true },
        cantidad: { type: Number, default: 0 },
      }, { _id: false })],
      default: [],
    },
  },
  { collection: 'Ordenes de compra', timestamps: true }
);

module.exports = mongoose.model('OrdenCompra', ordenCompraSchema);
