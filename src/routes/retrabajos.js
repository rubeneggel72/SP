const express = require('express');
const mongoose = require('mongoose');
const { requireSeccion } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { avisar } = require('../lib/flash');
const { pageNum, paginar } = require('../lib/paginacion');
const { fold, terminosBusqueda, coincideBusqueda } = require('../lib/texto');
const { formatDia, formatCantidad } = require('../lib/format');
const { buscarProductos, ajustarExistenciaOdoo } = require('../lib/stock');
const { crearOrdenFabricacion, agregarMaterialOrden, borrarOrdenFabricacion } = require('../lib/manufactura');
const { volverConDestino, renderElegirProductos } = require('../lib/elegirProductos');
const { enConfeccion, manufacturasDe, restaurarStockRetrabajo } = require('../lib/retrabajos');
const OrdenRetrabajo = require('../models/OrdenRetrabajo');
const OrdenManufactura = require('../models/OrdenManufactura');
const ProductoStock = require('../models/ProductoStock');

const router = express.Router();
const PAGE_SIZE = 20;
const ver = requireSeccion('ingenieria');

function idValido(valor) {
  return mongoose.isValidObjectId(valor) ? String(valor) : '';
}

function textoOrden(orden) {
  const productos = (orden.lineas || []).map((linea) => [linea.codigo, linea.nombre].join(' ')).join(' ');
  const manufacturas = manufacturasDe(orden).map((item) => item.referencia).join(' ');
  return fold([orden.numero, orden.descripcion, orden.manufacturaRef, manufacturas, productos].join(' '));
}

function cantidadDe(valor) {
  const limpio = String(valor || '').trim().replace(/\s/g, '').replace(',', '.');
  const n = Number(limpio);
  if (!Number.isFinite(n) || n <= 0 || n > 1e6) return null;
  return Math.round(n * 1000) / 1000;
}

function origenDe(orden, linea) {
  return `${orden.numero} · Retrabajo - ${linea.nombre || 'producto'}`;
}

async function siguienteNumero() {
  const ultima = await OrdenRetrabajo.findOne({}).sort({ secuencia: -1 }).select('secuencia').lean();
  const secuencia = (ultima && ultima.secuencia ? ultima.secuencia : 0) + 1;
  return { secuencia, numero: `RT-${String(secuencia).padStart(4, '0')}` };
}

async function lineasDe(body) {
  const ids = [].concat(body.productoId || []);
  const cantidades = [].concat(body.cantidad || []);
  const juntas = new Map();
  for (let i = 0; i < ids.length; i += 1) {
    const productoId = Number(ids[i]);
    if (!productoId) continue;
    const cantidad = cantidadDe(cantidades[i]);
    if (cantidad == null) throw new Error('La cantidad de cada producto tiene que ser mayor que cero.');
    juntas.set(productoId, Math.round(((juntas.get(productoId) || 0) + cantidad) * 1000) / 1000);
  }
  const productos = await ProductoStock.find({ odooId: { $in: [...juntas.keys()] }, activo: { $ne: false } })
    .select('odooId codigo nombre unidad existencia')
    .lean();
  const porId = new Map(productos.map((producto) => [producto.odooId, producto]));
  const lineas = [];
  for (const [productoId, cantidad] of juntas) {
    const producto = porId.get(productoId);
    if (!producto) throw new Error('Hay un producto que no está en el catálogo.');
    lineas.push({
      productoId,
      codigo: producto.codigo || '',
      nombre: producto.nombre || '',
      unidad: producto.unidad || '',
      cantidad,
      existencia: Number(producto.existencia) || 0,
    });
  }
  return lineas;
}

async function guardarConfeccion(orden, body) {
  if (!enConfeccion(orden.estado)) throw new Error('Esta orden de retrabajo ya está aprobada.');
  const lineas = await lineasDe(body);
  orden.estado = 'confeccion';
  orden.descripcion = String(body.descripcion || '').trim();
  orden.lineas = lineas.map(({ existencia, ...linea }) => linea);
  orden.texto = textoOrden(orden);
  await orden.save();
  return lineas;
}

async function linksManufactura(orden) {
  const ids = manufacturasDe(orden).map((item) => Number(item.odooId)).filter(Boolean);
  if (!ids.length) return [];
  const mos = await OrdenManufactura.find({ odooId: { $in: ids } }).select('_id odooId referencia').lean();
  const porOdoo = new Map(mos.map((mo) => [mo.odooId, mo]));
  return manufacturasDe(orden).map((item) => {
    const mo = porOdoo.get(Number(item.odooId));
    return {
      referencia: item.referencia || (mo && mo.referencia) || '',
      id: mo ? String(mo._id) : '',
      nombre: item.nombre || '',
    };
  });
}

router.get('/ingenieria/retrabajos', ver, asyncRoute(async (req, res) => {
  const q = String(req.query.q || '').trim();
  const ordenes = await OrdenRetrabajo.find({}).sort({ secuencia: -1 }).lean();
  const terminos = terminosBusqueda(q);
  const filtradas = terminos.length
    ? ordenes.filter((orden) => coincideBusqueda(orden.texto || textoOrden(orden), terminos))
    : ordenes;
  const total = filtradas.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = filtradas.slice((pagina - 1) * PAGE_SIZE, pagina * PAGE_SIZE).map((orden) => ({
    id: String(orden._id),
    numero: orden.numero,
    fecha: formatDia(orden.createdAt),
    descripcion: orden.descripcion || '',
    productos: (orden.lineas || []).map((linea) => linea.nombre).filter(Boolean).join(', '),
    estado: orden.estado === 'aprobada' ? 'Aprobada' : 'Confección',
    manufactura: manufacturasDe(orden).map((item) => item.referencia).filter(Boolean).join(', ') || orden.manufacturaRef || '',
  }));
  res.render('retrabajos', {
    title: 'Órdenes de retrabajo',
    seccion: 'ingenieria',
    filas,
    q,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q),
    claseCuerpo: 'lista-fit',
  });
}));

router.post('/ingenieria/retrabajos', ver, asyncRoute(async (req, res) => {
  const { secuencia, numero } = await siguienteNumero();
  const orden = await OrdenRetrabajo.create({
    secuencia,
    numero,
    estado: 'confeccion',
    descripcion: '',
    lineas: [],
    texto: fold(numero),
  });
  res.redirect(`/ingenieria/retrabajos/${orden._id}`);
}));

router.get('/ingenieria/retrabajos/productos', ver, asyncRoute(async (req, res) => {
  const productos = await buscarProductos(req.query.q);
  res.json(productos.map((producto) => ({
    id: producto.odooId,
    codigo: producto.codigo,
    nombre: producto.nombre,
    unidad: producto.unidad,
  })));
}));

router.get('/ingenieria/retrabajos/elegir-productos', ver, asyncRoute(async (req, res) => {
  const volver = volverConDestino(
    req.query.volver,
    (ruta) => /^\/ingenieria\/retrabajos\/[a-f0-9]{24}$/i.test(ruta),
    '/ingenieria/retrabajos',
  );
  return renderElegirProductos(req, res, {
    seccion: 'ingenieria',
    accion: '/ingenieria/retrabajos/elegir-productos',
    volver,
    filtro: { activo: { $ne: false } },
  });
}));

router.get('/ingenieria/retrabajos/:id', ver, asyncRoute(async (req, res) => {
  const id = idValido(req.params.id);
  const orden = id ? await OrdenRetrabajo.findById(id).lean() : null;
  if (!orden) {
    avisar(req, 'error', 'No encontré esa orden de retrabajo.');
    return res.redirect('/ingenieria/retrabajos');
  }
  const manufacturas = await linksManufactura(orden);
  res.render('retrabajo', {
    title: orden.numero,
    seccion: 'ingenieria',
    orden: {
      id: String(orden._id),
      numero: orden.numero,
      estado: orden.estado === 'aprobada' ? 'aprobada' : 'confeccion',
      descripcion: orden.descripcion || '',
      editable: enConfeccion(orden.estado),
      manufacturas,
      lineas: (orden.lineas || []).map((linea) => ({
        productoId: linea.productoId,
        codigo: linea.codigo || '',
        nombre: linea.nombre || '',
        unidad: linea.unidad || '',
        cantidad: formatCantidad(linea.cantidad),
      })),
    },
  });
}));

router.post('/ingenieria/retrabajos/:id/guardar', ver, asyncRoute(async (req, res) => {
  const id = idValido(req.params.id);
  const orden = id ? await OrdenRetrabajo.findById(id) : null;
  if (!orden) {
    avisar(req, 'error', 'No encontré esa orden de retrabajo.');
    return res.redirect('/ingenieria/retrabajos');
  }
  try {
    await guardarConfeccion(orden, req.body);
    avisar(req, 'ok', 'Orden de retrabajo guardada.');
  } catch (err) {
    avisar(req, 'error', err.message || 'No se pudo guardar.');
  }
  res.redirect(`/ingenieria/retrabajos/${orden._id}`);
}));

router.post('/ingenieria/retrabajos/:id/aprobar', ver, asyncRoute(async (req, res) => {
  const id = idValido(req.params.id);
  const orden = id ? await OrdenRetrabajo.findById(id) : null;
  if (!orden) {
    avisar(req, 'error', 'No encontré esa orden de retrabajo.');
    return res.redirect('/ingenieria/retrabajos');
  }
  if (orden.estado === 'aprobada') {
    avisar(req, 'error', 'Esta orden de retrabajo ya está aprobada.');
    return res.redirect(`/ingenieria/retrabajos/${orden._id}`);
  }
  const creadas = [];
  const descontados = [];
  try {
    const lineas = await guardarConfeccion(orden, req.body);
    if (!lineas.length) throw new Error('Agregá al menos un producto antes de aprobar.');
    for (const linea of lineas) {
      if (linea.existencia + 0.0001 < linea.cantidad) {
        throw new Error(`No hay existencia suficiente de ${linea.nombre || 'un producto'}.`);
      }
    }
    const manufacturas = [];
    for (const linea of lineas) {
      const creada = await crearOrdenFabricacion({
        productoId: linea.productoId,
        cantidad: linea.cantidad,
        origen: origenDe(orden, linea),
        equipo: false,
        productoTexto: linea.nombre,
        cliente: '',
        titulo: `Retrabajo - ${linea.nombre}`,
      });
      creadas.push(creada.odooId);
      await agregarMaterialOrden(creada.odooId, linea.productoId, linea.cantidad);
      await ajustarExistenciaOdoo(linea.productoId, -linea.cantidad);
      descontados.push({ productoId: linea.productoId, cantidad: linea.cantidad });
      manufacturas.push({
        productoId: linea.productoId,
        nombre: linea.nombre || '',
        cantidad: linea.cantidad,
        odooId: creada.odooId,
        referencia: creada.referencia || '',
        descontado: true,
        cantidadDevuelta: 0,
      });
    }
    orden.estado = 'aprobada';
    orden.manufacturas = manufacturas;
    orden.manufacturaOdooId = manufacturas[0] ? manufacturas[0].odooId : null;
    orden.manufacturaRef = manufacturas.map((item) => item.referencia).filter(Boolean).join(', ');
    orden.texto = textoOrden(orden);
    await orden.save();
    avisar(req, 'ok', `Orden aprobada. Se descontó el stock y se creó ${manufacturas.length === 1 ? 'la orden de manufactura' : 'las órdenes de manufactura'} ${orden.manufacturaRef || ''}.`.trim());
  } catch (err) {
    for (const item of descontados) {
      try { await ajustarExistenciaOdoo(item.productoId, item.cantidad); } catch (volverErr) { /* el stock quedó descontado */ }
    }
    for (const odooId of creadas) {
      try { await borrarOrdenFabricacion(odooId); } catch (borrarErr) { /* la orden de manufactura quedó creada */ }
    }
    avisar(req, 'error', err.message || 'No se pudo aprobar la orden de retrabajo.');
  }
  res.redirect(`/ingenieria/retrabajos/${orden._id}`);
}));

router.post('/ingenieria/retrabajos/:id/borrar', ver, asyncRoute(async (req, res) => {
  const id = idValido(req.params.id);
  const orden = id ? await OrdenRetrabajo.findById(id) : null;
  if (!orden) {
    avisar(req, 'error', 'No encontré esa orden de retrabajo.');
    return res.redirect('/ingenieria/retrabajos');
  }
  try {
    for (const item of manufacturasDe(orden)) {
      if (item.odooId) await borrarOrdenFabricacion(item.odooId);
    }
    if (orden.estado === 'aprobada') await restaurarStockRetrabajo(orden);
    await orden.deleteOne();
    avisar(req, 'ok', `${orden.numero} borrada.`);
    return res.redirect('/ingenieria/retrabajos');
  } catch (err) {
    avisar(req, 'error', err.message || 'No se pudo borrar la orden de retrabajo.');
    return res.redirect(`/ingenieria/retrabajos/${orden._id}`);
  }
}));

module.exports = router;
