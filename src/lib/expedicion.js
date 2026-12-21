const { fold } = require('./texto');
const OrdenVenta = require('../models/OrdenVenta');
const Expedicion = require('../models/Expedicion');
const ProductoGenerico = require('../models/ProductoGenerico');
const DespieceGenerico = require('../models/DespieceGenerico');
const ProductoStock = require('../models/ProductoStock');
const { crearRemito } = require('./remito');

function productosDe(lineas) {
  return (lineas || [])
    .filter((linea) => linea && !linea.tipo && (linea.productoId || String(linea.producto || '').trim()))
    .map((linea) => ({
      lineaId: Number(linea.id) || null,
      productoId: Number(linea.productoId) || null,
      producto: String(linea.producto || '').trim(),
      detalle: String(linea.detalle || '').trim(),
      cantidad: Number(linea.cantidad) || 0,
    }));
}

function leerCantidadEntrega(valor) {
  const s = String(valor ?? '').trim();
  if (!s) return null;
  let limpio = s.replace(/\s/g, '');
  if (limpio.includes(',') && limpio.includes('.')) limpio = limpio.replace(/\./g, '').replace(',', '.');
  else if (limpio.includes(',')) limpio = limpio.replace(',', '.');
  const n = Number(limpio);
  if (!Number.isFinite(n) || n <= 0 || n > 1e6) return null;
  return Math.round(n * 1000) / 1000;
}

function entregadoDe(entregas, lineaId, productoId, hijo) {
  return (entregas || []).reduce((suma, item) => {
    if (Number(item.lineaId) !== Number(lineaId) || Boolean(item.hijo) !== Boolean(hijo)) return suma;
    if (hijo && Number(item.productoId) !== Number(productoId)) return suma;
    const signo = item.devolucion ? -1 : 1;
    return Math.round((suma + signo * (Number(item.cantidad) || 0)) * 1000) / 1000;
  }, 0);
}

function filaEntrega({ lineaId, productoId, producto, detalle, cantidad, hijo, generico, entregas }) {
  if (generico) {
    return {
      lineaId, productoId, producto, detalle, hijo: false, generico: true,
      cantidad: null, entregada: null, pendiente: null,
    };
  }
  const pedida = Math.round((Number(cantidad) || 0) * 1000) / 1000;
  const entregada = entregadoDe(entregas, lineaId, productoId, hijo);
  return {
    lineaId,
    productoId,
    producto,
    detalle,
    hijo: Boolean(hijo),
    generico: false,
    cantidad: pedida,
    entregada,
    pendiente: Math.max(0, Math.round((pedida - entregada) * 1000) / 1000),
  };
}

async function filasEntrega(expedicion) {
  const venta = await OrdenVenta.findOne({ odooId: expedicion.ventaId }).select('lineas').lean();
  const lineas = (venta && venta.lineas) || [];
  const genericos = await ProductoGenerico.find({}).select('productoId nombre').lean();
  const ids = new Set(genericos.map((item) => Number(item.productoId)).filter(Boolean));
  const nombres = new Set(genericos.map((item) => fold(item.nombre)).filter(Boolean));
  const despieces = await DespieceGenerico.find({ ventaId: expedicion.ventaId }).lean();
  const porLinea = new Map(despieces.map((doc) => [Number(doc.lineaId), doc.lineas || []]));
  const entregas = expedicion.entregas || [];
  const filas = [];
  const origen = lineas.length ? lineas : (expedicion.productos || []).map((linea) => ({
    id: linea.lineaId,
    productoId: linea.productoId,
    producto: linea.producto,
    detalle: linea.detalle,
    cantidad: linea.cantidad,
  }));
  origen.forEach((linea) => {
    if (!linea || linea.tipo) return;
    if (!linea.productoId && !String(linea.producto || '').trim()) return;
    const generico = ids.has(Number(linea.productoId)) || nombres.has(fold(linea.producto));
    filas.push(filaEntrega({
      lineaId: Number(linea.id) || null,
      productoId: Number(linea.productoId) || null,
      producto: linea.producto || '',
      detalle: linea.detalle || '',
      cantidad: linea.cantidad,
      generico,
      entregas,
    }));
    if (!generico) return;
    (porLinea.get(Number(linea.id)) || []).forEach((parte) => {
      filas.push(filaEntrega({
        lineaId: Number(linea.id) || null,
        productoId: Number(parte.productoId) || null,
        producto: parte.nombre || '',
        detalle: parte.descripcion || '',
        cantidad: parte.cantidad,
        hijo: true,
        entregas,
      }));
    });
  });
  return filas;
}

async function conExistencia(filas) {
  const ids = [...new Set(filas.filter((fila) => !fila.generico).map((fila) => Number(fila.productoId)).filter((id) => id > 0))];
  const stocks = ids.length
    ? await ProductoStock.find({ odooId: { $in: ids } }).select('odooId existencia').lean()
    : [];
  const porId = new Map(stocks.map((item) => [Number(item.odooId), Number(item.existencia) || 0]));
  return filas.map((fila) => ({
    ...fila,
    existencia: fila.generico || !Number(fila.productoId) ? null : (porId.get(Number(fila.productoId)) || 0),
  }));
}

async function entregarExpedicion(ventaId, body) {
  const doc = await Expedicion.findOne({ ventaId: Number(ventaId) });
  if (!doc) {
    const error = new Error('Esa orden de entrega no existe.');
    error.status = 404;
    throw error;
  }
  const filas = await filasEntrega(doc);
  const lineaId = Number(body.lineaId);
  const productoId = Number(body.productoId) || null;
  const hijo = body.hijo === '1' || body.hijo === 'on';
  const fila = filas.find((item) => item.lineaId === lineaId && Boolean(item.hijo) === hijo && (!hijo || item.productoId === productoId));
  const cantidad = leerCantidadEntrega(body.cantidad);
  if (!fila || fila.generico || fila.pendiente == null) {
    const error = new Error('Ese producto no se puede entregar.');
    error.status = 400;
    throw error;
  }
  if (cantidad == null) {
    const error = new Error('Indicá la cantidad a entregar.');
    error.status = 400;
    throw error;
  }
  if (cantidad - fila.pendiente > 0.0001) {
    const error = new Error('No podés entregar más que la cantidad pendiente.');
    error.status = 400;
    throw error;
  }
  const stock = productoId
    ? await ProductoStock.findOne({ odooId: productoId }).select('existencia').lean()
    : null;
  if (!stock || !(Number(stock.existencia) > 0)) {
    const error = new Error('No hay existencia para entregar.');
    error.status = 400;
    throw error;
  }
  await Expedicion.updateOne(
    { ventaId: Number(ventaId) },
    { $push: { entregas: { lineaId, productoId, hijo, cantidad, fecha: new Date() } } }
  );
  let numero = '';
  try {
    const remito = await crearRemito({
      empresa: doc.empresa === 'ec2' ? 'ec2' : 'ec',
      ventaId: Number(doc.ventaId),
      ventaNumero: doc.numero || '',
      cliente: doc.cliente || '',
      titulo: doc.titulo || '',
      vendedor: doc.vendedor || '',
      productos: [{
        productoId,
        producto: fila.producto || '',
        detalle: fila.detalle && fila.detalle !== fila.producto ? String(fila.detalle) : '',
        cantidad,
      }],
    });
    numero = remito && remito.numero ? remito.numero : '';
  } catch (err) {
    console.error('No se pudo crear el remito.');
  }
  return { cantidad, numero };
}

async function devolverExpedicion(ventaId, body) {
  const doc = await Expedicion.findOne({ ventaId: Number(ventaId) });
  if (!doc) {
    const error = new Error('Esa orden de entrega no existe.');
    error.status = 404;
    throw error;
  }
  const filas = await filasEntrega(doc);
  const lineaId = Number(body.lineaId);
  const productoId = Number(body.productoId) || null;
  const hijo = body.hijo === '1' || body.hijo === 'on';
  const fila = filas.find((item) => item.lineaId === lineaId && Boolean(item.hijo) === hijo && (!hijo || item.productoId === productoId));
  const cantidad = leerCantidadEntrega(body.cantidad);
  if (!fila || fila.generico || !fila.entregada) {
    const error = new Error('Ese producto no se puede devolver.');
    error.status = 400;
    throw error;
  }
  if (cantidad == null) {
    const error = new Error('Indicá la cantidad a devolver.');
    error.status = 400;
    throw error;
  }
  if (cantidad - fila.entregada > 0.0001) {
    const error = new Error('No podés devolver más que la cantidad entregada.');
    error.status = 400;
    throw error;
  }
  await Expedicion.updateOne(
    { ventaId: Number(ventaId) },
    { $push: { entregas: { lineaId, productoId, hijo, devolucion: true, cantidad, fecha: new Date() } } }
  );
  return cantidad;
}

function documentoDe(venta) {
  const productos = productosDe(venta.lineas);
  return {
    ventaId: Number(venta.odooId),
    numero: venta.numero || '',
    cliente: venta.cliente || '',
    titulo: venta.titulo || '',
    vendedor: venta.vendedor || '',
    empresa: venta.empresa === 'ec2' ? 'ec2' : 'ec',
    fecha: venta.fecha || null,
    entrega: venta.entrega || null,
    productos,
    texto: fold([
      venta.numero,
      venta.cliente,
      venta.titulo,
      venta.vendedor,
      ...productos.map((linea) => `${linea.producto} ${linea.detalle}`),
    ].filter(Boolean).join(' ')),
  };
}

async function registrarExpedicion(ventaId) {
  const venta = await OrdenVenta.findOne({ odooId: Number(ventaId), estado: 'sale' }).lean();
  if (!venta) return null;
  const doc = documentoDe(venta);
  await Expedicion.updateOne({ ventaId: doc.ventaId }, { $set: doc }, { upsert: true });
  return doc;
}

const ESTADOS_ENTREGA = {
  'por-completar': 'Por completar',
  parcial: 'Parcial',
  completado: 'Completado',
};

function estadoDeProductos(filas) {
  const utiles = filas.filter((fila) => !fila.generico && Number(fila.cantidad) > 0);
  if (!utiles.length || utiles.every((fila) => !fila.entregada)) return 'por-completar';
  if (utiles.every((fila) => fila.pendiente <= 0.0001)) return 'completado';
  return 'parcial';
}

function listoDe(filas, existenciaPorId) {
  const utiles = filas.filter((fila) => !fila.generico && Number(fila.cantidad) > 0);
  const usado = new Map();
  let listos = 0;
  utiles.forEach((fila) => {
    const pendiente = Number(fila.pendiente) || 0;
    if (pendiente <= 0.0001) {
      listos += 1;
      return;
    }
    const id = Number(fila.productoId);
    const queda = Math.round(((existenciaPorId.get(id) || 0) - (usado.get(id) || 0)) * 1000) / 1000;
    if (queda + 0.0001 >= pendiente) {
      listos += 1;
      usado.set(id, Math.round(((usado.get(id) || 0) + pendiente) * 1000) / 1000);
    }
  });
  let luz = '';
  let luzTexto = '';
  if (utiles.length) {
    if (listos <= 0) {
      luz = 'nada';
      luzTexto = 'Nada para despachar';
    } else if (listos >= utiles.length) {
      luz = 'ya';
      luzTexto = utiles.every((fila) => (Number(fila.pendiente) || 0) <= 0.0001)
        ? 'Completado'
        : 'Se puede despachar ya';
    } else {
      luz = 'parcial';
      luzTexto = 'Despacho parcial';
    }
  }
  return {
    listos,
    total: utiles.length,
    texto: utiles.length ? `${listos} de ${utiles.length}` : '—',
    luz,
    luzTexto,
  };
}

async function estadoEntregaDe(expedicion) {
  return estadoDeProductos(await filasEntrega(expedicion));
}

async function anotarExpediciones(filas) {
  const grupos = await Promise.all(filas.map((fila) => filasEntrega(fila)));
  const ids = [...new Set(grupos.flat().map((item) => Number(item.productoId)).filter((id) => id > 0))];
  const stocks = ids.length
    ? await ProductoStock.find({ odooId: { $in: ids } }).select('odooId existencia').lean()
    : [];
  const existenciaPorId = new Map(stocks.map((item) => [Number(item.odooId), Number(item.existencia) || 0]));
  filas.forEach((fila, indice) => {
    const productos = grupos[indice];
    const estado = estadoDeProductos(productos);
    fila.estadoEntrega = estado;
    fila.estadoEntregaEtiqueta = ESTADOS_ENTREGA[estado];
    fila.empresa = fila.empresa === 'ec2' ? 'ec2' : 'ec';
    const listo = listoDe(productos, existenciaPorId);
    fila.listoTexto = listo.texto;
    fila.listos = listo.listos;
    fila.listoLuz = listo.luz;
    fila.listoLuzTexto = listo.luzTexto;
  });
}

module.exports = {
  registrarExpedicion,
  filasEntrega,
  conExistencia,
  entregarExpedicion,
  devolverExpedicion,
  estadoEntregaDe,
  anotarExpediciones,
  listoDe,
  ESTADOS_ENTREGA,
};
