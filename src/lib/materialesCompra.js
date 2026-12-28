const mongoose = require('mongoose');
const OrdenManufactura = require('../models/OrdenManufactura');
const OrdenVenta = require('../models/OrdenVenta');
const DespieceGenerico = require('../models/DespieceGenerico');
const ProductoGenerico = require('../models/ProductoGenerico');
const OrdenCompra = require('../models/OrdenCompra');
const OrdenAlmacenProduccion = require('../models/OrdenAlmacenProduccion');
const OrdenProduccionDeposito = require('../models/OrdenProduccionDeposito');
const OrdenRetrabajo = require('../models/OrdenRetrabajo');
const ProductoStock = require('../models/ProductoStock');
const { aplicarEntregasProduccionPendientes, asegurarStock, resumenMovimientos } = require('./stock');
const { materialesPorOrdenes } = require('./manufactura');
const { notificarTraslado } = require('./notificar');
const { formatCantidad } = require('./format');
const { fold } = require('./texto');

function redondearCantidad(valor) {
  return Math.round((Number(valor) || 0) * 1000) / 1000;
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

function estadoActualOrden(orden) {
  const lista = (orden.estadosProduccion || []).slice().sort((a, b) => new Date(b.creadoEn || 0) - new Date(a.creadoEn || 0));
  return (lista[0] && lista[0].estado) || '';
}

function ordenCerradaMateriales(orden) {
  const estado = estadoActualOrden(orden);
  return estado === 'completado' || estado === 'anulado';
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

async function idsOrdenesReparacion() {
  const retrabajos = await OrdenRetrabajo.find({ estado: 'aprobada' }).select('manufacturas manufacturaOdooId').lean();
  const odooIds = [...new Set(retrabajos.flatMap((orden) => {
    const ids = (orden.manufacturas || []).map((item) => Number(item.odooId)).filter(Boolean);
    if (orden.manufacturaOdooId) ids.push(Number(orden.manufacturaOdooId));
    return ids;
  }))];
  const filtro = [{ origen: /^RT-\d+/i }];
  if (odooIds.length) filtro.push({ odooId: { $in: odooIds } });
  const ordenes = await OrdenManufactura.find({ $or: filtro }).select('_id').lean();
  return new Set(ordenes.map((orden) => String(orden._id)));
}

async function entregadoEnProduccion() {
  const docs = await OrdenAlmacenProduccion.find().select('ordenId lineas estado').lean();
  const porOrden = new Map();
  const total = new Map();
  const sumar = (ordenId, id, cant) => {
    if (!id || !cant) return;
    total.set(id, redondearCantidad((total.get(id) || 0) + cant));
    if (!ordenId) return;
    if (!porOrden.has(ordenId)) porOrden.set(ordenId, new Map());
    const mapa = porOrden.get(ordenId);
    mapa.set(id, redondearCantidad((mapa.get(id) || 0) + cant));
  };
  docs.filter((doc) => doc.estado !== 'no-aprobado').forEach((doc) => {
    const ordenId = String(doc.ordenId || '');
    (doc.lineas || []).forEach((linea) => {
      sumar(ordenId, Number(linea.productoId), Number(linea.entregada) || 0);
    });
  });
  const reparacion = await idsOrdenesReparacion();
  const depositos = await OrdenProduccionDeposito.find().select('ordenId productoId cantidad lineas estado').lean();
  depositos.filter((doc) => doc.estado !== 'no-aprobado').forEach((doc) => {
    const ordenId = String(doc.ordenId || '');
    const productoId = Number(doc.productoId);
    const cantidad = Number(doc.cantidad) || 0;
    if (reparacion.has(ordenId)) {
      sumar(ordenId, productoId, -cantidad);
      (doc.lineas || []).forEach((linea) => {
        const id = Number(linea.productoId);
        if (!id || id === productoId) return;
        sumar(ordenId, id, -(Number(linea.descontada) || 0));
      });
      return;
    }
    sumar(ordenId, productoId, cantidad);
    (doc.lineas || []).forEach((linea) => {
      sumar(ordenId, Number(linea.productoId), -(Number(linea.descontada) || 0));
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

function esLineaGenerica(linea, ids, nombres) {
  if (!linea || linea.tipo) return false;
  return ids.has(Number(linea.productoId)) || nombres.has(fold(linea.producto));
}

function filaVenta(venta, extra) {
  return {
    origen: venta.numero || '',
    referencia: '',
    cliente: venta.cliente || '',
    titulo: venta.titulo || '',
    fechaVenta: venta.fecha || null,
    fechaEntrega: venta.entrega || null,
    fechaEstimadaInicio: null,
    fechaEstimada: null,
    desdeVenta: true,
    ...extra,
  };
}

async function filasDesdeVentas() {
  const [ventas, genericos, despieces] = await Promise.all([
    OrdenVenta.find({ estado: 'sale', esCotizacion: { $ne: true } })
      .select('odooId numero cliente titulo fecha entrega lineas marcasLinea')
      .lean(),
    ProductoGenerico.find({}).select('productoId nombre').lean(),
    DespieceGenerico.find({ 'lineas.marca': 'rv' }).select('ventaId lineaId lineas').lean(),
  ]);
  const idsGenericos = new Set(genericos.map((item) => Number(item.productoId)).filter(Boolean));
  const nombresGenericos = new Set(genericos.map((item) => fold(item.nombre)).filter(Boolean));
  const despieceDe = new Map(despieces.map((doc) => [`${Number(doc.ventaId)}:${Number(doc.lineaId)}`, doc]));
  const filas = [];
  ventas.forEach((venta) => {
    const marcas = new Map((venta.marcasLinea || []).map((marca) => [Number(marca.lineaId), marca]));
    (venta.lineas || []).forEach((linea) => {
      if (!linea || linea.tipo || !Number(linea.productoId)) return;
      if (esLineaGenerica(linea, idsGenericos, nombresGenericos)) {
        const despiece = despieceDe.get(`${Number(venta.odooId)}:${Number(linea.id)}`);
        const nombre = String(linea.producto || '').trim();
        const desc = String(linea.detalle || '').trim();
        (despiece && despiece.lineas || []).forEach((parte) => {
          if (parte.marca !== 'rv' || !Number(parte.productoId)) return;
          const cant = redondearCantidad(parte.cantidad);
          if (cant <= 0) return;
          filas.push(filaVenta(venta, {
            id: `venta-${venta.odooId}-${linea.id}-${parte.productoId}`,
            cantidad: cant,
            producto: '—',
            productoGenerico: nombre,
            descripcionGenerico: desc && fold(desc) !== fold(nombre) ? desc : '',
            componentes: [{
              productoId: Number(parte.productoId),
              nombre: parte.nombre || '',
              codigo: '',
              unidad: '',
              porUsar: cant,
            }],
          }));
        });
        return;
      }
      const marca = marcas.get(Number(linea.id));
      if (!marca || !marca.rv) return;
      const cant = redondearCantidad(linea.cantidad);
      if (cant <= 0) return;
      filas.push(filaVenta(venta, {
        id: `venta-${venta.odooId}-${linea.id}`,
        cantidad: cant,
        producto: '—',
        productoGenerico: '',
        descripcionGenerico: '',
        componentes: [{
          productoId: Number(linea.productoId),
          nombre: linea.producto || '',
          codigo: '',
          unidad: '',
          porUsar: cant,
        }],
      }));
    });
  });
  return filas;
}

async function filasReposicionStock(marca) {
  await asegurarStock();
  const filtro = {
    activo: { $ne: false },
    stk: { $ne: false },
    minReposicion: { $ne: null },
  };
  if (marca === 'fap') filtro.fap = { $ne: false };
  else filtro.rv = { $ne: false };
  const productos = await ProductoStock.find(filtro).select('odooId codigo nombre unidad existencia minReposicion').sort({ codigo: 1, nombre: 1 }).lean();
  if (!productos.length) return [];
  const movimientos = await resumenMovimientos(productos.map((producto) => producto.odooId));
  const componentes = [];
  productos.forEach((producto) => {
    const movimiento = movimientos.get(producto.odooId) || { vendidas: 0, entregadas: 0 };
    const existencia = Number(producto.existencia) || 0;
    const comprometidas = Math.max(0, (Number(movimiento.vendidas) || 0) - (Number(movimiento.entregadas) || 0));
    const disponible = redondearCantidad(existencia - comprometidas);
    const minimo = Number(producto.minReposicion);
    if (!Number.isFinite(minimo) || disponible >= minimo) return;
    const falta = redondearCantidad(minimo - disponible);
    if (falta <= 0) return;
    componentes.push({
      productoId: Number(producto.odooId),
      nombre: producto.nombre || '',
      codigo: producto.codigo || '',
      unidad: producto.unidad || '',
      porUsar: falta,
      disponible,
      minReposicion: minimo,
    });
  });
  if (!componentes.length) return [];
  return [{
    id: marca === 'fap' ? 'reposicion-fap' : 'reposicion-stock',
    origen: 'Stock a reponer',
    referencia: 'Stock a reponer',
    cliente: '',
    titulo: '',
    fechaVenta: null,
    fechaEntrega: null,
    fechaEstimadaInicio: null,
    fechaEstimada: null,
    cantidad: componentes.length,
    producto: 'Stock a reponer',
    desdeVenta: true,
    reposicion: true,
    componentes,
  }];
}

async function completarFilasMateriales(filas, paraProduccion) {
  const idsStock = [...new Set(filas.flatMap((fila) => fila.componentes.map((linea) => Number(linea.productoId)).filter(Boolean)))];
  paraProduccion.forEach((lista) => lista.sort((a, b) => a.numero.localeCompare(b.numero, 'es')));
  const [existencias, compras, entregado] = await Promise.all([
    idsStock.length
      ? ProductoStock.find({ odooId: { $in: idsStock } }).select('odooId nombre codigo unidad existencia').lean()
      : [],
    comprasPorProducto(idsStock),
    entregadoEnProduccion(),
  ]);
  const stock = new Map(existencias.map((producto) => [producto.odooId, producto]));
  filas.forEach((fila) => {
    fila.componentes.forEach((linea) => {
      const id = Number(linea.productoId);
      const producto = stock.get(id);
      if (producto) {
        linea.nombre = producto.nombre || linea.nombre;
        linea.codigo = producto.codigo || '';
        linea.unidad = producto.unidad || linea.unidad;
      }
      const hay = producto ? Number(producto.existencia) || 0 : 0;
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
    if (fila.reposicion) {
      fila.componentes.forEach((linea) => {
        linea.hayStock = false;
        linea.texto = `Disponible ${formatCantidad(linea.disponible)}, mínimo ${formatCantidad(linea.minReposicion)}`;
      });
    }
  });
  filas.sort((a, b) => {
    if (Boolean(a.reposicion) !== Boolean(b.reposicion)) return a.reposicion ? -1 : 1;
    const fa = a.fechaEntrega ? new Date(a.fechaEntrega).getTime() : 0;
    const fb = b.fechaEntrega ? new Date(b.fechaEntrega).getTime() : 0;
    if (fa !== fb) return fa - fb;
    return String(a.origen).localeCompare(String(b.origen), 'es');
  });
  return filas;
}

async function recibidoDeAlmacen(ordenId) {
  const mapa = new Map();
  if (!ordenId) return mapa;
  const docs = await OrdenAlmacenProduccion.find({ ordenId, estado: 'aprobado' }).select('lineas').lean();
  docs.forEach((doc) => {
    (doc.lineas || []).forEach((linea) => {
      const id = Number(linea.productoId);
      const cant = Number(linea.entregada) || 0;
      if (!id || !cant) return;
      mapa.set(id, redondearCantidad((mapa.get(id) || 0) + cant));
    });
  });
  return mapa;
}

async function listarMaterialesCompra() {
  await aplicarEntregasReparacionPendientes();
  await aplicarEntregasProduccionPendientes();
  const ordenes = (await OrdenManufactura.find({ oculto: { $ne: true } })
    .select('odooId origen cliente titulo fechaVenta fechaEntrega fechaEstimadaInicio fechaEstimada producto cantidad referencia estadosProduccion')
    .lean()).filter((orden) => !ordenCerradaMateriales(orden));
  const porOdoo = await materialesPorOrdenes(ordenes.map((orden) => orden.odooId));
  const filas = [];
  const paraProduccion = new Map();
  ordenes.forEach((orden) => {
    const componentes = (porOdoo.get(Number(orden.odooId)) || []).map((linea) => ({ ...linea }));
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
  filas.push(...await filasDesdeVentas());
  filas.push(...await filasReposicionStock('rv'));
  return completarFilasMateriales(filas, paraProduccion);
}

async function listarReposicionProduccion() {
  await aplicarEntregasProduccionPendientes();
  const filas = await filasReposicionStock('fap');
  return completarFilasMateriales(filas, new Map());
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
    if (!orden || !producto || !cantidad) return;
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

async function crearEntregasAlmacen(grupos, devolver = false, autor = null) {
  const pedidos = [].concat(grupos || []).slice(0, 40);
  const accion = devolver ? 'la devolución' : 'la entrega';
  if (!pedidos.length) throw rechazo(`Marcá al menos un producto para ${accion}.`);
  const filas = await listarMaterialesCompra();
  const porId = new Map(filas.map((fila) => [fila.id, fila]));
  const docs = [];
  pedidos.forEach((grupo) => {
    const id = String(grupo && grupo.orden || '');
    const fila = porId.get(id);
    if (!fila || fila.desdeVenta) return;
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
  docs.forEach((doc) => { doc.estado = 'no-aprobado'; });
  const creadas = await OrdenAlmacenProduccion.insertMany(docs);
  try {
    for (const doc of creadas) {
      if (await esOrdenReparacion(doc.ordenId)) await moverStockReparacion(doc, autor);
    }
  } catch (err) {
    throw err;
  }
  try {
    for (const doc of creadas) {
      await notificarTraslado({
        autor,
        nivel: 'produccion',
        tipo: 'almacenProduccion',
        titulo: doc.referencia || doc.origen || 'Almacén a producción',
      });
    }
  } catch (err) { /* la orden quedó aunque el aviso no salga */ }
  return { cantidad: creadas.length };
}

async function esOrdenReparacion(ordenId) {
  if (!ordenId) return false;
  const orden = await OrdenManufactura.findById(ordenId).select('odooId origen').lean();
  if (!orden) return false;
  if (/^RT-\d+/i.test(String(orden.origen || ''))) return true;
  return Boolean(await OrdenRetrabajo.exists({
    $or: [
      { 'manufacturas.odooId': orden.odooId },
      { manufacturaOdooId: orden.odooId },
    ],
  }));
}

async function moverStockReparacion(doc, usuario) {
  if (!doc || doc.estado === 'aprobado' || doc.descontado) return;
  await anotarHistorialNuevo([doc]);
  doc.estado = 'aprobado';
  doc.aprobadoNombre = (usuario && (usuario.nombre || usuario.email)) || '';
  doc.aprobadoEn = new Date();
  doc.markModified('lineas');
  await doc.save();
  try {
    await aplicarEntregasProduccionPendientes();
  } catch (err) {
    doc.estado = 'no-aprobado';
    doc.descontado = false;
    doc.aprobadoNombre = '';
    doc.aprobadoEn = null;
    await doc.save();
    throw err;
  }
}

async function aplicarEntregasReparacionPendientes() {
  const retrabajos = await OrdenRetrabajo.find({ estado: 'aprobada' }).select('manufacturas manufacturaOdooId').lean();
  const odooIds = [...new Set(retrabajos.flatMap((orden) => {
    const ids = (orden.manufacturas || []).map((item) => Number(item.odooId)).filter(Boolean);
    if (orden.manufacturaOdooId) ids.push(Number(orden.manufacturaOdooId));
    return ids;
  }))];
  if (!odooIds.length) return;
  const ordenes = await OrdenManufactura.find({ odooId: { $in: odooIds } }).select('_id').lean();
  if (!ordenes.length) return;
  const docs = await OrdenAlmacenProduccion.find({
    ordenId: { $in: ordenes.map((orden) => orden._id) },
    estado: 'no-aprobado',
    descontado: { $ne: true },
  }).sort({ creadoEn: 1 });
  for (const doc of docs) await moverStockReparacion(doc, null);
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

async function aprobarEntregaAlmacen(id, usuario) {
  if (!mongoose.isValidObjectId(id)) throw rechazo('La orden no existe.');
  const doc = await OrdenAlmacenProduccion.findById(id);
  if (!doc) throw rechazo('La orden no existe.');
  if (doc.estado === 'aprobado' || doc.descontado) throw rechazo('La orden ya está aprobada.');
  await anotarHistorialNuevo([doc]);
  doc.estado = 'aprobado';
  doc.aprobadoNombre = (usuario && (usuario.nombre || usuario.email)) || '';
  doc.aprobadoEn = new Date();
  doc.markModified('lineas');
  await doc.save();
  try {
    await aplicarEntregasProduccionPendientes();
  } catch (err) {
    doc.estado = 'no-aprobado';
    doc.aprobadoNombre = '';
    doc.aprobadoEn = null;
    await doc.save();
    throw err;
  }
}

async function listarEntregasAlmacen() {
  await aplicarEntregasProduccionPendientes();
  const docs = await OrdenAlmacenProduccion.find().sort({ creadoEn: -1 }).lean();
  await completarHistorialExistencia(docs.filter((doc) => doc.estado === 'aprobado' || doc.descontado === true));
  const ids = [...new Set(docs.flatMap((doc) => (doc.lineas || []).map((linea) => Number(linea.productoId)).filter(Boolean)))];
  const existencias = ids.length
    ? await ProductoStock.find({ odooId: { $in: ids } }).select('odooId existencia').lean()
    : [];
  const stock = new Map(existencias.map((producto) => [producto.odooId, Number(producto.existencia) || 0]));
  return docs.map((doc) => ({
    id: String(doc._id),
    sentido: 'almacen',
    creadoEn: doc.creadoEn || null,
    origen: doc.origen || '',
    referencia: doc.referencia || '',
    cliente: doc.cliente || '',
    titulo: doc.titulo || '',
    fechaVenta: doc.fechaVenta || null,
    fechaEntrega: doc.fechaEntrega || null,
    cantidad: Number(doc.cantidad) || 0,
    producto: doc.producto || '',
    devolucion: doc.devolucion === true,
    estado: doc.estado === 'aprobado' ? 'aprobado' : 'no-aprobado',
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
  recibidoDeAlmacen,
  aplicarEntregasReparacionPendientes,
  listarReposicionProduccion,
  componentesSeleccionados,
  crearEntregasAlmacen,
  aprobarEntregaAlmacen,
  listarEntregasAlmacen,
  comprasPorProducto,
};
