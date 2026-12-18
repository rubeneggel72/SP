const { sesion, ejecutar, texto, fallo } = require('./odoo');
const { formatFecha } = require('./format');
const { fotosPorPartner } = require('./foto');
const ChatterOdoo = require('../models/ChatterOdoo');

const CAMPOS = ['body', 'date', 'author_id', 'email_from', 'message_type', 'subtype_id', 'tracking_value_ids'];

function escaparHtml(valor) {
  return String(valor).replace(/[&<>"']/g, (letra) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[letra]));
}

function plano(html) {
  let texto = String(html || '');
  for (let i = 0; i < 3; i += 1) {
    const sinMarcas = texto
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n')
      .replace(/<[^>]+>/g, '');
    const decodificado = sinMarcas
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'");
    if (decodificado === texto) break;
    texto = decodificado;
  }
  return texto.replace(/\n{3,}/g, '\n\n').trim();
}

function fechaOdoo(valor) {
  const s = String(valor || '').trim();
  if (!s) return '';
  const iso = s.includes('T') ? s : s.replace(' ', 'T');
  const conZona = /Z$|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`;
  return formatFecha(new Date(conZona));
}

function valorCampo(fila, lado) {
  const claves = [`${lado}_value_char`, `${lado}_value_text`];
  for (const clave of claves) {
    const valor = fila[clave];
    if (valor && valor !== false) return String(valor).trim();
  }
  return '';
}

function lineaTracking(fila) {
  const campo = texto(fila.field_id) || 'Campo';
  const antes = valorCampo(fila, 'old') || 'vacío';
  const despues = valorCampo(fila, 'new') || 'vacío';
  if (antes === despues) return '';
  return `${campo}: ${antes} → ${despues}`;
}

async function trackingDe(uid, ids) {
  const mapa = new Map();
  const pedidos = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  if (!pedidos.length) return mapa;
  let filas = [];
  try {
    filas = await ejecutar(uid, 'mail.tracking.value', 'read', [pedidos, [
      'field_id', 'old_value_char', 'new_value_char', 'old_value_text', 'new_value_text',
    ]]);
  } catch (err) {
    try {
      filas = await ejecutar(uid, 'mail.tracking.value', 'read', [pedidos, ['field_id', 'old_value_char', 'new_value_char']]);
    } catch (err2) {
      return mapa;
    }
  }
  filas.forEach((fila) => {
    const linea = lineaTracking(fila);
    if (linea) mapa.set(fila.id, linea);
  });
  return mapa;
}

function armar(mensaje, tracking) {
  const cambios = (Array.isArray(mensaje.tracking_value_ids) ? mensaje.tracking_value_ids : [])
    .map((id) => tracking.get(id))
    .filter(Boolean);
  const cuerpo = plano(mensaje.body);
  if (!cuerpo && !cambios.length) return null;
  const subtipo = texto(mensaje.subtype_id).toLowerCase();
  const nota = subtipo.includes('nota') || subtipo.includes('note');
  const sistema = esAvisoCreacion(cuerpo);
  const nombre = texto(mensaje.author_id) || 'Odoo';
  const autorId = Array.isArray(mensaje.author_id) ? Number(mensaje.author_id[0]) : null;
  return {
    id: `odoo-${mensaje.id}`,
    tipo: sistema || (!cambios.length && nota) ? 'nota' : (cambios.length ? 'cambio' : 'mensaje'),
    sistema,
    texto: cuerpo,
    cambios: cambios.length && cuerpo ? [cuerpo, ...cambios] : cambios,
    nombre,
    avatar: '',
    inicial: nombre.charAt(0).toUpperCase() || '?',
    fecha: fechaOdoo(mensaje.date),
    autorId: Number.isInteger(autorId) && autorId > 0 ? autorId : null,
    autorMail: mailDe(mensaje.email_from),
  };
}

function esAvisoCreacion(valor) {
  const t = String(valor || '').toLowerCase();
  if (t.includes('factura cargada automaticamente')) return true;
  return /cread[ao]/.test(t) && /orden|fabricaci|producci|manufactur/.test(t);
}

function mailDe(valor) {
  const encontrado = String(valor || '').toLowerCase().match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/);
  return encontrado ? encontrado[0] : '';
}

function idOdoo(item) {
  const n = Number(String(item && item.id || '').replace(/^odoo-/, ''));
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function guardarChatter(modelo, documento, items) {
  const ops = items.map((item) => {
    const odooId = idOdoo(item);
    if (!odooId) return null;
    return {
      updateOne: {
        filter: { modelo, documento, odooId },
        update: {
          $set: {
            tipo: item.tipo,
            texto: item.texto || '',
            cambios: item.cambios || [],
            nombre: item.nombre || '',
            fecha: item.fecha || '',
            ...(item.dueno ? { dueno: item.dueno } : {}),
          },
        },
        upsert: true,
      },
    };
  }).filter(Boolean);
  if (!ops.length) return;
  await ChatterOdoo.bulkWrite(ops, { ordered: false });
}

async function chatterLocal(modelo, documento) {
  const filas = await ChatterOdoo.find({ modelo, documento }).sort({ odooId: -1 }).lean();
  return filas.map((fila) => ({
    id: `odoo-${fila.odooId}`,
    tipo: fila.tipo,
    texto: fila.texto,
    cambios: fila.cambios || [],
    nombre: fila.nombre || 'Odoo',
    avatar: '',
    inicial: (fila.nombre || 'O').charAt(0).toUpperCase(),
    fecha: fila.fecha,
  }));
}

async function leerChatterOdoo(modelo, id) {
  const uid = await sesion();
  let mensajes;
  try {
    mensajes = await ejecutar(uid, 'mail.message', 'search_read', [[
      ['model', '=', modelo],
      ['res_id', '=', id],
      ['message_type', 'in', ['comment', 'notification']],
    ]], {
      fields: CAMPOS,
      limit: 40,
      order: 'date desc, id desc',
    });
  } catch (err) {
    if (err.status) throw err;
    throw fallo('No se pudo leer la actividad de Odoo.', 502);
  }
  const tracking = await trackingDe(uid, mensajes.flatMap((mensaje) => mensaje.tracking_value_ids || []));
  const items = mensajes.map((mensaje) => armar(mensaje, tracking)).filter(Boolean);
  const fotos = await fotosPorPartner(mensajes.map((mensaje) => (Array.isArray(mensaje.author_id) ? Number(mensaje.author_id[0]) : null)));
  mensajes.forEach((mensaje) => {
    const item = items.find((fila) => fila.id === `odoo-${mensaje.id}`);
    if (!item) return;
    const partnerId = Array.isArray(mensaje.author_id) ? Number(mensaje.author_id[0]) : null;
    const foto = fotos.get(partnerId);
    if (foto) item.avatar = foto;
  });
  return items;
}

async function leerChatter(modelo, id) {
  try {
    const items = await leerChatterOdoo(modelo, id);
    try {
      await guardarChatter(modelo, id, items);
    } catch (err) {
      console.error('No se pudo guardar la actividad.');
    }
    return items;
  } catch (err) {
    const locales = await chatterLocal(modelo, id).catch(() => []);
    if (locales.length) return locales;
    throw err;
  }
}

async function partnerDe(uid, email) {
  const limpio = String(email || '').trim();
  if (!limpio) return null;
  try {
    const porLogin = await ejecutar(uid, 'res.users', 'search_read', [[
      ['login', '=ilike', limpio],
      ['active', '=', true],
    ]], { fields: ['partner_id'], limit: 1 });
    if (porLogin.length && Array.isArray(porLogin[0].partner_id)) return porLogin[0].partner_id[0];
    const porMail = await ejecutar(uid, 'res.users', 'search_read', [[
      ['email', '=ilike', limpio],
      ['active', '=', true],
    ]], { fields: ['partner_id'], limit: 1 });
    if (porMail.length && Array.isArray(porMail[0].partner_id)) return porMail[0].partner_id[0];
  } catch (err) {
    return null;
  }
  return null;
}

async function publicarChatter(modelo, id, { tipo, texto: cuerpo, email, nombre }) {
  const limpio = String(cuerpo || '').trim();
  if (!limpio) throw fallo('Escribí el mensaje o la nota.', 400);
  const uid = await sesion();
  const partnerId = await partnerDe(uid, email);
  const html = partnerId
    ? `<p>${escaparHtml(limpio).replace(/\n/g, '<br>')}</p>`
    : `<p><strong>${escaparHtml(nombre || 'Sputnik')}</strong></p><p>${escaparHtml(limpio).replace(/\n/g, '<br>')}</p>`;
  const kwargs = {
    body: html,
    message_type: 'comment',
    subtype_xmlid: tipo === 'nota' ? 'mail.mt_note' : 'mail.mt_comment',
  };
  if (partnerId) kwargs.author_id = partnerId;
  let creado;
  try {
    creado = await ejecutar(uid, modelo, 'message_post', [[id]], kwargs);
  } catch (err) {
    if (err.status) throw err;
    throw fallo('No se pudo publicar en Odoo.', 502);
  }
  const mensajeId = Array.isArray(creado) ? Number(creado[0]) : Number(creado);
  if (mensajeId) {
    try {
      const filas = await ejecutar(uid, 'mail.message', 'read', [[mensajeId], CAMPOS]);
      const item = filas[0] ? armar(filas[0], new Map()) : null;
      if (item) {
        const partner = Array.isArray(filas[0].author_id) ? Number(filas[0].author_id[0]) : null;
        const fotos = await fotosPorPartner([partner]);
        if (fotos.get(partner)) item.avatar = fotos.get(partner);
        asignarDueno(item, email);
        try { await guardarChatter(modelo, id, [item]); } catch (copia) {
          console.error('No se pudo guardar la actividad.');
        }
        return item;
      }
    } catch (err) {
      // El mensaje ya quedó en Odoo; se arma una copia para mostrarlo ahora.
    }
  }
  const autor = nombre || 'Sputnik';
  const item = {
    id: mensajeId ? `odoo-${mensajeId}` : `local-${Date.now()}`,
    tipo: tipo === 'nota' ? 'nota' : 'mensaje',
    texto: limpio,
    cambios: [],
    nombre: autor,
    avatar: '',
    inicial: autor.charAt(0).toUpperCase() || '?',
    fecha: formatFecha(new Date()),
  };
  asignarDueno(item, email);
  try { await guardarChatter(modelo, id, [item]); } catch (copia) {
    console.error('No se pudo guardar la actividad.');
  }
  return item;
}

function asignarDueno(item, email) {
  const dueno = mailDe(email);
  if (dueno) item.dueno = dueno;
  item.propia = true;
}

async function marcarPropias(modelo, documento, items, email) {
  const mail = mailDe(email);
  let partnerId = null;
  try {
    partnerId = await partnerDe(await sesion(), mail);
  } catch (err) {
    partnerId = null;
  }
  let duenos = new Map();
  try {
    const filas = await ChatterOdoo.find({
      modelo,
      documento: Number(documento),
      dueno: { $nin: ['', null] },
    }).select('odooId dueno').lean();
    duenos = new Map(filas.map((fila) => [fila.odooId, mailDe(fila.dueno)]));
  } catch (err) {
    duenos = new Map();
  }
  return items.map((item) => {
    const odooId = idOdoo(item);
    const dueno = odooId ? duenos.get(odooId) : '';
    const propia = item.tipo === 'nota' && !item.sistema && !esAvisoCreacion(item.texto) && Boolean(
      (dueno && dueno === mail)
      || (mail && item.autorMail === mail)
      || (partnerId && item.autorId === partnerId)
    );
    return { ...item, propia, sistema: Boolean(item.sistema) || esAvisoCreacion(item.texto) };
  });
}

async function borrarNota(modelo, documento, mensajeId, email) {
  const id = Number(mensajeId);
  if (!Number.isInteger(id) || id <= 0) throw fallo('La nota no existe.', 404);
  const uid = await sesion();
  let filas;
  try {
    filas = await ejecutar(uid, 'mail.message', 'read', [[id], ['model', 'res_id', 'author_id', 'email_from', 'subtype_id', 'body']]);
  } catch (err) {
    if (err.status) throw err;
    throw fallo('No se pudo leer la nota.', 502);
  }
  const mensaje = filas && filas[0];
  if (!mensaje || mensaje.model !== modelo || Number(mensaje.res_id) !== Number(documento)) {
    throw fallo('La nota no existe.', 404);
  }
  if (esAvisoCreacion(plano(mensaje.body))) throw fallo('Ese aviso no se puede borrar.', 403);
  const subtipo = texto(mensaje.subtype_id).toLowerCase();
  if (!(subtipo.includes('nota') || subtipo.includes('note'))) {
    throw fallo('Esa nota no se puede borrar.', 403);
  }
  const mail = mailDe(email);
  const partnerId = await partnerDe(uid, mail);
  const autor = Array.isArray(mensaje.author_id) ? Number(mensaje.author_id[0]) : null;
  const local = await ChatterOdoo.findOne({ modelo, documento: Number(documento), odooId: id }).select('dueno').lean();
  const dueno = mailDe(local && local.dueno);
  const mia = (dueno && dueno === mail) || (mail && mailDe(mensaje.email_from) === mail) || (partnerId && autor === partnerId);
  if (!mia) throw fallo('Solo podés borrar las notas que subiste.', 403);
  try {
    await ejecutar(uid, 'mail.message', 'unlink', [[id]]);
  } catch (err) {
    if (err.status) throw err;
    throw fallo('No se pudo borrar la nota.', 502);
  }
  await ChatterOdoo.deleteOne({ modelo, documento: Number(documento), odooId: id });
}

module.exports = { leerChatter, publicarChatter, marcarPropias, borrarNota };
