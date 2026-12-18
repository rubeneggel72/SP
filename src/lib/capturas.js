const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const Captura = require('../models/Captura');
const OrdenCompra = require('../models/OrdenCompra');
const Contacto = require('../models/Contacto');
const { fold, termRegex } = require('./texto');

const RAIZ = path.resolve(__dirname, '../../data/documentos');
const ANCHO = 1240;
const ALTO = 1754;
const CALIDAD = 75;
const TIPOS = {
  remito: { carpeta: 'remitos', etiqueta: 'Remito' },
  factura: { carpeta: 'facturas', etiqueta: 'Factura' },
  cheque: { carpeta: 'cheques', etiqueta: 'Cheque' },
};
const CLASES = {
  servicios: 'Servicios',
  proveedores: 'Proveedores',
  gastos: 'Gastos',
};
const BLANCO = { r: 255, g: 255, b: 255 };

function tipoDe(valor) {
  const tipo = String(valor || '').trim().toLowerCase();
  return TIPOS[tipo] ? tipo : '';
}

function etiquetaTipo(tipo) {
  return (TIPOS[tipo] && TIPOS[tipo].etiqueta) || 'Documento';
}

function claseDe(valor) {
  const clase = String(valor || '').trim().toLowerCase();
  return CLASES[clase] ? clase : '';
}

function etiquetaClase(clase) {
  return CLASES[clase] || '';
}

function rutaDe(relativo) {
  const limpio = path.normalize(String(relativo || '')).replace(/^([/\\])+/, '');
  if (!limpio || limpio.split(/[/\\]/).includes('..')) {
    const error = new Error('El archivo no existe.');
    error.status = 404;
    throw error;
  }
  const full = path.resolve(RAIZ, limpio);
  const raiz = RAIZ.endsWith(path.sep) ? RAIZ : RAIZ + path.sep;
  if (full !== RAIZ && !full.startsWith(raiz)) {
    const error = new Error('El archivo no existe.');
    error.status = 404;
    throw error;
  }
  return full;
}

async function normalizar(buffer) {
  const base = sharp(buffer, { failOn: 'none' }).rotate();
  const ajustada = await base.resize(ANCHO, ALTO, {
    fit: 'inside',
    withoutEnlargement: false,
    background: BLANCO,
  }).toBuffer();
  const salida = await sharp(ajustada)
    .flatten({ background: BLANCO })
    .resize(ANCHO, ALTO, { fit: 'contain', background: BLANCO })
    .jpeg({ quality: CALIDAD, mozjpeg: true, chromaSubsampling: '4:4:4' })
    .toBuffer();
  return { buffer: salida, ancho: ANCHO, alto: ALTO, peso: salida.length };
}

function nombreArchivo(tipo) {
  const ahora = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const sello = [
    ahora.getFullYear(),
    pad(ahora.getMonth() + 1),
    pad(ahora.getDate()),
    '-',
    pad(ahora.getHours()),
    pad(ahora.getMinutes()),
    pad(ahora.getSeconds()),
  ].join('');
  const azar = crypto.randomBytes(3).toString('hex');
  return path.posix.join(TIPOS[tipo].carpeta, `${sello}-${azar}.jpg`);
}

async function guardarImagen(tipo, buffer) {
  if (!TIPOS[tipo]) {
    const error = new Error('Elegí remito, factura o cheque.');
    error.status = 400;
    throw error;
  }
  if (!buffer || !buffer.length) {
    const error = new Error('Falta la foto.');
    error.status = 400;
    throw error;
  }
  let imagen;
  try {
    imagen = await normalizar(buffer);
  } catch (err) {
    const error = new Error('La foto no se pudo leer.');
    error.status = 400;
    throw error;
  }
  const relativo = nombreArchivo(tipo);
  const destino = rutaDe(relativo);
  await fs.promises.mkdir(path.dirname(destino), { recursive: true });
  await fs.promises.writeFile(destino, imagen.buffer);
  return { ...imagen, archivo: relativo };
}

function cuitDe(valor) {
  const digitos = String(valor || '').replace(/\D/g, '');
  if (digitos.length !== 11) return '';
  return `${digitos.slice(0, 2)}-${digitos.slice(2, 10)}-${digitos.slice(10)}`;
}

function precioDe(valor) {
  if (valor == null || valor === '') return null;
  if (typeof valor === 'number' && Number.isFinite(valor) && valor >= 0 && valor <= 1e12) {
    return Math.round(valor * 100) / 100;
  }
  let limpio = String(valor).trim().replace(/\s/g, '').replace(/[^\d,.-]/g, '');
  if (!limpio) return null;
  if (limpio.includes(',') && limpio.includes('.')) limpio = limpio.replace(/\./g, '').replace(',', '.');
  else if (limpio.includes(',')) limpio = limpio.replace(',', '.');
  const n = Number(limpio);
  if (!Number.isFinite(n) || n < 0 || n > 1e12) return null;
  return Math.round(n * 100) / 100;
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

async function leerFactura(buffer) {
  const clave = String(process.env.XAI_API_KEY || '').trim();
  if (!clave) {
    return {
      lectura: 'sin-clave',
      lecturaError: 'Falta la clave de Grok. Se carga en API SPmovil.',
      razonSocial: '',
      cuit: '',
      numero: '',
      precio: null,
      moneda: '',
    };
  }
  const modelo = String(process.env.XAI_MODEL || 'grok-4.7').trim() || 'grok-4.7';
  const pedido = {
    model: modelo,
    input: [{
      role: 'user',
      content: [
        {
          type: 'input_image',
          image_url: `data:image/jpeg;base64,${buffer.toString('base64')}`,
          detail: 'high',
        },
        {
          type: 'input_text',
          text: [
            'Leé esta factura argentina.',
            'Respondé solo un JSON con las claves razonSocial, cuit, numero, precio y moneda.',
            'razonSocial es quien emite la factura.',
            'cuit va con guiones si está.',
            'numero es el comprobante, con punto de venta si figura.',
            'precio es el total a pagar, número con punto decimal y sin separador de miles.',
            'moneda es ARS, USD u otra que figure. Si no se lee, usá ARS.',
            'Si un dato no está en la imagen, dejalo vacío o null. No inventes.',
          ].join(' '),
        },
      ],
    }],
  };
  const controlador = new AbortController();
  const timer = setTimeout(() => controlador.abort(), 50000);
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
    if (!res.ok) {
      const error = data && data.error;
      const detalle = (error && typeof error === 'object' && (error.message || error.code))
        || (typeof error === 'string' && error)
        || (data && data.message)
        || crudo;
      return {
        lectura: 'error',
        lecturaError: String(detalle || `No se pudo leer la factura (${res.status}).`).replace(/\s+/g, ' ').trim().slice(0, 240),
        razonSocial: '',
        cuit: '',
        numero: '',
        precio: null,
        moneda: '',
      };
    }
    const leido = jsonDe(textoRespuesta(data)) || {};
    return {
      lectura: 'leida',
      lecturaError: '',
      razonSocial: String(leido.razonSocial || leido.razon_social || '').replace(/\s+/g, ' ').trim().slice(0, 160),
      cuit: cuitDe(leido.cuit),
      numero: String(leido.numero || leido.numeroFactura || '').replace(/\s+/g, ' ').trim().slice(0, 40),
      precio: precioDe(leido.precio),
      moneda: String(leido.moneda || '').replace(/\s+/g, '').trim().slice(0, 8).toUpperCase(),
    };
  } catch (err) {
    return {
      lectura: 'error',
      lecturaError: err && err.name === 'AbortError'
        ? 'La lectura de la factura tardó demasiado.'
        : String(`No se pudo conectar con Grok. ${err && err.message || ''}`).replace(/\s+/g, ' ').trim().slice(0, 240),
      razonSocial: '',
      cuit: '',
      numero: '',
      precio: null,
      moneda: '',
    };
  } finally {
    clearTimeout(timer);
  }
}

function textoBusqueda(doc) {
  return fold([
    etiquetaTipo(doc.tipo),
    etiquetaClase(doc.clase),
    doc.usuario,
    doc.razonSocial,
    doc.cuit,
    doc.numero,
    doc.moneda,
  ].filter(Boolean).join(' '));
}

async function crearCaptura(tipo, buffer, usuario, clase) {
  const imagen = await guardarImagen(tipo, buffer);
  const lectura = tipo === 'factura'
    ? await leerFactura(imagen.buffer)
    : { lectura: '', lecturaError: '', razonSocial: '', cuit: '', numero: '', precio: null, moneda: '' };
  const doc = {
    tipo,
    clase: tipo === 'factura' ? claseDe(clase) : '',
    archivo: imagen.archivo,
    ancho: imagen.ancho,
    alto: imagen.alto,
    peso: imagen.peso,
    usuarioId: usuario && usuario.id ? String(usuario.id) : '',
    usuario: usuario && (usuario.nombre || usuario.email) || '',
    ...lectura,
  };
  doc.texto = textoBusqueda(doc);
  doc.imagen = imagen.buffer;
  return Captura.create(doc);
}

async function asegurarImagen(doc) {
  if (!doc) return null;
  const guardada = doc.imagen && (Buffer.isBuffer(doc.imagen) ? doc.imagen : Buffer.from(doc.imagen));
  if (guardada && guardada.length) return guardada;
  let bytes = null;
  try {
    bytes = await fs.promises.readFile(rutaDe(doc.archivo));
  } catch (err) {
    return null;
  }
  if (!bytes || !bytes.length) return null;
  await Captura.updateOne({ _id: doc._id }, { $set: { imagen: bytes } });
  return bytes;
}

async function sugerencias(captura) {
  if (!captura || captura.tipo !== 'factura') return { ordenes: [], contacto: null };
  const ordenes = [];
  const razon = fold(captura.razonSocial);
  if (razon.length >= 4) {
    const encontradas = await OrdenCompra.find({ texto: termRegex(razon), estado: { $ne: 'cancel' } })
      .sort({ confirmacion: -1, numero: -1 })
      .limit(3)
      .select('odooId numero proveedor titulo')
      .lean();
    ordenes.push(...encontradas);
  }
  let contacto = null;
  const digitos = String(captura.cuit || '').replace(/\D/g, '');
  if (digitos.length === 11) {
    const patron = digitos.split('').join('\\D*');
    contacto = await Contacto.findOne({ fiscal: new RegExp(patron) })
      .select('nombre fiscal proveedor cliente')
      .lean();
  }
  return { ordenes, contacto };
}

async function cambiarClase(id, clase) {
  const nueva = claseDe(clase);
  if (!nueva) return false;
  const doc = await Captura.findById(id).select('-imagen');
  if (!doc || doc.tipo !== 'factura') return false;
  doc.clase = nueva;
  doc.texto = textoBusqueda(doc);
  await doc.save();
  return true;
}

async function borrarCaptura(id) {
  const doc = await Captura.findById(id);
  if (!doc) return false;
  try {
    const archivo = rutaDe(doc.archivo);
    if (fs.existsSync(archivo)) fs.unlinkSync(archivo);
  } catch (err) {
    // El registro se borra igual si el archivo ya no está.
  }
  await doc.deleteOne();
  return true;
}

module.exports = {
  RAIZ,
  ANCHO,
  ALTO,
  CALIDAD,
  TIPOS,
  tipoDe,
  claseDe,
  etiquetaTipo,
  etiquetaClase,
  rutaDe,
  normalizar,
  crearCaptura,
  asegurarImagen,
  sugerencias,
  cambiarClase,
  borrarCaptura,
};
