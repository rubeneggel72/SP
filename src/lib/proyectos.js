const { sesion, ejecutar, texto, fallo } = require('./odoo');
const { fold } = require('./texto');
const Comprador = require('../models/Comprador');
const EtapaProyecto = require('../models/EtapaProyecto');
const Proyecto = require('../models/Proyecto');
const EtapaTarea = require('../models/EtapaTarea');
const Tarea = require('../models/Tarea');

const CAMPOS_PROYECTO = [
  'name', 'partner_id', 'user_id', 'stage_id', 'task_count', 'open_task_count',
  'date_start', 'date', 'last_update_status', 'active',
];
const CAMPOS_TAREA = [
  'name', 'project_id', 'stage_id', 'priority', 'state', 'user_ids', 'partner_id', 'date_deadline', 'active',
];
const IDIOMA = { lang: 'es_419' };
const TITULOS = new Map([
  ['to do', 'Por hacer'],
  ['in progress', 'En progreso'],
  ['done', 'Hecha'],
  ['cancelled', 'Cancelada'],
  ['canceled', 'Cancelada'],
  ['internal', 'Interno'],
]);

function tituloEs(nombre) {
  const limpio = String(nombre || '').trim();
  return TITULOS.get(limpio.toLowerCase()) || limpio;
}

function idDe(valor) {
  return Array.isArray(valor) ? Number(valor[0]) : null;
}

function idCreado(valor) {
  return Array.isArray(valor) ? Number(valor[0]) : Number(valor);
}

function dia(valor) {
  const s = texto(valor);
  return s ? s.slice(0, 10) : '';
}

function limpios(defs) {
  const valores = {};
  Object.entries(defs || {}).forEach(([clave, valor]) => {
    if (valor !== false && valor != null && valor !== '') valores[clave] = valor;
  });
  return valores;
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

async function leerTodo(uid, modelo, dominio, fields) {
  const filas = [];
  const limite = 80;
  let offset = 0;
  for (;;) {
    const lote = await ejecutar(uid, modelo, 'search_read', [dominio], {
      fields,
      limit: limite,
      offset,
      order: 'id asc',
      context: IDIOMA,
    });
    filas.push(...lote);
    if (lote.length < limite) break;
    offset += lote.length;
  }
  return filas;
}

async function avataresDe(uid, ids) {
  const pedidos = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  const tienen = new Set();
  const nombres = new Map();
  if (!pedidos.length) return { tienen, nombres };
  const locales = await Comprador.find({ odooId: { $in: pedidos } }).select('odooId nombre avatar').lean();
  const vistos = new Set();
  locales.forEach((doc) => {
    vistos.add(doc.odooId);
    if (doc.nombre) nombres.set(doc.odooId, doc.nombre);
    if (bufferAvatar(doc.avatar)) tienen.add(doc.odooId);
  });
  const faltan = pedidos.filter((id) => !vistos.has(id));
  if (!faltan.length) return { tienen, nombres };
  let filas = [];
  try {
    filas = await ejecutar(uid, 'res.users', 'read', [faltan, ['name', 'avatar_128']]);
  } catch (err) {
    return { tienen, nombres };
  }
  const ops = filas.map((fila) => {
    const datos = fila.avatar_128 && fila.avatar_128 !== false ? Buffer.from(fila.avatar_128, 'base64') : null;
    const nombre = texto(fila.name);
    if (datos && datos.length) tienen.add(fila.id);
    if (nombre) nombres.set(fila.id, nombre);
    return {
      updateOne: {
        filter: { odooId: fila.id },
        update: { $set: { odooId: fila.id, nombre, avatar: datos } },
        upsert: true,
      },
    };
  });
  if (ops.length) await Comprador.bulkWrite(ops, { ordered: false });
  return { tienen, nombres };
}

async function guardarLote(Modelo, ops) {
  const tam = 400;
  for (let i = 0; i < ops.length; i += tam) {
    await Modelo.bulkWrite(ops.slice(i, i + tam), { ordered: false });
  }
}

function firma(doc, campos) {
  return campos.map((campo) => {
    const valor = doc[campo];
    if (Array.isArray(valor)) return valor.join(',');
    if (valor == null) return '';
    return String(valor);
  }).join('|');
}

async function sincronizarProyectos() {
  const uid = await sesion();
  const [etapas, filas, etapasTarea, tareas] = await Promise.all([
    leerTodo(uid, 'project.project.stage', [], ['name', 'sequence', 'fold']),
    leerTodo(uid, 'project.project', [['active', '=', true]], CAMPOS_PROYECTO),
    leerTodo(uid, 'project.task.type', [['active', '=', true]], ['name', 'sequence', 'fold', 'project_ids']),
    leerTodo(uid, 'project.task', [['active', '=', true]], CAMPOS_TAREA),
  ]);
  const porEtapa = new Map(etapas.map((etapa) => [etapa.id, {
    odooId: etapa.id,
    nombre: tituloEs(texto(etapa.name)),
    secuencia: Number(etapa.sequence) || 0,
    plegada: Boolean(etapa.fold),
  }]));
  if (porEtapa.size) {
    await EtapaProyecto.bulkWrite([...porEtapa.values()].map((etapa) => ({
      updateOne: { filter: { odooId: etapa.odooId }, update: { $set: etapa }, upsert: true },
    })), { ordered: false });
    await EtapaProyecto.deleteMany({ odooId: { $nin: [...porEtapa.keys()] } });
  }
  const porEtapaTarea = new Map(etapasTarea.map((etapa) => [etapa.id, {
    odooId: etapa.id,
    nombre: tituloEs(texto(etapa.name)),
    secuencia: Number(etapa.sequence) || 0,
    plegada: Boolean(etapa.fold),
    proyectoIds: Array.isArray(etapa.project_ids) ? etapa.project_ids.map(Number).filter((id) => id > 0) : [],
  }]));
  if (porEtapaTarea.size) {
    await EtapaTarea.bulkWrite([...porEtapaTarea.values()].map((etapa) => ({
      updateOne: { filter: { odooId: etapa.odooId }, update: { $set: etapa }, upsert: true },
    })), { ordered: false });
    await EtapaTarea.deleteMany({ odooId: { $nin: [...porEtapaTarea.keys()] } });
  }
  const responsables = [
    ...filas.map((fila) => idDe(fila.user_id)),
    ...tareas.flatMap((fila) => (Array.isArray(fila.user_ids) ? fila.user_ids.map(Number) : [])),
  ];
  const avatares = await avataresDe(uid, responsables);
  const actuales = await Proyecto.find({}).select('odooId nombre clienteId responsableId etapaId tareas abiertas inicio fin estado activo').lean();
  const porId = new Map(actuales.map((actual) => [actual.odooId, actual]));
  const ops = [];
  const ids = [];
  filas.forEach((fila) => {
    ids.push(fila.id);
    const etapaId = idDe(fila.stage_id);
    const etapa = porEtapa.get(etapaId);
    const responsableId = idDe(fila.user_id);
    const doc = {
      odooId: fila.id,
      nombre: texto(fila.name),
      cliente: texto(fila.partner_id),
      clienteId: idDe(fila.partner_id),
      responsable: texto(fila.user_id) || avatares.nombres.get(responsableId) || '',
      responsableId,
      tieneAvatar: Boolean(responsableId && avatares.tienen.has(responsableId)),
      etapaId,
      etapa: etapa ? etapa.nombre : texto(fila.stage_id),
      tareas: Number(fila.task_count) || 0,
      abiertas: Number(fila.open_task_count) || 0,
      inicio: dia(fila.date_start),
      fin: dia(fila.date),
      estado: texto(fila.last_update_status),
      activo: fila.active !== false,
    };
    doc.texto = fold([doc.nombre, doc.cliente, doc.responsable, doc.etapa].filter(Boolean).join(' '));
    const actual = porId.get(fila.id);
    const campos = ['nombre', 'clienteId', 'responsableId', 'etapaId', 'tareas', 'abiertas', 'inicio', 'fin', 'estado', 'activo'];
    if (!actual || firma(actual, campos) !== firma(doc, campos)) {
      ops.push({ updateOne: { filter: { odooId: doc.odooId }, update: { $set: doc }, upsert: true } });
    }
  });
  await guardarLote(Proyecto, ops);
  await Proyecto.updateMany({ odooId: { $nin: ids }, activo: { $ne: false } }, { $set: { activo: false } });

  const tareasActuales = await Tarea.find({}).select('odooId nombre proyectoId etapaId prioridad estado responsableId limite activo').lean();
  const porTarea = new Map(tareasActuales.map((actual) => [actual.odooId, actual]));
  const opsTarea = [];
  const idsTarea = [];
  tareas.forEach((fila) => {
    idsTarea.push(fila.id);
    const etapaId = idDe(fila.stage_id);
    const etapa = porEtapaTarea.get(etapaId);
    const responsableId = Array.isArray(fila.user_ids) ? Number(fila.user_ids[0]) || null : null;
    const doc = {
      odooId: fila.id,
      nombre: texto(fila.name),
      proyectoId: idDe(fila.project_id),
      etapaId,
      etapa: etapa ? etapa.nombre : texto(fila.stage_id),
      prioridad: String(fila.priority || '0'),
      estado: texto(fila.state),
      responsable: avatares.nombres.get(responsableId) || '',
      responsableId,
      tieneAvatar: Boolean(responsableId && avatares.tienen.has(responsableId)),
      cliente: texto(fila.partner_id),
      limite: dia(fila.date_deadline),
      activo: fila.active !== false,
    };
    doc.texto = fold([doc.nombre, doc.cliente, doc.responsable, doc.etapa].filter(Boolean).join(' '));
    const actual = porTarea.get(fila.id);
    const campos = ['nombre', 'proyectoId', 'etapaId', 'prioridad', 'estado', 'responsableId', 'limite', 'activo'];
    if (!actual || firma(actual, campos) !== firma(doc, campos)) {
      opsTarea.push({ updateOne: { filter: { odooId: doc.odooId }, update: { $set: doc }, upsert: true } });
    }
  });
  await guardarLote(Tarea, opsTarea);
  await Tarea.updateMany({ odooId: { $nin: idsTarea }, activo: { $ne: false } }, { $set: { activo: false } });
  return {
    proyectos: filas.length,
    tareas: tareas.length,
    mensaje: `Proyectos sincronizados: ${filas.length} proyectos y ${tareas.length} tareas.`,
  };
}

async function leerTablero() {
  const etapas = await EtapaProyecto.find({}).sort({ secuencia: 1, odooId: 1 }).lean();
  const filas = await Proyecto.find({ activo: { $ne: false } }).sort({ orden: 1, nombre: 1 }).lean();
  const proyectos = filas.filter(proyectoVisible);
  return { etapas, proyectos };
}

async function leerProyecto(id) {
  const proyecto = await Proyecto.findOne({ odooId: id, activo: { $ne: false } }).lean();
  if (!proyecto || !proyectoVisible(proyecto)) return null;
  const [ligadas, tareas] = await Promise.all([
    EtapaTarea.find({ proyectoIds: id }).sort({ secuencia: 1, odooId: 1 }).lean(),
    Tarea.find({ proyectoId: id, activo: { $ne: false } }).sort({ orden: 1, nombre: 1 }).lean(),
  ]);
  const porId = new Map(ligadas.map((etapa) => [etapa.odooId, etapa]));
  tareas.forEach((tarea) => {
    if (tarea.etapaId && !porId.has(tarea.etapaId)) {
      porId.set(tarea.etapaId, {
        odooId: tarea.etapaId,
        nombre: tarea.etapa || 'Sin etapa',
        secuencia: 999,
      });
    }
  });
  const etapas = [...porId.values()].sort((a, b) => (a.secuencia - b.secuencia) || (a.odooId - b.odooId));
  return { proyecto, etapas, tareas };
}

async function aplicarEtapa(Modelo, Etapa, id, etapaId, modeloOdoo) {
  const etapa = Number(etapaId);
  if (!Number.isInteger(etapa) || etapa <= 0) throw fallo('Esa etapa no existe.', 400);
  const columna = await Etapa.findOne({ odooId: etapa }).select('nombre').lean();
  if (!columna) throw fallo('Esa etapa no existe.', 400);
  const anterior = await Modelo.findOne({ odooId: id, activo: { $ne: false } }).lean();
  if (!anterior) throw fallo('No encontré el registro.', 404);
  if (anterior.etapaId === etapa) return anterior;
  const filtroTope = { etapaId: etapa, activo: { $ne: false } };
  if (anterior.proyectoId) filtroTope.proyectoId = anterior.proyectoId;
  const tope = await Modelo.findOne(filtroTope).sort({ orden: 1, nombre: 1 }).select('orden').lean();
  const siguiente = {
    etapaId: etapa,
    etapa: columna.nombre,
    orden: (Number(tope && tope.orden) || 10) - 10,
    texto: fold([anterior.nombre, anterior.cliente, anterior.responsable, columna.nombre].filter(Boolean).join(' ')),
  };
  await Modelo.updateOne({ odooId: id }, { $set: siguiente });
  try {
    const uid = await sesion();
    await ejecutar(uid, modeloOdoo, 'write', [[id], { stage_id: etapa }]);
  } catch (err) {
    await Modelo.updateOne({ odooId: id, etapaId: etapa }, { $set: {
      etapaId: anterior.etapaId,
      etapa: anterior.etapa,
      orden: anterior.orden || 0,
      texto: anterior.texto,
    } });
    throw err;
  }
  return { ...anterior, ...siguiente };
}

function moverProyecto(id, etapaId) {
  return aplicarEtapa(Proyecto, EtapaProyecto, id, etapaId, 'project.project');
}

function moverTarea(id, etapaId) {
  return aplicarEtapa(Tarea, EtapaTarea, id, etapaId, 'project.task');
}

async function reordenar(Modelo, ids, extra) {
  const limpios = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (limpios.length < 2) throw fallo('No hay nada para ordenar.', 400);
  const filas = await Modelo.find({ odooId: { $in: limpios }, activo: { $ne: false }, ...extra }).select('odooId etapaId proyectoId').lean();
  if (filas.length !== limpios.length) throw fallo('No se pudo ordenar.', 400);
  const etapaId = filas[0].etapaId;
  const proyectoId = filas[0].proyectoId || null;
  if (filas.some((fila) => fila.etapaId !== etapaId || (fila.proyectoId || null) !== proyectoId)) {
    throw fallo('Solo se puede mover dentro de la misma columna.', 400);
  }
  await Modelo.bulkWrite(limpios.map((id, i) => ({
    updateOne: { filter: { odooId: id }, update: { $set: { orden: (i + 1) * 10 } } },
  })));
}

function reordenarProyectos(ids) {
  return reordenar(Proyecto, ids, {});
}

function reordenarTareas(ids) {
  return reordenar(Tarea, ids, {});
}

async function cambiarPrioridad(id, valor) {
  const prioridad = String(valor == null ? '' : valor);
  if (!['0', '1', '2', '3'].includes(prioridad)) throw fallo('La prioridad no es válida.', 400);
  const anterior = await Tarea.findOne({ odooId: id, activo: { $ne: false } }).select('prioridad').lean();
  if (!anterior) throw fallo('No encontré la tarea.', 404);
  if (anterior.prioridad === prioridad) return anterior;
  await Tarea.updateOne({ odooId: id }, { $set: { prioridad } });
  try {
    const uid = await sesion();
    await ejecutar(uid, 'project.task', 'write', [[id], { priority: prioridad }]);
  } catch (err) {
    await Tarea.updateOne({ odooId: id, prioridad }, { $set: { prioridad: anterior.prioridad } });
    throw err;
  }
  return { odooId: id, prioridad };
}

async function crearProyecto(body) {
  const nombre = String(body.nombre || '').trim();
  if (!nombre) throw fallo('Escribí el nombre del proyecto.', 400);
  const etapa = Number(body.etapa);
  const columna = Number.isInteger(etapa) && etapa > 0
    ? await EtapaProyecto.findOne({ odooId: etapa }).select('nombre').lean()
    : null;
  if (Number.isInteger(etapa) && etapa > 0 && !columna) throw fallo('Esa etapa no existe.', 400);
  const uid = await sesion();
  const defs = await ejecutar(uid, 'project.project', 'default_get', [[
    'name', 'stage_id', 'privacy_visibility', 'user_id', 'active',
  ]]);
  const valores = { ...limpios(defs), name: nombre };
  if (columna) valores.stage_id = columna.odooId;
  const creado = await ejecutar(uid, 'project.project', 'create', [[valores]]);
  const id = idCreado(creado);
  if (!id) throw fallo('No se pudo crear el proyecto.', 502);
  const doc = {
    odooId: id,
    nombre,
    cliente: '',
    clienteId: null,
    responsable: '',
    responsableId: idDe(defs.user_id),
    tieneAvatar: false,
    etapaId: columna ? columna.odooId : idDe(defs.stage_id),
    etapa: columna ? columna.nombre : '',
    tareas: 0,
    abiertas: 0,
    inicio: '',
    fin: '',
    estado: '',
    activo: true,
    deOrden: false,
    mostrar: true,
    texto: fold([nombre, columna ? columna.nombre : ''].filter(Boolean).join(' ')),
  };
  await Proyecto.updateOne({ odooId: id }, { $set: doc }, { upsert: true });
  return id;
}

const ETAPAS_ORDEN = ['INICIO', 'PLANIFICACION', 'EN PROCESO', 'PAUSA', 'CASI LISTO', 'FIN'];
const PROYECTOS_VISIBLES = new Set(['reunion produccion', 'ingenieria', 'anteproyectos']);

function proyectoVisible(doc) {
  if (!doc || doc.activo === false) return false;
  if (doc.deOrden || doc.mostrar) return true;
  const nombre = fold(doc.nombre).replace(/\s+/g, ' ').trim();
  return PROYECTOS_VISIBLES.has(nombre);
}

function nombreProyectoOrden(prefijo, partes) {
  const extra = (partes || []).map((parte) => String(parte || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  return [prefijo, ...extra].filter(Boolean).join('-').slice(0, 240);
}

async function aplicarEtapasOrden(uid, proyectoId) {
  const filas = await ejecutar(uid, 'project.task.type', 'search_read', [[
    ['name', 'in', ETAPAS_ORDEN],
  ]], { fields: ['name', 'sequence', 'fold', 'project_ids'], limit: 300, context: IDIOMA });
  const grupos = new Map();
  filas.forEach((fila) => {
    const ids = Array.isArray(fila.project_ids) ? fila.project_ids.map(Number) : [];
    ids.forEach((origen) => {
      if (!grupos.has(origen)) grupos.set(origen, new Map());
      grupos.get(origen).set(fold(texto(fila.name)), fila);
    });
  });
  let plantilla = null;
  for (const etapas of grupos.values()) {
    if (ETAPAS_ORDEN.every((nombre) => etapas.has(fold(nombre)))) {
      plantilla = ETAPAS_ORDEN.map((nombre) => etapas.get(fold(nombre)));
      break;
    }
  }
  if (plantilla) {
    for (const etapa of plantilla) {
      await ejecutar(uid, 'project.task.type', 'write', [[etapa.id], { project_ids: [[4, proyectoId]] }]);
    }
  } else {
    for (let i = 0; i < ETAPAS_ORDEN.length; i += 1) {
      await ejecutar(uid, 'project.task.type', 'create', [[{
        name: ETAPAS_ORDEN[i],
        sequence: i,
        fold: false,
        project_ids: [[4, proyectoId]],
      }]]);
    }
  }
  const ligadas = await ejecutar(uid, 'project.task.type', 'search_read', [[
    ['project_ids', 'in', [proyectoId]],
  ]], { fields: ['name', 'sequence', 'fold'], limit: 80, context: IDIOMA });
  const queridas = new Set(ETAPAS_ORDEN.map((nombre) => fold(nombre)));
  for (const etapa of ligadas) {
    if (!queridas.has(fold(texto(etapa.name)))) {
      await ejecutar(uid, 'project.task.type', 'write', [[etapa.id], { project_ids: [[3, proyectoId]] }]);
    }
  }
  const finales = ligadas.filter((etapa) => queridas.has(fold(texto(etapa.name))));
  for (const etapa of finales) {
    await EtapaTarea.updateOne({ odooId: etapa.id }, {
      $set: {
        nombre: texto(etapa.name),
        secuencia: Number(etapa.sequence) || 0,
        plegada: Boolean(etapa.fold),
      },
      $addToSet: { proyectoIds: proyectoId },
    }, { upsert: true });
  }
}

async function crearProyectoOrden({ nombre, clienteId }) {
  const limpio = String(nombre || '').trim();
  if (!limpio) throw fallo('La orden no tiene datos para el proyecto.', 400);
  const uid = await sesion();
  const defs = await ejecutar(uid, 'project.project', 'default_get', [[
    'name', 'stage_id', 'privacy_visibility', 'user_id', 'active',
  ]]);
  const valores = { ...limpios(defs), name: limpio };
  const partner = Number(clienteId);
  if (Number.isInteger(partner) && partner > 0) valores.partner_id = partner;
  const creado = await ejecutar(uid, 'project.project', 'create', [[valores]]);
  const id = idCreado(creado);
  if (!id) throw fallo('No se pudo crear el proyecto.', 502);
  let aviso = '';
  try {
    await aplicarEtapasOrden(uid, id);
  } catch (err) {
    aviso = 'No se pudieron crear las etapas del proyecto.';
  }
  const doc = {
    odooId: id,
    nombre: limpio,
    cliente: '',
    clienteId: Number.isInteger(partner) && partner > 0 ? partner : null,
    responsable: '',
    responsableId: idDe(defs.user_id),
    tieneAvatar: false,
    etapaId: idDe(defs.stage_id),
    etapa: '',
    tareas: 0,
    abiertas: 0,
    inicio: '',
    fin: '',
    estado: '',
    activo: true,
    deOrden: true,
    mostrar: true,
    texto: fold(limpio),
  };
  await Proyecto.updateOne({ odooId: id }, { $set: doc }, { upsert: true });
  return { id, aviso };
}

async function eliminarProyectoOrden(proyectoId) {
  const id = Number(proyectoId);
  if (!Number.isInteger(id) || id <= 0) throw fallo('Ese proyecto no existe.', 400);
  const uid = await sesion();
  const existe = await ejecutar(uid, 'project.project', 'search_read', [[['id', '=', id]]], {
    fields: ['id'],
    limit: 1,
  });
  if (existe.length) await ejecutar(uid, 'project.project', 'unlink', [[id]]);
  await Proyecto.deleteOne({ odooId: id });
  await Tarea.deleteMany({ proyectoId: id });
  await EtapaTarea.updateMany({ proyectoIds: id }, { $pull: { proyectoIds: id } });
}

async function crearTarea(proyectoId, body) {
  const nombre = String(body.nombre || '').trim();
  if (!nombre) throw fallo('Escribí el nombre de la tarea.', 400);
  const proyecto = await Proyecto.findOne({ odooId: proyectoId, activo: { $ne: false } }).select('odooId nombre').lean();
  if (!proyecto) throw fallo('No encontré el proyecto.', 404);
  const etapa = Number(body.etapa);
  const columna = Number.isInteger(etapa) && etapa > 0
    ? await EtapaTarea.findOne({ odooId: etapa }).select('nombre').lean()
    : null;
  if (Number.isInteger(etapa) && etapa > 0 && !columna) throw fallo('Esa etapa no existe.', 400);
  const uid = await sesion();
  const defs = await ejecutar(uid, 'project.task', 'default_get', [[
    'name', 'project_id', 'stage_id', 'priority',
  ]]);
  const valores = { ...limpios(defs), name: nombre, project_id: proyecto.odooId };
  if (columna) valores.stage_id = columna.odooId;
  const creado = await ejecutar(uid, 'project.task', 'create', [[valores]]);
  const id = idCreado(creado);
  if (!id) throw fallo('No se pudo crear la tarea.', 502);
  const doc = {
    odooId: id,
    nombre,
    proyectoId: proyecto.odooId,
    etapaId: columna ? columna.odooId : idDe(defs.stage_id),
    etapa: columna ? columna.nombre : '',
    prioridad: '0',
    estado: '',
    responsable: '',
    responsableId: null,
    tieneAvatar: false,
    cliente: '',
    limite: '',
    activo: true,
    texto: fold([nombre, columna ? columna.nombre : ''].filter(Boolean).join(' ')),
  };
  await Tarea.updateOne({ odooId: id }, { $set: doc }, { upsert: true });
  await Proyecto.updateOne({ odooId: proyecto.odooId }, { $inc: { tareas: 1, abiertas: 1 } });
  return id;
}

async function usuariosDe(uid) {
  if (uid) {
    try {
      const filas = await ejecutar(uid, 'res.users', 'search_read', [[['share', '=', false], ['active', '=', true]]], {
        fields: ['name'],
        limit: 200,
        order: 'name asc',
        context: IDIOMA,
      });
      return filas.map((fila) => ({ id: fila.id, nombre: texto(fila.name) })).filter((fila) => fila.nombre);
    } catch (err) {
      // Sigue con los responsables que ya están guardados.
    }
  }
  const filas = await Proyecto.find({ responsableId: { $gt: 0 } }).select('responsableId responsable').lean();
  const mapa = new Map();
  filas.forEach((fila) => {
    if (!mapa.has(fila.responsableId)) mapa.set(fila.responsableId, fila.responsable || 'Responsable');
  });
  return [...mapa.entries()]
    .map(([idUsuario, nombre]) => ({ id: idUsuario, nombre }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

async function idCliente(uid, nombre, clienteId) {
  const elegido = Number(clienteId);
  if (Number.isInteger(elegido) && elegido > 0) {
    const marcado = await ejecutar(uid, 'res.partner', 'search_read', [[['id', '=', elegido]]], {
      fields: ['id', 'name'],
      limit: 1,
    });
    if (marcado.length) return { id: marcado[0].id, nombre: texto(marcado[0].name) || nombre };
  }
  const limpio = String(nombre || '').trim();
  if (!limpio) return null;
  const exactos = await ejecutar(uid, 'res.partner', 'search_read', [[['name', '=', limpio]]], {
    fields: ['id', 'name'],
    limit: 2,
  });
  if (exactos.length === 1) return { id: exactos[0].id, nombre: texto(exactos[0].name) };
  if (exactos.length > 1) throw fallo('Hay más de un cliente con ese nombre. Elegí uno de la lista.', 400);
  const parecidos = await ejecutar(uid, 'res.partner', 'search_read', [[
    ['customer_rank', '>', 0],
    ['name', 'ilike', limpio],
  ]], { fields: ['id', 'name'], limit: 8 });
  if (parecidos.length === 1) return { id: parecidos[0].id, nombre: texto(parecidos[0].name) };
  if (!parecidos.length) throw fallo('No encontré ese cliente.', 400);
  throw fallo('Hay varios clientes. Elegí uno de la lista.', 400);
}

function fechaCampo(valor, etiqueta) {
  const diaIngresado = String(valor || '').trim();
  if (!diaIngresado) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(diaIngresado)) throw fallo(`La fecha de ${etiqueta} no es válida.`, 400);
  return diaIngresado;
}

async function refrescarProyecto(id) {
  const uid = await sesion();
  const filas = await ejecutar(uid, 'project.project', 'search_read', [[['id', '=', id]]], {
    fields: CAMPOS_PROYECTO,
    limit: 1,
    context: IDIOMA,
  });
  if (!filas.length || filas[0].active === false) {
    await Proyecto.updateOne({ odooId: id }, { $set: { activo: false } });
    await Tarea.updateMany({ proyectoId: id, activo: { $ne: false } }, { $set: { activo: false } });
    return null;
  }
  const fila = filas[0];
  const tareas = await ejecutar(uid, 'project.task', 'search_read', [[
    ['project_id', '=', id],
    ['active', '=', true],
  ]], {
    fields: CAMPOS_TAREA,
    limit: 200,
    context: IDIOMA,
  });
  const responsableId = idDe(fila.user_id);
  const responsables = [
    responsableId,
    ...tareas.flatMap((tarea) => (Array.isArray(tarea.user_ids) ? tarea.user_ids.map(Number) : [])),
  ];
  const avatares = await avataresDe(uid, responsables);
  const etapaId = idDe(fila.stage_id);
  const etapa = await EtapaProyecto.findOne({ odooId: etapaId }).select('nombre').lean();
  const doc = {
    odooId: fila.id,
    nombre: texto(fila.name),
    cliente: texto(fila.partner_id),
    clienteId: idDe(fila.partner_id),
    responsable: texto(fila.user_id) || avatares.nombres.get(responsableId) || '',
    responsableId,
    tieneAvatar: Boolean(responsableId && avatares.tienen.has(responsableId)),
    etapaId,
    etapa: etapa ? etapa.nombre : texto(fila.stage_id),
    tareas: Number(fila.task_count) || tareas.length,
    abiertas: Number(fila.open_task_count) || 0,
    inicio: dia(fila.date_start),
    fin: dia(fila.date),
    estado: texto(fila.last_update_status),
    activo: true,
  };
  doc.texto = fold([doc.nombre, doc.cliente, doc.responsable, doc.etapa].filter(Boolean).join(' '));
  await Proyecto.updateOne({ odooId: id }, { $set: doc }, { upsert: true });

  const etapasTarea = await EtapaTarea.find({
    odooId: { $in: tareas.map((tarea) => idDe(tarea.stage_id)).filter(Boolean) },
  }).select('odooId nombre').lean();
  const porEtapa = new Map(etapasTarea.map((item) => [item.odooId, item.nombre]));
  const ids = [];
  const ops = tareas.map((tarea) => {
    ids.push(tarea.id);
    const etapaTarea = idDe(tarea.stage_id);
    const usuario = Array.isArray(tarea.user_ids) ? Number(tarea.user_ids[0]) || null : null;
    const item = {
      odooId: tarea.id,
      nombre: texto(tarea.name),
      proyectoId: id,
      etapaId: etapaTarea,
      etapa: porEtapa.get(etapaTarea) || texto(tarea.stage_id),
      prioridad: String(tarea.priority || '0'),
      estado: texto(tarea.state),
      responsable: avatares.nombres.get(usuario) || '',
      responsableId: usuario,
      tieneAvatar: Boolean(usuario && avatares.tienen.has(usuario)),
      cliente: texto(tarea.partner_id),
      limite: dia(tarea.date_deadline),
      activo: true,
    };
    item.texto = fold([item.nombre, item.cliente, item.responsable, item.etapa].filter(Boolean).join(' '));
    return { updateOne: { filter: { odooId: item.odooId }, update: { $set: item }, upsert: true } };
  });
  await guardarLote(Tarea, ops);
  await Tarea.updateMany({ proyectoId: id, odooId: { $nin: ids }, activo: { $ne: false } }, { $set: { activo: false } });
  return doc;
}

async function datosEdicion() {
  const etapas = await EtapaProyecto.find({}).sort({ secuencia: 1, odooId: 1 }).lean();
  let usuarios = [];
  try {
    usuarios = await usuariosDe(await sesion());
  } catch (err) {
    usuarios = await usuariosDe(null);
  }
  return { etapas, usuarios };
}

async function guardarProyecto(id, body) {
  const actual = await Proyecto.findOne({ odooId: id, activo: { $ne: false } }).lean();
  if (!actual) throw fallo('No encontré el proyecto.', 404);
  const nombre = String(body.nombre || '').trim();
  if (!nombre) throw fallo('Completá el nombre.', 400);
  const uid = await sesion();
  const valores = {};
  if (nombre !== actual.nombre) valores.name = nombre;
  const inicio = fechaCampo(body.inicio, 'inicio');
  const fin = fechaCampo(body.fin, 'fin');
  if ((inicio || '') !== (actual.inicio || '')) valores.date_start = inicio;
  if ((fin || '') !== (actual.fin || '')) valores.date = fin;
  const etapa = Number(body.etapa);
  if (Number.isInteger(etapa) && etapa > 0 && etapa !== actual.etapaId) {
    const columna = await EtapaProyecto.findOne({ odooId: etapa }).select('nombre').lean();
    if (!columna) throw fallo('Esa etapa no existe.', 400);
    valores.stage_id = etapa;
  }
  const responsable = Number(body.responsable);
  if (!String(body.responsable || '').trim()) {
    if (actual.responsableId) valores.user_id = false;
  } else if (Number.isInteger(responsable) && responsable > 0 && responsable !== actual.responsableId) {
    valores.user_id = responsable;
  }
  const cliente = String(body.cliente || '').trim();
  const elegido = Number(body.clienteId);
  if (!cliente && actual.clienteId) valores.partner_id = false;
  else if (cliente && (cliente !== actual.cliente || (Number.isInteger(elegido) && elegido > 0 && elegido !== actual.clienteId))) {
    const partner = await idCliente(uid, cliente, body.clienteId);
    if (partner) valores.partner_id = partner.id;
  }
  if (Object.keys(valores).length) {
    await ejecutar(uid, 'project.project', 'write', [[id], valores]);
    try {
      await refrescarProyecto(id);
    } catch (err) {
      // El cambio ya quedó en Odoo. Al volver a abrir el proyecto se vuelve a leer.
    }
  }
  return id;
}

async function guardarTarea(id, body) {
  const actual = await Tarea.findOne({ odooId: id, activo: { $ne: false } }).lean();
  if (!actual) throw fallo('No encontré la tarea.', 404);
  const nombre = String(body.nombre || '').trim();
  if (!nombre) throw fallo('Completá el nombre.', 400);
  const valores = {};
  if (nombre !== actual.nombre) valores.name = nombre;
  const limite = fechaCampo(body.limite, 'límite');
  if ((limite || '') !== (actual.limite || '')) valores.date_deadline = limite;
  const prioridad = String(body.prioridad == null || body.prioridad === '' ? actual.prioridad : body.prioridad);
  if (!['0', '1', '2', '3'].includes(prioridad)) throw fallo('La prioridad no es válida.', 400);
  if (prioridad !== String(actual.prioridad || '0')) valores.priority = prioridad;
  const etapa = Number(body.etapa);
  if (Number.isInteger(etapa) && etapa > 0 && etapa !== actual.etapaId) {
    const columna = await EtapaTarea.findOne({ odooId: etapa }).select('nombre').lean();
    if (!columna) throw fallo('Esa etapa no existe.', 400);
    valores.stage_id = etapa;
  }
  const responsable = Number(body.responsable);
  if (!String(body.responsable || '').trim()) {
    if (actual.responsableId) valores.user_ids = [[6, 0, []]];
  } else if (Number.isInteger(responsable) && responsable > 0 && responsable !== actual.responsableId) {
    valores.user_ids = [[6, 0, [responsable]]];
  }
  if (Object.keys(valores).length) {
    const uid = await sesion();
    await ejecutar(uid, 'project.task', 'write', [[id], valores]);
    if (actual.proyectoId) {
      try {
        await refrescarProyecto(actual.proyectoId);
      } catch (err) {
        // El cambio ya quedó en Odoo. Al volver a abrir el proyecto se vuelve a leer.
      }
    }
  }
  return actual.proyectoId;
}

async function eliminarTarea(id) {
  const actual = await Tarea.findOne({ odooId: id }).select('odooId proyectoId').lean();
  if (!actual) throw fallo('No encontré la tarea.', 404);
  const uid = await sesion();
  const existe = await ejecutar(uid, 'project.task', 'search_read', [[['id', '=', id]]], {
    fields: ['id'],
    limit: 1,
  });
  if (existe.length) await ejecutar(uid, 'project.task', 'unlink', [[id]]);
  await Tarea.deleteOne({ odooId: id });
  if (actual.proyectoId) {
    try {
      await refrescarProyecto(actual.proyectoId);
    } catch (err) {
      // La tarea ya se borró. Al volver a abrir el proyecto se vuelve a leer.
    }
  }
  return actual.proyectoId;
}

async function eliminarTareasProyecto(proyectoId, etapaId) {
  const id = Number(proyectoId);
  const etapa = Number(etapaId);
  const proyecto = Number.isInteger(id) && id > 0
    ? await Proyecto.findOne({ odooId: id }).select('odooId').lean()
    : null;
  if (!proyecto) throw fallo('No encontré el proyecto.', 404);
  if (!Number.isInteger(etapa) || etapa <= 0) throw fallo('Esa columna no existe.', 400);
  const columna = await EtapaTarea.findOne({ odooId: etapa }).select('odooId nombre').lean();
  if (!columna) throw fallo('Esa columna no existe.', 400);
  const uid = await sesion();
  const tareas = await ejecutar(uid, 'project.task', 'search_read', [[
    ['project_id', '=', id],
    ['stage_id', '=', etapa],
  ]], {
    fields: ['id'],
    limit: 500,
    context: { active_test: false },
  });
  const ids = tareas.map((tarea) => tarea.id).filter((tareaId) => Number.isInteger(tareaId) && tareaId > 0);
  if (ids.length) await ejecutar(uid, 'project.task', 'unlink', [ids]);
  await Tarea.deleteMany({ proyectoId: id, etapaId: etapa });
  try {
    await refrescarProyecto(id);
  } catch (err) {
    // Las tareas ya se borraron. Al volver a abrir el proyecto se vuelve a leer.
  }
  return { cantidad: ids.length, columna: columna.nombre || 'la columna' };
}

module.exports = {
  sincronizarProyectos,
  leerTablero,
  leerProyecto,
  refrescarProyecto,
  datosEdicion,
  moverProyecto,
  moverTarea,
  reordenarProyectos,
  reordenarTareas,
  cambiarPrioridad,
  crearProyecto,
  crearProyectoOrden,
  eliminarProyectoOrden,
  nombreProyectoOrden,
  crearTarea,
  guardarProyecto,
  guardarTarea,
  eliminarTarea,
  eliminarTareasProyecto,
};
