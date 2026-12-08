const crypto = require('crypto');
const XLSX = require('xlsx');
const Product = require('../models/Product');
const { fold, etiqueta, clave } = require('./texto');
const { armarDescripcion } = require('./descripcion');

const CLAVES_CODIGO = new Set(['COD. CALIPSO', 'CODIGO', 'CÓDIGO', 'CÓDIGO CALIPSO']);
const CLAVES_FAMILIA = new Set(['FAMILIA DE EQUIPOS', 'FAMILIA']);
const CLAVES_PRECIO = new Set(['PRECIOS EST', 'PRECIO EST', 'PRECIO EST.', 'PRECIO']);

function clasificar(key) {
  if (CLAVES_CODIGO.has(key)) return 'codigo';
  if (key === 'MODELO') return 'modelo';
  if (key === 'NOMBRE') return 'nombre';
  if (CLAVES_FAMILIA.has(key)) return 'familia';
  if (CLAVES_PRECIO.has(key)) return 'precio';
  return '';
}

function aNumero(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value * 100) / 100;
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!s) return null;
  let n;
  if (s.includes(',') && s.includes('.')) n = Number(s.replace(/\./g, '').replace(',', '.'));
  else if (s.includes(',')) n = Number(s.replace(',', '.'));
  else n = Number(s);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100) / 100;
}

function valorVisible(value, esPrecio) {
  if (value == null) return '';
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return '';
    return value.toLocaleDateString('es-AR');
  }
  if (typeof value === 'object') {
    if (value.text) return String(value.text).replace(/\s+/g, ' ').trim();
    if (Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text || '').join('').replace(/\s+/g, ' ').trim();
    }
    if (value.result != null) return valorVisible(value.result, esPrecio);
    return '';
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    if (esPrecio) {
      return value.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    if (Number.isInteger(value)) return String(value);
    return value.toLocaleString('es-AR', { maximumFractionDigits: 4 });
  }
  return String(value).replace(/\s+/g, ' ').trim().replace(/[.;]\s*$/, '');
}

function parsearFila(row, opciones = {}) {
  const campos = [];
  let codigo = '';
  let modelo = '';
  let nombre = '';
  let familia = '';
  let precioEst = null;
  const aliasVacios = opciones.columnasVacias || null;
  let vacio = 0;

  for (const [headerOriginal, raw] of Object.entries(row)) {
    let header = headerOriginal;
    if (header.startsWith('__EMPTY')) {
      if (!aliasVacios) continue;
      header = aliasVacios[vacio] || '';
      vacio += 1;
      if (!header) continue;
    }
    if (!header || header === '__proto__' || header === 'constructor' || header === 'prototype') continue;
    const key = clave(header);
    if (!key) continue;
    const tipo = clasificar(key);
    const visible = valorVisible(raw, tipo === 'precio');
    if (!visible) continue;
    const nombreCampo = opciones.libre
      ? String(header).trim().replace(/:+\s*$/, '').replace(/\s+/g, ' ')
      : etiqueta(header);
    if (!nombreCampo) continue;
    campos.push({ nombre: nombreCampo, valor: visible });
    if (tipo === 'codigo' && !codigo) codigo = visible.slice(0, 120);
    if (tipo === 'modelo' && !modelo) modelo = visible;
    if (tipo === 'nombre' && !nombre) nombre = visible;
    if (tipo === 'familia' && !familia) familia = visible;
    if (tipo === 'precio' && precioEst == null) precioEst = aNumero(raw);
  }

  if (!campos.length) return null;
  const tomar = (campoNombre) => {
    if (!campoNombre) return '';
    const campo = campos.find((item) => fold(item.nombre) === fold(campoNombre));
    return campo ? campo.valor : '';
  };
  if (!codigo && !modelo && !nombre) {
    if (!opciones.libre) return null;
    const pot = campos.find((campo) => fold(campo.nombre) === 'potencia');
    const tipo = campos.find((campo) => fold(campo.nombre) === 'tipo arranque');
    const cable = campos.find((campo) => fold(campo.nombre) === 'tipo cable');
    if (pot) {
      codigo = pot.valor.slice(0, 120);
      if (!modelo) modelo = pot.valor;
    }
    if (tipo && !nombre) nombre = tipo.valor;
    if (cable && !familia) familia = cable.valor;
  }
  if (!codigo) codigo = tomar(opciones.codigoCampo).slice(0, 120);
  if (!modelo) modelo = tomar(opciones.modeloCampo);
  if (!nombre) nombre = tomar(opciones.nombreCampo);
  if (!familia) familia = tomar(opciones.familiaCampo);
  if (!codigo) {
    const base = campos.map((c) => `${c.nombre}=${c.valor}`).join('|');
    codigo = `GEN-${crypto.createHash('sha1').update(base).digest('hex').slice(0, 12)}`;
  }

  return {
    codigo,
    modelo,
    nombre,
    familia,
    precioEst,
    descripcion: armarDescripcion(campos, nombre),
    campos,
    modeloFold: fold(modelo),
    nombreFold: fold(nombre),
    familiaFold: fold(familia),
  };
}

function valorDe(producto, nombre) {
  const campo = (producto.campos || []).find((item) => fold(item.nombre) === fold(nombre));
  return campo ? campo.valor : '';
}

function ponerCampo(producto, nombre, valor) {
  if (!valor) return;
  const campo = producto.campos.find((item) => fold(item.nombre) === fold(nombre));
  if (campo) campo.valor = valor;
  else producto.campos.push({ nombre, valor });
}

function aplicarFila(producto, opciones, memoria) {
  const ancla = opciones.reiniciarCon;
  if (ancla) {
    const actual = valorDe(producto, ancla);
    const previo = memoria[fold(ancla)];
    if (actual && (!previo || previo.valor !== actual)) {
      Object.keys(memoria).forEach((key) => {
        if (key !== fold(ancla)) delete memoria[key];
      });
    }
  }
  (opciones.rellenar || []).forEach((nombre) => {
    const actual = valorDe(producto, nombre);
    if (actual) memoria[fold(nombre)] = { nombre, valor: actual };
    else if (memoria[fold(nombre)]) ponerCampo(producto, memoria[fold(nombre)].nombre, memoria[fold(nombre)].valor);
  });
  if (opciones.codigoCompuesto) {
    const partes = opciones.codigoCompuesto.map((nombre) => valorDe(producto, nombre)).filter(Boolean);
    if (partes.length) producto.codigo = partes.join('-').slice(0, 120);
  }
  if (opciones.nombreCampo && valorDe(producto, opciones.nombreCampo)) producto.nombre = valorDe(producto, opciones.nombreCampo);
  if (opciones.modeloCampo && valorDe(producto, opciones.modeloCampo)) producto.modelo = valorDe(producto, opciones.modeloCampo);
  if (opciones.familiaCampo && valorDe(producto, opciones.familiaCampo)) producto.familia = valorDe(producto, opciones.familiaCampo);
  producto.modeloFold = fold(producto.modelo);
  producto.nombreFold = fold(producto.nombre);
  producto.familiaFold = fold(producto.familia);
  producto.descripcion = armarDescripcion(producto.campos, producto.nombre);
}

function parsearExcel(buffer, opciones = {}) {
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) return [];
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: null, raw: true, blankrows: false });
  const map = new Map();
  const memoria = {};
  const completar = opciones.rellenar || opciones.codigoCompuesto;
  for (const row of rows) {
    const producto = parsearFila(row, opciones);
    if (!producto) continue;
    if (completar) aplicarFila(producto, opciones, memoria);
    map.set(producto.codigo, producto);
  }
  return [...map.values()];
}

async function importarProductos(buffer, opciones = {}) {
  const { reemplazar, modelo = Product, vacio } = opciones;
  const productos = parsearExcel(buffer, opciones);
  if (!productos.length) {
    const error = new Error(vacio || 'El archivo no tiene productos con código, modelo o nombre.');
    error.status = 400;
    throw error;
  }

  const codigos = productos.map((p) => p.codigo);
  const existentes = await modelo.countDocuments({ codigo: { $in: codigos } });
  await modelo.bulkWrite(
    productos.map((p) => ({
      updateOne: {
        filter: { codigo: p.codigo },
        update: { $set: p },
        upsert: true,
      },
    })),
    { ordered: false }
  );

  let quitados = 0;
  if (reemplazar) {
    const res = await modelo.deleteMany({ codigo: { $nin: codigos } });
    quitados = res.deletedCount || 0;
  }

  return {
    leidas: productos.length,
    nuevas: productos.length - existentes,
    actualizadas: existentes,
    quitados,
  };
}

function esColumnaPrecio(nombre) {
  return CLAVES_PRECIO.has(clave(nombre));
}

function columnaCodigo(headers) {
  return headers.find((header) => CLAVES_CODIGO.has(clave(header))) || '';
}

function encabezados(productos, conCodigo = true) {
  const headers = [];
  const vistos = new Set();
  for (const producto of productos) {
    for (const campo of producto.campos || []) {
      const nombre = campo && campo.nombre;
      if (!nombre || vistos.has(nombre)) continue;
      vistos.add(nombre);
      headers.push(nombre);
    }
  }
  if (conCodigo && !columnaCodigo(headers)) headers.unshift('Cod. calipso');
  return headers;
}

function exportarExcel(productos, hoja = 'PRODUCTOS', conCodigo = true) {
  const headers = encabezados(productos, conCodigo);
  const filas = [headers];
  const ordenados = [...productos].sort((a, b) => String(a.codigo).localeCompare(String(b.codigo), 'es'));
  for (const producto of ordenados) {
    const porNombre = new Map((producto.campos || []).map((campo) => [campo.nombre, campo.valor]));
    const codigoHeader = columnaCodigo(headers);
    filas.push(headers.map((header) => {
      if (header === codigoHeader) return producto.codigo || porNombre.get(header) || '';
      if (esColumnaPrecio(header)) {
        if (producto.precioEst == null || producto.precioEst === '') return porNombre.get(header) || '';
        return producto.precioEst;
      }
      return porNombre.get(header) || '';
    }));
  }
  const sheet = XLSX.utils.aoa_to_sheet(filas);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, hoja);
  return XLSX.write(wb, { bookType: 'biff8', type: 'buffer' });
}

module.exports = { parsearExcel, importarProductos, exportarExcel };
