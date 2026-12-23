const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const Captura = require('../models/Captura');
const OrdenCompra = require('../models/OrdenCompra');
const { subirFactura, olvidarCompras } = require('./compras');
const { publicarChatter } = require('./chatter');
const Contacto = require('../models/Contacto');
const { fold, termRegex } = require('./texto');
const { sumarUso } = require('./usoGrok');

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
  viaticos: 'Gastos - Viáticos',
  recuperoiva: 'Gastos - Recupero IVA',
  reciboadelanto: 'Gastos - Recibo adelanto',
  proveedor: 'De proveedor',
  comun: 'Común',
};
const CLASES_POR_TIPO = {
  factura: ['servicios', 'proveedores', 'gastos', 'viaticos', 'recuperoiva', 'reciboadelanto'],
  remito: ['proveedor', 'comun'],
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

function claseDeTipo(tipo, valor) {
  const clase = claseDe(valor);
  const permitidas = CLASES_POR_TIPO[tipo] || [];
  return permitidas.includes(clase) ? clase : '';
}

function etiquetaClase(clase) {
  return CLASES[clase] || '';
}

function puedeVerCaptura(user, doc) {
  if (!user || !doc) return false;
  if (user.nivel === 'administrador') return true;
  const nav = require('./navVisibilidad').navDe(user);
  if (nav.administracion && (doc.clase === 'gastos' || doc.clase === 'viaticos' || doc.clase === 'recuperoiva' || doc.clase === 'reciboadelanto')) return true;
  if (!user.id) return false;
  const id = String(user.id);
  return String(doc.usuarioId || '') === id || String(doc.subidoPorId || '') === id;
}

function juntarVisibles(filtro, user) {
  if (user && user.nivel === 'administrador') return filtro || {};
  const id = user && user.id ? String(user.id) : '';
  const propio = { $or: [{ usuarioId: id }, { subidoPorId: id }] };
  if (!filtro || !Object.keys(filtro).length) return propio;
  if (filtro.$and) return { $and: filtro.$and.concat([propio]) };
  return { $and: [filtro, propio] };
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

function bordeBlanco(data, width, height, channels) {
  const filaClara = (y) => {
    let suma = 0;
    let oscuros = 0;
    for (let x = 0; x < width; x += 1) {
      const valor = data[(y * width + x) * channels];
      suma += valor;
      if (valor < 228) oscuros += 1;
    }
    return suma / width >= 246 && oscuros <= Math.max(40, Math.round(width * 0.04));
  };
  const columnaClara = (x) => {
    let suma = 0;
    let oscuros = 0;
    for (let y = 0; y < height; y += 1) {
      const valor = data[(y * width + x) * channels];
      suma += valor;
      if (valor < 228) oscuros += 1;
    }
    return suma / height >= 246 && oscuros <= Math.max(40, Math.round(height * 0.04));
  };
  let arriba = 0;
  let abajo = height - 1;
  let izquierda = 0;
  let derecha = width - 1;
  while (arriba < abajo && filaClara(arriba)) arriba += 1;
  while (abajo > arriba && filaClara(abajo)) abajo -= 1;
  while (izquierda < derecha && columnaClara(izquierda)) izquierda += 1;
  while (derecha > izquierda && columnaClara(derecha)) derecha -= 1;
  if (arriba === 0 && abajo === height - 1 && izquierda === 0 && derecha === width - 1) return null;
  if (derecha - izquierda < 40 || abajo - arriba < 40) return null;
  return { left: izquierda, top: arriba, width: derecha - izquierda + 1, height: abajo - arriba + 1 };
}

async function normalizar(buffer) {
  let base = await sharp(buffer, { failOn: 'none' }).rotate().flatten({ background: BLANCO }).toBuffer();
  try {
    const leida = await sharp(base).raw().toBuffer({ resolveWithObject: true });
    const zona = bordeBlanco(leida.data, leida.info.width, leida.info.height, leida.info.channels);
    if (zona) base = await sharp(base).extract(zona).toBuffer();
  } catch (err) {
    // Si toda la foto es blanca, el recorte no aplica.
  }
  const salida = await sharp(base)
    .resize(ANCHO, ALTO, { fit: 'inside', withoutEnlargement: false })
    .jpeg({ quality: CALIDAD, mozjpeg: true, chromaSubsampling: '4:4:4' })
    .toBuffer();
  const meta = await sharp(salida).metadata();
  return {
    buffer: salida,
    ancho: meta.width || ANCHO,
    alto: meta.height || ALTO,
    peso: salida.length,
  };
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

function itemsDe(valor) {
  if (!Array.isArray(valor)) return [];
  return valor.slice(0, 8).map((item) => ({
    descripcion: String((item && (item.descripcion || item.detalle)) || '').replace(/\s+/g, ' ').trim().slice(0, 120),
    cantidad: precioDe(item && item.cantidad),
    precio: precioDe(item && (item.precio != null ? item.precio : item.precioUnitario)),
  })).filter((item) => item.descripcion || item.precio != null);
}

function codigoOrden(valor) {
  const texto = String(valor || '').toUpperCase().replace(/\s+/g, '');
  const hallado = texto.match(/P\d{3,6}/);
  return hallado ? hallado[0] : '';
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

async function imagenParaLectura(buffer) {
  try {
    return await sharp(buffer, { failOn: 'none' })
      .rotate()
      .resize(1600, 2200, { fit: 'inside', withoutEnlargement: false })
      .jpeg({ quality: 85, mozjpeg: true })
      .toBuffer();
  } catch (err) {
    return buffer;
  }
}

async function leerReciboAdelanto(buffer) {
  const clave = String(process.env.XAI_API_KEY || '').trim();
  if (!clave) {
    return { persona: '', monto: null, error: 'Falta la clave de Grok. Se carga en API SPmovil.' };
  }
  const modelo = String(process.env.XAI_MODEL || 'grok-4.7').trim() || 'grok-4.7';
  const paraLeer = await imagenParaLectura(buffer);
  const pedido = {
    model: modelo,
    reasoning: { effort: /^grok-4\.3(?:-|$)/i.test(modelo) ? 'none' : 'low' },
    max_output_tokens: 300,
    input: [{
      role: 'user',
      content: [
        {
          type: 'input_image',
          image_url: `data:image/jpeg;base64,${paraLeer.toString('base64')}`,
          detail: 'high',
        },
        {
          type: 'input_text',
          text: [
            'Leé este recibo de adelanto.',
            'Respondé solo un JSON con las claves persona y monto.',
            'persona es el nombre de la persona a la que se le asignó o entregó el adelanto.',
            'monto es el importe, número con punto decimal y sin separador de miles.',
            'En tickets argentinos el punto separa miles y la coma los decimales: 189005,11 es 189005.11. No omitas dígitos.',
            'Si un dato no está, dejalo vacío o null. No inventes.',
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
      return { persona: '', monto: null, error: 'No se pudo leer el recibo.' };
    }
    const leido = jsonDe(textoRespuesta(data)) || {};
    return {
      persona: String(leido.persona || leido.nombre || '').replace(/\s+/g, ' ').trim().slice(0, 80),
      monto: precioDe(leido.monto != null ? leido.monto : leido.precio),
      error: '',
    };
  } catch (err) {
    return { persona: '', monto: null, error: 'No se pudo leer el recibo.' };
  } finally {
    clearTimeout(timer);
  }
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
      ordenCompra: '',
      items: [],
      precio: null,
      moneda: '',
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
          detail: 'high',
        },
        {
          type: 'input_text',
          text: [
            'Leé esta factura o tique argentino.',
            'Respondé solo un JSON con las claves razonSocial, cuit, numero, ordenCompra, items, precio y moneda.',
            'razonSocial es quien emite la factura, el nombre del comercio o empresa de arriba.',
            'cuit es el CUIT del emisor, con guiones. No uses el CUIT del cliente.',
            'numero es el comprobante completo, con punto de venta y ceros, como 00004-00152202.',
            'ordenCompra es el número de orden de compra del cliente si está impreso, como P01234. Si no está, vacío. No uses el número de la factura.',
            'items es una lista de hasta 8 renglones de productos, cada uno con descripcion, cantidad y precio unitario. No pongas subtotales, IVA ni impuestos como renglones. Si no se leen, una lista vacía.',
            'precio es el TOTAL a pagar, número con punto decimal y sin separador de miles.',
            'En tickets argentinos el punto separa miles y la coma los decimales: 189005,11 es 189005.11. No omitas dígitos.',
            'moneda es ARS, USD u otra que figure. Si no se lee, usá ARS.',
            'Si un dato no está en la imagen, dejalo vacío o null. No inventes.',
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
        lectura: 'error',
        lecturaError: String(detalle || `No se pudo leer la factura (${res.status}).`).replace(/\s+/g, ' ').trim().slice(0, 240),
        razonSocial: '',
        cuit: '',
        numero: '',
        ordenCompra: '',
        items: [],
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
      ordenCompra: codigoOrden(leido.ordenCompra || leido.orden_compra),
      items: itemsDe(leido.items),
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
      ordenCompra: '',
      items: [],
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
    doc.ordenCompra,
    ...(doc.items || []).map((item) => item.descripcion),
    doc.moneda,
  ].filter(Boolean).join(' '));
}

function lecturaVacia() {
  return { lectura: '', lecturaError: '', razonSocial: '', cuit: '', numero: '', ordenCompra: '', items: [], precio: null, moneda: '' };
}

function juntarLecturas(lecturas) {
  const salida = lecturaVacia();
  const items = [];
  (lecturas || []).forEach((leida) => {
    if (!leida) return;
    if (leida.lectura === 'leida') {
      salida.lectura = 'leida';
      salida.lecturaError = '';
      if (!salida.razonSocial && leida.razonSocial) salida.razonSocial = leida.razonSocial;
      if (!salida.cuit && leida.cuit) salida.cuit = leida.cuit;
      if (!salida.numero && leida.numero) salida.numero = leida.numero;
      if (!salida.ordenCompra && leida.ordenCompra) salida.ordenCompra = leida.ordenCompra;
      if (leida.precio != null) salida.precio = leida.precio;
      if (leida.moneda) salida.moneda = leida.moneda;
      (leida.items || []).forEach((item) => {
        if (items.length < 8) items.push(item);
      });
    } else if (!salida.lectura) {
      salida.lectura = leida.lectura || '';
      salida.lecturaError = leida.lecturaError || '';
    }
  });
  salida.items = items;
  return salida;
}

async function apilarPaginas(paginas) {
  if (paginas.length === 1) return paginas[0];
  const metas = [];
  for (const pagina of paginas) metas.push(await sharp(pagina.buffer).metadata());
  const ancho = Math.max(...metas.map((meta) => meta.width || 1));
  const alto = metas.reduce((suma, meta) => suma + (meta.height || 1), 0);
  let top = 0;
  const capas = paginas.map((pagina, indice) => {
    const capa = { input: pagina.buffer, left: 0, top };
    top += metas[indice].height || 1;
    return capa;
  });
  const buffer = await sharp({
    create: { width: ancho, height: alto, channels: 3, background: BLANCO },
  }).composite(capas).jpeg({ quality: CALIDAD, mozjpeg: true, chromaSubsampling: '4:4:4' }).toBuffer();
  return { buffer, ancho, alto, peso: buffer.length };
}

async function guardarImagenLista(tipo, imagen) {
  const relativo = nombreArchivo(tipo);
  const destino = rutaDe(relativo);
  await fs.promises.mkdir(path.dirname(destino), { recursive: true });
  await fs.promises.writeFile(destino, imagen.buffer);
  return { ...imagen, archivo: relativo };
}

async function crearCaptura(tipo, buffer, usuario, clase) {
  return crearCapturaPaginas(tipo, [buffer], usuario, clase);
}

async function leerPaginasCaptura(tipo, paginas) {
  const lista = (paginas || []).filter((pagina) => pagina && pagina.length);
  if (!lista.length) {
    const error = new Error('Falta la foto.');
    error.status = 400;
    throw error;
  }
  const normalizadas = [];
  try {
    for (const pagina of lista) normalizadas.push(await normalizar(pagina));
  } catch (err) {
    const error = new Error('La foto no se pudo leer.');
    error.status = 400;
    throw error;
  }
  let lectura = lecturaVacia();
  if (tipo === 'factura') {
    const lecturas = [];
    for (const pagina of normalizadas) lecturas.push(await leerFactura(pagina.buffer));
    lectura = juntarLecturas(lecturas);
  }
  return lectura;
}

async function crearCapturaPaginas(tipo, paginas, usuario, clase, extra) {
  if (!TIPOS[tipo]) {
    const error = new Error('Elegí remito, factura o cheque.');
    error.status = 400;
    throw error;
  }
  const lista = (paginas || []).filter((pagina) => pagina && pagina.length);
  if (!lista.length) {
    const error = new Error('Falta la foto.');
    error.status = 400;
    throw error;
  }
  const normalizadas = [];
  try {
    for (const pagina of lista) normalizadas.push(await normalizar(pagina));
  } catch (err) {
    const error = new Error('La foto no se pudo leer.');
    error.status = 400;
    throw error;
  }
  let lectura = extra && extra.lectura ? extra.lectura : lecturaVacia();
  if (!(extra && extra.lectura) && tipo === 'factura') {
    const lecturas = [];
    for (const pagina of normalizadas) lecturas.push(await leerFactura(pagina.buffer));
    lectura = juntarLecturas(lecturas);
  }
  const junta = await apilarPaginas(normalizadas);
  const imagen = await guardarImagenLista(tipo, junta);
  const subio = extra && extra.subio;
  const doc = {
    tipo,
    clase: claseDeTipo(tipo, clase),
    archivo: imagen.archivo,
    ancho: imagen.ancho,
    alto: imagen.alto,
    peso: imagen.peso,
    usuarioId: usuario && usuario.id ? String(usuario.id) : '',
    usuario: usuario && (usuario.nombre || usuario.email) || '',
    subidoPorId: subio && subio.id ? String(subio.id) : '',
    subidoPor: subio && (subio.nombre || subio.email) || '',
    ...lectura,
  };
  doc.texto = textoBusqueda(doc);
  doc.imagen = imagen.buffer;
  return Captura.create(doc);
}

async function crearReciboAdelanto(paginas, asignado, monto, subio) {
  const lista = (paginas || []).filter((pagina) => pagina && pagina.length);
  if (!lista.length) {
    const error = new Error('Falta la foto.');
    error.status = 400;
    throw error;
  }
  const normalizadas = [];
  for (const pagina of lista) normalizadas.push(await normalizar(pagina));
  const junta = await apilarPaginas(normalizadas);
  const imagen = await guardarImagenLista('factura', junta);
  const nombre = asignado && (asignado.nombre || asignado.email) || '';
  const lecturas = [];
  for (const pagina of normalizadas) lecturas.push(await leerFactura(pagina.buffer));
  const lectura = juntarLecturas(lecturas);
  const doc = {
    tipo: 'factura',
    clase: 'viaticos',
    archivo: imagen.archivo,
    ancho: imagen.ancho,
    alto: imagen.alto,
    peso: imagen.peso,
    usuarioId: asignado && asignado.id ? String(asignado.id) : '',
    usuario: nombre,
    subidoPorId: subio && subio.id ? String(subio.id) : '',
    subidoPor: subio && (subio.nombre || subio.email) || '',
    lectura: lectura.lectura || 'leida',
    lecturaError: lectura.lecturaError || '',
    razonSocial: lectura.razonSocial || '',
    cuit: lectura.cuit || '',
    numero: lectura.numero || '',
    ordenCompra: lectura.ordenCompra || '',
    items: lectura.items || [],
    precio: monto,
    moneda: lectura.moneda || 'ARS',
  };
  doc.texto = textoBusqueda(doc);
  doc.imagen = imagen.buffer;
  return Captura.create(doc);
}

async function cambiarAdelanto(id, asignado, monto) {
  const doc = await Captura.findById(id);
  if (!doc || (doc.clase !== 'viaticos' && doc.clase !== 'reciboadelanto')) return false;
  const nombre = asignado && (asignado.nombre || asignado.email) || '';
  if (!nombre || monto == null) return false;
  doc.usuarioId = String(asignado.id);
  doc.usuario = nombre;
  doc.precio = monto;
  doc.texto = textoBusqueda(doc);
  await doc.save();
  return true;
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

const CAMPOS_ORDEN = 'odooId numero proveedor proveedorId titulo referencia facturas total moneda estado facturacionEtiqueta facturacionClase lineas';

function precioCerca(a, b) {
  const x = Number(a);
  const y = Number(b);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  const diff = Math.abs(x - y);
  const base = Math.max(Math.abs(x), Math.abs(y));
  if (diff <= 1 || diff <= base * 0.01) return true;
  return [10, 100, 1000].some((paso) => {
    if (paso > base * 0.05) return false;
    const rx = Math.round(x / paso) * paso;
    const ry = Math.round(y / paso) * paso;
    return Math.abs(rx - y) <= 0.5 || Math.abs(ry - x) <= 0.5;
  });
}

function mismoTotal(orden, precio, moneda) {
  if (precio == null || orden.total == null) return false;
  const monedaOrden = String(orden.moneda || '').toUpperCase();
  const monedaFactura = String(moneda || '').toUpperCase();
  if (monedaFactura && monedaOrden && monedaFactura !== monedaOrden) return false;
  return precioCerca(orden.total, precio);
}

function mismoProveedor(orden, contacto) {
  if (!contacto) return true;
  if (orden.proveedorId && contacto.odooId && Number(orden.proveedorId) === Number(contacto.odooId)) return true;
  const nombre = fold(contacto.nombre);
  const proveedor = fold(orden.proveedor);
  if (nombre.length < 4 || proveedor.length < 4) return false;
  return proveedor.includes(nombre) || nombre.includes(proveedor);
}

async function contactoDe(captura) {
  const digitos = String(captura.cuit || '').replace(/\D/g, '');
  if (digitos.length !== 11) return null;
  const patron = digitos.split('').join('\\D*');
  return Contacto.findOne({ fiscal: new RegExp(patron) })
    .select('odooId nombre fiscal proveedor cliente')
    .lean();
}

async function ubicarOrden(captura, contacto) {
  const codigo = codigoOrden(captura.ordenCompra);
  if (codigo) {
    const exactas = await OrdenCompra.find({
      numero: new RegExp(`^${codigo}$`, 'i'),
      estado: { $ne: 'cancel' },
    }).select(CAMPOS_ORDEN).limit(5).lean();
    if (exactas.length === 1 && (!contacto || mismoProveedor(exactas[0], contacto))) {
      return {
        elegida: exactas[0],
        candidatas: exactas,
        motivo: `La factura trae el número ${exactas[0].numero}.`,
      };
    }
    if (exactas.length === 1) {
      return {
        elegida: null,
        candidatas: [],
        motivo: `La factura dice ${codigo}, pero esa orden no es de este proveedor.`,
      };
    }
  }

  if (!contacto) return { elegida: null, candidatas: [], motivo: '' };
  const filtro = { estado: 'purchase' };
  if (contacto.odooId) filtro.proveedorId = contacto.odooId;
  else if (fold(contacto.nombre).length >= 4) filtro.proveedor = termRegex(contacto.nombre);
  else return { elegida: null, candidatas: [], motivo: '' };

  let candidatas = await OrdenCompra.find(filtro)
    .sort({ confirmacion: -1, numero: -1 })
    .limit(20)
    .select(CAMPOS_ORDEN)
    .lean();
  if (!contacto.odooId) candidatas = candidatas.filter((orden) => mismoProveedor(orden, contacto));
  candidatas = candidatas
    .map((orden) => ({ ...orden, ...puntajeOrden(orden, captura) }))
    .sort((a, b) => b.puntos - a.puntos || String(b.numero).localeCompare(String(a.numero)));

  const mejor = candidatas[0];
  const segunda = candidatas[1];
  if (mejor && mejor.puntos >= 5 && (!segunda || mejor.puntos - segunda.puntos >= 3)) {
    return {
      elegida: mejor,
      candidatas,
      motivo: mejor.razones,
    };
  }
  if (candidatas.length === 1) {
    return {
      elegida: candidatas[0],
      candidatas,
      motivo: `Es la única orden confirmada de ${contacto.nombre || 'este proveedor'}.`,
    };
  }
  return { elegida: null, candidatas, motivo: '' };
}

function cerca(a, b) {
  if (a == null || b == null) return false;
  return precioCerca(a, b);
}

function tokens(valor) {
  return fold(valor).split(/[^a-z0-9]+/).filter((parte) => parte.length >= 4);
}

function lineaParecida(linea, item) {
  if (item.precio != null && cerca(linea.precio, item.precio)) return true;
  if (item.precio != null && item.cantidad != null && cerca(linea.subtotal, item.precio * item.cantidad)) return true;
  const deOrden = new Set(tokens(`${linea.detalle || ''} ${linea.producto || ''}`));
  return tokens(item.descripcion).some((parte) => deOrden.has(parte));
}

function puntajeOrden(orden, captura) {
  let puntos = 0;
  const partes = [];
  const lineas = Array.isArray(orden.lineas) ? orden.lineas : [];
  if (mismoTotal(orden, captura.precio, captura.moneda)) {
    puntos += 6;
    partes.push('el total coincide');
  } else if (captura.precio != null && lineas.some((linea) => cerca(linea.subtotal, captura.precio) || cerca(linea.precio, captura.precio))) {
    puntos += 5;
    partes.push('el importe coincide con un ítem');
  }
  const items = Array.isArray(captura.items) ? captura.items : [];
  const coincidencias = items.filter((item) => lineas.some((linea) => lineaParecida(linea, item))).length;
  if (coincidencias) {
    puntos += Math.min(4, coincidencias * 2);
    partes.push(coincidencias === 1 ? 'un ítem coincide' : `${coincidencias} ítems coinciden`);
  }
  const numero = fold(captura.numero).replace(/[^a-z0-9]/g, '');
  const referencia = fold([orden.referencia, orden.titulo, orden.facturas].filter(Boolean).join(' ')).replace(/[^a-z0-9]/g, '');
  if (numero.length >= 4 && referencia.includes(numero)) {
    puntos += 4;
    partes.push('la referencia trae el número de factura');
  }
  const texto = partes.join(' y ');
  return {
    puntos,
    razones: texto ? `${texto.charAt(0).toUpperCase()}${texto.slice(1)}.` : '',
  };
}

async function sugerencias(captura) {
  if (!captura || captura.tipo !== 'factura') return { ordenes: [], contacto: null, elegida: null, motivo: '' };
  const contacto = await contactoDe(captura);
  if (captura.clase === 'proveedores') {
    const ubicacion = await ubicarOrden(captura, contacto);
    return {
      contacto,
      ordenes: ubicacion.candidatas,
      elegida: ubicacion.elegida,
      motivo: ubicacion.motivo,
    };
  }
  const ordenes = [];
  const razon = fold(captura.razonSocial);
  if (razon.length >= 4) {
    const encontradas = await OrdenCompra.find({ texto: termRegex(razon), estado: { $ne: 'cancel' } })
      .sort({ confirmacion: -1, numero: -1 })
      .limit(3)
      .select(CAMPOS_ORDEN)
      .lean();
    ordenes.push(...encontradas);
  }
  return { ordenes, contacto, elegida: null, motivo: '' };
}

async function anotarFactura(ordenId, texto, usuario) {
  try {
    await publicarChatter('purchase.order', ordenId, {
      tipo: 'nota',
      texto,
      email: usuario && usuario.email,
      nombre: (usuario && (usuario.nombre || usuario.email)) || 'Sputnik',
    });
  } catch (err) {
    // La factura ya quedó en la orden. La nota no tiene que frenar eso.
  }
}

async function cargarOrdenDetectada(doc, usuario) {
  if (!doc || doc.clase !== 'proveedores') return { cargada: false, elegida: null, motivo: '', ordenes: [] };
  if (doc.ordenCargadaId) {
    return {
      cargada: true,
      elegida: { odooId: doc.ordenCargadaId, numero: doc.ordenCargadaNumero, proveedor: '' },
      motivo: '',
      ordenes: [],
    };
  }
  const extra = await sugerencias(doc);
  if (!extra.elegida) return { cargada: false, elegida: null, motivo: extra.motivo, ordenes: extra.ordenes };
  try {
    const guardada = doc.imagen && (Buffer.isBuffer(doc.imagen) ? doc.imagen : Buffer.from(doc.imagen));
    const bytes = guardada && guardada.length ? guardada : await asegurarImagen(doc);
    if (!bytes) {
      const error = new Error('No está la foto de la factura.');
      error.status = 400;
      throw error;
    }
    await subirFactura(extra.elegida.odooId, {
      buffer: bytes,
      originalname: `factura-${doc.numero || 'foto'}.jpg`,
      mimetype: 'image/jpeg',
    });
    olvidarCompras();
    await anotarFactura(extra.elegida.odooId, 'Factura cargada automaticamente', usuario);
    await Captura.updateOne({ _id: doc._id }, {
      $set: {
        ordenCargadaId: extra.elegida.odooId,
        ordenCargadaNumero: extra.elegida.numero || '',
        ordenCargaError: '',
      },
    });
    return { cargada: true, elegida: extra.elegida, motivo: extra.motivo, ordenes: extra.ordenes };
  } catch (err) {
    const mensaje = String((err && err.status && err.message) || 'No se pudo cargar la factura en la orden.').replace(/\s+/g, ' ').trim().slice(0, 240);
    await Captura.updateOne({ _id: doc._id }, { $set: { ordenCargaError: mensaje } });
    return { cargada: false, error: mensaje, elegida: extra.elegida, motivo: extra.motivo, ordenes: extra.ordenes };
  }
}

async function cambiarClase(id, clase, usuario) {
  const nueva = claseDeTipo('factura', clase);
  if (!nueva) return false;
  const doc = await Captura.findById(id).select('-imagen');
  if (!doc || doc.tipo !== 'factura') return false;
  doc.clase = nueva;
  doc.texto = textoBusqueda(doc);
  await doc.save();
  if (nueva === 'proveedores') await cargarOrdenDetectada(doc, usuario);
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
  claseDeTipo,
  etiquetaTipo,
  etiquetaClase,
  puedeVerCaptura,
  juntarVisibles,
  rutaDe,
  normalizar,
  crearCaptura,
  crearCapturaPaginas,
  leerPaginasCaptura,
  crearReciboAdelanto,
  cambiarAdelanto,
  leerFactura,
  leerReciboAdelanto,
  precioDe,
  asegurarImagen,
  sugerencias,
  cargarOrdenDetectada,
  cambiarClase,
  borrarCaptura,
};
