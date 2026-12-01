const express = require('express');
const mongoose = require('mongoose');
const Quote = require('../models/Quote');
const Product = require('../models/Product');
const { requireUser, quiereJson, veTodas } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { avisar } = require('../lib/flash');
const { filtroProductos } = require('../lib/texto');
const { pageNum, paginar } = require('../lib/paginacion');
const { clip, parsePrecio, parseCantidad } = require('../lib/format');
const { generarPdf, archivoPdf } = require('../lib/pdf');
const { armarDescripcion } = require('../lib/descripcion');
const { enviarCotizacion } = require('../lib/odoo');

const PAGE_SIZE = 12;
const LIST_SIZE = 20;
const router = express.Router();

async function cargar(req, id) {
  if (!mongoose.isValidObjectId(id)) return null;
  const quote = await Quote.findById(id).populate('usuario', 'email');
  if (!quote) return null;
  const uid = quote.usuario ? String(quote.usuario._id) : '';
  if (!veTodas(req.session.user) && uid !== req.session.user.id) return null;
  return quote;
}

function denegada(req, res) {
  const mensaje = 'La cotización no existe o no tenés acceso.';
  if (quiereJson(req)) return res.status(404).json({ error: mensaje });
  return res.status(404).render('error', { title: 'No encontrado', mensaje });
}

function itemJson(item) {
  return {
    id: String(item._id),
    cantidad: item.cantidad,
    precioVenta: item.precioVenta == null ? null : item.precioVenta,
    modelo: item.modelo || '',
    nombre: item.nombre || '',
    familia: item.familia || '',
    precioEst: item.precioEst == null ? null : item.precioEst,
    descripcion: item.descripcion || '',
  };
}

router.get('/cotizaciones', requireUser, asyncRoute(async (req, res) => {
  const filtro = veTodas(req.session.user) ? {} : { usuario: req.session.user.id };
  const total = await Quote.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / LIST_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const cotizaciones = await Quote.find(filtro)
    .select('titulo numero cliente usuario createdAt')
    .populate('usuario', 'email')
    .sort({ createdAt: -1 })
    .skip((pagina - 1) * LIST_SIZE)
    .limit(LIST_SIZE)
    .lean();
  res.render('cotizaciones', {
    title: 'Cotizaciones',
    seccion: 'cotizaciones',
    cotizaciones,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, ''),
  });
}));

router.post('/cotizaciones', requireUser, asyncRoute(async (req, res) => {
  const quote = await Quote.create({
    titulo: 'Nueva cotización',
    numero: '',
    cliente: '',
    nota: '',
    usuario: req.session.user.id,
    items: [],
  });
  res.redirect(`/cotizaciones/${quote._id}`);
}));

router.get('/cotizaciones/:id/pdf', requireUser, asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return denegada(req, res);
  const pdf = await generarPdf(quote);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${archivoPdf(quote.titulo)}"`);
  res.send(pdf);
}));

router.get('/cotizaciones/:id/buscar', requireUser, asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return denegada(req, res);
  const q = String(req.query.q || '');
  const filtro = filtroProductos(q);
  const total = await Product.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const productos = await Product.find(filtro)
    .sort({ nombre: 1, modelo: 1, codigo: 1 })
    .skip((pagina - 1) * PAGE_SIZE)
    .limit(PAGE_SIZE)
    .select('codigo modelo nombre familia precioEst')
    .lean();
  res.render('buscar', {
    title: 'Agregar producto',
    simple: true,
    encabezado: quote.titulo || 'Cotización',
    quote,
    q,
    total,
    pagina,
    paginas,
    productos,
    paginacion: paginar(pagina, paginas, q),
  });
}));

router.post('/cotizaciones/:id/items', requireUser, asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return denegada(req, res);
  if (!mongoose.isValidObjectId(req.body.productoId)) {
    return res.status(400).json({ error: 'Producto inválido.' });
  }
  const product = await Product.findById(req.body.productoId).lean();
  if (!product) return res.status(404).json({ error: 'El producto no está en el catálogo.' });
  quote.items.push({
    producto: product._id,
    cantidad: 1,
    precioVenta: null,
    modelo: product.modelo || '',
    nombre: product.nombre || '',
    familia: product.familia || '',
    precioEst: product.precioEst == null ? null : product.precioEst,
    descripcion: armarDescripcion(product.campos, product.nombre),
  });
  await quote.save();
  const item = quote.items[quote.items.length - 1];
  res.json({ item: itemJson(item) });
}));

router.delete('/cotizaciones/:id/items/:itemId', requireUser, asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return denegada(req, res);
  const item = quote.items.id(req.params.itemId);
  if (!item) return res.status(404).json({ error: 'El ítem no está en la cotización.' });
  quote.items.pull(req.params.itemId);
  await quote.save();
  res.json({ ok: true });
}));

router.post('/cotizaciones/:id/guardar', requireUser, asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return denegada(req, res);
  const titulo = clip(req.body.titulo, 300) || 'Sin título';
  const numero = String(req.body.numero || '').trim().toUpperCase();
  const cliente = clip(req.body.cliente, 300);
  const nota = clip(req.body.nota, 5000);
  if (numero && !/^S\d{5}$/.test(numero)) {
    const mensaje = 'El número de cotización tiene que tener el formato S00025.';
    if (quiereJson(req)) return res.status(400).json({ error: mensaje });
    avisar(req, 'error', mensaje);
    return res.redirect(`/cotizaciones/${quote._id}`);
  }
  const fresh = await Quote.findById(quote._id);
  if (!fresh) return denegada(req, res);
  fresh.titulo = titulo;
  fresh.numero = numero;
  fresh.cliente = cliente;
  fresh.nota = nota;
  const porId = new Map(fresh.items.map((item) => [String(item._id), item]));
  const ordenados = [];
  const items = Array.isArray(req.body.items) ? req.body.items : [];
  for (const row of items) {
    if (!row || !mongoose.isValidObjectId(row.id)) continue;
    const sub = porId.get(String(row.id));
    if (!sub) continue;
    sub.cantidad = parseCantidad(row.cantidad);
    sub.precioVenta = parsePrecio(row.precioVenta);
    ordenados.push(sub.toObject());
    porId.delete(String(row.id));
  }
  for (const sub of porId.values()) ordenados.push(sub.toObject());
  fresh.items = ordenados;
  fresh.markModified('items');
  await fresh.save();
  if (quiereJson(req)) return res.json({ ok: true });
  avisar(req, 'ok', 'Cotización guardada.');
  res.redirect(`/cotizaciones/${quote._id}`);
}));

router.post('/cotizaciones/:id/odoo', requireUser, asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return denegada(req, res);
  try {
    const modo = String(req.body.modo || '');
    const resultado = await enviarCotizacion(quote, modo);
    const cambios = { odooId: resultado.id, odooNombre: resultado.nombre };
    if (resultado.cliente) cambios.cliente = clip(resultado.cliente, 300);
    if (resultado.titulo) cambios.titulo = clip(resultado.titulo, 300);
    await Quote.updateOne({ _id: quote._id }, { $set: cambios });
    const mensaje = resultado.mensaje;
    if (quiereJson(req)) {
      return res.json({
        ok: true,
        mensaje,
        nombre: resultado.nombre,
        cliente: cambios.cliente || '',
        titulo: cambios.titulo || '',
      });
    }
    avisar(req, 'ok', mensaje);
    return res.redirect(`/cotizaciones/${quote._id}`);
  } catch (err) {
    if (!err.status) console.error(err);
    const mensaje = err.status ? err.message : 'No se pudo enviar la cotización a Odoo.';
    if (quiereJson(req)) return res.status(err.status || 500).json({ error: mensaje });
    avisar(req, 'error', mensaje);
    return res.redirect(`/cotizaciones/${quote._id}`);
  }
}));

router.post('/cotizaciones/:id/borrar', requireUser, asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return denegada(req, res);
  await quote.deleteOne();
  avisar(req, 'ok', 'Cotización borrada.');
  res.redirect('/cotizaciones');
}));

router.get('/cotizaciones/:id', requireUser, asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return denegada(req, res);
  res.render('cotizacion', { title: quote.titulo || 'Cotización', seccion: 'cotizaciones', quote });
}));

module.exports = router;
