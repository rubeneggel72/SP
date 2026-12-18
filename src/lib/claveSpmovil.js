const fs = require('fs');
const path = require('path');
const Ajuste = require('../models/Ajuste');

const CLAVE = 'XAI_API_KEY';
const MODELO = 'XAI_MODEL';
const ACTIVA = 'SPMOVIL_ACTIVA';
const MODELO_DEFECTO = 'grok-4.7';
const ARCHIVO = path.join(__dirname, '../../.env');

function lineaEnv(actual, nombre, valor) {
  const linea = `${nombre}=${valor}`;
  const re = new RegExp(`^${nombre}=.*$`, 'm');
  if (re.test(actual)) return actual.replace(re, linea);
  const base = String(actual || '').replace(/\s*$/, '');
  return `${base}${base ? '\n' : ''}${linea}\n`;
}

function claveValida(valor) {
  const clave = String(valor || '').trim();
  if (!clave || clave.length > 300 || /[\s\u0000]/.test(clave)) return '';
  return clave;
}

function modeloValido(valor) {
  const modelo = String(valor || '').trim();
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(modelo)) return '';
  return modelo;
}

function apiActiva() {
  return process.env.SPMOVIL_ACTIVA !== '0';
}

async function aplicarConfigSpmovil() {
  try {
    const filas = await Ajuste.find({ clave: { $in: [CLAVE, MODELO, ACTIVA] } }).select('clave valor').lean();
    const porClave = new Map(filas.map((fila) => [fila.clave, fila.valor]));
    if (porClave.get(CLAVE)) process.env.XAI_API_KEY = porClave.get(CLAVE);
    if (porClave.get(MODELO)) process.env.XAI_MODEL = porClave.get(MODELO);
    if (porClave.has(ACTIVA)) process.env.SPMOVIL_ACTIVA = porClave.get(ACTIVA) === '0' ? '0' : '1';
  } catch (err) {
    console.error('No se pudo leer la configuración de API SPmovil.');
  }
}

async function leerConfigSpmovil() {
  const filas = await Ajuste.find({ clave: { $in: [CLAVE, MODELO, ACTIVA] } }).select('clave valor').lean();
  const porClave = new Map(filas.map((fila) => [fila.clave, fila.valor]));
  const modelo = modeloValido(porClave.get(MODELO) || process.env.XAI_MODEL) || MODELO_DEFECTO;
  return {
    activa: porClave.has(ACTIVA) ? porClave.get(ACTIVA) !== '0' : apiActiva(),
    modelo,
    tieneClave: Boolean(porClave.get(CLAVE) || process.env.XAI_API_KEY),
  };
}

async function guardarConfigSpmovil({ activa, modelo, clave }) {
  const modeloLimpio = modeloValido(modelo);
  if (!modeloLimpio) {
    const error = new Error('El modelo tiene que ser un nombre como grok-4.7.');
    error.status = 400;
    throw error;
  }
  const encendida = Boolean(activa);
  const claveNueva = claveValida(clave);
  if (clave && !claveNueva) {
    const error = new Error('Pegá una clave de Grok válida.');
    error.status = 400;
    throw error;
  }
  const ops = [
    { updateOne: { filter: { clave: ACTIVA }, update: { $set: { valor: encendida ? '1' : '0' } }, upsert: true } },
    { updateOne: { filter: { clave: MODELO }, update: { $set: { valor: modeloLimpio } }, upsert: true } },
  ];
  if (claveNueva) {
    ops.push({ updateOne: { filter: { clave: CLAVE }, update: { $set: { valor: claveNueva } }, upsert: true } });
  }
  await Ajuste.bulkWrite(ops);
  let texto = fs.existsSync(ARCHIVO) ? fs.readFileSync(ARCHIVO, 'utf8') : '';
  texto = lineaEnv(texto, MODELO, modeloLimpio);
  if (claveNueva) texto = lineaEnv(texto, CLAVE, claveNueva);
  fs.writeFileSync(ARCHIVO, texto);
  process.env.SPMOVIL_ACTIVA = encendida ? '1' : '0';
  process.env.XAI_MODEL = modeloLimpio;
  if (claveNueva) process.env.XAI_API_KEY = claveNueva;
  return { tieneClave: Boolean(String(process.env.XAI_API_KEY || '').trim()) };
}

module.exports = {
  apiActiva,
  aplicarConfigSpmovil,
  leerConfigSpmovil,
  guardarConfigSpmovil,
};
