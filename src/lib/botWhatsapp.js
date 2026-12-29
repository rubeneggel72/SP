const crypto = require('crypto');
const Ajuste = require('../models/Ajuste');
const User = require('../models/User');
const BotWhatsappNumero = require('../models/BotWhatsappNumero');
const BotWhatsappNota = require('../models/BotWhatsappNota');
const BotWhatsappInstruccion = require('../models/BotWhatsappInstruccion');
const BotWhatsappCharla = require('../models/BotWhatsappCharla');
const BotWhatsappMensaje = require('../models/BotWhatsappMensaje');
const { navDe, SECCIONES_NAV } = require('./navVisibilidad');
const { etiquetaNivel } = require('./roles');

const CLAVES = {
  activo: 'botWaActivo',
  phoneId: 'botWaPhoneId',
  token: 'botWaToken',
  verify: 'botWaVerify',
  secret: 'botWaSecret',
  respuesta: 'botWaRespuesta',
  voz: 'botWaVoz',
  modelo: 'botWaModelo',
  modeloNika: 'botWaModeloNika',
  diasMensajes: 'botWaDiasMensajes',
  instrucciones: 'botWaInstrucciones',
};

const MODELO_HABITUAL = 'grok-4.3';
const MODELO_NIKA = 'grok-4.7';
const DIAS_MENSAJES = 30;
const PAGINA_BOT = 20;

const RESPUESTAS = new Set(['auto', 'texto', 'audio']);

const VOCES_FEMENINAS = [
  { id: 'ara', etiqueta: 'Ara · cálida y amable' },
  { id: 'iris', etiqueta: 'Iris · amable y cercana' },
  { id: 'ursa', etiqueta: 'Ursa · cálida y firme' },
  { id: 'celeste', etiqueta: 'Celeste · segura y tranquilizadora' },
  { id: 'luna', etiqueta: 'Luna · suave y paciente' },
  { id: 'carina', etiqueta: 'Carina · suave y empática' },
  { id: 'aurora', etiqueta: 'Aurora · serena y estable' },
  { id: 'liora', etiqueta: 'Liora · calmada' },
  { id: 'eve', etiqueta: 'Eve · enérgica' },
];

const VOCES = new Set([
  ...VOCES_FEMENINAS.map((voz) => voz.id),
  'rex', 'altair', 'atlas', 'castor', 'cosmo', 'helios', 'helix', 'kepler',
  'leo', 'lumen', 'lux', 'naksh', 'orion', 'perseus', 'rigel', 'sal', 'sirius',
  'zagan', 'zenith',
]);

function vocesParaElegir(actual) {
  const voz = String(actual || '').toLowerCase();
  if (!voz || VOCES_FEMENINAS.some((item) => item.id === voz)) return VOCES_FEMENINAS;
  const nombre = voz.charAt(0).toUpperCase() + voz.slice(1);
  return [{ id: voz, etiqueta: `${nombre} · actual` }, ...VOCES_FEMENINAS];
}

function telefonoCanon(valor) {
  let digitos = String(valor || '').replace(/\D/g, '');
  if (digitos.startsWith('00')) digitos = digitos.slice(2);
  if (!digitos) return '';
  if (digitos.startsWith('549')) return digitos;
  if (digitos.startsWith('54') && digitos.length === 12) return `549${digitos.slice(2)}`;
  if (digitos.startsWith('54')) return digitos;
  if (digitos.startsWith('9') && digitos.length >= 10) return `54${digitos}`;
  if (digitos.length === 10) return `549${digitos}`;
  return digitos;
}

function numerosDeUsuario(usuario) {
  if (!usuario) return [];
  const lista = [];
  function agregar(telefono, canon) {
    const numero = telefonoCanon(canon || telefono);
    if (!numero || lista.some((item) => mismoTelefono(item.telefonoCanon, numero))) return;
    lista.push({
      telefono: String(telefono || numero).trim().slice(0, 32),
      telefonoCanon: numero,
    });
  }
  agregar(usuario.whatsapp, usuario.whatsappCanon);
  (usuario.whatsapps || []).forEach((item) => agregar(item && item.telefono, item && item.telefonoCanon));
  return lista;
}

function telefonoDeUsuario(usuario) {
  const primero = numerosDeUsuario(usuario)[0];
  return primero ? primero.telefonoCanon : '';
}

function usuarioTieneTelefono(usuario, telefono) {
  return numerosDeUsuario(usuario).some((item) => mismoTelefono(item.telefonoCanon, telefono));
}

function mismoTelefono(a, b) {
  const uno = telefonoCanon(a);
  const otro = telefonoCanon(b);
  if (!uno || !otro) return false;
  if (uno === otro) return true;
  return uno.slice(-10) === otro.slice(-10) && uno.slice(-10).length === 10;
}

function textoLimpio(valor, max) {
  return String(valor || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function modeloValido(valor) {
  const modelo = textoLimpio(valor, 40);
  return /^grok-[a-z0-9._-]+$/i.test(modelo) ? modelo : '';
}

function diasMensajesValidos(valor) {
  const dias = Number.parseInt(valor, 10);
  if (!Number.isFinite(dias)) return DIAS_MENSAJES;
  return Math.min(3650, Math.max(1, dias));
}

function corteMensajes(dias) {
  return new Date(Date.now() - diasMensajesValidos(dias) * 24 * 60 * 60 * 1000);
}

function pedidoNika(texto) {
  const limpio = String(texto || '').trim();
  const hallado = limpio.match(/^[¡!¿?\s]*(?:nika|nica)\b[\s,.:;¡!¿?-]*/i);
  if (!hallado) return null;
  return limpio.slice(hallado[0].length).trim();
}

function secretoLimpio(valor, max) {
  const texto = String(valor || '').trim();
  if (!texto || texto.length > max || /[\s\u0000]/.test(texto)) return '';
  return texto;
}

async function leerAjustes() {
  const filas = await Ajuste.find({ clave: { $in: Object.values(CLAVES) } }).select('clave valor').lean();
  return new Map(filas.map((fila) => [fila.clave, fila.valor]));
}

async function guardarAjuste(clave, valor) {
  await Ajuste.updateOne({ clave }, { $set: { valor: String(valor ?? '') } }, { upsert: true });
}

async function leerConfig() {
  const mapa = await leerAjustes();
  const respuesta = RESPUESTAS.has(mapa.get(CLAVES.respuesta)) ? mapa.get(CLAVES.respuesta) : 'auto';
  return {
    activo: mapa.get(CLAVES.activo) === '1',
    phoneId: mapa.get(CLAVES.phoneId) || '',
    tieneToken: Boolean(mapa.get(CLAVES.token)),
    verify: mapa.get(CLAVES.verify) || '',
    tieneSecret: Boolean(mapa.get(CLAVES.secret)),
    respuesta,
    voz: mapa.get(CLAVES.voz) || 'rex',
    modelo: modeloValido(mapa.get(CLAVES.modelo)) || modeloValido(process.env.XAI_MODEL) || MODELO_HABITUAL,
    modeloNika: modeloValido(mapa.get(CLAVES.modeloNika)) || MODELO_NIKA,
    diasMensajes: diasMensajesValidos(mapa.get(CLAVES.diasMensajes)),
    instrucciones: mapa.get(CLAVES.instrucciones) || '',
    token: mapa.get(CLAVES.token) || '',
    secret: mapa.get(CLAVES.secret) || '',
  };
}

async function guardarConfig(body) {
  const phoneId = String(body.phoneId || '').replace(/\D/g, '').slice(0, 32);
  const modelo = modeloValido(body.modelo) || MODELO_HABITUAL;
  if (!modeloValido(body.modelo) && body.modelo) {
    const error = new Error('Elegí un motor de la lista.');
    error.status = 400;
    throw error;
  }
  const modeloNika = modeloValido(body.modeloNika) || MODELO_NIKA;
  if (!modeloValido(body.modeloNika) && body.modeloNika) {
    const error = new Error('Elegí un motor de la lista para Nika.');
    error.status = 400;
    throw error;
  }
  const vozPedida = textoLimpio(body.voz, 40).toLowerCase();
  const voz = VOCES.has(vozPedida) ? vozPedida : 'rex';
  const respuesta = RESPUESTAS.has(body.respuesta) ? body.respuesta : 'auto';
  const instrucciones = String(body.instrucciones || '').trim().slice(0, 4000);
  const diasMensajes = diasMensajesValidos(body.diasMensajes);
  if (body.diasMensajes != null && String(body.diasMensajes).trim() !== '' && String(diasMensajes) !== String(Number.parseInt(body.diasMensajes, 10))) {
    const error = new Error('Los días del reporte tienen que ser un número entre 1 y 3650.');
    error.status = 400;
    throw error;
  }
  let verify = secretoLimpio(body.verify, 120);
  if (!verify) {
    const actual = await leerConfig();
    verify = actual.verify || crypto.randomBytes(18).toString('hex');
  }
  await guardarAjuste(CLAVES.activo, body.activo === '1' || body.activo === 'on' ? '1' : '0');
  await guardarAjuste(CLAVES.respuesta, respuesta);
  await guardarAjuste(CLAVES.voz, voz);
  await guardarAjuste(CLAVES.modelo, modelo);
  await guardarAjuste(CLAVES.modeloNika, modeloNika);
  await guardarAjuste(CLAVES.diasMensajes, diasMensajes);
  await guardarAjuste(CLAVES.instrucciones, instrucciones);
  await purgarMensajesViejos();
  const token = secretoLimpio(body.token, 400);
  if (body.token && !token) {
    const error = new Error('Pegá un token de WhatsApp válido.');
    error.status = 400;
    throw error;
  }
  if (token) await guardarAjuste(CLAVES.token, token);
  const secret = secretoLimpio(body.secret, 200);
  if (body.secret && !secret) {
    const error = new Error('Pegá un secreto de la app de WhatsApp válido.');
    error.status = 400;
    throw error;
  }
  if (secret) await guardarAjuste(CLAVES.secret, secret);
  return leerConfig();
}

async function listarNumeros() {
  const filas = await BotWhatsappNumero.find().sort({ createdAt: 1 }).lean();
  const ids = filas.map((fila) => fila.usuarioId);
  const usuarios = await User.find({ _id: { $in: ids } }).select('nombre email nivel').lean();
  const porId = new Map(usuarios.map((usuario) => [String(usuario._id), usuario]));
  return filas.map((fila) => {
    const usuario = porId.get(String(fila.usuarioId));
    return {
      id: String(fila._id),
      telefono: fila.telefono,
      activo: fila.activo !== false,
      usuario: usuario ? (usuario.nombre || usuario.email) : 'Usuario borrado',
      nivel: usuario ? etiquetaNivel(usuario.nivel) : '',
    };
  });
}

async function agregarNumero({ telefono, usuarioId }) {
  const canon = telefonoCanon(telefono);
  if (canon.length < 10) {
    const error = new Error('El número tiene que tener código de área y, si es de Argentina, el 9 del celular.');
    error.status = 400;
    throw error;
  }
  const usuario = await User.findById(usuarioId).select('_id').lean();
  if (!usuario) {
    const error = new Error('Elegí un usuario de Sputnik.');
    error.status = 400;
    throw error;
  }
  const existente = await BotWhatsappNumero.findOne({ telefonoCanon: canon }).lean();
  if (existente) {
    const error = new Error('Ese número ya está registrado.');
    error.status = 400;
    throw error;
  }
  await BotWhatsappNumero.create({
    telefono: String(telefono || '').trim().slice(0, 32),
    telefonoCanon: canon,
    usuarioId: usuario._id,
    activo: true,
  });
}

async function cambiarNumero(id, activo) {
  await BotWhatsappNumero.updateOne({ _id: id }, { $set: { activo: Boolean(activo) } });
}

async function borrarNumero(id) {
  await BotWhatsappNumero.deleteOne({ _id: id });
}

async function pasarNumerosAUsuarios() {
  const filas = await BotWhatsappNumero.find({ activo: { $ne: false } }).lean();
  for (const fila of filas) {
    const usuario = await User.findById(fila.usuarioId).select('whatsappCanon').lean();
    if (!usuario || usuario.whatsappCanon) continue;
    const canon = telefonoCanon(fila.telefonoCanon || fila.telefono);
    if (canon.length < 10) continue;
    const otros = await User.find().select('whatsapp whatsappCanon whatsapps').lean();
    if (otros.some((otro) => usuarioTieneTelefono(otro, canon))) continue;
    await User.updateOne({ _id: usuario._id }, { $set: { whatsapp: fila.telefono || canon, whatsappCanon: canon } });
  }
}

async function usuarioDeTelefono(telefono) {
  const canon = telefonoCanon(telefono);
  if (!canon) return null;
  await pasarNumerosAUsuarios();
  const usuarios = await User.find({
    $or: [
      { whatsappCanon: { $gt: '' } },
      { 'whatsapps.telefonoCanon': { $gt: '' } },
    ],
  }).select('nombre email nivel whatsapp whatsappCanon whatsapps').lean();
  const usuario = usuarios.find((item) => usuarioTieneTelefono(item, canon));
  if (!usuario) return null;
  const propio = numerosDeUsuario(usuario).find((item) => mismoTelefono(item.telefonoCanon, canon));
  return { usuario, telefonoCanon: (propio && propio.telefonoCanon) || canon };
}

function zonasDe(usuario) {
  const nav = navDe(usuario);
  return SECCIONES_NAV.filter((item) => nav[item.id]).map((item) => item.etiqueta);
}

function vePrecios(usuario) {
  if (!usuario) return false;
  if (usuario.nivel === 'administrador' || usuario.nivel === 'supervisor') return true;
  const nav = navDe(usuario);
  return Boolean(nav.ventas || nav.ordenesVenta || nav.preeditor);
}

function puede(usuario, secciones) {
  const nav = navDe(usuario);
  return secciones.some((id) => nav[id]);
}

async function listarNotas() {
  return BotWhatsappNota.find().sort({ createdAt: 1 }).lean();
}

async function agregarNota({ tipo, titulo, texto, respuesta }) {
  const clase = tipo === 'ejemplo' ? 'ejemplo' : 'nota';
  const cuerpo = String(texto || '').trim().slice(0, 2000);
  if (!cuerpo) {
    const error = new Error(clase === 'ejemplo' ? 'Escribí la pregunta del ejemplo.' : 'Escribí la nota.');
    error.status = 400;
    throw error;
  }
  const cierre = String(respuesta || '').trim().slice(0, 2000);
  if (clase === 'ejemplo' && !cierre) {
    const error = new Error('Escribí la respuesta del ejemplo.');
    error.status = 400;
    throw error;
  }
  return BotWhatsappNota.create({
    tipo: clase,
    titulo: textoLimpio(titulo, 120),
    texto: cuerpo,
    respuesta: clase === 'ejemplo' ? cierre : '',
  });
}

async function borrarNota(id) {
  await BotWhatsappNota.deleteOne({ _id: id });
  await BotWhatsappInstruccion.deleteMany({ notaId: id });
}

function textoDeNota(nota) {
  if (nota.tipo === 'ejemplo') return `Si el usuario dice: ${nota.texto}. El bot responde: ${nota.respuesta}`;
  return `${nota.titulo ? `${nota.titulo}: ` : ''}${nota.texto}`;
}

async function asegurarInstruccionesViejas() {
  const notas = await listarNotas();
  for (const nota of notas) {
    const ya = await BotWhatsappInstruccion.exists({ notaId: nota._id });
    if (ya) continue;
    const texto = textoDeNota(nota);
    if (!texto) continue;
    await BotWhatsappInstruccion.create({
      usuarioNombre: 'Administrador',
      origen: nota.tipo === 'ejemplo' ? 'ejemplo' : 'nota',
      notaId: nota._id,
      original: texto,
      texto,
    });
  }
}

async function listarInstrucciones() {
  await asegurarInstruccionesViejas();
  return BotWhatsappInstruccion.find().sort({ usuarioNombre: 1, createdAt: 1, _id: 1 }).lean();
}

async function listarInstruccionesPagina(pagina, tamano) {
  await asegurarInstruccionesViejas();
  const porPagina = tamano || PAGINA_BOT;
  const total = await BotWhatsappInstruccion.countDocuments();
  const paginas = Math.max(1, Math.ceil(total / porPagina));
  const actual = Math.min(Math.max(1, pagina || 1), paginas);
  const filas = await BotWhatsappInstruccion.find()
    .sort({ usuarioNombre: 1, createdAt: 1, _id: 1 })
    .skip((actual - 1) * porPagina)
    .limit(porPagina)
    .lean();
  return { filas, total, pagina: actual, paginas };
}

async function guardarInstrucciones({ usuario, origen, original, lineas, notaId }) {
  const nombre = nombreUsuario(usuario) === 'Usuario' && !usuario
    ? 'Administrador'
    : nombreUsuario(usuario);
  const filas = (lineas || [])
    .map((linea) => String(linea || '').trim().slice(0, 2000))
    .filter(Boolean)
    .slice(0, 20);
  if (!filas.length) {
    const error = new Error('No quedó ninguna instrucción para guardar.');
    error.status = 400;
    throw error;
  }
  await BotWhatsappInstruccion.insertMany(filas.map((texto) => ({
    usuarioId: usuario && (usuario._id || usuario.id) ? (usuario._id || usuario.id) : null,
    usuarioNombre: nombre,
    origen: origen || 'whatsapp',
    notaId: notaId || null,
    original: String(original || '').trim().slice(0, 4000),
    texto,
  })));
  return filas;
}

async function reemplazarInstruccionesAdmin(usuario, original, lineas) {
  await BotWhatsappInstruccion.deleteMany({ origen: 'instrucciones' });
  if (!(lineas || []).length) return [];
  return guardarInstrucciones({
    usuario,
    origen: 'instrucciones',
    original,
    lineas,
  });
}

function nombreUsuario(usuario) {
  return String((usuario && (usuario.nombre || usuario.email)) || '').trim() || 'Usuario';
}

async function guardarMensajeBot({ clave, telefonoCanon, usuario, direccion, texto, tokens, en }) {
  const id = String(clave || '').trim().slice(0, 180);
  if (!id || !telefonoCanon) return;
  const cantidad = tokens == null || tokens === '' ? null : Math.max(0, Math.round(Number(tokens) || 0));
  await BotWhatsappMensaje.updateOne(
    { clave: id },
    {
      $setOnInsert: {
        clave: id,
        telefonoCanon,
        usuarioId: usuario && usuario._id ? usuario._id : null,
        usuarioNombre: nombreUsuario(usuario),
        direccion: direccion === 'enviado' ? 'enviado' : 'recibido',
        texto: String(texto || '').trim().slice(0, 4000),
        tokens: cantidad,
        en: en ? new Date(en) : new Date(),
      },
    },
    { upsert: true }
  );
}

async function purgarMensajesViejos() {
  const config = await leerConfig();
  await BotWhatsappMensaje.deleteMany({ en: { $lt: corteMensajes(config.diasMensajes) } });
}

async function pasarCharlasAMensajes() {
  const config = await leerConfig();
  const corte = corteMensajes(config.diasMensajes);
  const [charlas, usuarios] = await Promise.all([
    BotWhatsappCharla.find().select('telefonoCanon mensajes').lean(),
    User.find({
      $or: [
        { whatsappCanon: { $gt: '' } },
        { 'whatsapps.telefonoCanon': { $gt: '' } },
      ],
    }).select('nombre email whatsapp whatsappCanon whatsapps').lean(),
  ]);
  for (const charla of charlas) {
    const usuario = usuarios.find((item) => usuarioTieneTelefono(item, charla.telefonoCanon)) || null;
    const mensajes = charla.mensajes || [];
    for (let i = 0; i < mensajes.length; i += 1) {
      const mensaje = mensajes[i];
      const en = mensaje.en || charla.updatedAt || new Date();
      if (new Date(en) < corte) continue;
      const direccion = mensaje.rol === 'assistant' ? 'enviado' : 'recibido';
      const texto = String(mensaje.texto || '').trim().slice(0, 4000);
      const desde = new Date(new Date(en).getTime() - 120000);
      const hasta = new Date(new Date(en).getTime() + 120000);
      const yaEsta = await BotWhatsappMensaje.exists({
        telefonoCanon: charla.telefonoCanon,
        direccion,
        texto,
        en: { $gte: desde, $lte: hasta },
        clave: { $not: /^charla:/ },
      });
      if (yaEsta) continue;
      await guardarMensajeBot({
        clave: `charla:${charla.telefonoCanon}:${new Date(en).toISOString()}:${mensaje.rol}:${i}`,
        telefonoCanon: charla.telefonoCanon,
        usuario,
        direccion,
        texto,
        tokens: null,
        en,
      });
    }
  }
}

async function listarMensajesBot() {
  await pasarCharlasAMensajes();
  await purgarMensajesViejos();
  return BotWhatsappMensaje.find().sort({ en: -1, _id: -1 }).lean();
}

async function listarMensajesPagina(pagina, tamano) {
  await pasarCharlasAMensajes();
  await purgarMensajesViejos();
  const porPagina = tamano || PAGINA_BOT;
  const total = await BotWhatsappMensaje.countDocuments();
  const paginas = Math.max(1, Math.ceil(total / porPagina));
  const actual = Math.min(Math.max(1, pagina || 1), paginas);
  const filas = await BotWhatsappMensaje.find()
    .sort({ en: -1, _id: -1 })
    .skip((actual - 1) * porPagina)
    .limit(porPagina)
    .lean();
  return { filas, total, pagina: actual, paginas };
}

async function textoEducacion() {
  const config = await leerConfig();
  const instrucciones = await listarInstrucciones();
  const partes = [];
  const aprendidasAdmin = instrucciones.filter((fila) => fila.origen === 'instrucciones');
  if (aprendidasAdmin.length) {
    partes.push('Instrucciones del administrador:\n' + aprendidasAdmin.map((fila) => `- ${fila.texto}`).join('\n'));
  } else if (config.instrucciones) {
    partes.push(`Instrucciones del administrador:\n${config.instrucciones}`);
  }
  const resto = instrucciones.filter((fila) => fila.origen !== 'instrucciones');
  if (resto.length) {
    partes.push('Instrucciones aprendidas:\n' + resto.map((fila) => `- ${fila.texto}`).join('\n'));
  }
  if (partes.length) {
    partes.unshift('Este conocimiento vale para todos los usuarios. Usalo aunque lo haya enseñado otra persona.');
  }
  return partes.join('\n\n');
}

module.exports = {
  telefonoCanon,
  telefonoDeUsuario,
  numerosDeUsuario,
  usuarioTieneTelefono,
  mismoTelefono,
  pasarNumerosAUsuarios,
  leerConfig,
  guardarConfig,
  vocesParaElegir,
  pedidoNika,
  modeloValido,
  listarNumeros,
  agregarNumero,
  cambiarNumero,
  borrarNumero,
  usuarioDeTelefono,
  zonasDe,
  vePrecios,
  puede,
  listarNotas,
  agregarNota,
  borrarNota,
  listarInstrucciones,
  listarInstruccionesPagina,
  guardarInstrucciones,
  reemplazarInstruccionesAdmin,
  textoEducacion,
  guardarMensajeBot,
  listarMensajesBot,
  listarMensajesPagina,
  purgarMensajesViejos,
  PAGINA_BOT,
};
