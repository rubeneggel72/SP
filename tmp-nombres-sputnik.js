require('dotenv').config();
const mongoose = require('mongoose');
const OrdenVenta = require('./src/models/OrdenVenta');
const ProductoStock = require('./src/models/ProductoStock');
const { sesion, ejecutar, texto } = require('./src/lib/odoo');

(async () => {
  const uri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/sputnik';
  await mongoose.connect(uri);
  const uid = await sesion();
  const ordenes = await OrdenVenta.find({ estado: 'sale' }).select('numero lineas').lean();
  const ids = new Set();
  const lineas = [];
  ordenes.forEach((orden) => {
    (orden.lineas || []).forEach((linea) => {
      if (!linea || linea.tipo || !linea.productoId) return;
      ids.add(Number(linea.productoId));
      lineas.push({ numero: orden.numero, productoId: Number(linea.productoId), producto: linea.producto || '' });
    });
  });
  const locales = await ProductoStock.find({ odooId: { $in: [...ids] } }).select('odooId nombre').lean();
  const porId = new Map(locales.map((item) => [Number(item.odooId), item.nombre || '']));
  const distintos = [];
  const vistos = new Set();
  lineas.forEach((linea) => {
    const sputnik = porId.get(linea.productoId) || '';
    if (!sputnik || sputnik === linea.producto) return;
    const clave = `${linea.productoId}|${linea.producto}|${sputnik}`;
    if (vistos.has(clave)) return;
    vistos.add(clave);
    distintos.push({ productoId: linea.productoId, orden: linea.numero, linea: linea.producto, sputnik });
  });
  const muestra = distintos.slice(0, 8);
  const odoo = muestra.length
    ? await ejecutar(uid, 'product.product', 'read', [muestra.map((item) => item.productoId), ['display_name', 'name']])
    : [];
  const odooPorId = new Map(odoo.map((item) => [item.id, texto(item.display_name) || texto(item.name)]));
  console.log(JSON.stringify({
    distintos: distintos.length,
    muestra: muestra.map((item) => ({ ...item, odoo: odooPorId.get(item.productoId) || '' })),
  }, null, 2));
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
