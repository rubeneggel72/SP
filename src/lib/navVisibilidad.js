const NavRol = require('../models/NavRol');
const { IDS } = require('./roles');

const SECCIONES_NAV = [
  { id: 'ventas', etiqueta: 'Ventas' },
  { id: 'crm', etiqueta: 'CRM' },
  { id: 'ordenesVenta', etiqueta: 'Cotizaciones y órdenes' },
  { id: 'preeditor', etiqueta: 'Pre-Editor' },
  { id: 'proyectos', etiqueta: 'Proyectos' },
  { id: 'tableros', etiqueta: 'Tableros' },
  { id: 'contactos', etiqueta: 'Contactos' },
  { id: 'stock', etiqueta: 'Stock' },
  { id: 'expedicion', etiqueta: 'Expedición' },
  { id: 'ingenieria', etiqueta: 'Ingeniería' },
  { id: 'compras', etiqueta: 'Compras' },
  { id: 'produccion', etiqueta: 'Producción' },
  { id: 'actualizar', etiqueta: 'Actualizar' },
  { id: 'manufactura', etiqueta: 'O. Manufactura' },
  { id: 'ventasProduccion', etiqueta: 'Órdenes de venta' },
  { id: 'cortes', etiqueta: 'Cortes' },
  { id: 'documentos', etiqueta: 'Documentos' },
  { id: 'asignacion', etiqueta: 'Asignación' },
  { id: 'personal', etiqueta: 'Personal' },
  { id: 'tercerizacion', etiqueta: 'Tercerización' },
  { id: 'calidad', etiqueta: 'Calidad' },
  { id: 'administracion', etiqueta: 'Administración' },
  { id: 'contabilidad', etiqueta: 'Contabilidad' },
];

const IDS_NAV = new Set(SECCIONES_NAV.map((item) => item.id));
const PUBLICAS = ['proyectos', 'tableros', 'contactos', 'stock', 'expedicion'];
const POR_ROL = {
  ventas: ['ventas', 'crm', 'ordenesVenta', 'preeditor'],
  ingenieria: ['ingenieria'],
  compras: ['compras'],
  produccion: ['produccion', 'actualizar', 'manufactura', 'ventasProduccion', 'cortes', 'documentos', 'asignacion', 'personal', 'tercerizacion'],
  calidad: ['calidad'],
  administracion: ['administracion', 'contabilidad'],
};

let cache = null;

function defecto(rol) {
  if (rol === 'administrador' || rol === 'supervisor') return SECCIONES_NAV.map((item) => item.id);
  return PUBLICAS.concat(POR_ROL[rol] || []);
}

function listaValida(secciones) {
  return (secciones || []).filter((id) => IDS_NAV.has(id));
}

function listaDe(rol) {
  if (!rol) return [];
  if (cache && cache.guardado) return cache.porRol[rol] || [];
  return defecto(rol);
}

function navDe(user) {
  const lista = new Set(listaDe(user && user.nivel));
  const nav = {};
  SECCIONES_NAV.forEach((item) => {
    nav[item.id] = lista.has(item.id);
  });
  return nav;
}

function veSeccion(user, id) {
  return !!(user && navDe(user)[id]);
}

async function cargarNav() {
  const filas = await NavRol.find().lean();
  if (!filas.length) {
    cache = { guardado: false, porRol: {} };
    return cache;
  }
  const porRol = {};
  filas.forEach((fila) => {
    porRol[fila.rol] = listaValida(fila.secciones);
  });
  cache = { guardado: true, porRol };
  return cache;
}

async function navPorRol() {
  if (!cache) await cargarNav();
  const resultado = {};
  IDS.forEach((rol) => {
    resultado[rol] = listaDe(rol);
  });
  return resultado;
}

async function guardarNavPorRol(body) {
  const ops = IDS.map((rol) => {
    const secciones = SECCIONES_NAV
      .map((item) => item.id)
      .filter((id) => [].concat(body[id] || []).includes(rol));
    return {
      updateOne: {
        filter: { rol },
        update: { $set: { secciones } },
        upsert: true,
      },
    };
  });
  if (ops.length) await NavRol.bulkWrite(ops);
  const porRol = {};
  ops.forEach((op) => {
    porRol[op.updateOne.filter.rol] = op.updateOne.update.$set.secciones;
  });
  cache = { guardado: true, porRol };
}

module.exports = {
  SECCIONES_NAV,
  navDe,
  veSeccion,
  cargarNav,
  navPorRol,
  guardarNavPorRol,
};
