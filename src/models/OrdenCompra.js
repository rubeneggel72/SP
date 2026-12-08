const mongoose = require('mongoose');

const ordenCompraSchema = new mongoose.Schema(
  {
    odooId: { type: Number, required: true, unique: true },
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
    recepcionEtiqueta: { type: String, default: '' },
    recepcionClase: { type: String, default: '' },
    facturacionEtiqueta: { type: String, default: '' },
    facturacionClase: { type: String, default: '' },
    facturas: { type: String, default: '' },
    cobroEtiqueta: { type: String, default: '' },
    cobroClase: { type: String, default: '' },
    destino: { type: String, default: '' },
    of: { type: String, default: '' },
    porc: { type: String, default: '' },
    porcOrden: { type: Number, default: null },
    texto: { type: String, default: '' },
    lineas: { type: [mongoose.Schema.Types.Mixed], default: [] },
  },
  { collection: 'Ordenes de compra', timestamps: true }
);

module.exports = mongoose.model('OrdenCompra', ordenCompraSchema);
