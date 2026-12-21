const { sesion, ejecutar, texto, fallo, enviarCotizacion } = require('./odoo');
const { fold } = require('./texto');
const { crearCotizacion, leerOrden, buscarClientes, leerVendedores } = require('./ventas');
const OrdenVenta = require('../models/OrdenVenta');
const Quote = require('../models/Quote');

function precioItem(item) {
  if (item && item.precioVenta != null && item.precioVenta !== '') return Number(item.precioVenta);
  if (item && item.precioEst != null && item.precioEst !== '') return Number(item.precioEst);
  return 0;
}

function porcentajeDe(valor) {
  if (valor == null || String(valor).trim() === '') return null;
  const n = Number(String(valor).trim().replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return Math.round(n * 100) / 100;
}

async function clienteUnico(nombre) {
  const q = String(nombre || '').trim();
  if (!q) throw fallo('La precotización no tiene cliente.', 400);
  const hallados = await buscarClientes(q);
  const exactos = hallados.filter((fila) => fold(fila.nombre) === fold(q));
  if (exactos.length === 1) return exactos[0];
  if (hallados.length === 1) return hallados[0];
  if (!hallados.length) throw fallo('No encontré ese cliente en Odoo.', 400);
  throw fallo('Hay varios clientes parecidos. Dejá el nombre exacto en la precotización.', 400);
}

async function vendedorPorNombre(nombre) {
  const q = fold(nombre);
  if (!q) return null;
  const uid = await sesion();
  const lista = await leerVendedores(uid);
  const exactos = lista.filter((fila) => fold(fila.nombre) === q);
  if (exactos.length === 1) return exactos[0];
  const parciales = lista.filter((fila) => fold(fila.nombre).includes(q) || q.includes(fold(fila.nombre)));
  return parciales.length === 1 ? parciales[0] : null;
}

async function productoGenerico() {
  const uid = await sesion();
  const nombre = String(process.env.ODOO_PRODUCTO || 'Equipo/s').trim() || 'Equipo/s';
  const productos = await ejecutar(uid, 'product.product', 'search_read', [[['name', '=ilike', nombre]]], {
    fields: ['id', 'name'],
    limit: 1,
  });
  if (!productos.length) throw fallo(`No encontré el producto genérico «${nombre}» en Odoo.`, 400);
  return productos[0];
}

async function aplicarVia2(ordenId, via2, unoPorc) {
  const orden = await leerOrden(ordenId);
  const porc = via2 ? (porcentajeDe(unoPorc) == null ? 100 : porcentajeDe(unoPorc)) : 100;
  const lineasUno = ((orden && orden.lineas) || [])
    .filter((linea) => linea && !linea.tipo && linea.id)
    .map((linea) => ({ lineaId: Number(linea.id), unoPorc: porc, iva: 21 }));
  await OrdenVenta.updateOne(
    { odooId: ordenId },
    { $set: { via2: Boolean(via2) && porc < 100, lineasUno } }
  );
}

async function crearDesdePrecotizacion(quote, opciones) {
  const items = (quote.items || []).filter((item) => item && (item.descripcion || item.nombre || item.modelo));
  if (!items.length) throw fallo('La precotización no tiene productos.', 400);
  const cliente = await clienteUnico(quote.cliente);
  const generico = await productoGenerico();
  const titulo = String((opciones && opciones.titulo) || quote.titulo || '').trim();
  const id = await crearCotizacion({
    cliente: cliente.nombre,
    clienteId: cliente.id,
    titulo,
    empresa: quote.empresa === 'ec2' ? 'ec2' : 'ec',
    equipo: opciones && opciones.equipo ? '1' : '',
    vendedor: opciones && opciones.vendedorId ? opciones.vendedorId : '',
    lineaProducto: items.map(() => texto(generico.name)),
    lineaProductoId: items.map(() => generico.id),
    lineaCantidad: items.map((item) => item.cantidad || 1),
    lineaPrecio: items.map((item) => precioItem(item)),
    lineaDescuento: items.map(() => ''),
    lineaDetalle: items.map((item) => String(item.descripcion || item.nombre || item.modelo || '').trim()),
  });
  await aplicarVia2(id, Boolean(opciones && opciones.via2), opciones && opciones.unoPorc);
  const orden = await leerOrden(id);
  const numero = (orden && orden.numero) || '';
  await Quote.updateOne(
    { _id: quote._id },
    { $set: { odooId: id, odooNombre: numero, numero: numero || quote.numero || '' } }
  );
  return { id, numero, cliente: cliente.nombre, titulo };
}

async function pasarPrecotizacion(quote, opciones) {
  const numero = String(quote.numero || '').trim().toUpperCase();
  if (!numero) return crearDesdePrecotizacion(quote, opciones);
  const resultado = await enviarCotizacion(quote, 'todos');
  if (opciones && (opciones.via2 || opciones.equipo || opciones.vendedorId || opciones.titulo)) {
    const uid = await sesion();
    const valores = {};
    if (opciones.titulo) valores.x_studio_ttulo = String(opciones.titulo).trim();
    if (opciones.vendedorId) valores.user_id = Number(opciones.vendedorId);
    if (Object.keys(valores).length) {
      await ejecutar(uid, 'sale.order', 'write', [[resultado.id], valores]);
    }
    await OrdenVenta.updateOne(
      { odooId: resultado.id },
      { $set: { equipo: Boolean(opciones.equipo) } }
    );
    await aplicarVia2(resultado.id, Boolean(opciones.via2), opciones.unoPorc);
  }
  await Quote.updateOne(
    { _id: quote._id },
    { $set: { odooId: resultado.id, odooNombre: resultado.nombre, numero: resultado.nombre || numero } }
  );
  return {
    id: resultado.id,
    numero: resultado.nombre || numero,
    cliente: resultado.cliente || quote.cliente,
    titulo: opciones && opciones.titulo ? opciones.titulo : (resultado.titulo || quote.titulo),
  };
}

module.exports = {
  crearDesdePrecotizacion,
  pasarPrecotizacion,
  vendedorPorNombre,
  porcentajeDe,
};
