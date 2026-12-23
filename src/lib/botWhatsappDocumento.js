const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const BotWhatsappCharla = require('../models/BotWhatsappCharla');
const { fold } = require('./texto');
const { pdfAPaginas, MAX_PAGINAS } = require('./pdfImagen');
const {
  tipoDe,
  claseDeTipo,
  crearCapturaPaginas,
  cargarOrdenDetectada,
  normalizar,
} = require('./capturas');

const CARPETA = path.resolve(__dirname, '../../data/whatsapp-docs');
const MAX_BYTES = 20 * 1024 * 1024;

function usuarioCaptura(usuario) {
  if (!usuario) return { id: '', nombre: '', email: '' };
  return {
    id: String(usuario.id || usuario._id || ''),
    nombre: usuario.nombre || '',
    email: usuario.email || '',
  };
}

function esPdf(mime, nombre, buffer) {
  const tipo = String(mime || '').toLowerCase();
  const archivo = String(nombre || '').toLowerCase();
  if (tipo.includes('pdf') || archivo.endsWith('.pdf')) return true;
  return Boolean(buffer && buffer.length >= 4 && buffer.slice(0, 4).toString() === '%PDF');
}

function esImagenArchivo(mime, nombre, buffer) {
  const tipo = String(mime || '').toLowerCase();
  const archivo = String(nombre || '').toLowerCase();
  if (tipo.startsWith('image/') || /\.(jpe?g|png|webp)$/.test(archivo)) return true;
  if (!buffer || buffer.length < 3) return false;
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return true;
  return buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e;
}

function preguntaTipo() {
  return [
    'Me llegó el archivo. ¿Qué es?',
    '1 Factura',
    '2 Remito',
    '3 Otra cosa',
    'Respondé con el número o el nombre. Si no, escribí cancelar.',
  ].join('\n');
}

function preguntaOtra() {
  return [
    '¿Qué es?',
    '1 Cheque',
    '2 Viáticos',
    '3 Recupero IVA',
    '4 Recibo de adelanto',
    'Respondé con el número o el nombre.',
  ].join('\n');
}

function preguntaClase(tipo) {
  if (tipo === 'factura') {
    return [
      '¿En qué categoría lo guardo?',
      '1 Servicios',
      '2 Proveedores',
      '3 Gastos',
      '4 Viáticos',
      '5 Recupero IVA',
      '6 Recibo adelanto',
      'Respondé con el número o el nombre.',
    ].join('\n');
  }
  return [
    '¿En qué categoría lo guardo?',
    '1 De proveedor',
    '2 Común',
    'Respondé con el número o el nombre.',
  ].join('\n');
}

function limpioDe(texto) {
  return fold(texto).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function leerTipo(texto) {
  const limpio = limpioDe(texto);
  if (limpio === '1' || limpio === 'factura' || /\bfactura\b/.test(limpio)) return 'factura';
  if (limpio === '2' || limpio === 'remito' || /\bremito\b/.test(limpio)) return 'remito';
  if (limpio === '3' || limpio === 'otra' || limpio === 'otra cosa' || /\botra cosa\b/.test(limpio)) return 'otra';
  if (limpio === 'cheque' || /\bcheque\b/.test(limpio)) return 'cheque';
  if (/\badelanto\b/.test(limpio) || limpio === 'recibo de adelanto') return 'adelanto';
  if (/\bviaticos?\b/.test(limpio)) return 'viaticos';
  if (/\brecupero\b/.test(limpio)) return 'recuperoiva';
  return '';
}

function leerOtra(texto) {
  const limpio = limpioDe(texto);
  if (tieneOpcion(limpio, 1) || /\bcheque\b/.test(limpio)) return 'cheque';
  if (tieneOpcion(limpio, 2) || /\bviaticos?\b/.test(limpio)) return 'viaticos';
  if (tieneOpcion(limpio, 3) || /\brecupero\b/.test(limpio)) return 'recuperoiva';
  if (tieneOpcion(limpio, 4) || /\badelanto\b/.test(limpio) || /\brecibo\b/.test(limpio)) return 'adelanto';
  return '';
}

function eligeAdelanto(pendiente, texto) {
  if (!pendiente) return false;
  if (pendiente.paso === 'otra') return leerOtra(texto) === 'adelanto';
  if (pendiente.paso === 'clase' && pendiente.tipoDoc === 'factura') {
    return leerClase('factura', texto) === 'reciboadelanto';
  }
  if (pendiente.paso === 'tipo' || !pendiente.tipoDoc) return leerTipo(texto) === 'adelanto';
  return false;
}

function tieneOpcion(limpio, numero) {
  return limpio === String(numero) || new RegExp(`(?:^|\\s)${numero}(?:\\s|$)`).test(limpio);
}

function claseNombrada(tipo, texto) {
  const limpio = limpioDe(texto);
  if (tipo === 'factura') {
    if (/\bservicios?\b/.test(limpio)) return 'servicios';
    if (/\bproveedores\b/.test(limpio)) return 'proveedores';
    if (/\bgastos?\b/.test(limpio)) return 'gastos';
    if (/\bviaticos?\b/.test(limpio)) return 'viaticos';
    if (/\brecupero\b/.test(limpio)) return 'recuperoiva';
    if (/\badelanto\b/.test(limpio)) return 'reciboadelanto';
    return '';
  }
  if (tipo === 'remito') {
    if (/\bproveedor\b/.test(limpio)) return 'proveedor';
    if (/\bcomun\b/.test(limpio)) return 'comun';
    return '';
  }
  return '';
}

function leerClase(tipo, texto) {
  const limpio = limpioDe(texto);
  if (tipo === 'factura') {
    if (tieneOpcion(limpio, 1) || /\bservicios?\b/.test(limpio)) return 'servicios';
    if (tieneOpcion(limpio, 2) || /\bproveedores\b/.test(limpio)) return 'proveedores';
    if (tieneOpcion(limpio, 3) || /\bgastos?\b/.test(limpio)) return 'gastos';
    if (tieneOpcion(limpio, 4) || /\bviaticos?\b/.test(limpio)) return 'viaticos';
    if (tieneOpcion(limpio, 5) || /\brecupero\b/.test(limpio)) return 'recuperoiva';
    if (tieneOpcion(limpio, 6) || /\badelanto\b/.test(limpio)) return 'reciboadelanto';
    return '';
  }
  if (tipo === 'remito') {
    if (tieneOpcion(limpio, 1) || /\bproveedor\b/.test(limpio)) return 'proveedor';
    if (tieneOpcion(limpio, 2) || /\bcomun\b/.test(limpio)) return 'comun';
    return '';
  }
  return '';
}

function esCancelar(texto) {
  const limpio = limpioDe(texto);
  return limpio === 'cancelar' || limpio === 'cancela' || limpio === 'no';
}

function listoParaGuardar(pendiente, texto) {
  if (!pendiente || esCancelar(texto)) return false;
  if (pendiente.paso === 'listo') return true;
  if (pendiente.paso === 'otra') {
    const otra = leerOtra(texto);
    return otra === 'cheque' || otra === 'viaticos' || otra === 'recuperoiva';
  }
  if (pendiente.paso === 'tipo' || !pendiente.tipoDoc) {
    const tipo = leerTipo(texto);
    if (!tipo || tipo === 'otra' || tipo === 'adelanto') return false;
    if (tipo === 'cheque' || tipo === 'viaticos' || tipo === 'recuperoiva') return true;
    return Boolean(claseNombrada(tipo, texto));
  }
  if (pendiente.paso === 'clase') {
    const clase = leerClase(pendiente.tipoDoc, texto);
    if (pendiente.tipoDoc === 'factura' && clase === 'reciboadelanto') return false;
    return Boolean(clase);
  }
  return false;
}

function rutaPendiente(nombre) {
  const limpio = path.basename(String(nombre || ''));
  if (!limpio || limpio.includes('..')) return '';
  return path.join(CARPETA, limpio);
}

async function borrarArchivo(nombre) {
  const ruta = rutaPendiente(nombre);
  if (!ruta) return;
  try { await fs.promises.unlink(ruta); } catch (err) { /* ya no estaba */ }
}

async function guardarPendiente(telefonoCanon, pendiente) {
  await BotWhatsappCharla.updateOne(
    { telefonoCanon },
    { $set: { pendiente }, $setOnInsert: { telefonoCanon } },
    { upsert: true }
  );
}

async function limpiarPendiente(telefonoCanon, pendiente) {
  if (pendiente && pendiente.archivo) await borrarArchivo(pendiente.archivo);
  const anterior = pendiente && pendiente.anterior ? pendiente.anterior : null;
  await BotWhatsappCharla.updateOne({ telefonoCanon }, { $set: { pendiente: anterior } });
}

async function recibirArchivo(telefonoCanon, media) {
  if (!media || !media.buffer || !media.buffer.length) {
    return { error: 'No pude bajar el archivo. Mandalo de nuevo.' };
  }
  const pdf = esPdf(media.mime, media.nombre, media.buffer);
  const imagen = !pdf && esImagenArchivo(media.mime, media.nombre, media.buffer);
  if (!pdf && !imagen) {
    return { error: 'Mandame una foto o un PDF.' };
  }
  if (media.buffer.length > MAX_BYTES) {
    return { error: 'El archivo es demasiado grande. Mandá uno de hasta 20 MB.' };
  }
  const charla = await BotWhatsappCharla.findOne({ telefonoCanon }).select('pendiente').lean();
  const previo = charla && charla.pendiente;
  if (previo && previo.tipo === 'documento') await limpiarPendiente(telefonoCanon, previo);
  const anterior = previo && previo.tipo === 'documento'
    ? (previo.anterior || null)
    : (previo || null);
  await fs.promises.mkdir(CARPETA, { recursive: true });
  const extension = pdf ? '.pdf' : '.jpg';
  const archivo = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${extension}`;
  await fs.promises.writeFile(path.join(CARPETA, archivo), media.buffer);
  const pendiente = {
    tipo: 'documento',
    paso: 'tipo',
    archivo,
    nombre: String(media.nombre || (pdf ? 'documento.pdf' : 'imagen.jpg')).slice(0, 120),
    tipoDoc: '',
    clase: '',
    anterior,
  };
  await guardarPendiente(telefonoCanon, pendiente);
  return { pendiente };
}

async function paginasDeArchivo(buffer, nombre) {
  if (esPdf('', nombre, buffer)) return pdfAPaginas(buffer);
  const imagen = await normalizar(buffer);
  return { paginas: [imagen.buffer], total: 1, usadas: 1 };
}

async function guardarDocumento(pendiente, usuario) {
  const ruta = rutaPendiente(pendiente && pendiente.archivo);
  if (!ruta) return { error: 'Se me perdió el archivo. Mandalo de nuevo.' };
  let pdf;
  try {
    pdf = await fs.promises.readFile(ruta);
  } catch (err) {
    return { error: 'Se me perdió el archivo. Mandalo de nuevo.' };
  }
  let imagen;
  try {
    imagen = await paginasDeArchivo(pdf, pendiente.archivo);
  } catch (err) {
    return { error: 'No pude leer ese archivo. Probá con otra foto o PDF.' };
  }
  const tipo = tipoDe(pendiente.tipoDoc);
  const clase = claseDeTipo(tipo, pendiente.clase);
  if (!tipo) return { error: preguntaTipo() };
  if ((tipo === 'factura' || tipo === 'remito') && !clase) return { error: preguntaClase(tipo) };
  const doc = await crearCapturaPaginas(tipo, imagen.paginas, usuarioCaptura(usuario), clase);
  let carga = null;
  if (doc.clase === 'proveedores') {
    carga = await cargarOrdenDetectada(doc, usuarioCaptura(usuario));
  }
  let texto = 'Subido correctamente';
  if (doc.clase === 'proveedores') {
    if (carga && carga.cargada && carga.elegida && carga.elegida.numero) {
      texto += `\nLa asocié a ${carga.elegida.numero}.`;
    } else {
      texto += '\nNo se pudo asignarle nada.';
    }
  }
  if (imagen.total > imagen.usadas) {
    texto += `\nEl PDF tenía ${imagen.total} páginas. Leí las primeras ${MAX_PAGINAS}.`;
  }
  if (pendiente.anterior) {
    texto += '\nSigue pendiente lo anterior. Si era una cotización, respondé CONFIRMAR o no.';
  }
  return { texto, doc };
}

async function seguirDocumento(telefonoCanon, pendiente, texto, usuario) {
  if (esCancelar(texto)) {
    await limpiarPendiente(telefonoCanon, pendiente);
    const aviso = pendiente && pendiente.anterior
      ? 'Listo, no guardé el archivo. Sigue pendiente lo anterior.'
      : 'Listo, no guardé el archivo.';
    return { texto: aviso };
  }
  const actual = { ...pendiente };
  if (actual.paso === 'otra') {
    const otra = leerOtra(texto);
    if (!otra) return { texto: preguntaOtra() };
    if (otra === 'adelanto') return { texto: preguntaOtra() };
    if (otra === 'cheque') {
      actual.tipoDoc = 'cheque';
      actual.clase = '';
    } else {
      actual.tipoDoc = 'factura';
      actual.clase = otra;
    }
    actual.paso = 'listo';
  } else if (actual.paso === 'tipo' || !actual.tipoDoc) {
    const tipo = leerTipo(texto);
    if (!tipo) return { texto: preguntaTipo() };
    if (tipo === 'otra') {
      actual.paso = 'otra';
      actual.tipoDoc = '';
      await guardarPendiente(telefonoCanon, actual);
      return { texto: preguntaOtra() };
    }
    if (tipo === 'adelanto') return { texto: preguntaTipo() };
    if (tipo === 'viaticos' || tipo === 'recuperoiva') {
      actual.tipoDoc = 'factura';
      actual.clase = tipo;
      actual.paso = 'listo';
    } else {
      actual.tipoDoc = tipo;
      actual.clase = claseNombrada(tipo, texto);
      if (tipo === 'cheque' || actual.clase) actual.paso = 'listo';
      else {
        actual.paso = 'clase';
        await guardarPendiente(telefonoCanon, actual);
        return { texto: preguntaClase(tipo) };
      }
    }
  } else if (actual.paso === 'clase') {
    const clase = leerClase(actual.tipoDoc, texto);
    if (!clase) return { texto: preguntaClase(actual.tipoDoc) };
    actual.clase = clase;
    actual.paso = 'listo';
  }
  const guardado = await guardarDocumento(actual, usuario);
  if (guardado.error && (guardado.error === preguntaTipo() || guardado.error === preguntaClase(actual.tipoDoc))) {
    await guardarPendiente(telefonoCanon, actual);
    return { texto: guardado.error };
  }
  await limpiarPendiente(telefonoCanon, actual);
  if (guardado.error) return { texto: guardado.error };
  return { texto: guardado.texto };
}

module.exports = {
  esPdf,
  preguntaTipo,
  preguntaOtra,
  preguntaClase,
  leerTipo,
  leerOtra,
  leerClase,
  eligeAdelanto,
  listoParaGuardar,
  recibirPdf: recibirArchivo,
  recibirArchivo,
  seguirDocumento,
  limpiarPendiente,
};
