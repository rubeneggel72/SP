const Captura = require('../models/Captura');
const ComprobanteArca = require('../models/ComprobanteArca');

function urlDeArca(doc) {
  if (!doc || !doc._id) return '';
  const params = new URLSearchParams();
  if (doc.fecha) {
    params.set('desde', doc.fecha);
    params.set('hasta', doc.fecha);
  }
  if (doc.comprobante) params.set('q', doc.comprobante);
  params.set('ver', String(doc._id));
  return `/administracion/arca/${doc.empresa}/${doc.tipo}?${params}`;
}

async function urlsArcaDe(ids) {
  const limpios = [...new Set((ids || []).map((id) => String(id || '')).filter((id) => /^[a-f0-9]{24}$/i.test(id)))];
  const mapa = new Map();
  if (!limpios.length) return mapa;
  const docs = await ComprobanteArca.find({ _id: { $in: limpios } }).select('empresa tipo fecha comprobante').lean();
  docs.forEach((doc) => mapa.set(String(doc._id), urlDeArca(doc)));
  return mapa;
}

function cuitDigitos(valor) {
  return String(valor || '').replace(/\D/g, '');
}

function partesComprobante(valor) {
  const texto = String(valor || '');
  const trozos = texto.split(/[^\d]+/).filter(Boolean);
  if (trozos.length >= 2) return `${Number(trozos[0])}-${Number(trozos[trozos.length - 1])}`;
  const digitos = texto.replace(/\D/g, '');
  if (digitos.length < 9) return '';
  return `${Number(digitos.slice(0, -8))}-${Number(digitos.slice(-8))}`;
}

function claveDe(cuit, comprobante) {
  const id = cuitDigitos(cuit);
  const partes = partesComprobante(comprobante);
  if (id.length !== 11 || !partes || partes.includes('NaN')) return '';
  return `${id}|${partes}`;
}

function letraDe(valor) {
  const texto = String(valor || '').toUpperCase();
  const hallada = texto.match(/\b([ABCEMT])\b/);
  return hallada ? hallada[1] : '';
}

function elegir(candidatos, doc) {
  if (!candidatos.length) return null;
  if (candidatos.length === 1) return candidatos[0];
  const letra = letraDe(doc.tipoComprobante || doc.tipoFactura);
  const porTipo = letra
    ? candidatos.filter((fila) => letraDe(fila.tipoComprobante) === letra)
    : candidatos;
  const base = porTipo.length ? porTipo : candidatos;
  if (base.length === 1) return base[0];
  if (doc.precio == null) return null;
  const porTotal = base.filter((fila) => fila.total != null && Math.abs(Number(fila.total) - Number(doc.precio)) < 0.05);
  return porTotal.length === 1 ? porTotal[0] : null;
}

async function enlazarGastosArca() {
  const [gastos, arca] = await Promise.all([
    Captura.find({ tipo: 'factura', clase: { $ne: 'reciboadelanto' } }).select('cuit numero precio tipoFactura tipoComprobante arcaId').lean(),
    ComprobanteArca.find({ tipo: 'recibidas' }).select('cuit comprobante total tipoComprobante').lean(),
  ]);
  const porClave = new Map();
  arca.forEach((fila) => {
    const clave = claveDe(fila.cuit, fila.comprobante);
    if (!clave) return;
    if (!porClave.has(clave)) porClave.set(clave, []);
    porClave.get(clave).push(fila);
  });
  const ops = [];
  gastos.forEach((doc) => {
    const clave = claveDe(doc.cuit, doc.numero);
    const elegido = clave ? elegir(porClave.get(clave) || [], doc) : null;
    const arcaId = elegido ? String(elegido._id) : '';
    if (String(doc.arcaId || '') === arcaId) return;
    ops.push({
      updateOne: {
        filter: { _id: doc._id },
        update: { $set: { arcaId } },
      },
    });
  });
  if (ops.length) await Captura.bulkWrite(ops, { ordered: false });
  return ops.length;
}

module.exports = { enlazarGastosArca, urlsArcaDe, claveDe, elegir };
