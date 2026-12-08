const Empleado = require('../models/Empleado');
const TiempoProduccion = require('../models/TiempoProduccion');
const ValorHora = require('../models/ValorHora');
const RegistroTercerizacion = require('../models/RegistroTercerizacion');

const ROLES = [
  { id: 'torneria', etiqueta: 'Tornería' },
  { id: 'armado', etiqueta: 'Armado' },
  { id: 'pintura', etiqueta: 'Pintura' },
];

const INDICES = [
  { id: 'torneria', etiqueta: 'Hora tornería' },
  { id: 'armado', etiqueta: 'Hora armado' },
  { id: 'pintura', etiqueta: 'Hora pintura' },
  { id: 'electricidad', etiqueta: 'Hora electricidad', inicial: 16 },
  { id: 'montajeMecanico', etiqueta: 'Día de montaje mecánico', inicial: 180 },
  { id: 'montajeElectrico', etiqueta: 'Día de montaje eléctrico', inicial: 220 },
  { id: 'puestaEnMarcha', etiqueta: 'Día de puesta en marcha', inicial: 250 },
];

function tabla(docs) {
  const mapa = {};
  docs.forEach((doc) => {
    mapa[doc.rol] = Number(doc.valor) || 0;
  });
  return mapa;
}

async function leerValores(ambito, lista = ROLES) {
  const docs = await ValorHora.find({ ambito }).lean();
  const mapa = {};
  lista.forEach((rol) => {
    mapa[rol.id] = null;
  });
  docs.forEach((doc) => {
    if (Object.prototype.hasOwnProperty.call(mapa, doc.rol)) mapa[doc.rol] = doc.valor;
  });
  return mapa;
}

async function leerIndices() {
  const mapa = await leerValores('indice', INDICES);
  INDICES.forEach((item) => {
    if (mapa[item.id] == null && item.inicial != null) mapa[item.id] = item.inicial;
  });
  return mapa;
}

async function valorIndice(id) {
  const item = INDICES.find((indice) => indice.id === id);
  const doc = await ValorHora.findOne({ ambito: 'indice', rol: id }).select('valor').lean();
  if (doc && doc.valor != null) return Number(doc.valor);
  return item && item.inicial != null ? item.inicial : null;
}

async function guardarValores(ambito, valores) {
  const tareas = Object.entries(valores).map(([rol, valor]) => ValorHora.updateOne(
    { ambito, rol },
    { $set: { valor } },
    { upsert: true }
  ));
  await Promise.all(tareas);
}

async function costosDeOrdenes(ids) {
  const resultado = new Map();
  if (!ids.length) return resultado;
  const tiempos = await TiempoProduccion.find({ 'horas.orden': { $in: ids } })
    .select('empleado tercero rol horas.orden')
    .lean();
  const empleados = await Empleado.find({
    _id: { $in: [...new Set(tiempos.map((tiempo) => String(tiempo.empleado)))] },
  }).select('rol').lean();
  const porEmpleado = new Map(empleados.map((empleado) => [String(empleado._id), empleado]));
  const [indice, tercerizacion] = await Promise.all([
    ValorHora.find({ ambito: 'indice' }).lean(),
    ValorHora.find({ ambito: 'tercerizacion' }).lean(),
  ]);
  const tasas = { indice: tabla(indice), tercerizacion: tabla(tercerizacion) };
  const pedidas = new Set(ids.map(String));
  const registros = await RegistroTercerizacion.find({ orden: { $in: ids } })
    .select('orden precio cotizacionDolar')
    .lean();
  registros.forEach((registro) => {
    const id = registro.orden ? String(registro.orden) : '';
    if (!pedidas.has(id) || registro.precio == null || !registro.cotizacionDolar) return;
    const actual = resultado.get(id) || { horas: 0, costo: 0 };
    actual.costo += registro.precio / registro.cotizacionDolar;
    resultado.set(id, actual);
  });
  tiempos.forEach((tiempo) => {
    const empleado = porEmpleado.get(String(tiempo.empleado));
    const rol = tiempo.rol || (empleado && empleado.rol) || '';
    const valor = (tiempo.tercero ? tasas.tercerizacion : tasas.indice)[rol] || 0;
    (tiempo.horas || []).forEach((hora) => {
      const id = hora && hora.orden ? String(hora.orden) : '';
      if (!pedidas.has(id)) return;
      const actual = resultado.get(id) || { horas: 0, costo: 0 };
      actual.horas += 1;
      actual.costo += valor;
      resultado.set(id, actual);
    });
  });
  resultado.forEach((dato) => {
    dato.costo = Math.round(dato.costo * 100) / 100;
  });
  return resultado;
}

module.exports = {
  ROLES,
  INDICES,
  leerValores,
  leerIndices,
  valorIndice,
  guardarValores,
  costosDeOrdenes,
};
