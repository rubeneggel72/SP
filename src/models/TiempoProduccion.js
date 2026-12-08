const mongoose = require('mongoose');

const horaSchema = new mongoose.Schema(
  {
    orden: { type: mongoose.Schema.Types.ObjectId, ref: 'OrdenManufactura', default: null },
    referencia: { type: String, default: '' },
    producto: { type: String, default: '' },
  },
  { _id: false }
);

const tiempoSchema = new mongoose.Schema(
  {
    empleado: { type: mongoose.Schema.Types.ObjectId, ref: 'Empleado', required: true },
    nombre: { type: String, default: '' },
    rol: { type: String, default: '' },
    tercero: { type: Boolean, default: false },
    fecha: { type: String, required: true },
    horas: { type: [horaSchema], default: () => [] },
  },
  { collection: 'Tiempo de produccion', timestamps: true }
);

tiempoSchema.index({ empleado: 1, fecha: 1 }, { unique: true });
tiempoSchema.index({ fecha: 1 });

module.exports = mongoose.model('TiempoProduccion', tiempoSchema);
