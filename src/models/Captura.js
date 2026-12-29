const mongoose = require('mongoose');

const capturaSchema = new mongoose.Schema(
  {
    tipo: { type: String, enum: ['remito', 'factura', 'cheque'], required: true },
    clase: { type: String, enum: ['', 'servicios', 'proveedores', 'gastos', 'viaticos', 'recuperoiva', 'reciboadelanto', 'proveedor', 'comun'], default: '' },
    archivo: { type: String, required: true },
    ancho: { type: Number, default: 0 },
    alto: { type: Number, default: 0 },
    peso: { type: Number, default: 0 },
    usuarioId: { type: String, default: '' },
    usuario: { type: String, default: '' },
    subidoPorId: { type: String, default: '' },
    subidoPor: { type: String, default: '' },
    razonSocial: { type: String, default: '' },
    cliente: { type: String, default: '' },
    cuit: { type: String, default: '' },
    numero: { type: String, default: '' },
    tipoFactura: { type: String, default: '', trim: true, maxlength: 1 },
    tipoComprobante: { type: String, default: '' },
    fechaFactura: { type: String, default: '' },
    condicionIva: { type: String, default: '' },
    alicuotaIva: { type: Number, default: null },
    ivas: {
      type: [{
        alicuota: { type: Number, default: null },
        neto: { type: Number, default: null },
        importe: { type: Number, default: null },
      }],
      default: [],
    },
    jurisdiccionIibb: { type: String, default: '' },
    percepcionIibb: { type: Number, default: null },
    percepcionIva: { type: Number, default: null },
    arcaId: { type: String, default: '' },
    colppyId: { type: String, default: '' },
    patente: { type: String, default: '' },
    ordenCompra: { type: String, default: '' },
    ordenEntrega: { type: String, default: '' },
    items: {
      type: [{
        descripcion: { type: String, default: '' },
        cantidad: { type: Number, default: null },
        precio: { type: Number, default: null },
      }],
      default: [],
    },
    precio: { type: Number, default: null },
    neto: { type: Number, default: null },
    iva: { type: Number, default: null },
    otrosImpuestos: { type: Number, default: null },
    moneda: { type: String, default: '' },
    lectura: { type: String, default: '' },
    lecturaError: { type: String, default: '' },
    ordenCargadaId: { type: Number, default: null },
    ordenCargadaNumero: { type: String, default: '' },
    ordenCargadaTipo: { type: String, default: '' },
    ordenCargaError: { type: String, default: '' },
    ordenCargaManual: { type: Boolean, default: false },
    texto: { type: String, default: '' },
    imagen: { type: Buffer, default: null },
  },
  { collection: 'Escaneos', timestamps: true }
);

capturaSchema.index({ texto: 1 });
capturaSchema.index({ tipo: 1, createdAt: -1 });

const Captura = mongoose.model('Captura', capturaSchema);

async function traerEscaneosViejos() {
  const db = mongoose.connection.db;
  if (!db) return;
  const existe = await db.listCollections({ name: 'Capturas' }).toArray();
  if (!existe.length) return;
  const viejos = await db.collection('Capturas').find({}).toArray();
  for (const doc of viejos) {
    const ya = await Captura.findById(doc._id).select('_id');
    if (ya) continue;
    await Captura.collection.insertOne(doc);
  }
}

module.exports = Captura;
module.exports.traerEscaneosViejos = traerEscaneosViejos;
