const XLSX = require('xlsx');
const Empleado = require('../models/Empleado');
const TiempoProduccion = require('../models/TiempoProduccion');
const { ROLES } = require('./manoObra');

function etiquetaRol(rol) {
  return (ROLES.find((item) => item.id === rol) || {}).etiqueta || 'Sin rol';
}

function etiquetaTrabajo(hora) {
  const ref = String((hora && hora.referencia) || '').trim();
  const prod = String((hora && hora.producto) || '').trim();
  if (ref && prod) return `${ref} · ${prod}`;
  return ref || prod || 'Proyecto';
}

function fechaVisible(iso) {
  const [anio, mes, dia] = String(iso || '').split('-');
  if (!anio || !mes || !dia) return '';
  return `${dia}/${mes}/${anio}`;
}

async function filasRegistros({ desde, hasta, alcance, roles, empleadoId }) {
  const [empleados, registros] = await Promise.all([
    Empleado.find().select('nombre rol').lean(),
    TiempoProduccion.find({ fecha: { $gte: desde, $lte: hasta } }).lean(),
  ]);
  const porId = new Map(empleados.map((empleado) => [String(empleado._id), empleado]));
  const rolesOk = new Set(roles || []);
  const mapa = new Map();
  registros.forEach((registro) => {
    const empleado = porId.get(String(registro.empleado));
    const rolId = (empleado && empleado.rol) || registro.rol || '';
    if (alcance === 'empleado' && String(registro.empleado) !== String(empleadoId)) return;
    if (alcance === 'rol' && !rolesOk.has(rolId)) return;
    const nombre = (empleado && empleado.nombre) || registro.nombre || 'Sin nombre';
    const rol = etiquetaRol(rolId);
    (registro.horas || []).forEach((hora) => {
      if (!hora || (!hora.orden && !hora.referencia && !hora.producto)) return;
      const trabajo = etiquetaTrabajo(hora);
      const clave = `${registro.fecha}|${registro.empleado}|${trabajo}`;
      const previa = mapa.get(clave);
      if (previa) {
        previa.horas += 1;
        return;
      }
      mapa.set(clave, {
        fecha: registro.fecha,
        nombre,
        rol,
        trabajo,
        horas: 1,
      });
    });
  });
  return [...mapa.values()].sort((a, b) => {
    if (a.fecha !== b.fecha) return a.fecha < b.fecha ? -1 : 1;
    const nombre = a.nombre.localeCompare(b.nombre, 'es');
    if (nombre) return nombre;
    return a.trabajo.localeCompare(b.trabajo, 'es');
  });
}

function excelRegistros(filas) {
  const hoja = XLSX.utils.aoa_to_sheet([
    ['Fecha', 'Empleado', 'Rol', 'Trabajo', 'Horas'],
    ...filas.map((fila) => [fechaVisible(fila.fecha), fila.nombre, fila.rol, fila.trabajo, fila.horas]),
  ]);
  hoja['!cols'] = [{ wch: 12 }, { wch: 28 }, { wch: 14 }, { wch: 48 }, { wch: 8 }];
  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, hoja, 'Registros');
  return XLSX.write(libro, { bookType: 'xlsx', type: 'buffer' });
}

module.exports = { filasRegistros, excelRegistros };
