const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { sesion, ejecutar, fallo } = require('./odoo');
const { formatFecha } = require('./format');
const AdjuntoCotizacion = require('../models/AdjuntoCotizacion');

const RAIZ = path.resolve(__dirname, '../../data/adjuntos');
const TOPE = 15 * 1024 * 1024;

function nombreLimpio(valor) {
  const base = path.basename(String(valor || 'archivo')).replace(/[\r\n"]/g, '').trim();
  return (base || 'archivo').slice(0, 180);
}

function tipoLimpio(valor) {
  const tipo = String(valor || '').trim().slice(0, 120);
  return tipo || 'application/octet-stream';
}

function fechaOdoo(valor) {
  const s = String(valor || '').trim();
  if (!s) return '';
  const iso = s.includes('T') ? s : s.replace(' ', 'T');
  const conZona = /Z$|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`;
  return formatFecha(new Date(conZona));
}

function publicoOdoo(fila) {
  return {
    id: String(fila.id),
    nombre: nombreLimpio(fila.name),
    tipo: tipoLimpio(fila.mimetype),
    peso: Number(fila.file_size) || 0,
    fecha: fechaOdoo(fila.create_date),
  };
}

function publicoLocal(fila) {
  return {
    id: String(fila._id),
    nombre: nombreLimpio(fila.nombre),
    tipo: tipoLimpio(fila.tipo),
    peso: Number(fila.peso) || 0,
    fecha: formatFecha(fila.createdAt),
  };
}

function archivoValido(archivo) {
  if (!archivo || !archivo.buffer || !archivo.buffer.length) {
    throw fallo('Elegí un archivo para adjuntar.', 400);
  }
  if (archivo.buffer.length > TOPE) throw fallo('El archivo supera los 15 MB.', 400);
}

async function idsDeMensajes(uid, modelo, id) {
  try {
    const mensajes = await ejecutar(uid, 'mail.message', 'search_read', [[
      ['model', '=', modelo],
      ['res_id', '=', id],
    ]], { fields: ['attachment_ids'], limit: 80 });
    return [...new Set(mensajes.flatMap((mensaje) => mensaje.attachment_ids || []).filter((adjuntoId) => Number.isInteger(adjuntoId) && adjuntoId > 0))];
  } catch (err) {
    return [];
  }
}

async function leerAdjuntosOdoo(modelo, id) {
  const uid = await sesion();
  let filas;
  try {
    filas = await ejecutar(uid, 'ir.attachment', 'search_read', [[
      ['res_model', '=', modelo],
      ['res_id', '=', id],
      ['res_field', '=', false],
    ]], {
      fields: ['name', 'mimetype', 'file_size', 'create_date', 'type'],
      order: 'id desc',
      limit: 80,
    });
  } catch (err) {
    if (err.status) throw err;
    throw fallo('No se pudieron leer los adjuntos.', 502);
  }
  const vistos = new Set(filas.map((fila) => fila.id));
  const extraIds = (await idsDeMensajes(uid, modelo, id)).filter((adjuntoId) => !vistos.has(adjuntoId));
  if (extraIds.length) {
    try {
      const extras = await ejecutar(uid, 'ir.attachment', 'read', [extraIds, ['name', 'mimetype', 'file_size', 'create_date', 'type', 'res_model', 'res_id']]);
      extras.forEach((fila) => {
        if (!fila || vistos.has(fila.id)) return;
        filas.push(fila);
        vistos.add(fila.id);
      });
    } catch (err) {
      // Los adjuntos del documento ya están; los del mensaje se omiten si Odoo no los deja leer.
    }
  }
  return filas
    .filter((fila) => fila && fila.type !== 'url')
    .map(publicoOdoo);
}

async function perteneceAlDocumento(uid, modelo, id, adjuntoId) {
  const filas = await ejecutar(uid, 'ir.attachment', 'read', [[adjuntoId], ['name', 'mimetype', 'datas', 'type', 'res_model', 'res_id', 'res_field']]);
  const fila = filas && filas[0];
  if (!fila || fila.type === 'url') return null;
  if (fila.res_model === modelo && Number(fila.res_id) === Number(id) && !fila.res_field) return fila;
  const mensajes = await idsDeMensajes(uid, modelo, id);
  if (mensajes.includes(adjuntoId)) return fila;
  return null;
}

async function bajarAdjuntoOdoo(modelo, id, adjuntoId) {
  const n = Number(adjuntoId);
  if (!Number.isInteger(n) || n <= 0) throw fallo('El adjunto no existe.', 404);
  const uid = await sesion();
  let fila;
  try {
    fila = await perteneceAlDocumento(uid, modelo, id, n);
  } catch (err) {
    if (err.status) throw err;
    throw fallo('No se pudo leer el adjunto.', 502);
  }
  if (!fila) throw fallo('El adjunto no existe.', 404);
  const datos = fila.datas;
  if (!datos) throw fallo('El adjunto está vacío.', 404);
  return {
    nombre: nombreLimpio(fila.name),
    tipo: tipoLimpio(fila.mimetype),
    buffer: Buffer.from(String(datos), 'base64'),
  };
}

async function subirAdjuntoOdoo(modelo, id, archivo) {
  archivoValido(archivo);
  const uid = await sesion();
  let creado;
  try {
    creado = await ejecutar(uid, 'ir.attachment', 'create', [[{
      name: nombreLimpio(archivo.originalname),
      mimetype: tipoLimpio(archivo.mimetype),
      datas: archivo.buffer.toString('base64'),
      res_model: modelo,
      res_id: id,
      type: 'binary',
    }]]);
  } catch (err) {
    if (err.status) throw err;
    throw fallo('No se pudo guardar el adjunto en Odoo.', 502);
  }
  const adjuntoId = Array.isArray(creado) ? Number(creado[0]) : Number(creado);
  if (!Number.isInteger(adjuntoId) || adjuntoId <= 0) throw fallo('No se pudo guardar el adjunto en Odoo.', 502);
  try {
    const filas = await ejecutar(uid, 'ir.attachment', 'read', [[adjuntoId], ['name', 'mimetype', 'file_size', 'create_date', 'type']]);
    if (filas && filas[0]) return publicoOdoo(filas[0]);
  } catch (err) {
    // El archivo ya quedó en Odoo.
  }
  return {
    id: String(adjuntoId),
    nombre: nombreLimpio(archivo.originalname),
    tipo: tipoLimpio(archivo.mimetype),
    peso: archivo.buffer.length,
    fecha: formatFecha(new Date()),
  };
}

function rutaLocal(quoteId, archivo) {
  const destino = path.resolve(RAIZ, String(quoteId), String(archivo));
  const raizQuote = path.resolve(RAIZ, String(quoteId));
  if (!destino.startsWith(raizQuote + path.sep) && destino !== raizQuote) {
    throw fallo('El adjunto no existe.', 404);
  }
  return destino;
}

async function listarAdjuntosLocales(quoteId) {
  const filas = await AdjuntoCotizacion.find({ quote: quoteId }).sort({ createdAt: -1 }).lean();
  return filas.map(publicoLocal);
}

async function subirAdjuntoLocal(quoteId, archivo, usuario) {
  archivoValido(archivo);
  const guardado = `${crypto.randomBytes(16).toString('hex')}`;
  const destino = rutaLocal(quoteId, guardado);
  await fs.promises.mkdir(path.dirname(destino), { recursive: true });
  await fs.promises.writeFile(destino, archivo.buffer);
  const doc = await AdjuntoCotizacion.create({
    quote: quoteId,
    nombre: nombreLimpio(archivo.originalname),
    tipo: tipoLimpio(archivo.mimetype),
    peso: archivo.buffer.length,
    archivo: guardado,
    usuario: String(usuario || '').slice(0, 120),
  });
  return publicoLocal(doc);
}

async function bajarAdjuntoLocal(quoteId, adjuntoId) {
  if (!adjuntoId) throw fallo('El adjunto no existe.', 404);
  const doc = await AdjuntoCotizacion.findOne({ _id: adjuntoId, quote: quoteId }).lean();
  if (!doc) throw fallo('El adjunto no existe.', 404);
  const destino = rutaLocal(quoteId, doc.archivo);
  let buffer;
  try {
    buffer = await fs.promises.readFile(destino);
  } catch (err) {
    throw fallo('El adjunto no existe.', 404);
  }
  return {
    nombre: nombreLimpio(doc.nombre),
    tipo: tipoLimpio(doc.tipo),
    buffer,
  };
}

async function borrarAdjuntoOdoo(modelo, id, adjuntoId) {
  const n = Number(adjuntoId);
  if (!Number.isInteger(n) || n <= 0) throw fallo('El adjunto no existe.', 404);
  const uid = await sesion();
  let fila;
  try {
    fila = await perteneceAlDocumento(uid, modelo, id, n);
  } catch (err) {
    if (err.status) throw err;
    throw fallo('No se pudo leer el adjunto.', 502);
  }
  if (!fila) throw fallo('El adjunto no existe.', 404);
  try {
    await ejecutar(uid, 'ir.attachment', 'unlink', [[n]]);
  } catch (err) {
    if (err.status) throw err;
    throw fallo('No se pudo borrar el adjunto.', 502);
  }
}

async function borrarAdjuntoLocal(quoteId, adjuntoId) {
  if (!adjuntoId) throw fallo('El adjunto no existe.', 404);
  const doc = await AdjuntoCotizacion.findOne({ _id: adjuntoId, quote: quoteId });
  if (!doc) throw fallo('El adjunto no existe.', 404);
  await fs.promises.unlink(rutaLocal(quoteId, doc.archivo)).catch(() => {});
  await doc.deleteOne();
}

async function borrarAdjuntosLocales(quoteId) {
  const filas = await AdjuntoCotizacion.find({ quote: quoteId }).select('archivo').lean();
  await AdjuntoCotizacion.deleteMany({ quote: quoteId });
  await Promise.all(filas.map((fila) => fs.promises.unlink(rutaLocal(quoteId, fila.archivo)).catch(() => {})));
  await fs.promises.rm(path.resolve(RAIZ, String(quoteId)), { recursive: true, force: true }).catch(() => {});
}

function enviarAdjunto(res, adjunto) {
  const nombre = nombreLimpio(adjunto.nombre);
  const ascii = nombre.replace(/[^\x20-\x7E]/g, '_') || 'archivo';
  const inline = /^(image\/(png|jpeg|jpg|gif|webp)|application\/pdf)$/i.test(adjunto.tipo);
  res.setHeader('Content-Type', adjunto.tipo || 'application/octet-stream');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(nombre)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(adjunto.buffer);
}

module.exports = {
  leerAdjuntosOdoo,
  bajarAdjuntoOdoo,
  subirAdjuntoOdoo,
  borrarAdjuntoOdoo,
  listarAdjuntosLocales,
  subirAdjuntoLocal,
  bajarAdjuntoLocal,
  borrarAdjuntoLocal,
  borrarAdjuntosLocales,
  enviarAdjunto,
};
