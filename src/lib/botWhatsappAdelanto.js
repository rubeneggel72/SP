const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const BotWhatsappCharla = require('../models/BotWhatsappCharla');
const User = require('../models/User');
const { fold } = require('./texto');
const { formatPrecio } = require('./format');
const { pdfAPaginas } = require('./pdfImagen');
const {
  leerReciboAdelanto,
  crearReciboAdelanto,
  precioDe,
  normalizar,
} = require('./capturas');

const CARPETA = path.resolve(__dirname, '../../data/whatsapp-docs');
const MAX_BYTES = 20 * 1024 * 1024;

function usuarioCorto(usuario) {
  if (!usuario) return { id: '', nombre: '', email: '' };
  return {
    id: String(usuario.id || usuario._id || ''),
    nombre: usuario.nombre || '',
    email: usuario.email || '',
  };
}

function limpioDe(texto) {
  return fold(texto).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function esCancelar(texto) {
  const limpio = limpioDe(texto);
  return limpio === 'cancelar' || limpio === 'cancela';
}

function esSi(texto) {
  const limpio = String(texto || '').trim().replace(/\s+/g, ' ');
  return /^(s[ií]|confirmo|confirmar|dale|ok|de acuerdo)[.!]?$/i.test(limpio);
}

function esNo(texto) {
  return /^(no|incorrecto|mal)[.!]?$/i.test(String(texto || '').trim());
}

function pareceConsulta(texto) {
  const limpio = limpioDe(texto);
  if (!limpio) return false;
  if (limpio.split(' ').length >= 5) return true;
  return /\b(hola|orden|ordenes|corte|cortes|stock|dato|datos|consulta|consultar|busca|buscar|pasame|pasa|podes|quiero|necesito|cual|como|donde)\b/.test(limpio);
}

function sigueAdelanto(pendiente, texto) {
  if (!pendiente || pendiente.tipo !== 'adelanto') return false;
  if (esCancelar(texto) || limpioDe(texto) === 'volver' || limpioDe(texto) === 'volve' || limpioDe(texto) === 'atras') return true;
  if (pareceConsulta(texto)) return false;
  if (pendiente.paso === 'confirmar') return esSi(texto) || esNo(texto);
  return Boolean(montoDeTexto(texto) || nombreDeTexto(texto));
}

function esReciboAdelanto(texto) {
  const limpio = limpioDe(texto);
  return limpio === '4' || /\badelanto\b/.test(limpio) || /\brecibo\b/.test(limpio);
}

function esImagen(mime, nombre) {
  const tipo = String(mime || '').toLowerCase();
  const archivo = String(nombre || '').toLowerCase();
  return tipo.startsWith('image/') || /\.(jpe?g|png|webp)$/.test(archivo);
}

function esPdf(mime, nombre) {
  const tipo = String(mime || '').toLowerCase();
  const archivo = String(nombre || '').toLowerCase();
  return tipo.includes('pdf') || archivo.endsWith('.pdf');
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

async function limpiarAdelanto(telefonoCanon, pendiente) {
  if (pendiente && pendiente.archivo) await borrarArchivo(pendiente.archivo);
  const anterior = pendiente && pendiente.anterior ? pendiente.anterior : null;
  await BotWhatsappCharla.updateOne({ telefonoCanon }, { $set: { pendiente: anterior } });
}

function preguntaDatos() {
  return 'No pude confirmar el nombre y el monto. Escribí el nombre de la persona y el monto. Si te confundiste, escribí volver.';
}

function preguntaConfirmar(nombre, monto) {
  return `¿Es para ${nombre} y es ${formatPrecio(monto)}? Respondé sí o no. Si te confundiste, escribí volver.`;
}

async function buscarUsuario(nombre) {
  const buscado = fold(nombre).replace(/\s+/g, ' ').trim();
  if (buscado.length < 2) return null;
  const usuarios = await User.find().select('nombre email').lean();
  const exactos = usuarios.filter((usuario) => fold(usuario.nombre) === buscado || fold(usuario.email) === buscado);
  if (exactos.length === 1) return exactos[0];
  const parciales = usuarios.filter((usuario) => {
    const actual = fold(usuario.nombre);
    return actual.length >= 3 && (actual.includes(buscado) || buscado.includes(actual));
  });
  if (parciales.length === 1) return parciales[0];
  return null;
}

function montoDeTexto(texto) {
  const hallado = String(texto || '').match(/(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/g);
  if (!hallado || !hallado.length) return null;
  return precioDe(hallado[hallado.length - 1]);
}

function nombreDeTexto(texto) {
  return String(texto || '')
    .replace(/(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/g, ' ')
    .replace(/\$/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function paginasDe(ruta, nombre) {
  const buffer = await fs.promises.readFile(ruta);
  if (esPdf('', nombre) || buffer.slice(0, 4).toString() === '%PDF') {
    const leido = await pdfAPaginas(buffer);
    return leido.paginas;
  }
  const imagen = await normalizar(buffer);
  return [imagen.buffer];
}

async function leerArchivo(ruta, nombre) {
  const paginas = await paginasDe(ruta, nombre);
  let persona = '';
  let monto = null;
  for (const pagina of paginas) {
    const leido = await leerReciboAdelanto(pagina);
    if (!persona && leido.persona) persona = leido.persona;
    if (monto == null && leido.monto != null) monto = leido.monto;
    if (persona && monto != null) break;
  }
  return { persona, monto, paginas };
}

async function prepararConfirmacion(pendiente, persona, monto) {
  const usuario = persona ? await buscarUsuario(persona) : null;
  if (!usuario || monto == null) {
    pendiente.paso = 'datos';
    pendiente.persona = persona || '';
    pendiente.monto = monto;
    pendiente.usuarioId = '';
    pendiente.usuarioNombre = '';
    return { pendiente, texto: preguntaDatos() };
  }
  pendiente.paso = 'confirmar';
  pendiente.persona = persona;
  pendiente.monto = monto;
  pendiente.usuarioId = String(usuario._id);
  pendiente.usuarioNombre = usuario.nombre || usuario.email || persona;
  return { pendiente, texto: preguntaConfirmar(pendiente.usuarioNombre, monto) };
}

async function recibirAdelanto(telefonoCanon, media, anterior) {
  if (!media || !media.buffer || !media.buffer.length) {
    return { error: 'No pude bajar el recibo. Mandalo de nuevo.' };
  }
  if (!esPdf(media.mime, media.nombre) && !esImagen(media.mime, media.nombre)) {
    return { error: 'Mandá el recibo de adelanto en imagen o PDF.' };
  }
  if (media.buffer.length > MAX_BYTES) {
    return { error: 'El archivo es demasiado grande. Mandá uno de hasta 20 MB.' };
  }
  const charla = await BotWhatsappCharla.findOne({ telefonoCanon }).select('pendiente').lean();
  const previo = charla && charla.pendiente;
  if (previo && (previo.tipo === 'adelanto' || previo.tipo === 'documento') && previo.archivo) {
    await borrarArchivo(previo.archivo);
  }
  await fs.promises.mkdir(CARPETA, { recursive: true });
  const extension = esPdf(media.mime, media.nombre) ? '.pdf' : '.jpg';
  const archivo = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${extension}`;
  await fs.promises.writeFile(path.join(CARPETA, archivo), media.buffer);
  let leido;
  try {
    leido = await leerArchivo(path.join(CARPETA, archivo), archivo);
  } catch (err) {
    await borrarArchivo(archivo);
    return { error: 'No pude leer ese recibo. Probá con otra imagen o PDF.' };
  }
  const pendiente = {
    tipo: 'adelanto',
    paso: 'datos',
    archivo,
    nombre: archivo,
    persona: '',
    monto: null,
    usuarioId: '',
    usuarioNombre: '',
    anterior: anterior || (previo && previo.tipo !== 'adelanto' && previo.tipo !== 'documento' ? previo : (previo && previo.anterior) || null),
  };
  const preparado = await prepararConfirmacion(pendiente, leido.persona, leido.monto);
  await guardarPendiente(telefonoCanon, preparado.pendiente);
  return { pendiente: preparado.pendiente, texto: preparado.texto };
}

async function guardarAdelanto(pendiente, quien) {
  const ruta = rutaPendiente(pendiente && pendiente.archivo);
  if (!ruta || !pendiente.usuarioId || pendiente.monto == null) {
    return { error: preguntaDatos() };
  }
  let paginas;
  try {
    paginas = await paginasDe(ruta, pendiente.archivo);
  } catch (err) {
    return { error: 'Se me perdió el recibo. Mandalo de nuevo.' };
  }
  const asignado = await User.findById(pendiente.usuarioId).select('nombre email').lean();
  if (!asignado) return { error: 'No encontré a esa persona. Escribí el nombre de nuevo.' };
  try {
    await crearReciboAdelanto(paginas, {
      id: String(asignado._id),
      nombre: asignado.nombre || '',
      email: asignado.email || '',
    }, pendiente.monto, usuarioCorto(quien));
  } catch (err) {
    if (err && err.status === 400) return { error: err.message };
    throw err;
  }
  return { texto: `Subido correctamente. Quedó en Viáticos de ${asignado.nombre || asignado.email}.` };
}

async function seguirAdelanto(telefonoCanon, pendiente, texto, quien) {
  if (esCancelar(texto)) {
    await limpiarAdelanto(telefonoCanon, pendiente);
    return { texto: 'Listo, no guardé el recibo.' };
  }
  const actual = { ...pendiente };
  if (actual.paso === 'confirmar') {
    if (esSi(texto)) {
      const guardado = await guardarAdelanto(actual, quien);
      if (guardado.error) {
        actual.paso = 'datos';
        await guardarPendiente(telefonoCanon, actual);
        return { texto: guardado.error };
      }
      await limpiarAdelanto(telefonoCanon, actual);
      return { texto: guardado.texto };
    }
    if (esNo(texto)) {
      actual.paso = 'datos';
      await guardarPendiente(telefonoCanon, actual);
      return { texto: preguntaDatos() };
    }
    return { texto: preguntaConfirmar(actual.usuarioNombre, actual.monto) };
  }
  const persona = nombreDeTexto(texto);
  const monto = montoDeTexto(texto);
  const preparado = await prepararConfirmacion(actual, persona || actual.persona, monto != null ? monto : actual.monto);
  await guardarPendiente(telefonoCanon, preparado.pendiente);
  if (preparado.pendiente.paso !== 'confirmar') {
    if (persona && !preparado.pendiente.usuarioId) {
      return { texto: 'No encontré a esa persona. Escribí el nombre como figura en Usuarios, y el monto.' };
    }
    return { texto: preguntaDatos() };
  }
  return { texto: preparado.texto };
}

module.exports = {
  esReciboAdelanto,
  esImagen,
  recibirAdelanto,
  seguirAdelanto,
  sigueAdelanto,
  limpiarAdelanto,
};
