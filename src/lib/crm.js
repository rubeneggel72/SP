const { sesion, ejecutar, texto, fallo } = require('./odoo');
const { fold } = require('./texto');
const { parsePrecio } = require('./format');
const Oportunidad = require('../models/Oportunidad');
const EtapaCrm = require('../models/EtapaCrm');
const Comprador = require('../models/Comprador');

const CAMPOS = [
  'name',
  'partner_id',
  'contact_name',
  'partner_name',
  'expected_revenue',
  'probability',
  'stage_id',
  'user_id',
  'priority',
  'tag_ids',
  'email_from',
  'phone',
  'activity_state',
  'company_currency',
  'active',
];

const COLORES = {
  1: '#e55353',
  2: '#e08a2c',
  3: '#d4a017',
  4: '#4aa3df',
  5: '#7c5cbf',
  6: '#e07aaa',
  7: '#3b6da8',
  8: '#2f4f8a',
  9: '#c44b8a',
  10: '#3c9a5a',
  11: '#6b4c9a',
};

function idDe(valor) {
  return Array.isArray(valor) ? Number(valor[0]) : null;
}

function bufferAvatar(valor) {
  if (!valor) return null;
  if (Buffer.isBuffer(valor)) return valor.length ? valor : null;
  if (valor.buffer) {
    const datos = Buffer.from(valor.buffer);
    return datos.length ? datos : null;
  }
  return null;
}

function idCreado(valor) {
  return Array.isArray(valor) ? Number(valor[0]) : Number(valor);
}

async function leerEtapas(uid) {
  return ejecutar(uid, 'crm.stage', 'search_read', [[]], {
    fields: ['name', 'sequence', 'is_won'],
    order: 'sequence asc, id asc',
    limit: 40,
  });
}

async function leerOportunidadesOdoo(uid) {
  const filas = [];
  const limite = 80;
  let offset = 0;
  for (;;) {
    const lote = await ejecutar(uid, 'crm.lead', 'search_read', [[
      ['type', '=', 'opportunity'],
      ['active', '=', true],
    ]], {
      fields: CAMPOS,
      limit: limite,
      offset,
      order: 'id desc',
    });
    filas.push(...lote);
    if (lote.length < limite) break;
    offset += lote.length;
  }
  return filas;
}

async function mapaEtiquetas(uid, ids) {
  const pedidos = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  const mapa = new Map();
  if (!pedidos.length) return mapa;
  const filas = await ejecutar(uid, 'crm.tag', 'search_read', [[['id', 'in', pedidos]]], {
    fields: ['name', 'color'],
    limit: 200,
  });
  filas.forEach((fila) => {
    mapa.set(fila.id, {
      id: fila.id,
      nombre: texto(fila.name),
      color: COLORES[Number(fila.color)] || '',
    });
  });
  return mapa;
}

async function avataresDe(uid, ids) {
  const pedidos = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  const tienen = new Set();
  if (!pedidos.length) return tienen;
  const locales = await Comprador.find({ odooId: { $in: pedidos } }).select('odooId avatar').lean();
  const vistos = new Set();
  locales.forEach((doc) => {
    vistos.add(doc.odooId);
    if (bufferAvatar(doc.avatar)) tienen.add(doc.odooId);
  });
  const faltan = pedidos.filter((id) => !vistos.has(id));
  if (!faltan.length) return tienen;
  let filas = [];
  try {
    filas = await ejecutar(uid, 'res.users', 'read', [faltan, ['name', 'avatar_128']]);
  } catch (err) {
    return tienen;
  }
  const ops = filas.map((fila) => {
    const datos = fila.avatar_128 && fila.avatar_128 !== false ? Buffer.from(fila.avatar_128, 'base64') : null;
    if (datos && datos.length) tienen.add(fila.id);
    return {
      updateOne: {
        filter: { odooId: fila.id },
        update: { $set: { odooId: fila.id, nombre: texto(fila.name), avatar: datos } },
        upsert: true,
      },
    };
  });
  if (ops.length) await Comprador.bulkWrite(ops, { ordered: false });
  return tienen;
}

function armar(fila, etapas, etiquetas, avatares) {
  const etapaId = idDe(fila.stage_id);
  const etapa = etapas.get(etapaId);
  const tags = (Array.isArray(fila.tag_ids) ? fila.tag_ids : [])
    .map((id) => etiquetas.get(id))
    .filter(Boolean);
  const vendedorId = idDe(fila.user_id);
  const ingreso = Number(fila.expected_revenue);
  const probabilidad = Number(fila.probability);
  const doc = {
    odooId: fila.id,
    nombre: texto(fila.name),
    cliente: texto(fila.partner_id),
    clienteId: idDe(fila.partner_id),
    contacto: texto(fila.contact_name),
    empresa: texto(fila.partner_name),
    ingreso: Number.isFinite(ingreso) ? ingreso : 0,
    probabilidad: Number.isFinite(probabilidad) ? probabilidad : 0,
    moneda: texto(fila.company_currency),
    etapaId,
    etapa: etapa ? etapa.nombre : texto(fila.stage_id),
    ganada: Boolean(etapa && etapa.ganada),
    vendedor: texto(fila.user_id),
    vendedorId,
    tieneAvatar: Boolean(vendedorId && avatares.has(vendedorId)),
    prioridad: String(fila.priority || '0'),
    actividad: texto(fila.activity_state),
    etiquetas: tags,
    email: texto(fila.email_from),
    telefono: texto(fila.phone),
    activo: fila.active !== false,
  };
  doc.texto = fold([
    doc.nombre, doc.cliente, doc.contacto, doc.empresa, doc.vendedor, doc.etapa, doc.email, doc.telefono,
    ...doc.etiquetas.map((tag) => tag.nombre),
  ].filter(Boolean).join(' '));
  return doc;
}

function firma(doc) {
  const tags = (doc.etiquetas || []).map((tag) => tag.id).join(',');
  return [
    doc.nombre, doc.cliente, doc.clienteId, doc.contacto, doc.empresa, doc.ingreso, doc.probabilidad,
    doc.moneda, doc.etapaId, doc.ganada ? 1 : 0, doc.vendedorId, doc.tieneAvatar ? 1 : 0,
    doc.prioridad, doc.actividad, doc.email, doc.telefono, doc.activo ? 1 : 0, tags,
  ].join('|');
}

async function guardarLote(ops) {
  const tam = 400;
  for (let i = 0; i < ops.length; i += tam) {
    await Oportunidad.bulkWrite(ops.slice(i, i + tam), { ordered: false });
  }
}

async function sincronizarCrm() {
  const uid = await sesion();
  let etapas;
  let filas;
  try {
    etapas = await leerEtapas(uid);
    filas = await leerOportunidadesOdoo(uid);
  } catch (err) {
    if (err.status) throw err;
    throw fallo('No se pudo leer el CRM de Odoo.', 502);
  }
  const porEtapa = new Map(etapas.map((etapa) => [etapa.id, {
    odooId: etapa.id,
    nombre: texto(etapa.name),
    secuencia: Number(etapa.sequence) || 0,
    ganada: Boolean(etapa.is_won),
  }]));
  if (porEtapa.size) {
    await EtapaCrm.bulkWrite([...porEtapa.values()].map((etapa) => ({
      updateOne: { filter: { odooId: etapa.odooId }, update: { $set: etapa }, upsert: true },
    })), { ordered: false });
    await EtapaCrm.deleteMany({ odooId: { $nin: [...porEtapa.keys()] } });
  }
  const tagIds = filas.flatMap((fila) => (Array.isArray(fila.tag_ids) ? fila.tag_ids : []));
  const etiquetas = await mapaEtiquetas(uid, tagIds);
  const avatares = await avataresDe(uid, filas.map((fila) => idDe(fila.user_id)));
  const actuales = await Oportunidad.find({}).select('odooId nombre cliente clienteId contacto empresa ingreso probabilidad moneda etapaId ganada vendedorId tieneAvatar prioridad actividad email telefono activo etiquetas').lean();
  const porId = new Map(actuales.map((actual) => [actual.odooId, actual]));
  const ops = [];
  let nuevas = 0;
  let actualizadas = 0;
  const ids = [];
  filas.forEach((fila) => {
    ids.push(fila.id);
    const doc = armar(fila, porEtapa, etiquetas, avatares);
    const actual = porId.get(fila.id);
    if (!actual) {
      nuevas += 1;
      ops.push({ updateOne: { filter: { odooId: doc.odooId }, update: { $set: doc }, upsert: true } });
    } else if (firma(actual) !== firma(doc)) {
      actualizadas += 1;
      ops.push({ updateOne: { filter: { odooId: doc.odooId }, update: { $set: doc } } });
    }
  });
  await guardarLote(ops);
  const ocultas = await Oportunidad.updateMany(
    { odooId: { $nin: ids }, activo: { $ne: false } },
    { $set: { activo: false } }
  );
  return {
    total: filas.length,
    mensaje: `CRM sincronizado: ${filas.length} oportunidades, ${nuevas} nuevas, ${actualizadas} modificadas y ${ocultas.modifiedCount || 0} archivadas.`,
  };
}

async function leerTablero() {
  const etapas = await EtapaCrm.find({}).sort({ secuencia: 1, odooId: 1 }).lean();
  const oportunidades = await Oportunidad.find({ activo: { $ne: false } }).sort({ ingreso: -1, nombre: 1 }).lean();
  return { etapas, oportunidades };
}

async function leerFila(uid, id) {
  const filas = await ejecutar(uid, 'crm.lead', 'search_read', [[['id', '=', id], ['type', '=', 'opportunity']]], {
    fields: CAMPOS.concat(['type']),
    limit: 1,
  });
  return filas[0] || null;
}

async function reflejar(uid, id) {
  const fila = await leerFila(uid, id);
  if (!fila || fila.active === false) {
    await Oportunidad.updateOne({ odooId: id }, { $set: { activo: false } });
    return null;
  }
  const etapas = await leerEtapas(uid);
  const porEtapa = new Map(etapas.map((etapa) => [etapa.id, {
    odooId: etapa.id,
    nombre: texto(etapa.name),
    ganada: Boolean(etapa.is_won),
  }]));
  const etiquetas = await mapaEtiquetas(uid, Array.isArray(fila.tag_ids) ? fila.tag_ids : []);
  const avatares = await avataresDe(uid, [idDe(fila.user_id)]);
  const doc = armar(fila, porEtapa, etiquetas, avatares);
  await Oportunidad.updateOne({ odooId: id }, { $set: doc }, { upsert: true });
  return doc;
}

async function idCliente(uid, nombre, clienteId) {
  const elegido = Number(clienteId);
  if (Number.isInteger(elegido) && elegido > 0) {
    const marcado = await ejecutar(uid, 'res.partner', 'search_read', [[['id', '=', elegido]]], {
      fields: ['id'],
      limit: 1,
    });
    if (marcado.length) return marcado[0].id;
  }
  const limpio = String(nombre || '').trim();
  if (!limpio) return null;
  const exactos = await ejecutar(uid, 'res.partner', 'search_read', [[['name', '=', limpio]]], {
    fields: ['id'],
    limit: 2,
  });
  if (exactos.length === 1) return exactos[0].id;
  if (exactos.length > 1) throw fallo('Hay más de un cliente con ese nombre. Elegí uno de la lista.', 400);
  const parecidos = await ejecutar(uid, 'res.partner', 'search_read', [[
    ['customer_rank', '>', 0],
    ['name', 'ilike', limpio],
  ]], { fields: ['id', 'name'], limit: 8 });
  if (parecidos.length === 1) return parecidos[0].id;
  if (!parecidos.length) throw fallo('No encontré ese cliente.', 400);
  throw fallo('Hay varios clientes. Elegí uno de la lista.', 400);
}

const colaEtapa = new Map();

function enFila(id, tarea) {
  const previa = colaEtapa.get(id) || Promise.resolve();
  const actual = previa.then(tarea, tarea);
  colaEtapa.set(id, actual);
  const limpiar = () => {
    if (colaEtapa.get(id) === actual) colaEtapa.delete(id);
  };
  actual.then(limpiar, limpiar);
  return actual;
}

function textoDe(doc, etapa) {
  return fold([
    doc.nombre, doc.cliente, doc.contacto, doc.empresa, doc.vendedor, etapa,
    doc.email, doc.telefono,
    ...(doc.etiquetas || []).map((tag) => tag.nombre),
  ].filter(Boolean).join(' '));
}

async function aplicarEtapa(id, etapaId) {
  const etapa = Number(etapaId);
  if (!Number.isInteger(etapa) || etapa <= 0) throw fallo('Esa etapa no existe.', 400);
  const columna = await EtapaCrm.findOne({ odooId: etapa }).select('nombre ganada').lean();
  if (!columna) throw fallo('Esa etapa no existe.', 400);
  const anterior = await Oportunidad.findOne({ odooId: id, activo: { $ne: false } }).lean();
  if (!anterior) throw fallo('No encontré la oportunidad.', 404);
  if (anterior.etapaId === etapa) return anterior;
  const siguiente = {
    etapaId: etapa,
    etapa: columna.nombre,
    ganada: Boolean(columna.ganada),
    texto: textoDe(anterior, columna.nombre),
  };
  await Oportunidad.updateOne({ odooId: id }, { $set: siguiente });
  try {
    const uid = await sesion();
    await ejecutar(uid, 'crm.lead', 'write', [[id], { stage_id: etapa }]);
  } catch (err) {
    await Oportunidad.updateOne({ odooId: id, etapaId: etapa }, { $set: {
      etapaId: anterior.etapaId,
      etapa: anterior.etapa,
      ganada: anterior.ganada,
      texto: anterior.texto,
    } });
    throw err;
  }
  return { ...anterior, ...siguiente };
}

async function moverEtapa(id, etapaId) {
  return enFila(id, () => aplicarEtapa(id, etapaId));
}

async function vendedoresDe(uid) {
  if (uid) {
    try {
      const filas = await ejecutar(uid, 'res.users', 'search_read', [[['share', '=', false], ['active', '=', true]]], {
        fields: ['name'],
        limit: 200,
        order: 'name asc',
      });
      return filas.map((fila) => ({ id: fila.id, nombre: texto(fila.name) })).filter((fila) => fila.nombre);
    } catch (err) {
      // La lista de vendedores queda armada con los que ya están en Sputnik.
    }
  }
  const filas = await Oportunidad.find({ vendedorId: { $gt: 0 } }).select('vendedorId vendedor').lean();
    const mapa = new Map();
    filas.forEach((fila) => {
      if (!mapa.has(fila.vendedorId)) mapa.set(fila.vendedorId, fila.vendedor || 'Vendedor');
    });
    return [...mapa.entries()]
      .map(([idUsuario, nombre]) => ({ id: idUsuario, nombre }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

async function cambiarPrioridad(id, valor) {
  const prioridad = String(valor == null ? '' : valor);
  if (!['0', '1', '2', '3'].includes(prioridad)) throw fallo('La prioridad no es válida.', 400);
  const anterior = await Oportunidad.findOne({ odooId: id, activo: { $ne: false } }).select('prioridad').lean();
  if (!anterior) throw fallo('No encontré la oportunidad.', 404);
  if (anterior.prioridad === prioridad) return anterior;
  await Oportunidad.updateOne({ odooId: id }, { $set: { prioridad } });
  try {
    const uid = await sesion();
    await ejecutar(uid, 'crm.lead', 'write', [[id], { priority: prioridad }]);
  } catch (err) {
    await Oportunidad.updateOne({ odooId: id, prioridad }, { $set: { prioridad: anterior.prioridad } });
    throw err;
  }
  return { odooId: id, prioridad };
}

async function leerFicha(id) {
  let doc = null;
  try {
    doc = await reflejar(await sesion(), id);
  } catch (err) {
    doc = null;
  }
  if (!doc) doc = await Oportunidad.findOne({ odooId: id, activo: { $ne: false } }).lean();
  if (!doc) return null;
  const etapas = await EtapaCrm.find({}).sort({ secuencia: 1, odooId: 1 }).lean();
  let vendedores = [];
  try {
    vendedores = await vendedoresDe(await sesion());
  } catch (err) {
    vendedores = await vendedoresDe(null);
  }
  if (doc.vendedorId && !vendedores.some((fila) => fila.id === doc.vendedorId)) {
    vendedores.unshift({ id: doc.vendedorId, nombre: doc.vendedor || 'Vendedor' });
  }
  return { oportunidad: doc, etapas, vendedores };
}

async function guardarOportunidad(id, body) {
  const actual = await Oportunidad.findOne({ odooId: id, activo: { $ne: false } }).lean();
  if (!actual) throw fallo('No encontré la oportunidad.', 404);
  const nombre = String(body.nombre || '').trim();
  if (!nombre) throw fallo('Completá el nombre.', 400);
  const siguiente = {
    nombre,
    contacto: String(body.contacto || '').trim(),
    email: String(body.email || '').trim(),
    telefono: String(body.telefono || '').trim(),
    cliente: actual.cliente,
    clienteId: actual.clienteId,
    ingreso: actual.ingreso,
    probabilidad: actual.probabilidad,
    etapaId: actual.etapaId,
    etapa: actual.etapa,
    ganada: actual.ganada,
    prioridad: actual.prioridad,
    vendedor: actual.vendedor,
    vendedorId: actual.vendedorId,
    tieneAvatar: actual.tieneAvatar,
  };
  const ingreso = parsePrecio(body.ingreso);
  if (ingreso != null) siguiente.ingreso = ingreso;
  const probabilidad = parsePrecio(body.probabilidad);
  if (probabilidad != null) siguiente.probabilidad = probabilidad;
  const etapa = Number(body.etapa);
  if (Number.isInteger(etapa) && etapa > 0 && etapa !== actual.etapaId) {
    const columna = await EtapaCrm.findOne({ odooId: etapa }).select('nombre ganada').lean();
    if (!columna) throw fallo('Esa etapa no existe.', 400);
    siguiente.etapaId = etapa;
    siguiente.etapa = columna.nombre;
    siguiente.ganada = Boolean(columna.ganada);
  }
  const prioridad = String(body.prioridad || '0');
  if (['0', '1', '2', '3'].includes(prioridad)) siguiente.prioridad = prioridad;
  const vendedor = Number(body.vendedor);
  if (Number.isInteger(vendedor) && vendedor > 0 && vendedor !== actual.vendedorId) {
    const conocido = await Oportunidad.findOne({ vendedorId: vendedor, vendedor: { $nin: ['', null] } }).select('vendedor tieneAvatar').lean();
    siguiente.vendedorId = vendedor;
    siguiente.vendedor = conocido ? conocido.vendedor : '';
    siguiente.tieneAvatar = Boolean(conocido && conocido.tieneAvatar);
  }
  const cliente = String(body.cliente || '').trim();
  const elegido = Number(body.clienteId);
  const cambioId = Number.isInteger(elegido) && elegido > 0 && elegido !== actual.clienteId;
  if (!cliente && actual.clienteId) {
    siguiente.cliente = '';
    siguiente.clienteId = null;
  } else if (cambioId) {
    siguiente.cliente = cliente || actual.cliente;
    siguiente.clienteId = elegido;
  } else if (cliente && cliente !== actual.cliente) {
    siguiente.cliente = cliente;
  }
  siguiente.texto = textoDe({ ...actual, ...siguiente }, siguiente.etapa);
  const previo = {
    nombre: actual.nombre,
    cliente: actual.cliente,
    clienteId: actual.clienteId,
    contacto: actual.contacto,
    ingreso: actual.ingreso,
    probabilidad: actual.probabilidad,
    etapaId: actual.etapaId,
    etapa: actual.etapa,
    ganada: actual.ganada,
    prioridad: actual.prioridad,
    vendedor: actual.vendedor,
    vendedorId: actual.vendedorId,
    tieneAvatar: actual.tieneAvatar,
    email: actual.email,
    telefono: actual.telefono,
    texto: actual.texto,
  };
  await Oportunidad.updateOne({ odooId: id }, { $set: siguiente });
  try {
    const uid = await sesion();
    const valores = {};
    if (siguiente.nombre !== actual.nombre) valores.name = siguiente.nombre;
    if (Math.abs(siguiente.ingreso - actual.ingreso) > 0.009) valores.expected_revenue = siguiente.ingreso;
    if (Math.abs(siguiente.probabilidad - actual.probabilidad) > 0.009) valores.probability = siguiente.probabilidad;
    if (siguiente.etapaId !== actual.etapaId) valores.stage_id = siguiente.etapaId;
    if (siguiente.prioridad !== actual.prioridad) valores.priority = siguiente.prioridad;
    if (siguiente.vendedorId !== actual.vendedorId && siguiente.vendedorId) valores.user_id = siguiente.vendedorId;
    if (siguiente.contacto !== actual.contacto) valores.contact_name = siguiente.contacto;
    if (siguiente.email !== actual.email) valores.email_from = siguiente.email;
    if (siguiente.telefono !== actual.telefono) valores.phone = siguiente.telefono;
    if (!siguiente.cliente && actual.clienteId) valores.partner_id = false;
    else if (cambioId || (cliente && cliente !== actual.cliente)) {
      const partnerId = await idCliente(uid, cliente, body.clienteId);
      if (partnerId) {
        valores.partner_id = partnerId;
        if (partnerId !== siguiente.clienteId) {
          await Oportunidad.updateOne({ odooId: id }, { $set: { clienteId: partnerId } });
        }
      }
    }
    if (Object.keys(valores).length) await ejecutar(uid, 'crm.lead', 'write', [[id], valores]);
  } catch (err) {
    await Oportunidad.updateOne({ odooId: id }, { $set: previo });
    throw err;
  }
  return { ...actual, ...siguiente };
}

async function crearOportunidad(body) {
  const nombre = String(body.nombre || '').trim();
  if (!nombre) throw fallo('Escribí el nombre de la oportunidad.', 400);
  const etapa = Number(body.etapa);
  const columna = Number.isInteger(etapa) && etapa > 0
    ? await EtapaCrm.findOne({ odooId: etapa }).select('nombre ganada').lean()
    : null;
  if (Number.isInteger(etapa) && etapa > 0 && !columna) throw fallo('Esa etapa no existe.', 400);
  const uid = await sesion();
  const valores = { name: nombre, type: 'opportunity' };
  if (columna) valores.stage_id = columna.odooId;
  const cliente = String(body.cliente || '').trim();
  let clienteId = null;
  if (cliente || body.clienteId) {
    clienteId = await idCliente(uid, cliente, body.clienteId);
    if (clienteId) valores.partner_id = clienteId;
  }
  const creado = await ejecutar(uid, 'crm.lead', 'create', [[valores]]);
  const id = idCreado(creado);
  if (!id) throw fallo('No se pudo crear la oportunidad.', 502);
  const muestra = await Oportunidad.findOne({ moneda: { $nin: [null, ''] } }).select('moneda').lean();
  const doc = {
    odooId: id,
    nombre,
    cliente,
    clienteId,
    contacto: '',
    empresa: '',
    ingreso: 0,
    probabilidad: 0,
    moneda: muestra ? muestra.moneda : '',
    etapaId: columna ? columna.odooId : null,
    etapa: columna ? columna.nombre : '',
    ganada: Boolean(columna && columna.ganada),
    vendedor: '',
    vendedorId: null,
    tieneAvatar: false,
    prioridad: '0',
    actividad: '',
    etiquetas: [],
    email: '',
    telefono: '',
    activo: true,
  };
  doc.texto = textoDe(doc, doc.etapa);
  await Oportunidad.updateOne({ odooId: id }, { $set: doc }, { upsert: true });
  return id;
}

module.exports = {
  sincronizarCrm,
  leerTablero,
  moverEtapa,
  cambiarPrioridad,
  leerFicha,
  guardarOportunidad,
  crearOportunidad,
};
