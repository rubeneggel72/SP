const Captura = require('../models/Captura');
const ComprobanteColppy = require('../models/ComprobanteColppy');
const { claveDe, elegir } = require('./enlaceArca');

async function enlazarGastosColppy() {
  const [gastos, colppy] = await Promise.all([
    Captura.find({ tipo: 'factura', clase: { $ne: 'reciboadelanto' } }).select('cuit numero precio tipoFactura tipoComprobante colppyId').lean(),
    ComprobanteColppy.find({ tipo: { $ne: 'emitidas' } }).select('cuit comprobante total tipoComprobante').lean(),
  ]);
  const porClave = new Map();
  colppy.forEach((fila) => {
    const clave = claveDe(fila.cuit, fila.comprobante);
    if (!clave) return;
    if (!porClave.has(clave)) porClave.set(clave, []);
    porClave.get(clave).push(fila);
  });
  const ops = [];
  gastos.forEach((doc) => {
    const clave = claveDe(doc.cuit, doc.numero);
    const elegido = clave ? elegir(porClave.get(clave) || [], doc) : null;
    const colppyId = elegido ? String(elegido._id) : '';
    if (String(doc.colppyId || '') === colppyId) return;
    ops.push({
      updateOne: {
        filter: { _id: doc._id },
        update: { $set: { colppyId } },
      },
    });
  });
  if (ops.length) await Captura.bulkWrite(ops, { ordered: false });
  return ops.length;
}

module.exports = { enlazarGastosColppy };
