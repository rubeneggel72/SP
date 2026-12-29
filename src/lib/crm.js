const { sesion, ejecutar, texto, fallo } = require('./odoo');
const { fold } = require('./texto');
const { parsePrecio } = require('./format');
const Oportunidad = require('../models/Oportunidad');
const EtapaCrm = require('../models/EtapaCrm');
const Comprador = require('../models/Comprador');
const { leerOrden } = require('./ventas');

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
  let cotizacionId = null;
  try {
    cotizacionId = await cotizacionDeOportunidad(doc.odooId);
  } catch (err) {
    cotizacionId = null;
  }
  return { oportunidad: doc, etapas, vendedores, cotizacionId };
}

async function cotizacionDeOportunidad(id) {
  const uid = await sesion();
  const filas = await ejecutar(uid, 'sale.order', 'search_read', [[
    ['opportunity_id', '=', id],
    ['state', '!=', 'cancel'],
  ]], { fields: ['id'], order: 'id desc', limit: 1 });
  return filas[0] ? filas[0].id : null;
}

async function pasarACotizacion(id) {
  const existente = await cotizacionDeOportunidad(id);
  if (existente) return existente;
  const uid = await sesion();
  const filas = await ejecutar(uid, 'crm.lead', 'read', [[id], ['name', 'partner_id', 'user_id', 'type', 'active']]);
  const oportunidad = filas[0];
  if (!oportunidad || oportunidad.type !== 'opportunity' || oportunidad.active === false) {
    throw fallo('No encontré la oportunidad.', 404);
  }
  const partnerId = idDe(oportunidad.partner_id);
  if (!partnerId) throw fallo('La oportunidad necesita un cliente para pasar a cotización.', 400);
  const defecto = await ejecutar(uid, 'sale.order', 'default_get', [[
    'company_id', 'pricelist_id', 'picking_policy', 'warehouse_id',
  ]]);
  const companyId = Array.isArray(defecto.company_id) ? defecto.company_id[0] : defecto.company_id;
  let pricelistId = Array.isArray(defecto.pricelist_id) ? defecto.pricelist_id[0] : defecto.pricelist_id;
  if (!pricelistId) {
    const clientes = await ejecutar(uid, 'res.partner', 'read', [[partnerId], ['property_product_pricelist']]);
    const lista = clientes[0] && clientes[0].property_product_pricelist;
    pricelistId = Array.isArray(lista) ? lista[0] : null;
  }
  const valores = {
    partner_id: partnerId,
    partner_invoice_id: partnerId,
    partner_shipping_id: partnerId,
    opportunity_id: id,
    company_id: companyId,
    picking_policy: defecto.picking_policy || 'direct',
    x_studio_ttulo: texto(oportunidad.name),
    origin: texto(oportunidad.name),
  };
  if (pricelistId) valores.pricelist_id = pricelistId;
  const warehouseId = Array.isArray(defecto.warehouse_id) ? defecto.warehouse_id[0] : defecto.warehouse_id;
  if (warehouseId) valores.warehouse_id = warehouseId;
  const vendedorId = idDe(oportunidad.user_id);
  if (vendedorId) valores.user_id = vendedorId;
  const creado = await ejecutar(uid, 'sale.order', 'create', [[valores]]);
  const cotizacionId = idCreado(creado);
  if (!cotizacionId) throw fallo('No se pudo crear la cotización.', 502);
  try {
    await leerOrden(cotizacionId);
  } catch (err) {
    console.error('No se pudo guardar la copia local de la cotización.');
  }
  return cotizacionId;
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

function planoNombre(valor) {
  return fold(valor).replace(/[^a-z0-9]+/g, '');
}

function nombresParecidos(a, b) {
  const izquierda = planoNombre(a);
  const derecha = planoNombre(b);
  if (!izquierda || !derecha) return false;
  return izquierda === derecha || izquierda.startsWith(derecha) || derecha.startsWith(izquierda);
}

function idRelacion(valor) {
  if (Number.isInteger(Number(valor)) && String(valor).trim() && !Array.isArray(valor) && typeof valor !== 'object') {
    const id = Number(valor);
    return id > 0 ? id : null;
  }
  if (Array.isArray(valor)) return Number(valor[0]) > 0 ? Number(valor[0]) : null;
  if (valor && typeof valor === 'object' && Number(valor.id) > 0) return Number(valor.id);
  return null;
}

function cuitDe(valor) {
  const digitos = String(valor || '').replace(/\D/g, '');
  if (digitos.length !== 11) return '';
  return `${digitos.slice(0, 2)}-${digitos.slice(2, 10)}-${digitos.slice(10)}`;
}

function textoEmpresa(fila) {
  return String((fila && (fila.name || fila.nombre || fila.denominacion)) || '').replace(/\s+/g, ' ').trim();
}

async function sugerenciasInternet(consulta) {
  const q = String(consulta || '').trim();
  if (q.length < 3) return [];
  try {
    const uid = await sesion();
    const filas = await ejecutar(uid, 'res.partner', 'autocomplete_by_name', [q, false, 8]);
    return (Array.isArray(filas) ? filas : []).map((fila) => ({
      nombre: textoEmpresa(fila),
      ciudad: texto(fila.city),
      duns: String(fila.duns || '').trim(),
      paisId: idRelacion(fila.country_id),
      vat: cuitDe(fila.vat),
    })).filter((fila) => fila.nombre);
  } catch (err) {
    return [];
  }
}

async function buscarEmpresas(consulta) {
  const q = String(consulta || '').trim().replace(/[%\\]/g, '').slice(0, 80);
  if (q.length < 2) return [];
  const uid = await sesion();
  const locales = await ejecutar(uid, 'res.partner', 'search_read', [[
    ['name', 'ilike', q],
    ['active', '=', true],
  ]], { fields: ['name', 'city', 'is_company', 'vat', 'street'], limit: 12, order: 'name asc' });
  const propias = locales.map((fila) => ({
    id: fila.id,
    nombre: texto(fila.name),
    detalle: texto(fila.city) || (fila.is_company ? 'Empresa' : 'Contacto'),
    ciudad: texto(fila.city),
    origen: 'local',
    incompleta: !texto(fila.vat) || !texto(fila.street),
  })).filter((fila) => fila.nombre);
  const conocidas = new Set(propias.map((fila) => planoNombre(fila.nombre)));
  const internet = (await sugerenciasInternet(q))
    .filter((fila) => !conocidas.has(planoNombre(fila.nombre)))
    .slice(0, 6)
    .map((fila) => ({
      id: '',
      nombre: fila.nombre,
      detalle: [fila.ciudad, 'Internet'].filter(Boolean).join(' · '),
      origen: 'internet',
      duns: fila.duns,
      ciudad: fila.ciudad,
      paisId: fila.paisId,
    }));
  return [...propias.slice(0, 6), ...internet].slice(0, 8);
}

function nombrePadronCoincide(pedido, denominacion) {
  const pedidoPlano = planoNombre(pedido);
  const padronPlano = planoNombre(denominacion);
  if (!pedidoPlano || !padronPlano || padronPlano.length < 12) return false;
  return pedidoPlano === padronPlano
    || pedidoPlano.startsWith(padronPlano)
    || padronPlano.startsWith(pedidoPlano);
}

function consultasPadron(nombre) {
  const limpio = String(nombre || '').replace(/[.]/g, ' ').replace(/\s+/g, ' ').trim();
  const palabras = limpio.split(' ').filter(Boolean);
  const consultas = [];
  for (let n = palabras.length; n >= 3; n -= 1) {
    const consulta = palabras.slice(0, n).join(' ');
    if (consulta.length >= 8) consultas.push(consulta);
  }
  if (limpio && !consultas.includes(limpio)) consultas.unshift(limpio);
  return consultas;
}

async function buscarPadron(nombre, signal) {
  const consultas = consultasPadron(nombre);
  for (const consulta of consultas) {
    const res = await fetch(`https://consultacuit.fluxorhub.com/v1/search?limit=8&q=${encodeURIComponent(consulta)}`, {
      headers: { Accept: 'application/json' },
      signal,
    });
    if (!res.ok) continue;
    const data = await res.json();
    const filas = Array.isArray(data && data.resultados) ? data.resultados : [];
    const coinciden = filas
      .filter((fila) => nombrePadronCoincide(nombre, fila.denominacion))
      .sort((a, b) => planoNombre(b.denominacion).length - planoNombre(a.denominacion).length);
    if (coinciden.length) return coinciden[0];
  }
  return null;
}

function datoTabla(html, etiqueta) {
  const re = new RegExp(`${etiqueta}<\\/th>\\s*<td[^>]*>([^<]*)<\\/td>`, 'i');
  const hallado = String(html || '').match(re);
  return hallado ? hallado[1].replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim() : '';
}

async function domicilioFiscal(cuit) {
  const digitos = String(cuit || '').replace(/\D/g, '');
  const vacio = { calle: '', ciudad: '', provincia: '', cp: '' };
  if (digitos.length !== 11) return vacio;
  const controlador = new AbortController();
  const timer = setTimeout(() => controlador.abort(), 5000);
  try {
    const res = await fetch(`https://sistemas360.ar/cuit/${digitos}`, {
      headers: { Accept: 'text/html', 'User-Agent': 'Mozilla/5.0' },
      signal: controlador.signal,
    });
    if (!res.ok) return vacio;
    const html = await res.text();
    return {
      calle: datoTabla(html, 'Direcci[oó]n'),
      ciudad: datoTabla(html, 'Localidad'),
      provincia: datoTabla(html, 'Provincia'),
      cp: datoTabla(html, 'C[oó]digo Postal'),
    };
  } catch (err) {
    return vacio;
  } finally {
    clearTimeout(timer);
  }
}

function provinciaPorNombre(nombre, provincias) {
  const plano = fold(nombre);
  if (!plano) return null;
  const exacta = provincias.find((fila) => fold(fila.nombre) === plano);
  if (exacta) return exacta.id;
  if (plano.includes('ciudad autonoma') || plano === 'caba' || plano === 'capital federal') {
    const caba = provincias.find((fila) => fold(fila.nombre).includes('ciudad autonoma de buenos aires'));
    if (caba) return caba.id;
  }
  return null;
}

async function padronEmpresa(nombre) {
  const vacio = { cuit: '', denominacion: '', tipoPersona: '', iva: '' };
  const q = String(nombre || '').trim();
  if (q.length < 3) return vacio;
  const controlador = new AbortController();
  const timer = setTimeout(() => controlador.abort(), 12000);
  try {
    const elegida = await buscarPadron(q, controlador.signal);
    if (!elegida) return vacio;
    const cuit = cuitDe(elegida.cuit || elegida.cuit_formateado);
    const salida = {
      cuit,
      denominacion: String(elegida.denominacion || '').replace(/\s+/g, ' ').trim(),
      tipoPersona: String(elegida.tipo_persona || '').trim(),
      iva: '',
    };
    const digitos = cuit.replace(/\D/g, '');
    if (digitos.length !== 11) return salida;
    const detalle = await fetch(`https://consultacuit.fluxorhub.com/v1/cuit/${digitos}`, {
      headers: { Accept: 'application/json' },
      signal: controlador.signal,
    });
    if (!detalle.ok) return salida;
    const ficha = await detalle.json();
    if (!ficha || ficha.encontrado === false) return salida;
    salida.denominacion = String(ficha.denominacion || salida.denominacion).replace(/\s+/g, ' ').trim();
    salida.tipoPersona = String(ficha.tipo_persona || salida.tipoPersona).trim();
    salida.iva = String((ficha.situacion_fiscal && ficha.situacion_fiscal.iva) || '').trim();
    if (!salida.cuit) salida.cuit = cuitDe(ficha.cuit || ficha.cuit_formateado);
    return salida;
  } catch (err) {
    return vacio;
  } finally {
    clearTimeout(timer);
  }
}

function codigoAfip(iva) {
  const textoIva = fold(iva);
  if (!textoIva) return '';
  if (textoIva.includes('monotribut')) return '6';
  if (textoIva.includes('exento')) return '4';
  if (textoIva.includes('consumidor final')) return '5';
  if (textoIva.includes('no alcanzado')) return '15';
  if (textoIva.includes('responsable inscripto')) return '1';
  return '';
}

async function listaPaises(uid) {
  const filas = await ejecutar(uid, 'res.country', 'search_read', [[]], {
    fields: ['name'],
    limit: 300,
    order: 'name asc',
  });
  return filas.map((fila) => ({ id: fila.id, nombre: texto(fila.name) })).filter((fila) => fila.nombre);
}

async function listaProvincias(uid, paisId) {
  const pais = Number(paisId);
  if (!Number.isInteger(pais) || pais <= 0) return [];
  const filas = await ejecutar(uid, 'res.country.state', 'search_read', [[['country_id', '=', pais]]], {
    fields: ['name'],
    limit: 80,
    order: 'name asc',
  });
  return filas.map((fila) => ({ id: fila.id, nombre: texto(fila.name) })).filter((fila) => fila.nombre);
}

async function listaAfip(uid) {
  try {
    const filas = await ejecutar(uid, 'l10n_ar.afip.responsibility.type', 'search_read', [[]], {
      fields: ['name', 'code'],
      limit: 30,
      order: 'name asc',
    });
    return filas.map((fila) => ({
      id: fila.id,
      codigo: String(fila.code || ''),
      nombre: texto(fila.name),
    })).filter((fila) => fila.nombre);
  } catch (err) {
    return [];
  }
}

function provinciaDeCiudad(ciudad, provincias) {
  const plano = fold(ciudad);
  if (!plano) return null;
  const exacta = provincias.find((fila) => fold(fila.nombre) === plano);
  if (exacta) return exacta.id;
  if (plano === 'ciudad de buenos aires' || plano === 'caba') {
    const caba = provincias.find((fila) => fold(fila.nombre).includes('ciudad autonoma de buenos aires'));
    if (caba) return caba.id;
  }
  return null;
}

function logoDe(extra) {
  const logo = extra && (extra.image_1920 || extra.logo);
  if (typeof logo !== 'string' || logo.length < 80 || /^https?:/i.test(logo)) return '';
  if (logo.startsWith('data:image/')) return logo;
  return `data:image/png;base64,${logo}`;
}

async function datosInternet(duns) {
  const clave = String(duns || '').trim();
  if (!clave) return null;
  try {
    const uid = await sesion();
    const fila = await ejecutar(uid, 'res.partner', 'enrich_by_duns', [clave, 12]);
    if (!fila || typeof fila !== 'object') return null;
    return fila;
  } catch (err) {
    return null;
  }
}

function valoresEmpresa(base, extra) {
  const valores = {
    name: textoEmpresa(extra) || textoEmpresa(base),
    is_company: true,
    company_type: 'company',
    customer_rank: 1,
  };
  const tomar = (campo, valor) => {
    const limpio = typeof valor === 'string' ? valor.replace(/\s+/g, ' ').trim() : valor;
    if (limpio) valores[campo] = limpio;
  };
  tomar('street', extra && extra.street);
  tomar('street2', extra && extra.street2);
  tomar('city', (extra && extra.city) || (base && base.ciudad));
  tomar('zip', extra && (extra.zip || extra.zipcode));
  tomar('phone', extra && (extra.phone || extra.mobile));
  tomar('email', extra && extra.email);
  tomar('website', extra && (extra.website || extra.domain));
  const vat = cuitDe((extra && extra.vat) || (base && base.vat));
  if (vat) valores.vat = vat;
  const pais = idRelacion(extra && extra.country_id) || (base && base.paisId) || null;
  const provincia = idRelacion(extra && extra.state_id);
  if (pais) valores.country_id = pais;
  if (provincia) valores.state_id = provincia;
  const logo = extra && (extra.image_1920 || extra.logo);
  if (typeof logo === 'string' && logo.length > 80 && !/^https?:/i.test(logo)) {
    valores.image_1920 = logo.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
  }
  return valores;
}

async function crearEmpresa(uid, valores) {
  try {
    const creado = await ejecutar(uid, 'res.partner', 'create', [[valores]]);
    return idCreado(creado);
  } catch (err) {
    const minimo = {
      name: valores.name,
      is_company: true,
      company_type: 'company',
      customer_rank: 1,
    };
    ['street', 'city', 'zip', 'phone', 'email', 'website', 'country_id', 'state_id'].forEach((campo) => {
      if (valores[campo]) minimo[campo] = valores[campo];
    });
    const creado = await ejecutar(uid, 'res.partner', 'create', [[minimo]]);
    return idCreado(creado);
  }
}

async function partnerPorNombre(uid, nombre) {
  const limpio = String(nombre || '').trim();
  if (!limpio) return null;
  const exactos = await ejecutar(uid, 'res.partner', 'search_read', [[['name', '=', limpio]]], {
    fields: ['id', 'name', 'email', 'phone'],
    limit: 2,
  });
  if (exactos.length === 1) {
    return { id: exactos[0].id, nombre: texto(exactos[0].name), email: texto(exactos[0].email), phone: texto(exactos[0].phone) };
  }
  if (exactos.length > 1) throw fallo('Hay más de una empresa con ese nombre. Elegí una de la lista.', 400);
  return null;
}

async function resolverEmpresa(uid, nombre, clienteId) {
  const elegido = Number(clienteId);
  if (Number.isInteger(elegido) && elegido > 0) {
    const marcado = await ejecutar(uid, 'res.partner', 'search_read', [[['id', '=', elegido]]], {
      fields: ['id', 'name', 'email', 'phone'],
      limit: 1,
    });
    if (marcado.length) return { id: marcado[0].id, nombre: texto(marcado[0].name), email: texto(marcado[0].email), phone: texto(marcado[0].phone) };
  }
  const limpio = String(nombre || '').trim();
  if (!limpio) return null;
  const existente = await partnerPorNombre(uid, limpio);
  if (existente) return existente;
  throw fallo('Primero guardá la empresa.', 400);
}

async function datosEmpresaNueva(consulta) {
  const nombrePedido = String((consulta && consulta.nombre) || '').trim().slice(0, 200);
  const duns = String((consulta && consulta.duns) || '').trim();
  if (!nombrePedido && !duns) throw fallo('Falta el nombre de la empresa.', 400);
  const uid = await sesion();
  const sugerencias = nombrePedido.length >= 3 ? await sugerenciasInternet(nombrePedido) : [];
  const marcada = sugerencias.find((fila) => duns && fila.duns === duns)
    || sugerencias.find((fila) => planoNombre(fila.nombre) === planoNombre(nombrePedido))
    || null;
  const base = marcada || { nombre: nombrePedido, ciudad: '', duns, paisId: null, vat: '' };
  const extra = await datosInternet(base.duns);
  const hallado = extra && !extra.error ? extra : {};
  const padron = await padronEmpresa(base.nombre || nombrePedido);
  const domicilio = padron.cuit ? await domicilioFiscal(padron.cuit) : { calle: '', ciudad: '', provincia: '', cp: '' };
  const nombre = textoEmpresa(hallado) || base.nombre || nombrePedido;
  let paisId = idRelacion(hallado.country_id) || base.paisId || null;
  if (!paisId && padron.cuit) paisId = 10;
  const [paises, provincias, responsabilidades] = await Promise.all([
    listaPaises(uid),
    listaProvincias(uid, paisId),
    listaAfip(uid),
  ]);
  const ciudad = texto(hallado.city) || domicilio.ciudad || base.ciudad || '';
  const provinciaId = idRelacion(hallado.state_id)
    || provinciaPorNombre(domicilio.provincia, provincias)
    || provinciaDeCiudad(ciudad, provincias);
  const codigo = codigoAfip(padron.iva);
  const responsabilidad = responsabilidades.find((fila) => fila.codigo === codigo);
  const juridica = fold(padron.tipoPersona).includes('juridica');
  const fisica = fold(padron.tipoPersona).includes('fisica');
  return {
    nombre,
    empresa: fisica ? false : true,
    juridica,
    calle: texto(hallado.street) || domicilio.calle || '',
    calle2: texto(hallado.street2),
    ciudad,
    provinciaId: provinciaId || '',
    cp: texto(hallado.zip || hallado.zipcode) || domicilio.cp || '',
    paisId: paisId || '',
    telefono: texto(hallado.phone || hallado.mobile),
    email: texto(hallado.email),
    website: texto(hallado.website || hallado.domain),
    cuit: cuitDe(hallado.vat) || padron.cuit || base.vat || '',
    responsabilidadId: responsabilidad ? responsabilidad.id : '',
    logo: logoDe(hallado),
    paises,
    provincias,
    responsabilidades,
  };
}

async function provinciasDe(paisId) {
  return listaProvincias(await sesion(), paisId);
}

function idCampo(valor) {
  const id = Number(valor);
  return Number.isInteger(id) && id > 0 ? id : null;
}

async function completarEmpresaExistente(uid, id, body) {
  const filas = await ejecutar(uid, 'res.partner', 'read', [[id], [
    'name', 'email', 'phone', 'street', 'street2', 'city', 'zip', 'vat', 'website',
    'country_id', 'state_id', 'l10n_ar_afip_responsibility_type_id',
  ]]);
  const actual = filas[0];
  if (!actual) throw fallo('No encontré la empresa.', 404);
  const cambios = {};
  const tomar = (campo, valor) => {
    const limpio = String(valor || '').replace(/\s+/g, ' ').trim();
    if (limpio && !texto(actual[campo])) cambios[campo] = limpio;
  };
  tomar('street', body.calle);
  tomar('street2', body.calle2);
  tomar('city', body.ciudad);
  tomar('zip', body.cp);
  tomar('phone', body.telefono);
  tomar('email', body.email);
  tomar('website', body.website);
  const vat = cuitDe(body.cuit);
  if (vat && !texto(actual.vat)) {
    cambios.vat = vat;
    cambios.l10n_latam_identification_type_id = 4;
  }
  const pais = idCampo(body.paisId);
  const provincia = idCampo(body.provinciaId);
  const responsabilidad = idCampo(body.responsabilidadId);
  if (pais && !idRelacion(actual.country_id)) cambios.country_id = pais;
  if (provincia && !idRelacion(actual.state_id)) cambios.state_id = provincia;
  if (responsabilidad && !idRelacion(actual.l10n_ar_afip_responsibility_type_id)) {
    cambios.l10n_ar_afip_responsibility_type_id = responsabilidad;
  }
  if (Object.keys(cambios).length) {
    try {
      await ejecutar(uid, 'res.partner', 'write', [[id], cambios]);
    } catch (err) {
      const basicos = {};
      ['street', 'street2', 'city', 'zip', 'phone', 'email', 'website', 'country_id', 'state_id'].forEach((campo) => {
        if (cambios[campo]) basicos[campo] = cambios[campo];
      });
      if (Object.keys(basicos).length) await ejecutar(uid, 'res.partner', 'write', [[id], basicos]);
    }
  }
  return {
    id,
    nombre: texto(actual.name),
    email: cambios.email || texto(actual.email),
    phone: cambios.phone || texto(actual.phone),
  };
}

async function guardarEmpresa(body) {
  const nombre = String((body && body.nombre) || '').trim();
  if (!nombre) throw fallo('Escribí el nombre de la empresa.', 400);
  const uid = await sesion();
  const existente = await partnerPorNombre(uid, nombre);
  if (existente) return completarEmpresaExistente(uid, existente.id, body);
  const esEmpresa = String(body.tipo || 'empresa') !== 'persona';
  const valores = {
    name: nombre,
    is_company: esEmpresa,
    company_type: esEmpresa ? 'company' : 'person',
    customer_rank: 1,
  };
  const tomar = (campo, valor) => {
    const limpio = String(valor || '').replace(/\s+/g, ' ').trim();
    if (limpio) valores[campo] = limpio;
  };
  tomar('street', body.calle);
  tomar('street2', body.calle2);
  tomar('city', body.ciudad);
  tomar('zip', body.cp);
  tomar('phone', body.telefono);
  tomar('email', body.email);
  tomar('website', body.website);
  const vat = cuitDe(body.cuit);
  if (vat) {
    valores.vat = vat;
    valores.l10n_latam_identification_type_id = 4;
  }
  const pais = idCampo(body.paisId);
  const provincia = idCampo(body.provinciaId);
  const responsabilidad = idCampo(body.responsabilidadId);
  if (pais) valores.country_id = pais;
  if (provincia) valores.state_id = provincia;
  if (responsabilidad) valores.l10n_ar_afip_responsibility_type_id = responsabilidad;
  const logo = String(body.logo || '');
  if (logo.startsWith('data:image/') && logo.length < 1500000) {
    valores.image_1920 = logo.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
  }
  const id = await crearEmpresa(uid, valores);
  if (!id) throw fallo('No se pudo crear la empresa.', 502);
  return {
    id,
    nombre,
    email: valores.email || '',
    phone: valores.phone || '',
  };
}

async function crearOportunidad(body) {
  const empresa = String(body.empresa || body.cliente || '').trim();
  const nombre = String(body.nombre || '').trim() || empresa;
  const numero = String(body.numero || body.telefono || '').trim();
  if (!nombre) throw fallo('Escribí la empresa o el nombre.', 400);
  const etapa = Number(body.etapa);
  const columna = Number.isInteger(etapa) && etapa > 0
    ? await EtapaCrm.findOne({ odooId: etapa }).select('nombre ganada').lean()
    : null;
  if (Number.isInteger(etapa) && etapa > 0 && !columna) throw fallo('Esa etapa no existe.', 400);
  const uid = await sesion();
  const contacto = empresa ? await resolverEmpresa(uid, empresa, body.clienteId) : null;
  const valores = { name: nombre, type: 'opportunity' };
  if (columna) valores.stage_id = columna.odooId;
  if (contacto && contacto.id) valores.partner_id = contacto.id;
  if (numero) valores.phone = numero;
  else if (contacto && contacto.phone) valores.phone = contacto.phone;
  if (contacto && contacto.email) valores.email_from = contacto.email;
  const creado = await ejecutar(uid, 'crm.lead', 'create', [[valores]]);
  const id = idCreado(creado);
  if (!id) throw fallo('No se pudo crear la oportunidad.', 502);
  const muestra = await Oportunidad.findOne({ moneda: { $nin: [null, ''] } }).select('moneda').lean();
  const doc = {
    odooId: id,
    nombre,
    cliente: contacto ? contacto.nombre : '',
    clienteId: contacto ? contacto.id : null,
    contacto: '',
    empresa: contacto ? contacto.nombre : empresa,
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
    email: contacto && contacto.email ? contacto.email : '',
    telefono: numero || (contacto && contacto.phone) || '',
    activo: true,
  };
  doc.texto = textoDe(doc, doc.etapa);
  await Oportunidad.updateOne({ odooId: id }, { $set: doc }, { upsert: true });
  try {
    await reflejar(uid, id);
  } catch (err) {
    // La tarjeta ya quedó en el tablero con los datos del alta.
  }
  return id;
}

async function borrarOportunidad(id) {
  const uid = await sesion();
  const filas = await ejecutar(uid, 'crm.lead', 'read', [[id], ['type', 'active']]);
  const oportunidad = filas[0];
  if (!oportunidad || oportunidad.type !== 'opportunity') throw fallo('No encontré la oportunidad.', 404);
  await ejecutar(uid, 'crm.lead', 'unlink', [[id]]);
  await Oportunidad.deleteOne({ odooId: id });
}

async function renombrarEtapa(id, nombre) {
  const etapaId = Number(id);
  const limpio = String(nombre || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!Number.isInteger(etapaId) || etapaId <= 0) throw fallo('Esa etapa no existe.', 400);
  if (!limpio) throw fallo('El nombre no puede quedar vacío.', 400);
  const columna = await EtapaCrm.findOne({ odooId: etapaId }).lean();
  if (!columna) throw fallo('Esa etapa no existe.', 400);
  if (columna.nombre === limpio) return { odooId: etapaId, nombre: limpio };
  const uid = await sesion();
  await ejecutar(uid, 'crm.stage', 'write', [[etapaId], { name: limpio }]);
  await EtapaCrm.updateOne({ odooId: etapaId }, { $set: { nombre: limpio } });
  const filas = await Oportunidad.find({ etapaId }).lean();
  if (filas.length) {
    await Oportunidad.bulkWrite(filas.map((fila) => ({
      updateOne: {
        filter: { odooId: fila.odooId },
        update: { $set: { etapa: limpio, texto: textoDe(fila, limpio) } },
      },
    })), { ordered: false });
  }
  return { odooId: etapaId, nombre: limpio };
}

module.exports = {
  sincronizarCrm,
  leerTablero,
  moverEtapa,
  cambiarPrioridad,
  leerFicha,
  guardarOportunidad,
  crearOportunidad,
  buscarEmpresas,
  datosEmpresaNueva,
  provinciasDe,
  guardarEmpresa,
  pasarACotizacion,
  borrarOportunidad,
  renombrarEtapa,
};
