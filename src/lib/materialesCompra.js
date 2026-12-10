const OrdenManufactura = require('../models/OrdenManufactura');
const ProductoStock = require('../models/ProductoStock');
const ListaMaterial = require('../models/ListaMaterial');
const { leerFichaProducto, leerListasMaterial } = require('./stock');
const { formatCantidad } = require('./format');

function redondearCantidad(valor) {
  return Math.round((Number(valor) || 0) * 1000) / 1000;
}

function claveNombre(valor) {
  return String(valor || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function tituloDeLista(lista, indice, total) {
  const titulo = String(lista.titulo || '').trim();
  if (titulo) return titulo;
  return total === 1 ? 'Lista de materiales' : `Lista ${indice + 1}`;
}

function totalDeOrden(lineas, cantidad) {
  const factor = Number(cantidad) || 0;
  const mapa = new Map();
  const ordenIds = [];
  (lineas || []).forEach((linea) => {
    const id = Number(linea.productoId);
    const clave = id || String(linea.nombre || '');
    if (!clave) return;
    const previa = mapa.get(clave);
    if (!previa) {
      mapa.set(clave, {
        productoId: id || null,
        nombre: linea.nombre || '',
        codigo: linea.codigo || '',
        unidad: linea.unidad || '',
        porUsar: Number(linea.porUsar) || 0,
      });
      ordenIds.push(clave);
      return;
    }
    previa.porUsar = redondearCantidad(previa.porUsar + (Number(linea.porUsar) || 0));
  });
  return ordenIds.map((clave) => {
    const linea = mapa.get(clave);
    return { ...linea, porUsar: redondearCantidad(linea.porUsar * factor) };
  });
}

function textoLuz(linea) {
  const hay = formatCantidad(linea.existencia || 0);
  if (linea.hayStock) return `Hay ${hay}`;
  return `Hay ${hay}, se necesitan ${formatCantidad(linea.necesario || 0)}`;
}

async function listasPorNombre() {
  const docs = await ListaMaterial.find().select('productoId').lean();
  const ids = [...new Set(docs.map((doc) => doc.productoId).filter(Boolean))];
  if (!ids.length) return new Map();
  const productos = await ProductoStock.find({ odooId: { $in: ids } }).select('odooId nombre').lean();
  const mapa = new Map();
  for (const producto of productos) {
    const ficha = await leerFichaProducto(producto.odooId);
    if (!ficha) continue;
    const listas = await leerListasMaterial(ficha);
    if (!listas.length) continue;
    mapa.set(claveNombre(producto.nombre), listas.map((lista, i) => ({
      id: lista.id,
      titulo: tituloDeLista(lista, i, listas.length),
      lineas: (lista.lineas || []).map((linea) => ({
        productoId: linea.id,
        nombre: linea.nombre || '',
        codigo: linea.codigo || '',
        unidad: linea.unidad || '',
        porUsar: Number(linea.porUsar) || 0,
      })),
    })));
  }
  return mapa;
}

async function listarMaterialesCompra() {
  const [ordenes, listasNombre] = await Promise.all([
    OrdenManufactura.find({ oculto: { $ne: true } })
      .select('origen cliente titulo fechaVenta fechaEntrega producto cantidad listaElegidaId lineasExtra referencia')
      .lean(),
    listasPorNombre(),
  ]);
  const filas = [];
  ordenes.forEach((orden) => {
    const listas = listasNombre.get(claveNombre(orden.producto));
    if (!listas || !listas.length) return;
    const elegida = Number(orden.listaElegidaId) || null;
    let lista = listas.find((item) => item.id === elegida) || null;
    if (!lista && listas.length === 1) lista = listas[0];
    if (!lista) return;
    const extras = (orden.lineasExtra || []).filter((linea) => Number(linea.listaId) === Number(lista.id));
    const componentes = totalDeOrden([...(lista.lineas || []), ...extras], orden.cantidad);
    if (!componentes.length) return;
    filas.push({
      id: String(orden._id),
      origen: orden.origen || '',
      referencia: orden.referencia || '',
      cliente: orden.cliente || '',
      titulo: orden.titulo || '',
      fechaVenta: orden.fechaVenta || null,
      fechaEntrega: orden.fechaEntrega || null,
      cantidad: Number(orden.cantidad) || 0,
      producto: orden.producto || '',
      componentes,
    });
  });
  const idsStock = [...new Set(filas.flatMap((fila) => fila.componentes.map((linea) => Number(linea.productoId)).filter(Boolean)))];
  const existencias = idsStock.length
    ? await ProductoStock.find({ odooId: { $in: idsStock } }).select('odooId existencia').lean()
    : [];
  const stock = new Map(existencias.map((producto) => [producto.odooId, Number(producto.existencia) || 0]));
  filas.forEach((fila) => {
    fila.componentes.forEach((linea) => {
      const hay = stock.get(Number(linea.productoId)) || 0;
      const pide = Number(linea.porUsar) || 0;
      linea.existencia = hay;
      linea.necesario = pide;
      linea.hayStock = hay + 0.0001 >= pide;
      linea.texto = textoLuz(linea);
    });
  });
  filas.sort((a, b) => {
    const fa = a.fechaEntrega ? new Date(a.fechaEntrega).getTime() : 0;
    const fb = b.fechaEntrega ? new Date(b.fechaEntrega).getTime() : 0;
    if (fa !== fb) return fa - fb;
    return String(a.origen).localeCompare(String(b.origen), 'es');
  });
  return filas;
}

async function componentesDeOrdenes(ids) {
  const pedidas = new Set((ids || []).map(String));
  const filas = (await listarMaterialesCompra()).filter((fila) => pedidas.has(fila.id));
  const mapa = new Map();
  filas.forEach((fila) => {
    fila.componentes.forEach((linea) => {
      const id = Number(linea.productoId);
      const cantidad = Number(linea.porUsar) || 0;
      if (!id || cantidad <= 0) return;
      const previa = mapa.get(id);
      if (previa) {
        previa.cantidad = redondearCantidad(previa.cantidad + cantidad);
        return;
      }
      mapa.set(id, { productoId: id, nombre: linea.nombre || '', cantidad });
    });
  });
  return [...mapa.values()];
}

module.exports = { listarMaterialesCompra, componentesDeOrdenes };
