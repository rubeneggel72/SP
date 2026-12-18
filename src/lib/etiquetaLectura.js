const sharp = require('sharp');
const {
  BarcodeFormat,
  BinaryBitmap,
  DecodeHintType,
  HybridBinarizer,
  MultiFormatReader,
  RGBLuminanceSource,
} = require('@zxing/library');
const ProductoStock = require('../models/ProductoStock');
const { fold, termRegex } = require('./texto');
const { sumarUso } = require('./usoGrok');
const { formatPrecio, formatCantidad } = require('./format');
const { leerFichaProducto, usosDelProducto } = require('./stock');

const TOPE = 25;

function limpiar(valor) {
  return String(valor || '').replace(/\s+/g, ' ').trim();
}

function escapar(valor) {
  return String(valor).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function trozos(valor) {
  return limpiar(valor)
    .split(/\s*[·|]\s*|\n+/)
    .map((parte) => parte.replace(/[.…]+$/u, '').trim())
    .filter((parte) => parte.length >= 2 && parte.length <= 180);
}

function unicos(valores) {
  const vistos = new Set();
  const salida = [];
  valores.forEach((valor) => {
    const texto = limpiar(valor);
    const clave = fold(texto);
    if (!texto || vistos.has(clave)) return;
    vistos.add(clave);
    salida.push(texto);
  });
  return salida;
}

function listaDe(valor) {
  if (!Array.isArray(valor)) return [];
  return valor.flatMap((item) => trozos(item)).slice(0, 8);
}

function jsonDe(texto) {
  const crudo = String(texto || '').trim();
  const inicio = crudo.indexOf('{');
  const fin = crudo.lastIndexOf('}');
  if (inicio < 0 || fin <= inicio) return null;
  try {
    return JSON.parse(crudo.slice(inicio, fin + 1));
  } catch (err) {
    return null;
  }
}

function textoRespuesta(data) {
  const partes = [];
  (data && data.output || []).forEach((item) => {
    (item.content || []).forEach((bloque) => {
      if (bloque && (bloque.type === 'output_text' || bloque.text)) partes.push(bloque.text || '');
    });
  });
  if (!partes.length && data && data.output_text) partes.push(data.output_text);
  return partes.join('\n');
}

async function preparar(buffer) {
  return sharp(buffer)
    .rotate()
    .flatten({ background: '#ffffff' })
    .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer();
}

function luminancia(data, width, height) {
  const luminances = new Uint8ClampedArray(width * height);
  for (let i = 0, p = 0; i < luminances.length; i += 1, p += 4) {
    luminances[i] = ((data[p] + (data[p + 1] * 2) + data[p + 2]) / 4) & 0xff;
  }
  return luminances;
}

function decodificarImagen(data, width, height) {
  const hints = new Map();
  hints.set(DecodeHintType.POSSIBLE_FORMATS, [
    BarcodeFormat.QR_CODE,
    BarcodeFormat.CODE_128,
    BarcodeFormat.CODE_39,
    BarcodeFormat.CODE_93,
    BarcodeFormat.EAN_13,
    BarcodeFormat.EAN_8,
    BarcodeFormat.DATA_MATRIX,
    BarcodeFormat.ITF,
    BarcodeFormat.UPC_A,
    BarcodeFormat.UPC_E,
    BarcodeFormat.CODABAR,
  ]);
  hints.set(DecodeHintType.TRY_HARDER, true);
  const reader = new MultiFormatReader();
  reader.setHints(hints);
  const source = new RGBLuminanceSource(luminancia(data, width, height), width, height);
  const result = reader.decode(new BinaryBitmap(new HybridBinarizer(source)));
  return result && result.getText ? result.getText() : '';
}

async function decodificar(buffer) {
  const hallados = [];
  const angulos = [0, 90, 180, 270];
  for (let i = 0; i < angulos.length; i += 1) {
    try {
      const imagen = sharp(buffer)
        .rotate(angulos[i])
        .flatten({ background: '#ffffff' })
        .extend({ top: 16, bottom: 16, left: 16, right: 16, background: '#ffffff' })
        .ensureAlpha();
      const { data, info } = await imagen.raw().toBuffer({ resolveWithObject: true });
      const texto = decodificarImagen(data, info.width, info.height);
      if (texto) hallados.push(texto);
    } catch (err) {
      // Este ángulo no tiene un código legible.
    }
    if (hallados.length) break;
  }
  return unicos(hallados.flatMap(trozos));
}

async function imagenParaLectura(buffer) {
  try {
    return await sharp(buffer, { failOn: 'none' })
      .resize(1024, 1448, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 60, mozjpeg: true })
      .toBuffer();
  } catch (err) {
    return buffer;
  }
}

async function leerTexto(buffer) {
  const vacio = { lectura: 'sin-clave', lecturaError: '', nombre: '', referencia: '', codigos: [], textos: [] };
  const clave = String(process.env.XAI_API_KEY || '').trim();
  if (!clave) {
    return {
      ...vacio,
      lecturaError: 'Falta la clave de Grok. Se carga en API SPmovil.',
    };
  }
  const modelo = String(process.env.XAI_MODEL || 'grok-4.7').trim() || 'grok-4.7';
  const paraLeer = await imagenParaLectura(buffer);
  const pedido = {
    model: modelo,
    reasoning: { effort: /^grok-4\.3(?:-|$)/i.test(modelo) ? 'none' : 'low' },
    max_output_tokens: 800,
    input: [{
      role: 'user',
      content: [
        {
          type: 'input_image',
          image_url: `data:image/jpeg;base64,${paraLeer.toString('base64')}`,
          detail: 'low',
        },
        {
          type: 'input_text',
          text: [
            'Leé esta etiqueta de producto.',
            'Puede tener nombre, referencia interna, código de barras y código QR.',
            'Respondé solo un JSON con las claves nombre, referencia, codigos y textos.',
            'nombre es el nombre del producto impreso.',
            'referencia es la referencia interna o el código de producto, si se distingue del nombre.',
            'codigos es una lista con los números o textos del código de barras y del QR, si se pueden leer.',
            'textos es una lista con las demás líneas impresas, tal como se leen.',
            'Si un dato no está en la imagen, usá texto vacío o una lista vacía. No inventes.',
          ].join(' '),
        },
      ],
    }],
  };
  const controlador = new AbortController();
  const timer = setTimeout(() => controlador.abort(), 90000);
  try {
    const res = await fetch('https://api.grok.com/v1/responses', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${clave}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(pedido),
      signal: controlador.signal,
    });
    const crudo = await res.text();
    let data = null;
    try { data = crudo ? JSON.parse(crudo) : null; } catch (err) { data = null; }
    await sumarUso(data);
    if (!res.ok) {
      const error = data && data.error;
      const detalle = (error && typeof error === 'object' && (error.message || error.code))
        || (typeof error === 'string' && error)
        || (data && data.message)
        || crudo;
      return {
        ...vacio,
        lectura: 'error',
        lecturaError: String(detalle || `No se pudo leer la etiqueta (${res.status}).`).replace(/\s+/g, ' ').trim().slice(0, 240),
      };
    }
    const leido = jsonDe(textoRespuesta(data)) || {};
    return {
      lectura: 'leida',
      lecturaError: '',
      nombre: limpiar(leido.nombre).slice(0, 180),
      referencia: limpiar(leido.referencia || leido.codigo).slice(0, 80),
      codigos: listaDe(leido.codigos),
      textos: listaDe(leido.textos),
    };
  } catch (err) {
    return {
      ...vacio,
      lectura: 'error',
      lecturaError: err && err.name === 'AbortError'
        ? 'La lectura de la etiqueta tardó demasiado.'
        : String(`No se pudo conectar con Grok. ${err && err.message || ''}`).replace(/\s+/g, ' ').trim().slice(0, 240),
    };
  } finally {
    clearTimeout(timer);
  }
}

function pistasDe(codigos, lectura) {
  const fuertes = unicos([
    ...codigos,
    ...trozos(lectura.referencia),
    ...lectura.codigos,
    ...lectura.textos.filter((texto) => /\d/.test(texto) && texto.length <= 40),
  ]).slice(0, 12);
  const nombres = unicos([
    lectura.nombre,
    lectura.referencia,
    ...lectura.textos,
    ...lectura.codigos,
    ...codigos,
  ]).filter((texto) => texto.length >= 3).slice(0, 12);
  return { fuertes, nombres };
}

function clave(valor) {
  return fold(valor).replace(/\s+/g, ' ').trim();
}

function esExacto(producto, pista, fuertes) {
  const buscada = clave(pista);
  if (!buscada) return false;
  if ([producto.barcode, producto.codigo, producto.nombre].some((campo) => clave(campo) === buscada)) return true;
  const vieneDelCodigo = fuertes.some((fuerte) => clave(fuerte) === buscada);
  return vieneDelCodigo && /^\d{2,9}$/.test(pista) && Number(producto.odooId) === Number(pista);
}

function contiene(producto, pista) {
  const buscada = clave(pista);
  if (buscada.length < 4) return false;
  return [producto.nombre, producto.codigo, producto.barcode].some((campo) => clave(campo).includes(buscada));
}

async function consultar(or, limite) {
  if (!or.length) return [];
  return ProductoStock.find({ activo: { $ne: false }, $or: or })
    .limit(limite)
    .select('odooId codigo nombre barcode categoria unidad precio costo descripcion venta compra minReposicion importacion')
    .lean();
}

function condiciones(pistas, ids) {
  const or = [];
  pistas.forEach((pista) => {
    or.push({ texto: termRegex(pista) });
    or.push({ barcode: new RegExp(`^${escapar(pista)}$`, 'i') });
    or.push({ codigo: new RegExp(`^${escapar(pista)}$`, 'i') });
    or.push({ nombre: new RegExp(`^${escapar(pista)}$`, 'i') });
  });
  if (ids.length) or.push({ odooId: { $in: ids } });
  return or;
}

async function buscar(codigos, lectura) {
  const { fuertes, nombres } = pistasDe(codigos, lectura);
  const todas = unicos([...fuertes, ...nombres]).slice(0, 16);
  if (!todas.length) return [];
  const ids = fuertes.filter((pista) => /^\d{2,9}$/.test(pista)).map(Number);
  let encontrados = await consultar(condiciones(todas, ids), 60);
  let exactos = encontrados.filter((producto) => todas.some((pista) => esExacto(producto, pista, fuertes)));
  if (exactos.length) return ordenar(exactos).slice(0, TOPE);
  let parciales = encontrados.filter((producto) => nombres.some((pista) => contiene(producto, pista)));
  if (parciales.length) return ordenar(parciales).slice(0, TOPE);
  const palabras = unicos(nombres.flatMap((nombre) => fold(nombre).split(' ')).filter((palabra) => palabra.length >= 4)).slice(0, 4);
  if (palabras.length) {
    encontrados = await ProductoStock.find({
      activo: { $ne: false },
      $and: palabras.map((palabra) => ({ texto: termRegex(palabra) })),
    })
      .limit(TOPE)
      .select('odooId codigo nombre barcode categoria unidad precio costo descripcion venta compra minReposicion importacion')
      .lean();
    parciales = encontrados;
  }
  if (!parciales.length && palabras.length > 1) {
    const larga = palabras.slice().sort((a, b) => b.length - a.length)[0];
    parciales = await consultar([{ texto: termRegex(larga) }], TOPE);
  }
  return ordenar(parciales).slice(0, TOPE);
}

function ordenar(productos) {
  const mapa = new Map();
  productos.forEach((producto) => {
    if (producto && producto.odooId) mapa.set(producto.odooId, producto);
  });
  return [...mapa.values()].sort((a, b) => {
    const codigo = String(a.codigo || '').localeCompare(String(b.codigo || ''), 'es');
    if (codigo) return codigo;
    return String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es');
  });
}

function siNo(valor) {
  return valor ? 'Sí' : 'No';
}

function precioDe(valor, moneda) {
  const base = formatPrecio(valor);
  if (!base) return '';
  return moneda ? `${base} ${moneda}` : base;
}

function resumir(producto) {
  return {
    id: producto.odooId,
    codigo: producto.codigo || '',
    nombre: producto.nombre || '',
    barcode: producto.barcode || '',
  };
}

async function armarFicha(local) {
  let viva = null;
  try {
    viva = await leerFichaProducto(local.odooId);
  } catch (err) {
    viva = null;
  }
  const producto = {
    odooId: local.odooId,
    nombre: (viva && viva.nombre) || local.nombre || '',
    codigo: (viva && viva.codigo) || local.codigo || '',
    barcode: (viva && viva.barcode) || local.barcode || '',
    categoria: (viva && viva.categoria) || local.categoria || '',
    unidad: (viva && viva.unidad) || local.unidad || '',
    precio: viva ? viva.precio : (Number(local.precio) || 0),
    costo: viva ? viva.costo : (Number(local.costo) || 0),
    descripcion: (viva && viva.descripcion) || local.descripcion || '',
    venta: viva ? viva.venta : local.venta !== false,
    compra: viva ? viva.compra : local.compra !== false,
    minReposicion: local.minReposicion == null ? null : Number(local.minReposicion),
    importacion: Boolean(local.importacion),
  };
  let usos = { ventas: [], compras: [], manufactura: [] };
  try {
    usos = await usosDelProducto(producto);
  } catch (err) {
    usos = { ventas: [], compras: [], manufactura: [] };
  }
  const ventas = usos.ventas || [];
  const compras = usos.compras || [];
  const manufactura = usos.manufactura || [];
  return {
    id: producto.odooId,
    nombre: producto.nombre,
    codigo: producto.codigo,
    barcode: producto.barcode,
    categoria: producto.categoria,
    unidad: producto.unidad,
    minimoTexto: producto.minReposicion == null ? '' : formatCantidad(producto.minReposicion),
    importacion: siNo(producto.importacion),
    precioTexto: formatPrecio(producto.precio),
    costoTexto: formatPrecio(producto.costo),
    descripcion: producto.descripcion,
    venta: siNo(producto.venta),
    compra: siNo(producto.compra),
    ventas: ventas.slice(0, 80).map((fila) => ({
      numero: fila.numero || '',
      cliente: fila.cliente || '',
      fecha: fila.fecha || '',
      precioTexto: precioDe(fila.precio, fila.moneda),
    })),
    ventasTotal: ventas.length,
    compras: compras.slice(0, 80).map((fila) => ({
      numero: fila.numero || '',
      proveedor: fila.proveedor || '',
      fecha: fila.fecha || '',
      precioTexto: precioDe(fila.precio, fila.moneda),
    })),
    comprasTotal: compras.length,
    manufactura: manufactura.slice(0, 80).map((fila) => ({
      numero: fila.numero || '',
      cliente: fila.cliente || '',
      fecha: fila.fecha || '',
      cantidadTexto: formatCantidad(fila.cantidad),
    })),
    manufacturaTotal: manufactura.length,
  };
}

async function fichaPorId(id) {
  const numero = Number(id);
  if (!Number.isInteger(numero) || numero <= 0) return null;
  const local = await ProductoStock.findOne({ odooId: numero, activo: { $ne: false } }).lean();
  if (!local) return null;
  return armarFicha(local);
}

async function resolverEtiqueta(buffer) {
  const imagen = await preparar(buffer);
  const [codigos, lectura] = await Promise.all([
    decodificar(imagen),
    leerTexto(imagen),
  ]);
  const productos = await buscar(codigos, lectura);
  const leido = {
    nombre: lectura.nombre,
    referencia: lectura.referencia,
    codigos: unicos([...codigos, ...lectura.codigos]),
    textos: lectura.textos,
  };
  const base = {
    lectura: lectura.lectura,
    lecturaError: lectura.lecturaError,
    leido,
  };
  if (productos.length === 1) {
    return { ...base, estado: 'unico', producto: await armarFicha(productos[0]), items: [] };
  }
  if (productos.length > 1) {
    return { ...base, estado: 'varios', producto: null, items: productos.map(resumir) };
  }
  return { ...base, estado: 'ninguno', producto: null, items: [] };
}

module.exports = { resolverEtiqueta, fichaPorId };
