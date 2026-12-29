const mongoose = require('mongoose');
const { IDS } = require('../lib/roles');

const userSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, required: true, select: false },
    claveVisible: { type: String, default: '', select: false },
    nivel: { type: String, enum: IDS, default: 'usuario' },
    nombre: { type: String, default: '', trim: true, maxlength: 80 },
    avatar: { type: String, default: '' },
    whatsapp: { type: String, default: '', trim: true, maxlength: 32 },
    whatsappCanon: { type: String, default: '', trim: true },
    whatsapps: [{
      telefono: { type: String, default: '', trim: true, maxlength: 32 },
      telefonoCanon: { type: String, default: '', trim: true },
    }],
    patente: { type: String, default: '', trim: true, maxlength: 10 },
  },
  { timestamps: true }
);

userSchema.index({ whatsappCanon: 1 }, { unique: true, partialFilterExpression: { whatsappCanon: { $gt: '' } } });

module.exports = mongoose.model('User', userSchema);
