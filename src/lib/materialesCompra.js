const OrdenManufactura = require('../models/OrdenManufactura');
const OrdenCompra = require('../models/OrdenCompra');
const OrdenAlmacenProduccion = require('../models/OrdenAlmacenProduccion');
const ProductoStock = require('../models/ProductoStock');
const ListaMaterial = require('../models/ListaMaterial');
const { leerFichaProducto, leerListasMaterial, aplicarEntregasProduccionPendientes } = require('./stock');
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

function idProducto(linea) {
  if (Array.isArray(linea && linea.productoId)) return Number(linea.productoId[0]) || 0;
  return Number(linea && linea.productoId) || 0;
}

function acumularCompra(mapa, id, numero, cantidad) {
  if (!mapa.has(id)) mapa.set(id, []);
  const lista = mapa.get(id);
  const nro = String(numero || '').trim() || 'Sin número';
  const previa = lista.find((item) => item.numero === nro);
  if (previa) previa.cantidad = redondearCantidad(previa.cantidad + cantidad);
  else lista.push({ numero: nro, cantidad: redondearCantidad(cantidad) });
}

function totalCompras(lista) {
  return redondearCantidad((lista || []).reduce((suma, item) => suma + item.cantidad, 0));
}

function componentesDeOrden(orden, listasNombre) {
  const listas = listasNombre.get(claveNombre(orden.producto)) || [];
  const elegida = Number(orden.listaElegidaId) || null;
  let lista = listas.find((item) => item.id === elegida) || null;
  if (!lista && listas.length === 1) lista = listas[0];
  const extras = lista
    ? (orden.lineasExtra || []).filter((linea) => Number(linea.listaId) === Number(lista.id))
    : [];
  return lista ? totalDeOrden([...(lista.lineas || []), ...extras], orden.cantidad) : [];
}

function sumarParaProduccion(mapa, orden, componentes) {
  const numero = String(orden.referencia || orden.origen || '').trim() || 'Sin número';
  componentes.forEach((linea) => {
    const id = Number(linea.productoId);
    const cantidad = Number(linea.porUsar) || 0;
    if (!id || cantidad <= 0.0001) return;
    if (!mapa.has(id)) mapa.set(id, []);
    mapa.get(id).push({ numero, cantidad: redondearCantidad(cantidad) });
  });
}

async function entregadoEnProduccion() {
  const docs = await OrdenAlmacenProduccion.find().select('ordenId lineas').lean();
  const porOrden = new Map();
  const total = new Map();
  docs.forEach((doc) => {
    const ordenId = String(doc.ordenId || '');
    (doc.lineas || []).forEach((linea) => {
      const id = Number(linea.productoId);
      const cant = Number(linea.entregada) || 0;
      if (!id || !cant) return;
      total.set(id, redondearCantidad((total.get(id) || 0) + cant));
      if (!porOrden.has(ordenId)) porOrden.set(ordenId, new Map());
      const mapa = porOrden.get(ordenId);
      mapa.set(id, redondearCantidad((mapa.get(id) || 0) + cant));
    });
  });
  return { porOrden, total };
}

async function comprasPorProducto(ids) {
  const interes = new Set(ids);
  const sinAprobar = new Map();
  const aprobadaSinRecibir = new Map();
  if (!interes.size) return { sinAprobar, aprobadaSinRecibir };
  const ordenes = await OrdenCompra.find({
    estado: { $in: ['draft', 'sent', 'to approve', 'purchase'] },
  }).select('estado numero lineas').lean();
  ordenes.forEach((orden) => {
    const aprobada = orden.estado === 'purchase';
    (orden.lineas || []).forEach((linea) => {
      if (linea.tipo) return;
      const id = idProducto(linea);
      if (!interes.has(id)) return;
      if (aprobada) {
        const falta = (Number(linea.cantidad) || 0) - (Number(linea.recibida) || 0);
        if (falta <= 0.0001) return;
        acumularCompra(aprobadaSinRecibir, id, orden.numero, falta);
        return;
      }
      const pedida = Number(linea.cantidad) || 0;
      if (pedida <= 0) return;
      acumularCompra(sinAprobar, id, orden.numero, pedida);
    });
  });
  [sinAprobar, aprobadaSinRecibir].forEach((mapa) => {
    mapa.forEach((lista) => lista.sort((a, b) => a.numero.localeCompare(b.numero, 'es')));
  });
  return { sinAprobar, aprobadaSinRecibir };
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
  await aplicarEntregasProduccionPendientes();
  const [ordenes, listasNombre] = await Promise.all([
    OrdenManufactura.find({ oculto: { $ne: true } })
      .select('origen cliente titulo fechaVenta fechaEntrega fechaEstimadaInicio fechaEstimada producto cantidad listaElegidaId lineasExtra referencia')
      .lean(),
    listasPorNombre(),
  ]);
  const filas = [];
  const paraProduccion = new Map();
  ordenes.forEach((orden) => {
    const componentes = componentesDeOrden(orden, listasNombre);
    if (!componentes.some((linea) => (Number(linea.porUsar) || 0) > 0.0001)) return;
    sumarParaProduccion(paraProduccion, orden, componentes);
    if (!String(orden.origen || '').trim()) return;
    filas.push({
      id: String(orden._id),
      origen: orden.origen || '',
      referencia: orden.referencia || '',
      cliente: orden.cliente || '',
      titulo: orden.titulo || '',
      fechaVenta: orden.fechaVenta || null,
      fechaEntrega: orden.fechaEntrega || null,
      fechaEstimadaInicio: orden.fechaEstimadaInicio || null,
      fechaEstimada: orden.fechaEstimada || null,
      cantidad: Number(orden.cantidad) || 0,
      producto: orden.producto || '',
      componentes,
    });
  });
  const idsStock = [...new Set(filas.flatMap((fila) => fila.componentes.map((linea) => Number(linea.productoId)).filter(Boolean)))];
  paraProduccion.forEach((lista) => lista.sort((a, b) => a.numero.localeCompare(b.numero, 'es')));
  const [existencias, compras, entregado] = await Promise.all([
    idsStock.length
      ? ProductoStock.find({ odooId: { $in: idsStock } }).select('odooId existencia').lean()
      : [],
    comprasPorProducto(idsStock),
    entregadoEnProduccion(),
  ]);
  const stock = new Map(existencias.map((producto) => [producto.odooId, Number(producto.existencia) || 0]));
  filas.forEach((fila) => {
    fila.componentes.forEach((linea) => {
      const id = Number(linea.productoId);
      const hay = stock.get(id) || 0;
      const pide = Number(linea.porUsar) || 0;
      const pedidos = paraProduccion.get(id) || [];
      linea.existencia = hay;
      const deEstaOrden = (entregado.porOrden.get(fila.id) || new Map()).get(id) || 0;
      linea.paraProduccion = totalCompras(pedidos);
      linea.ordenesProduccion = pedidos;
      linea.enProduccion = redondearCantidad(deEstaOrden);
      linea.enProduccionTotal = entregado.total.get(id) || 0;
      linea.ocsSinAprobar = compras.sinAprobar.get(id) || [];
      linea.ocsAprobadas = compras.aprobadaSinRecibir.get(id) || [];
      linea.sinAprobar = totalCompras(linea.ocsSinAprobar);
      linea.aprobadaSinRecibir = totalCompras(linea.ocsAprobadas);
      linea.necesario = pide;
      linea.hayStock = hay + 0.0001 >= pide;
      linea.entregaDefecto = redondearCantidad(linea.hayStock ? pide : Math.max(0, hay));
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

function cantidadPedida(valor) {
  const n = Number(String(valor ?? '').trim().replace(/\s/g, '').replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return redondearCantidad(Math.min(n, 1e6));
}

async function componentesSeleccionados(seleccion) {
  const porOrden = new Map();
  (seleccion || []).forEach((item) => {
    const orden = String(item && item.orden || '');
    const producto = Number(item && item.producto);
    const cantidad = cantidadPedida(item && item.cantidad);
    if (!/^[a-f0-9]{24}$/i.test(orden) || !producto || !cantidad) return;
    if (!porOrden.has(orden)) porOrden.set(orden, new Map());
    const productos = porOrden.get(orden);
    productos.set(producto, redondearCantidad((productos.get(producto) || 0) + cantidad));
  });
  const filas = (await listarMaterialesCompra()).filter((fila) => porOrden.has(fila.id));
  const mapa = new Map();
  filas.forEach((fila) => {
    const elegidos = porOrden.get(fila.id);
    fila.componentes.forEach((linea) => {
      const id = Number(linea.productoId);
      const cantidad = elegidos.get(id);
      if (!id || !cantidad) return;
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

function rechazo(mensaje) {
  const err = new Error(mensaje);
  err.status = 400;
  return err;
}

async function crearEntregasAlmacen(grupos, devolver = false) {
  const pedidos = [].concat(grupos || []).slice(0, 40);
  const accion = devolver ? 'la devolución' : 'la entrega';
  if (!pedidos.length) throw rechazo(`Marcá al menos un producto para ${accion}.`);
  const filas = await listarMaterialesCompra();
  const porId = new Map(filas.map((fila) => [fila.id, fila]));
  const docs = [];
  pedidos.forEach((grupo) => {
    const id = String(grupo && grupo.orden || '');
    const fila = porId.get(id);
    if (!fila) return;
    const elegidos = new Map();
    [].concat(grupo.lineas || []).forEach((linea) => {
      const producto = Number(linea && linea.producto);
      const cantidad = cantidadPedida(linea && linea.cantidad);
      if (!producto || !cantidad) return;
      elegidos.set(producto, redondearCantidad((elegidos.get(producto) || 0) + cantidad));
    });
    const lineas = [];
    fila.componentes.forEach((linea) => {
      const producto = Number(linea.productoId);
      const pedida = elegidos.get(producto);
      if (!producto || !pedida) return;
      lineas.push({
        productoId: producto,
        nombre: linea.nombre || '',
        codigo: linea.codigo || '',
        unidad: linea.unidad || '',
        porUsar: Number(linea.porUsar) || 0,
        entregada: devolver ? -pedida : pedida,
      });
    });
    if (!lineas.length) return;
    docs.push({
      ordenId: fila.id,
      origen: fila.origen,
      referencia: fila.referencia,
      cliente: fila.cliente,
      titulo: fila.titulo,
      fechaVenta: fila.fechaVenta,
      fechaEntrega: fila.fechaEntrega,
      cantidad: fila.cantidad,
      producto: fila.producto,
      devolucion: devolver,
      lineas,
    });
  });
  if (!docs.length) throw rechazo(`Marcá al menos un producto para ${accion}.`);
  await anotarHistorialNuevo(docs);
  const creadas = await OrdenAlmacenProduccion.insertMany(docs);
  await aplicarEntregasProduccionPendientes();
  return { cantidad: creadas.length };
}

async function anotarHistorialNuevo(docs) {
  const ids = [...new Set(docs.flatMap((doc) => doc.lineas.map((linea) => Number(linea.productoId)).filter(Boolean)))];
  const productos = ids.length
    ? await ProductoStock.find({ odooId: { $in: ids } }).select('odooId existencia').lean()
    : [];
  const cursor = new Map(productos.map((producto) => [producto.odooId, Number(producto.existencia) || 0]));
  docs.forEach((doc) => {
    doc.lineas.forEach((linea) => {
      const id = Number(linea.productoId);
      const antes = cursor.get(id) || 0;
      const despues = redondearCantidad(antes - (Number(linea.entregada) || 0));
      linea.existenciaAntes = antes;
      linea.existenciaDespues = despues;
      cursor.set(id, despues);
    });
  });
}

async function completarHistorialExistencia(docs) {
  const falta = docs.some((doc) => (doc.lineas || []).some((linea) => (
    Number(linea.productoId) && (linea.existenciaAntes == null || linea.existenciaDespues == null)
  )));
  if (!falta) return;
  const ids = [...new Set(docs.flatMap((doc) => (doc.lineas || []).map((linea) => Number(linea.productoId)).filter(Boolean)))];
  const productos = ids.length
    ? await ProductoStock.find({ odooId: { $in: ids } }).select('odooId existencia').lean()
    : [];
  const actual = new Map(productos.map((producto) => [producto.odooId, Number(producto.existencia) || 0]));
  const neto = new Map();
  docs.forEach((doc) => {
    (doc.lineas || []).forEach((linea) => {
      const id = Number(linea.productoId);
      const cant = Number(linea.entregada) || 0;
      if (!id || !cant) return;
      neto.set(id, redondearCantidad((neto.get(id) || 0) + cant));
    });
  });
  const cursor = new Map(ids.map((id) => [id, redondearCantidad((actual.get(id) || 0) + (neto.get(id) || 0))]));
  const ordenados = [...docs].sort((a, b) => new Date(a.creadoEn || 0) - new Date(b.creadoEn || 0));
  const ops = [];
  ordenados.forEach((doc) => {
    let cambio = false;
    (doc.lineas || []).forEach((linea) => {
      const id = Number(linea.productoId);
      if (!id) return;
      if (linea.existenciaAntes != null && linea.existenciaDespues != null) {
        cursor.set(id, Number(linea.existenciaDespues) || 0);
        return;
      }
      const antes = cursor.get(id) || 0;
      const despues = redondearCantidad(antes - (Number(linea.entregada) || 0));
      linea.existenciaAntes = antes;
      linea.existenciaDespues = despues;
      cursor.set(id, despues);
      cambio = true;
    });
    if (!cambio) return;
    ops.push({
      updateOne: {
        filter: { _id: doc._id },
        update: { $set: { lineas: doc.lineas } },
      },
    });
  });
  if (ops.length) await OrdenAlmacenProduccion.bulkWrite(ops);
}

async function listarEntregasAlmacen() {
  await aplicarEntregasProduccionPendientes();
  const docs = await OrdenAlmacenProduccion.find().sort({ creadoEn: -1 }).lean();
  await completarHistorialExistencia(docs);
  const ids = [...new Set(docs.flatMap((doc) => (doc.lineas || []).map((linea) => Number(linea.productoId)).filter(Boolean)))];
  const existencias = ids.length
    ? await ProductoStock.find({ odooId: { $in: ids } }).select('odooId existencia').lean()
    : [];
  const stock = new Map(existencias.map((producto) => [producto.odooId, Number(producto.existencia) || 0]));
  return docs.map((doc) => ({
    id: String(doc._id),
    origen: doc.origen || '',
    referencia: doc.referencia || '',
    cliente: doc.cliente || '',
    titulo: doc.titulo || '',
    fechaVenta: doc.fechaVenta || null,
    fechaEntrega: doc.fechaEntrega || null,
    cantidad: Number(doc.cantidad) || 0,
    producto: doc.producto || '',
    devolucion: doc.devolucion === true,
    componentes: (doc.lineas || []).map((linea) => {
      const id = Number(linea.productoId);
      const hay = stock.get(id) || 0;
      const pide = Number(linea.porUsar) || 0;
      const item = {
        nombre: linea.nombre || '',
        unidad: linea.unidad || '',
        porUsar: pide,
        entregada: Number(linea.entregada) || 0,
        existenciaAntes: linea.existenciaAntes == null ? null : Number(linea.existenciaAntes),
        existenciaDespues: linea.existenciaDespues == null ? null : Number(linea.existenciaDespues),
        existencia: hay,
        necesario: pide,
        hayStock: hay + 0.0001 >= pide,
      };
      item.texto = textoLuz(item);
      return item;
    }),
  }));
}

module.exports = {
  listarMaterialesCompra,
  componentesSeleccionados,
  crearEntregasAlmacen,
  listarEntregasAlmacen,
  comprasPorProducto,
};
