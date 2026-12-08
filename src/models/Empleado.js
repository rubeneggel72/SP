const mongoose = require('mongoose');

const empleadoSchema = new mongoose.Schema(
  {
    nombre: { type: String, required: true, trim: true, maxlength: 120 },
    rol: { type: String, enum: ['', 'torneria', 'armado', 'pintura'], default: '' },
    tercero: { type: Boolean, default: false },
    creadoPor: { type: String, default: '' },
  },
  { collection: 'Personal', timestamps: true }
);

module.exports = mongoose.model('Empleado', empleadoSchema);
