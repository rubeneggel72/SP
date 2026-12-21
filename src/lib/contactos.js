const { sesion, ejecutar, texto, fallo } = require('./odoo');
const { fold } = require('./texto');
const Contacto = require('../models/Contacto');

const IDIOMA = { lang: 'es_419' };
const CAMPOS = [
  'name', 'is_company', 'parent_id', 'type', 'street', 'street2', 'city', 'zip',
  'state_id', 'country_id', 'phone', 'email', 'website', 'function', 'vat', 'comment',
  'user_id', 'customer_rank', 'supplier_rank', 'category_id', 'active',
];
const TIPOS = {
  contact: 'Contacto',
  invoice: 'Dirección de facturación',
  delivery: 'Dirección de entrega',
  other: 'Otra dirección',
  private: 'Privado',
};

function idRel(valor) {
  return Array.isArray(valor) ? Number(valor[0]) || null : null;
}

function plano(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function docDe(fila, etiquetas) {
  const nombre = texto(fila.name);
  const empresa = texto(fila.parent_id);
  const ciudad = texto(fila.city);
  const telefono = texto(fila.phone);
  const email = texto(fila.email);
  const fiscal = texto(fila.vat);
  const tags = (fila.category_id || []).map((id) => etiquetas.get(id)).filter(Boolean);
  return {
    odooId: fila.id,
    nombre,
    esEmpresa: !!fila.is_company,
    tipo: texto(fila.type),
    tipoEtiqueta: TIPOS[fila.type] || texto(fila.type),
    empresa,
    empresaId: idRel(fila.parent_id),
    calle: texto(fila.street),
    calle2: texto(fila.street2),
    ciudad,
    cp: texto(fila.zip),
    provincia: texto(fila.state_id),
    provinciaId: idRel(fila.state_id),
    pais: texto(fila.country_id),
    paisId: idRel(fila.country_id),
    telefono,
    email,
    web: texto(fila.website),
    puesto: texto(fila.function),
    fiscal,
    notas: plano(fila.comment),
    vendedor: texto(fila.user_id),
    vendedorId: idRel(fila.user_id),
    cliente: Number(fila.customer_rank) > 0,
    proveedor: Number(fila.supplier_rank) > 0,
    etiquetas: tags,
    activo: fila.active !== false,
    texto: fold([nombre, empresa, ciudad, telefono, email, fiscal, tags.join(' ')].join(' ')),
  };
}

async function mapaEtiquetas(uid, ids) {
  const dominio = ids ? [[['id', 'in', ids]]] : [[]];
  const filas = await ejecutar(uid, 'res.partner.category', 'search_read', dominio, {
    fields: ['name'],
    limit: 1000,
    context: IDIOMA,
  });
  return new Map(filas.map((fila) => [fila.id, texto(fila.name)]));
}

async function leerOdoo(uid) {
  const etiquetas = await mapaEtiquetas(uid);
  const filas = [];
  let offset = 0;
  for (;;) {
    const lote = await ejecutar(uid, 'res.partner', 'search_read', [[]], {
      fields: CAMPOS,
      limit: 200,
      offset,
      order: 'id',
      context: IDIOMA,
    });
    filas.push(...lote);
    if (lote.length < 200) break;
    offset += lote.length;
  }
  return filas.map((fila) => docDe(fila, etiquetas));
}

async function sincronizarContactos() {
  const uid = await sesion();
  const docs = await leerOdoo(uid);
  if (docs.length) {
    await Contacto.bulkWrite(docs.map((doc) => ({
      updateOne: { filter: { odooId: doc.odooId }, update: { $set: doc }, upsert: true },
    })), { ordered: false });
  }
  await Contacto.deleteMany({ odooId: { $nin: docs.map((doc) => doc.odooId) } });
  return { total: docs.length, mensaje: `Contactos actualizados: ${docs.length}.` };
}

async function leerContactos() {
  return Contacto.find({ activo: true }).sort({ nombre: 1 }).lean();
}

async function copiarUno(uid, id) {
  const filas = await ejecutar(uid, 'res.partner', 'read', [[id], CAMPOS], { context: IDIOMA });
  const fila = filas[0];
  if (!fila) throw fallo('No se encontró el contacto en Odoo.', 404);
  const etiquetas = await mapaEtiquetas(uid, fila.category_id || []);
  const doc = docDe(fila, etiquetas);
  await Contacto.updateOne({ odooId: id }, { $set: doc }, { upsert: true });
  if (doc.esEmpresa) await Contacto.updateMany({ empresaId: id }, { $set: { empresa: doc.nombre } });
  return doc;
}

function vista(doc) {
  return {
    id: doc.odooId,
    nombre: doc.nombre || '',
    esEmpresa: !!doc.esEmpresa,
    tipo: doc.tipo || '',
    tipoEtiqueta: doc.tipoEtiqueta || '',
    empresa: doc.empresa || '',
    empresaId: doc.empresaId || '',
    calle: doc.calle || '',
    calle2: doc.calle2 || '',
    ciudad: doc.ciudad || '',
    cp: doc.cp || '',
    provincia: doc.provincia || '',
    pais: doc.pais || '',
    telefono: doc.telefono || '',
    email: doc.email || '',
    web: doc.web || '',
    puesto: doc.puesto || '',
    fiscal: doc.fiscal || '',
    notas: doc.notas || '',
    vendedor: doc.vendedor || '',
    cliente: !!doc.cliente,
    proveedor: !!doc.proveedor,
    etiquetas: (doc.etiquetas || []).join(', '),
  };
}

async function leerContacto(id) {
  const doc = await Contacto.findOne({ odooId: id }).lean();
  if (!doc) return null;
  const [hijos, empresas] = await Promise.all([
    Contacto.find({ empresaId: id, activo: true }).sort({ nombre: 1 }).select('odooId nombre puesto telefono email').lean(),
    Contacto.find({ esEmpresa: true, activo: true, odooId: { $ne: id } }).sort({ nombre: 1 }).select('odooId nombre').lean(),
  ]);
  return {
    ...vista(doc),
    hijos: hijos.map((hijo) => ({
      id: hijo.odooId,
      nombre: hijo.nombre,
      puesto: hijo.puesto || '',
      telefono: hijo.telefono || '',
      email: hijo.email || '',
    })),
    empresas: empresas.map((empresa) => ({ id: empresa.odooId, nombre: empresa.nombre })),
  };
}

function valoresDe(body, id) {
  const nombre = String(body.nombre || '').replace(/\s+/g, ' ').trim();
  if (!nombre) throw fallo('El nombre es obligatorio.', 400);
  const padre = Number(body.empresaId);
  return {
    name: nombre,
    company_type: body.tipo === 'empresa' ? 'company' : 'person',
    parent_id: Number.isInteger(padre) && padre > 0 && padre !== id ? padre : false,
    street: String(body.calle || '').trim() || false,
    street2: String(body.calle2 || '').trim() || false,
    city: String(body.ciudad || '').trim() || false,
    zip: String(body.cp || '').trim() || false,
    phone: String(body.telefono || '').trim() || false,
    email: String(body.email || '').trim() || false,
    website: String(body.web || '').trim() || false,
    function: String(body.puesto || '').trim() || false,
    vat: String(body.fiscal || '').trim() || false,
    comment: String(body.notas || '').trim() || false,
  };
}

async function guardarContacto(id, body) {
  const uid = await sesion();
  const existe = await Contacto.findOne({ odooId: id }).select('_id').lean();
  if (!existe) throw fallo('No se encontró el contacto.', 404);
  await ejecutar(uid, 'res.partner', 'write', [[id], valoresDe(body, id)], { context: IDIOMA });
  return copiarUno(uid, id);
}

function rechazoDeBorrado(err) {
  const textoError = String((err && err.message) || '').toLowerCase();
  return /cannot|no se puede|no puede|violat|foreign|restrict|referenced|utilizado|enlace|another model|otro modelo|delete|borrar|eliminar/.test(textoError);
}

async function borrarContacto(id) {
  const uid = await sesion();
  const existe = await Contacto.findOne({ odooId: id }).select('_id').lean();
  if (!existe) throw fallo('No se encontró el contacto.', 404);
  try {
    await ejecutar(uid, 'res.partner', 'unlink', [[id]], { context: IDIOMA });
    await Contacto.deleteOne({ odooId: id });
    await Contacto.updateMany({ empresaId: id }, { $set: { empresaId: null, empresa: '' } });
    return { archivado: false };
  } catch (err) {
    if (!rechazoDeBorrado(err)) throw err;
    await ejecutar(uid, 'res.partner', 'write', [[id], { active: false }], { context: IDIOMA });
    await Contacto.updateOne({ odooId: id }, { $set: { activo: false } });
    return { archivado: true };
  }
}

async function crearContacto(body) {
  const uid = await sesion();
  const nombre = String(body.nombre || '').replace(/\s+/g, ' ').trim();
  if (!nombre) throw fallo('El nombre es obligatorio.', 400);
  const id = await ejecutar(uid, 'res.partner', 'create', [{
    name: nombre,
    company_type: body.tipo === 'persona' ? 'person' : 'company',
  }], { context: IDIOMA });
  await copiarUno(uid, id);
  return id;
}

module.exports = {
  sincronizarContactos,
  leerContactos,
  leerContacto,
  guardarContacto,
  crearContacto,
  borrarContacto,
};
