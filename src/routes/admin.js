const express = require('express');
const multer = require('multer');
const { requireAdmin, requireUser } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { avisar } = require('../lib/flash');
const { guardarClaveOdoo } = require('../lib/claveOdoo');
const { leerConfigSpmovil, guardarConfigSpmovil } = require('../lib/claveSpmovil');
const { guardarCargado } = require('../lib/usoGrok');
const { parsePrecio, formatPrecio } = require('../lib/format');
const { INDICES, leerIndices, guardarValores } = require('../lib/manoObra');
const { cotizacionOficial } = require('../lib/dolar');
const Ajuste = require('../models/Ajuste');
const PlantillaPdf = require('../models/PlantillaPdf');
const ProductoStock = require('../models/ProductoStock');
const ProductoGenerico = require('../models/ProductoGenerico');
const { buscarProductos } = require('../lib/stock');
const { terminosSugerencia, coincideProducto } = require('../lib/texto');
const { sesion, ejecutar, texto } = require('../lib/odoo');
const { extraerLogo } = require('../lib/logoPdf');
const { tickComprasKm, ordenesActuales } = require('../lib/comprasKm');

const CLAVE_DIA_KM = 'comprasKmDia';

function diaDelMes(valor) {
  const n = Number(String(valor ?? '').trim());
  if (!Number.isInteger(n) || n < 1 || n > 31) return null;
  return n;
}

const router = express.Router();
const CLAVE_PLANTILLA = 'cotizacion';

const subirPlantilla = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024 },
}).fields([
  { name: 'plantilla', maxCount: 1 },
  { name: 'logo', maxCount: 1 },
]);

function recibirPlantilla(req, res, next) {
  subirPlantilla(req, res, (err) => {
    if (!err) return next();
    avisar(req, 'error', err.code === 'LIMIT_FILE_SIZE' ? 'El archivo supera los 12 MB.' : 'No se pudo leer el archivo.');
    return res.redirect('/administrador/plantilla-cotizacion');
  });
}

router.get('/administrador/plantilla-cotizacion/logo', requireAdmin, asyncRoute(async (req, res) => {
  const plantilla = await PlantillaPdf.findOne({ clave: CLAVE_PLANTILLA }).select('logo logoTipo').lean();
  if (plantilla && plantilla.logo && plantilla.logo.length) {
    res.setHeader('Content-Type', plantilla.logoTipo || 'image/png');
    res.setHeader('Cache-Control', 'no-store');
    return res.send(Buffer.from(plantilla.logo.buffer || plantilla.logo));
  }
  return res.sendFile(require('path').join(__dirname, '../../assets/logo-cotizacion.png'));
}));

router.get('/administrador/plantilla-cotizacion/archivo', requireAdmin, asyncRoute(async (req, res) => {
  const plantilla = await PlantillaPdf.findOne({ clave: CLAVE_PLANTILLA }).select('pdf pdfNombre').lean();
  if (!plantilla || !plantilla.pdf || !plantilla.pdf.length) return res.redirect('/administrador/plantilla-cotizacion');
  const nombre = String(plantilla.pdfNombre || 'plantilla-cotizacion.pdf').replace(/[^\w.\- ()]/g, '');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${nombre || 'plantilla-cotizacion.pdf'}"`);
  return res.send(Buffer.from(plantilla.pdf.buffer || plantilla.pdf));
}));

router.get('/administrador/plantilla-cotizacion', requireAdmin, asyncRoute(async (req, res) => {
  const plantilla = await PlantillaPdf.findOne({ clave: CLAVE_PLANTILLA }).select('pdfNombre logo').lean();
  res.render('plantilla-cotizacion', {
    title: 'Plantilla de cotización',
    seccion: 'administrador',
    plantilla: {
      pdfNombre: plantilla && plantilla.pdfNombre ? plantilla.pdfNombre : '',
      tieneLogo: Boolean(plantilla && plantilla.logo && plantilla.logo.length),
    },
  });
}));

router.post('/administrador/plantilla-cotizacion', requireAdmin, recibirPlantilla, asyncRoute(async (req, res) => {
  const archivos = req.files || {};
  const pdf = archivos.plantilla && archivos.plantilla[0];
  const logo = archivos.logo && archivos.logo[0];
  if (!pdf && !logo) {
    avisar(req, 'error', 'Elegí un PDF o un logo.');
    return res.redirect('/administrador/plantilla-cotizacion');
  }
  const cambio = {};
  if (pdf) {
    if (pdf.mimetype !== 'application/pdf' && !/\.pdf$/i.test(pdf.originalname)) {
      avisar(req, 'error', 'La plantilla tiene que ser un PDF.');
      return res.redirect('/administrador/plantilla-cotizacion');
    }
    cambio.pdf = pdf.buffer;
    cambio.pdfNombre = pdf.originalname || 'plantilla.pdf';
    if (!logo) {
      const extraido = extraerLogo(pdf.buffer);
      if (extraido) {
        cambio.logo = extraido;
        cambio.logoTipo = 'image/png';
      }
    }
  }
  if (logo) {
    if (!/^image\/(png|jpeg)$/.test(logo.mimetype)) {
      avisar(req, 'error', 'El logo tiene que ser PNG o JPG.');
      return res.redirect('/administrador/plantilla-cotizacion');
    }
    cambio.logo = logo.buffer;
    cambio.logoTipo = logo.mimetype;
  }
  await PlantillaPdf.updateOne({ clave: CLAVE_PLANTILLA }, { $set: cambio }, { upsert: true });
  avisar(req, 'ok', 'Se guardó la plantilla. Imprimir ya usa este diseño.');
  return res.redirect('/administrador/plantilla-cotizacion');
}));

router.get('/administrador', requireAdmin, (req, res) => {
  res.render('administrador', { title: 'Sistemas', seccion: 'administrador' });
});

router.get('/administrador/indice', requireAdmin, (req, res) => {
  res.render('indice', { title: 'Índice', seccion: 'administrador' });
});

router.get('/administrador/automatizacion/compras-km', requireAdmin, asyncRoute(async (req, res) => {
  const ajuste = await Ajuste.findOne({ clave: CLAVE_DIA_KM }).select('valor').lean();
  const dia = diaDelMes(ajuste && ajuste.valor);
  const ordenes = await ordenesActuales();
  res.render('compras-km', {
    title: 'Compras KM',
    seccion: 'administrador',
    dia: dia || '',
    ordenes,
  });
}));

router.post('/administrador/automatizacion/compras-km', requireAdmin, asyncRoute(async (req, res) => {
  const dia = diaDelMes(req.body.dia);
  if (dia == null) {
    avisar(req, 'error', 'El día tiene que ser un número del 1 al 31.');
    return res.redirect('/administrador/automatizacion/compras-km');
  }
  await Ajuste.updateOne({ clave: CLAVE_DIA_KM }, { $set: { valor: String(dia) } }, { upsert: true });
  await tickComprasKm();
  avisar(req, 'ok', `Se fijó correctamente el día ${dia} de cada mes.`);
  return res.redirect('/administrador/automatizacion/compras-km');
}));

router.get('/administrador/indice/mano-de-obra', requireAdmin, asyncRoute(async (req, res) => {
  res.render('mano-de-obra', {
    title: 'Mano de obra',
    seccion: 'administrador',
    roles: INDICES,
    valores: await leerIndices(),
    dolar: await cotizacionOficial(),
  });
}));

router.get('/dolar', requireUser, asyncRoute(async (req, res) => {
  const dolar = await cotizacionOficial();
  if (!dolar) return res.status(503).json({ error: 'Sin cotización.' });
  return res.json({ venta: formatPrecio(dolar.venta), fecha: dolar.fecha || '' });
}));

router.get('/administrador/indice/mano-de-obra/dolar', requireAdmin, asyncRoute(async (req, res) => {
  const dolar = await cotizacionOficial();
  if (!dolar) return res.status(503).json({ error: 'Sin cotización.' });
  return res.json({ venta: formatPrecio(dolar.venta), fecha: dolar.fecha || '' });
}));

router.post('/administrador/indice/mano-de-obra', requireAdmin, asyncRoute(async (req, res) => {
  const valores = {};
  for (let i = 0; i < INDICES.length; i += 1) {
    const rol = INDICES[i];
    const crudo = String(req.body[rol.id] ?? '').trim();
    if (!crudo) continue;
    const valor = parsePrecio(crudo);
    if (valor == null) {
      avisar(req, 'error', `El precio de ${rol.etiqueta} no es válido.`);
      return res.redirect('/administrador/indice/mano-de-obra');
    }
    valores[rol.id] = valor;
  }
  if (!Object.keys(valores).length) {
    avisar(req, 'error', 'Escribí al menos un precio.');
    return res.redirect('/administrador/indice/mano-de-obra');
  }
  await guardarValores('indice', valores);
  avisar(req, 'ok', 'Se guardaron los precios de mano de obra.');
  return res.redirect('/administrador/indice/mano-de-obra');
}));

router.get('/administrador/indice/mano-de-obra/:rol', requireAdmin, asyncRoute(async (req, res) => {
  const rubro = INDICES.find((rol) => rol.id === req.params.rol);
  if (!rubro) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'El rubro no existe.' });
  }
  const valores = await leerIndices();
  return res.render('indice-rubro', {
    title: rubro.etiqueta,
    seccion: 'administrador',
    rubro: rubro.etiqueta,
    rol: rubro.id,
    valor: valores[rubro.id],
  });
}));

router.post('/administrador/indice/mano-de-obra/:rol', requireAdmin, asyncRoute(async (req, res) => {
  const rubro = INDICES.find((rol) => rol.id === req.params.rol);
  if (!rubro) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'El rubro no existe.' });
  }
  const valor = parsePrecio(req.body.valor);
  if (valor == null) {
    avisar(req, 'error', 'Escribí el valor hora.');
    return res.redirect(`/administrador/indice/mano-de-obra/${rubro.id}`);
  }
  await guardarValores('indice', { [rubro.id]: valor });
  avisar(req, 'ok', `Se guardó el valor hora de ${rubro.etiqueta}.`);
  return res.redirect(`/administrador/indice/mano-de-obra/${rubro.id}`);
}));

const GENERICOS_INICIALES = ['REPUESTO/S', 'REPARACION', 'EQUIPO/S'];
const CLAVE_GENERICOS = 'productosGenericosIniciales';

async function productoEnOdoo(id) {
  const uid = await sesion();
  const filas = await ejecutar(uid, 'product.product', 'read', [[id]], {
    fields: ['name', 'default_code', 'active'],
    context: { lang: 'es_419' },
  });
  const fila = filas && filas[0];
  if (!fila || fila.active === false) return null;
  return { odooId: fila.id, nombre: texto(fila.name), codigo: texto(fila.default_code) };
}

async function buscarGenericos(q) {
  const locales = (await buscarProductos(q)).map((producto) => ({
    id: producto.odooId,
    codigo: producto.codigo || '',
    nombre: producto.nombre || '',
  }));
  const terminos = terminosSugerencia(q);
  const principal = terminos && (terminos.find((item) => item.prefijo) || terminos[0]);
  const termino = principal ? principal.texto : String(q || '').trim();
  if (termino.length < 2) return locales;
  const vistos = new Set(locales.map((producto) => producto.id));
  try {
    const uid = await sesion();
    const operador = principal && principal.prefijo ? '=ilike' : 'ilike';
    const valor = principal && principal.prefijo ? `${termino}%` : termino;
    const filas = await ejecutar(uid, 'product.product', 'search_read', [[
      ['active', '=', true],
      '|',
      ['name', operador, valor],
      ['default_code', operador, valor],
    ]], {
      fields: ['name', 'default_code'],
      limit: terminos ? 40 : 12,
      context: { lang: 'es_419' },
    });
    filas.forEach((fila) => {
      if (vistos.has(fila.id)) return;
      if (terminos && !coincideProducto(texto(fila.default_code), texto(fila.name), terminos)) return;
      vistos.add(fila.id);
      locales.push({ id: fila.id, codigo: texto(fila.default_code), nombre: texto(fila.name) });
    });
  } catch (err) { /* el catálogo local sigue disponible */ }
  return locales.slice(0, 12);
}

async function asegurarGenericosIniciales() {
  const marca = await Ajuste.findOne({ clave: CLAVE_GENERICOS }).select('_id').lean();
  if (marca) return;
  let filas = [];
  try {
    const uid = await sesion();
    filas = await ejecutar(uid, 'product.product', 'search_read', [[
      ['name', 'in', GENERICOS_INICIALES],
      ['active', '=', true],
    ]], {
      fields: ['name'],
      limit: 10,
      context: { lang: 'es_419' },
    });
  } catch (err) {
    return;
  }
  const porNombre = new Map(filas.map((fila) => [texto(fila.name).toUpperCase(), fila]));
  const faltan = GENERICOS_INICIALES.filter((nombre) => !porNombre.has(nombre.toUpperCase()));
  for (const nombre of GENERICOS_INICIALES) {
    const fila = porNombre.get(nombre.toUpperCase());
    if (!fila) continue;
    await ProductoGenerico.updateOne(
      { productoId: fila.id },
      { $setOnInsert: { productoId: fila.id, nombre: texto(fila.name) } },
      { upsert: true }
    );
  }
  if (!faltan.length) await Ajuste.create({ clave: CLAVE_GENERICOS, valor: '1' });
}

router.get('/administrador/productos-genericos/buscar', requireAdmin, asyncRoute(async (req, res) => {
  res.json(await buscarGenericos(req.query.q));
}));

router.post('/administrador/productos-genericos/:id/borrar', requireAdmin, asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  const borrado = id ? await ProductoGenerico.findOneAndDelete({ productoId: id }).lean() : null;
  avisar(req, borrado ? 'ok' : 'error', borrado ? `Se quitó ${borrado.nombre || 'el producto'}.` : 'Ese producto no está en la lista.');
  res.redirect('/administrador/productos-genericos');
}));

router.post('/administrador/productos-genericos', requireAdmin, asyncRoute(async (req, res) => {
  const id = Number(req.body && req.body.productoId);
  if (!id) {
    avisar(req, 'error', 'Elegí un producto de la lista.');
    return res.redirect('/administrador/productos-genericos');
  }
  let producto = await ProductoStock.findOne({ odooId: id, activo: { $ne: false } }).select('odooId nombre').lean();
  if (!producto) {
    try {
      producto = await productoEnOdoo(id);
    } catch (err) {
      producto = null;
    }
  }
  if (!producto) {
    avisar(req, 'error', 'Ese producto no está en el catálogo.');
    return res.redirect('/administrador/productos-genericos');
  }
  const ya = await ProductoGenerico.findOne({ productoId: id }).select('_id').lean();
  if (ya) {
    avisar(req, 'error', `${producto.nombre} ya está en productos genéricos.`);
    return res.redirect('/administrador/productos-genericos');
  }
  await ProductoGenerico.create({ productoId: producto.odooId, nombre: producto.nombre });
  avisar(req, 'ok', `Se agregó ${producto.nombre}.`);
  return res.redirect('/administrador/productos-genericos');
}));

router.get('/administrador/productos-genericos', requireAdmin, asyncRoute(async (req, res) => {
  await asegurarGenericosIniciales();
  const productos = await ProductoGenerico.find({}).sort({ nombre: 1, productoId: 1 }).lean();
  res.render('productos-genericos', {
    title: 'Productos genéricos',
    seccion: 'administrador',
    productos,
  });
}));

router.get('/administrador/spmovil', requireAdmin, asyncRoute(async (req, res) => {
  const config = await leerConfigSpmovil();
  res.render('api-spmovil', {
    title: 'API SPmovil',
    seccion: 'administrador',
    origen: `${req.protocol}://${req.get('host')}`,
    ...config,
  });
}));

router.post('/administrador/spmovil', requireAdmin, asyncRoute(async (req, res) => {
  try {
    const resultado = await guardarConfigSpmovil({
      activa: req.body.activa === '1' || req.body.activa === 'on',
      modelo: req.body.modelo,
      clave: req.body.clave,
    });
    await guardarCargado(req.body.cargado);
    avisar(req, 'ok', resultado.tieneClave
      ? 'Se guardó. La clave de Grok quedó cargada.'
      : 'Se guardó el acceso, pero no hay clave de Grok. Pegala y guardá de nuevo.');
  } catch (err) {
    avisar(req, 'error', err.status ? err.message : 'No se pudo guardar API SPmovil.');
    return res.redirect('/administrador/spmovil');
  }
  return res.redirect('/administrador/spmovil');
}));

router.get('/administrador/colppy', requireAdmin, asyncRoute(async (req, res) => {
  const { estadoColppy, probarConexion } = require('../lib/colppy');
  const estado = await estadoColppy();
  let empresas = [];
  let error = '';
  if (estado.listas) {
    try {
      empresas = await probarConexion();
    } catch (err) {
      error = err.message || 'No se pudo entrar a Colppy.';
    }
  }
  res.render('api-colppy', {
    title: 'API Colppy',
    seccion: 'administrador',
    ...estado,
    empresas,
    error,
    ok: req.query.ok === '1' ? 'Datos de Colppy guardados.' : '',
  });
}));

router.post('/administrador/colppy', requireAdmin, asyncRoute(async (req, res) => {
  const { estadoColppy, guardarCredenciales, probarConexion, sincronizarColppy } = require('../lib/colppy');
  const { enlazarGastosColppy } = require('../lib/enlaceColppy');
  try {
    await guardarCredenciales({
      authUsuario: req.body.authUsuario,
      authClave: req.body.authClave,
      usuario: req.body.usuario,
      clave: req.body.clave,
    });
    await probarConexion();
    await sincronizarColppy({ forzar: true });
    await enlazarGastosColppy();
    return res.redirect('/administrador/colppy?ok=1');
  } catch (err) {
    const estado = await estadoColppy();
    return res.status(400).render('api-colppy', {
      title: 'API Colppy',
      seccion: 'administrador',
      ...estado,
      empresas: [],
      error: err.message || 'No se pudieron guardar los datos.',
      ok: '',
    });
  }
}));

router.get('/administrador/odoo', requireAdmin, (req, res) => {
  res.render('api-odoo', { title: 'Api Odoo', seccion: 'administrador' });
});

router.post('/administrador/odoo', requireAdmin, asyncRoute(async (req, res) => {
  try {
    await guardarClaveOdoo(req.body.clave);
  } catch (err) {
    avisar(req, 'error', err.status ? err.message : 'No se pudo guardar la clave de API.');
    return res.redirect('/administrador/odoo');
  }
  avisar(req, 'ok', 'Se guardó la clave de API de Odoo.');
  return res.redirect('/administrador/odoo');
}));

module.exports = router;
module.exports.asegurarGenericosIniciales = asegurarGenericosIniciales;
