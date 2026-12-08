const mongoose = require('mongoose');
const { IDS } = require('../lib/roles');

const userSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, required: true, select: false },
    nivel: { type: String, enum: IDS, default: 'usuario' },
    nombre: { type: String, default: '', trim: true, maxlength: 80 },
    avatar: { type: String, default: '' },
  },
  { timestamps: true }
);

module.exports = mongoose.model('User', userSchema);
