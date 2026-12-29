const { sesion, ejecutar, texto, fallo } = require('./odoo');
const { fold, terminosSugerencia, coincideBusqueda } = require('./texto');
const Movimiento = require('../models/MovimientoContable');

const CAMPOS = [
  'name',
  'move_type',
  'state',
  'payment_state',
  'partner_id',
  'invoice_date',
  'invoice_date_due',
  'date',
  'amount_total',
  'amount_residual',
  'currency_id',
  'journal_id',
  'ref',
  'invoice_origin',
  'narration',
];

const LINEAS_DESEADAS = [
  'name',
  'account_id',
  'debit',
  'credit',
  'quantity',
  'price_unit',
  'price_subtotal',
  'product_id',
  'display_type',
  'move_id',
];

const TIPOS = {
  out_invoice: 'Factura de cliente',
  out_refund: 'Nota de crédito de cliente',
  in_invoice: 'Factura de proveedor',
  in_refund: 'Nota de crédito de proveedor',
  entry: 'Asiento',
  out_receipt: 'Recibo de venta',
  in_receipt: 'Recibo de compra',
};

const ESTADOS = {
  draft: { etiqueta: 'Borrador', clase: 'sin-comenzar' },
  posted: { etiqueta: 'Publicado', clase: 'completado' },
  cancel: { etiqueta: 'Cancelado', clase: 'anulado' },
};

const PAGOS = {
  not_paid: { etiqueta: 'Sin pagar', clase: 'sin-comenzar' },
  in_payment: { etiqueta: 'En pago', clase: 'comenzado' },
  paid: { etiqueta: 'Pagado', clase: 'completado' },
  partial: { etiqueta: 'Parcial', clase: 'pausado' },
  reversed: { etiqueta: 'Revertido', clase: 'anulado' },
  blocked: { etiqueta: 'Bloqueado', clase: 'anulado' },
};

const LINEAS_OCULTAS = new Set(['payment_term', 'tax', 'rounding', 'cogs', 'epd', 'non_deductible_tax']);

const ZONA = 'America/Argentina/Buenos_Aires';
let camposLineaCache = null;

function idRel(valor) {
  if (Array.isArray(valor)) {
    const n = Number(valor[0]);
    return Number.isInteger(n) && n > 0 ? n : null;
  }
  const n = Number(valor);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function fechaOdoo(valor) {
  if (!valor || valor === false) return null;
  const dia = String(valor).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  const fecha = dia ? new Date(`${dia[1]}T12:00:00Z`) : new Date(String(valor).replace(' ', 'T') + 'Z');
  return Number.isNaN(fecha.getTime()) ? null : fecha;
}

function diaOdoo(valor) {
  if (!valor || valor === false) return '';
  const dia = String(valor).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return dia ? dia[1] : '';
}

function diaValido(valor) {
  const s = String(valor || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

function diaInput(valor) {
  if (!valor) return '';
  const fecha = new Date(valor);
  if (Number.isNaN(fecha.getTime())) return '';
  return fecha.toLocaleDateString('en-CA', { timeZone: ZONA });
}

function numeroOdoo(valor) {
  if (valor == null || valor === false || valor === '') return null;
  const n = Number(valor);
  return Number.isFinite(n) ? n : null;
}

function plano(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
    .slice(0, 4000);
}

function htmlNota(valor) {
  const limpio = String(valor || '').trim();
  if (!limpio) return false;
  const seguro = limpio
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<p>${seguro.replace(/\n/g, '<br>')}</p>`;
}

function armarLinea(fila) {
  const display = fila.display_type || '';
  if (LINEAS_OCULTAS.has(display)) return null;
  return {
    id: fila.id,
    nota: display === 'line_section' || display === 'line_note',
    detalle: texto(fila.name),
    cuenta: texto(fila.account_id),
    producto: texto(fila.product_id),
    cantidad: numeroOdoo(fila.quantity),
    precio: numeroOdoo(fila.price_unit),
    subtotal: numeroOdoo(fila.price_subtotal),
    debe: numeroOdoo(fila.debit) || 0,
    haber: numeroOdoo(fila.credit) || 0,
  };
}

function armar(fila) {
  const tipo = fila.move_type || '';
  const estado = fila.state || '';
  const pago = fila.payment_state && fila.payment_state !== 'invoicing_legacy' ? fila.payment_state : '';
  const estadoInfo = ESTADOS[estado] || { etiqueta: estado, clase: '' };
  const pagoInfo = PAGOS[pago] || { etiqueta: '', clase: '' };
  const numero = texto(fila.name);
  const contacto = texto(fila.partner_id);
  const referencia = texto(fila.ref);
  const origen = texto(fila.invoice_origin);
  const diario = texto(fila.journal_id);
  const notas = plano(fila.narration);
  const doc = {
    odooId: fila.id,
    numero: numero === '/' ? 'Borrador' : numero,
    tipo,
    tipoEtiqueta: TIPOS[tipo] || tipo || 'Comprobante',
    estado,
    estadoEtiqueta: estadoInfo.etiqueta,
    estadoClase: estadoInfo.clase,
    pago,
    pagoEtiqueta: tipo === 'entry' ? '' : pagoInfo.etiqueta,
    pagoClase: tipo === 'entry' ? '' : pagoInfo.clase,
    contacto,
    contactoId: idRel(fila.partner_id),
    diario,
    diarioId: idRel(fila.journal_id),
    fecha: fechaOdoo(tipo === 'entry' ? fila.date : (fila.invoice_date || fila.date)),
    vencimiento: tipo === 'entry' ? null : fechaOdoo(fila.invoice_date_due),
    referencia,
    origen,
    total: numeroOdoo(fila.amount_total),
    residual: numeroOdoo(fila.amount_residual),
    moneda: texto(fila.currency_id),
    notas,
  };
  doc.texto = fold([doc.numero, doc.tipoEtiqueta, contacto, referencia, origen, diario, notas].filter(Boolean).join(' '));
  return doc;
}

function firma(doc) {
  const lineas = (doc.lineas || []).map((linea) => [
    linea.id, linea.detalle, linea.debe, linea.haber, linea.subtotal, linea.cantidad,
  ].join(':')).join(';');
  return [
    doc.numero, doc.tipo, doc.estado, doc.pago, doc.contacto, doc.contactoId, doc.diario,
    doc.referencia, doc.origen, doc.total, doc.residual, doc.moneda, doc.notas,
    doc.fecha ? new Date(doc.fecha).getTime() : '',
    doc.vencimiento ? new Date(doc.vencimiento).getTime() : '',
    lineas,
  ].join('|');
}

function vistaLista(doc) {
  return {
    id: doc.odooId,
    numero: doc.numero || '',
    tipo: doc.tipo || '',
    tipoEtiqueta: doc.tipoEtiqueta || '',
    contacto: doc.contacto || '',
    diario: doc.diario || '',
    referencia: doc.referencia || '',
    origen: doc.origen || '',
    fecha: doc.fecha || null,
    fechaMs: doc.fecha ? new Date(doc.fecha).getTime() : null,
    vencimiento: doc.vencimiento || null,
    vencimientoMs: doc.vencimiento ? new Date(doc.vencimiento).getTime() : null,
    total: doc.total == null ? null : doc.total,
    residual: doc.residual == null ? null : doc.residual,
    moneda: doc.moneda || '',
    estado: doc.estado || '',
    estadoEtiqueta: doc.estadoEtiqueta || '',
    estadoClase: doc.estadoClase || '',
    pagoEtiqueta: doc.pagoEtiqueta || '',
    pagoClase: doc.pagoClase || '',
    texto: doc.texto || '',
  };
}

function vistaFicha(doc) {
  const borrador = doc.estado === 'draft';
  const publicado = doc.estado === 'posted';
  const cancelado = doc.estado === 'cancel';
  return {
    ...vistaLista(doc),
    asiento: doc.tipo === 'entry',
    contactoId: doc.contactoId || null,
    notas: doc.notas || '',
    fechaDia: diaInput(doc.fecha),
    vencimientoDia: diaInput(doc.vencimiento),
    lineas: doc.lineas || [],
    puedeGuardar: !cancelado,
    puedePublicar: borrador && doc.tipo === 'entry',
    puedePagar: !cancelado && doc.pagoEtiqueta === 'Sin pagar',
    puedeBorrador: publicado || cancelado,
    puedeCancelar: borrador || publicado,
    editable: borrador,
    referenciaEditable: !cancelado,
    soloCopia: false,
    avisoCopia: '',
  };
}

async function camposLinea(uid) {
  if (camposLineaCache) return camposLineaCache;
  const info = await ejecutar(uid, 'account.move.line', 'fields_get', [], { attributes: ['type'] });
  const campos = LINEAS_DESEADAS.filter((nombre) => info[nombre]);
  if (!campos.includes('move_id') || !campos.includes('name')) {
    throw fallo('Odoo no expone las líneas de los comprobantes.', 502);
  }
  camposLineaCache = campos;
  return campos;
}

async function leerTodo(uid) {
  const filas = [];
  const limite = 80;
  let offset = 0;
  for (;;) {
    const lote = await ejecutar(uid, 'account.move', 'search_read', [[['state', '!=', 'cancel']]], {
      fields: CAMPOS,
      limit: limite,
      offset,
      order: 'date desc, id desc',
    });
    filas.push(...lote);
    if (lote.length < limite) break;
    offset += lote.length;
  }
  return filas;
}

async function leerLineas(uid, ids) {
  const mapa = new Map(ids.map((id) => [id, []]));
  const campos = await camposLinea(uid);
  const tam = 40;
  for (let i = 0; i < ids.length; i += tam) {
    const grupo = ids.slice(i, i + tam);
    let offset = 0;
    for (;;) {
      const lote = await ejecutar(uid, 'account.move.line', 'search_read', [[['move_id', 'in', grupo]]], {
        fields: campos,
        limit: 400,
        offset,
        order: 'id asc',
      });
      lote.forEach((linea) => {
        const moveId = idRel(linea.move_id);
        const armada = armarLinea(linea);
        if (!moveId || !armada || !mapa.has(moveId)) return;
        mapa.get(moveId).push(armada);
      });
      if (lote.length < 400) break;
      offset += lote.length;
    }
  }
  return mapa;
}

async function guardarLote(ops) {
  const tam = 300;
  for (let i = 0; i < ops.length; i += tam) {
    await Movimiento.bulkWrite(ops.slice(i, i + tam), { ordered: false });
  }
}

async function sincronizarContabilidad() {
  const uid = await sesion();
  let filas;
  try {
    filas = await leerTodo(uid);
  } catch (err) {
    if (err.status) throw err;
    throw fallo('No se pudo leer la contabilidad de Odoo.', 502);
  }
  const movimientos = filas.map(armar);
  const lineas = await leerLineas(uid, movimientos.map((mov) => mov.odooId));
  const actuales = await Movimiento.find({}).select('odooId numero tipo estado pago contacto contactoId diario referencia origen total residual moneda notas fecha vencimiento lineas').lean();
  const porId = new Map(actuales.map((actual) => [actual.odooId, actual]));
  const ops = [];
  let nuevas = 0;
  let actualizadas = 0;
  const ids = [];
  for (const mov of movimientos) {
    ids.push(mov.odooId);
    const doc = { ...mov, lineas: lineas.get(mov.odooId) || [] };
    const actual = porId.get(mov.odooId);
    if (!actual) {
      nuevas += 1;
      ops.push({ updateOne: { filter: { odooId: doc.odooId }, update: { $set: doc }, upsert: true } });
    } else if (firma(actual) !== firma(doc)) {
      actualizadas += 1;
      ops.push({ updateOne: { filter: { odooId: doc.odooId }, update: { $set: doc } } });
    }
  }
  await guardarLote(ops);
  const cancelados = await Movimiento.updateMany(
    { odooId: { $nin: ids }, estado: { $ne: 'cancel' } },
    { $set: { estado: 'cancel', estadoEtiqueta: 'Cancelado', estadoClase: 'anulado' } }
  );
  const pasados = cancelados.modifiedCount || 0;
  return {
    total: movimientos.length,
    nuevas,
    actualizadas,
    cancelados: pasados,
    mensaje: `Contabilidad sincronizada: ${movimientos.length} comprobantes, ${nuevas} nuevos, ${actualizadas} modificados y ${pasados} cancelados.`,
  };
}

async function leerMovimientos() {
  const docs = await Movimiento.find({ estado: { $ne: 'cancel' } }).lean();
  return docs.map(vistaLista);
}

function fechaCorta(fecha) {
  if (!fecha) return '';
  const texto = new Date(fecha).toLocaleDateString('es-AR', {
    timeZone: ZONA,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  return texto.replace(/\//g, '-');
}

async function leerImpagas(contacto, tipo) {
  const nombre = String(contacto || '').trim();
  if (!nombre) return [];
  const tipos = String(tipo || '').startsWith('in_')
    ? ['in_invoice', 'in_refund']
    : ['out_invoice', 'out_refund'];
  const docs = await Movimiento.find({
    contacto: nombre,
    tipo: { $in: tipos },
    estado: { $ne: 'cancel' },
    pago: { $in: ['not_paid', 'partial'] },
  }).sort({ fecha: 1, odooId: 1 }).lean();
  return docs.map((doc) => ({
    id: doc.odooId,
    numero: doc.numero || 'Borrador',
    tipo: doc.tipo || '',
    fecha: fechaCorta(doc.fecha),
    total: doc.total == null ? 0 : doc.total,
    saldo: doc.residual == null ? 0 : doc.residual,
  }));
}

async function reflejar(id) {
  const uid = await sesion();
  const filas = await ejecutar(uid, 'account.move', 'read', [[id], CAMPOS]);
  const fila = filas[0];
  if (!fila) return null;
  const lineas = await leerLineas(uid, [id]);
  const doc = { ...armar(fila), lineas: lineas.get(id) || [] };
  await Movimiento.updateOne({ odooId: id }, { $set: doc }, { upsert: true });
  return doc;
}

async function leerMovimiento(id) {
  try {
    const doc = await reflejar(id);
    if (!doc) throw fallo('No se encontró el comprobante.', 404);
    return vistaFicha(doc);
  } catch (err) {
    if (err.status === 404) throw err;
    const local = await Movimiento.findOne({ odooId: id }).lean();
    if (!local) throw (err.status ? err : fallo('No se pudo leer el comprobante.', 502));
    const vista = vistaFicha(local);
    vista.soloCopia = true;
    vista.puedeGuardar = false;
    vista.puedePublicar = false;
    vista.puedeBorrador = false;
    vista.puedeCancelar = false;
    vista.editable = false;
    vista.referenciaEditable = false;
    vista.avisoCopia = err.status
      ? `${err.message} Se muestra la copia guardada en Sputnik.`
      : 'Odoo no respondió. Se muestra la copia guardada en Sputnik.';
    return vista;
  }
}

async function guardarMovimiento(id, datos) {
  const uid = await sesion();
  const filas = await ejecutar(uid, 'account.move', 'read', [[id], CAMPOS]);
  const actual = filas[0];
  if (!actual) throw fallo('No se encontró el comprobante.', 404);
  if (actual.state === 'cancel') throw fallo('Un comprobante cancelado no se puede editar.', 400);

  const vals = {};
  const ref = String(datos.referencia || '').trim();
  if (ref !== texto(actual.ref)) vals.ref = ref || false;

  if (actual.state === 'draft') {
    const notas = String(datos.notas || '').trim();
    if (notas !== plano(actual.narration)) vals.narration = htmlNota(notas);

    const contactoId = Number(datos.contactoId);
    const actualId = idRel(actual.partner_id);
    if (Number.isInteger(contactoId) && contactoId > 0 && contactoId !== actualId) {
      vals.partner_id = contactoId;
    } else if (!String(datos.contacto || '').trim() && actualId) {
      vals.partner_id = false;
    }

    const fecha = diaValido(datos.fecha);
    if (actual.move_type === 'entry') {
      if (fecha && fecha !== diaOdoo(actual.date)) vals.date = fecha;
    } else {
      if (fecha && fecha !== diaOdoo(actual.invoice_date)) vals.invoice_date = fecha;
      if (datos.vencimiento === '' && diaOdoo(actual.invoice_date_due)) {
        vals.invoice_date_due = false;
      } else {
        const vence = diaValido(datos.vencimiento);
        if (vence && vence !== diaOdoo(actual.invoice_date_due)) vals.invoice_date_due = vence;
      }
    }
  }

  if (Object.keys(vals).length) {
    await ejecutar(uid, 'account.move', 'write', [[id], vals]);
  }
  try {
    await reflejar(id);
  } catch (err) {
    console.error('No se pudo guardar la copia local del comprobante.');
  }
}

const ACCIONES = {
  publicar: { metodo: 'action_post', estados: ['draft'], mensaje: 'Se publicó el comprobante.' },
  borrador: { metodo: 'button_draft', estados: ['posted', 'cancel'], mensaje: 'El comprobante volvió a borrador.' },
  cancelar: { metodo: 'button_cancel', estados: ['draft', 'posted'], mensaje: 'Se canceló el comprobante.' },
};

async function accionMovimiento(id, accion) {
  const paso = ACCIONES[accion];
  if (!paso) throw fallo('Esa acción no existe.', 400);
  const uid = await sesion();
  const filas = await ejecutar(uid, 'account.move', 'read', [[id], ['state']]);
  const actual = filas[0];
  if (!actual) throw fallo('No se encontró el comprobante.', 404);
  if (!paso.estados.includes(actual.state)) throw fallo('Esa acción no está disponible para este comprobante.', 400);
  await ejecutar(uid, 'account.move', paso.metodo, [[id]]);
  try {
    await reflejar(id);
  } catch (err) {
    console.error('No se pudo guardar la copia local del comprobante.');
  }
  return paso.mensaje;
}

async function buscarContactos(q) {
  const terminos = terminosSugerencia(q);
  const principal = terminos && (terminos.find((item) => item.prefijo) || terminos[0]);
  const termino = principal ? principal.texto : String(q || '').trim();
  if (termino.length < 2) return [];
  const uid = await sesion();
  const dominio = principal && principal.prefijo
    ? [['name', '=ilike', `${termino}%`]]
    : [['name', 'ilike', termino]];
  const filas = await ejecutar(uid, 'res.partner', 'search_read', [dominio], {
    fields: ['name', 'city'],
    limit: terminos ? 40 : 12,
    order: 'name asc',
  });
  return filas
    .filter((fila) => !terminos || coincideBusqueda(texto(fila.name), terminos))
    .slice(0, 12)
    .map((fila) => ({ id: fila.id, nombre: texto(fila.name), ciudad: texto(fila.city) }))
    .filter((fila) => fila.nombre);
}

module.exports = {
  TIPOS,
  sincronizarContabilidad,
  leerMovimientos,
  leerImpagas,
  leerMovimiento,
  guardarMovimiento,
  accionMovimiento,
  buscarContactos,
};
