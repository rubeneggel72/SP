const { fold } = require('./texto');
const Remito = require('../models/Remito');

function numeroDe(seq) {
  return String(seq).padStart(5, '0');
}

async function crearRemito(datos) {
  const empresa = datos.empresa === 'ec2' ? 'ec2' : 'ec';
  const productos = (datos.productos || [])
    .filter((linea) => linea && (linea.producto || linea.productoId) && Number(linea.cantidad) > 0)
    .map((linea) => ({
      productoId: Number(linea.productoId) || null,
      producto: String(linea.producto || '').trim(),
      detalle: String(linea.detalle || '').trim(),
      cantidad: Math.round(Number(linea.cantidad) * 1000) / 1000,
    }));
  if (!productos.length) {
    const error = new Error('El remito no tiene productos.');
    error.status = 400;
    throw error;
  }
  const base = {
    empresa,
    ventaId: Number(datos.ventaId) || null,
    ventaNumero: String(datos.ventaNumero || ''),
    cliente: String(datos.cliente || ''),
    titulo: String(datos.titulo || ''),
    vendedor: String(datos.vendedor || ''),
    productos,
    fecha: new Date(),
  };
  base.texto = fold([
    base.ventaNumero,
    base.cliente,
    base.titulo,
    base.vendedor,
    ...productos.map((linea) => `${linea.producto} ${linea.detalle}`),
  ].filter(Boolean).join(' '));
  for (let intento = 0; intento < 2; intento += 1) {
    const ultimo = await Remito.findOne({ empresa }).sort({ seq: -1 }).select('seq').lean();
    const seq = ((ultimo && ultimo.seq) || 0) + 1;
    try {
      const doc = await Remito.create({ ...base, seq, numero: numeroDe(seq) });
      doc.texto = fold(`${doc.numero} ${doc.texto}`);
      await doc.save();
      return doc;
    } catch (err) {
      if (!(err && err.code === 11000 && intento === 0)) throw err;
    }
  }
  return null;
}

module.exports = { crearRemito };
