const fs = require('fs');
const path = require('path');
const Ajuste = require('../models/Ajuste');

const CLAVE = 'ODOO_API_KEY';
const ARCHIVO = path.join(__dirname, '../../.env');

function claveValida(valor) {
  const clave = String(valor || '').trim();
  if (!clave || clave.length > 200 || /[\s\u0000]/.test(clave)) return '';
  return clave;
}

function textoEnv(actual, clave) {
  const linea = `${CLAVE}=${clave}`;
  if (new RegExp(`^${CLAVE}=.*$`, 'm').test(actual)) {
    return actual.replace(new RegExp(`^${CLAVE}=.*$`, 'm'), linea);
  }
  const base = String(actual || '').replace(/\s*$/, '');
  return `${base}${base ? '\n' : ''}${linea}\n`;
}

async function aplicarClaveGuardada() {
  try {
    const ajuste = await Ajuste.findOne({ clave: CLAVE }).select('valor').lean();
    if (ajuste && ajuste.valor) process.env.ODOO_API_KEY = ajuste.valor;
  } catch (err) {
    console.error('No se pudo leer la clave de Odoo guardada.');
  }
}

async function guardarClaveOdoo(valor) {
  const clave = claveValida(valor);
  if (!clave) {
    const error = new Error('Pegá una clave de API válida.');
    error.status = 400;
    throw error;
  }
  await Ajuste.updateOne({ clave: CLAVE }, { $set: { valor: clave } }, { upsert: true });
  const actual = fs.existsSync(ARCHIVO) ? fs.readFileSync(ARCHIVO, 'utf8') : '';
  fs.writeFileSync(ARCHIVO, textoEnv(actual, clave));
  process.env.ODOO_API_KEY = clave;
}

module.exports = { textoEnv, aplicarClaveGuardada, guardarClaveOdoo };
