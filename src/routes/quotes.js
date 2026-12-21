const express = require('express');
const mongoose = require('mongoose');
const Quote = require('../models/Quote');
const Product = require('../models/Product');
const User = require('../models/User');
const { estadoSesion } = require('../lib/botWhatsappSesion');
const { enviarDocumento, enviarTexto } = require('../lib/botWhatsappApi');
const { guardarMensajeBot, telefonoDeUsuario } = require('../lib/botWhatsapp');
const { requireSeccion, quiereJson, veTodas } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { avisar } = require('../lib/flash');
const { filtroProductos } = require('../lib/texto');
const { pageNum, paginar } = require('../lib/paginacion');
const { clip, parsePrecio, parseCantidad } = require('../lib/format');
const { generarPdf, archivoPdf } = require('../lib/pdf');
const { armarDescripcion, factoresMontaje, unidadesMontaje } = require('../lib/descripcion');
const { valorIndice, leerIndices } = require('../lib/manoObra');
const { sincronizarElectricos, lineaJson, tarifaPublica, sumaMoTendido, sumaCampo } = require('../lib/electricos');
const {
  sincronizarSensores,
  lineaJson: lineaSensorJson,
  tarifaSensor,
  referenciasDe,
  claveSensor,
  sumaMoTendido: sumaMoTendidoSensores,
  sumaCampo: sumaCampoSensores,
  aportesFijos,
} = require('../lib/sensores');
const Tablero = require('../models/Tablero');
const Sensor = require('../models/Sensor');
const { enviarCotizacion } = require('../lib/odoo');
const { crearDesdePrecotizacion, vendedorPorNombre } = require('../lib/precotizacionVenta');
const { fotoCotizacion, anotar, registrarDiferencias, listar } = require('../lib/actividadCotizacion');
const { listarAdjuntosLocales, subirAdjuntoLocal, bajarAdjuntoLocal, borrarAdjuntoLocal, borrarAdjuntosLocales, enviarAdjunto } = require('../lib/adjuntos');
const { recibirAdjunto } = require('../lib/subirAdjunto');

const CODIGOS_AUTO = {
  'montaje-mecanico': 'EC-001854',
  'montaje-electrico': 'EC-001855',
  'cables-montaje': 'EC-001861',
  'tableros-potencia': 'EC-001856',
  plc: 'EC-001857',
  'tablero-hmi': 'EC-001858',
  scada: 'EC-001859',
  'cero-velocidad': 'EC-001860',
};
const FLAGS_AUTO = {
  'montaje-mecanico': 'montajeMecanico',
  'montaje-electrico': 'montajeElectrico',
  'cables-montaje': 'cablesMontaje',
  'tableros-potencia': 'tablerosPotencia',
  plc: 'plc',
  'tablero-hmi': 'tableroHmi',
  scada: 'scada',
  'cero-velocidad': 'ceroVelocidad',
};
const PAGE_SIZE = 12;
const LIST_SIZE = 20;
const router = express.Router();

async function cargar(req, id) {
  if (!mongoose.isValidObjectId(id)) return null;
  const quote = await Quote.findById(id).populate('usuario', 'email');
  if (!quote) return null;
  const uid = quote.usuario ? String(quote.usuario._id) : '';
  if (!veTodas(req.session.user) && uid !== req.session.user.id) return null;
  await refrescarItems(quote);
  if ((await sincronizarCableado(quote)).cambio) await quote.save();
  return quote;
}

async function sincronizarCableado(quote, edicionesElec, edicionesSen) {
  const ids = quote.items.map((item) => item.producto).filter(Boolean);
  const [tableros, catalogo, productos] = await Promise.all([
    Tablero.find().select('campos').lean(),
    Sensor.find().select('campos').lean(),
    Product.find({ _id: { $in: ids } }).select('campos').lean(),
  ]);
  const cambioElec = sincronizarElectricos(quote, tableros, edicionesElec);
  const cambioSen = sincronizarSensores(quote, productos, catalogo, edicionesSen);
  return { tableros, catalogo, cambio: !!(cambioElec || cambioSen) };
}

function edicionesSensores(lista) {
  if (!Array.isArray(lista)) return null;
  return lista.map((row) => {
    const largo = parsePrecio(row && row.largoCable);
    return {
      item: String(row && row.item || ''),
      orden: Number(row && row.orden) || 0,
      cantidad: parseCantidad(row && row.cantidad),
      largoCable: largo == null ? 40 : largo,
      cantCables: parsePrecio(row && row.cantCables),
    };
  });
}

function edicionesElectricas(lista) {
  if (!Array.isArray(lista)) return null;
  return lista.map((row) => ({
    item: String(row && row.item || ''),
    orden: Number(row && row.orden) || 0,
    manual: !!(row && (row.manual === true || row.manual === '1' || row.manual === 'true')),
    nombre: clip(row && row.nombre, 200),
    potencia: clip(row && row.potencia, 40),
    cantidad: parseCantidad(row && row.cantidad),
    variador: !!(row && (row.variador === true || row.variador === '1')),
    arranqueSuave: !!(row && (row.arranqueSuave === true || row.arranqueSuave === '1')),
    largoCable: parsePrecio(row && row.largoCable) == null ? 40 : parsePrecio(row.largoCable),
    cantCables: parsePrecio(row && row.cantCables),
  }));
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
    dMontaje: item.dMontaje == null ? null : item.dMontaje,
    opMontaje: item.opMontaje == null ? null : item.opMontaje,
    automatico: item.automatico || '',
    precioManual: !!item.precioManual,
  };
}

function codigoProducto(codigo) {
  const numero = String(codigo || '').replace(/^EC[-\s]?/i, '');
  return new RegExp(`^EC[-\\s]?${numero}$`, 'i');
}

async function piezaPorCodigo(codigo) {
  const rx = codigoProducto(codigo);
  return Product.findOne({
    $or: [
      { codigo: rx },
      {
        campos: {
          $elemMatch: {
            nombre: /^cod\.?\s*calipso$/i,
            valor: rx,
          },
        },
      },
    ],
  }).lean();
}

function datosPieza(pieza, codigo) {
  if (!pieza) return null;
  return {
    id: String(pieza._id),
    modelo: pieza.modelo || '',
    nombre: pieza.nombre || '',
    familia: pieza.familia || '',
    precioEst: pieza.precioEst == null ? null : pieza.precioEst,
    descripcion: armarDescripcion(pieza.campos, pieza.nombre),
    codigo: pieza.codigo || codigo,
  };
}

async function refrescarItems(quote) {
  const ids = quote.items.map((item) => item.producto).filter(Boolean);
  if (!ids.length) return;
  const productos = await Product.find({ _id: { $in: ids } }).select('campos nombre').lean();
  const mapa = new Map(productos.map((producto) => [String(producto._id), producto]));
  let cambio = false;
  quote.items.forEach((item) => {
    if (item.automatico) return;
    const product = mapa.get(String(item.producto || ''));
    if (!product) return;
    const factores = factoresMontaje(product.campos);
    const descripcion = armarDescripcion(product.campos, item.nombre || product.nombre);
    if (item.descripcion !== descripcion) {
      item.descripcion = descripcion;
      cambio = true;
    }
    if (item.dMontaje !== factores.d) {
      item.dMontaje = factores.d;
      cambio = true;
    }
    if (item.opMontaje !== factores.op) {
      item.opMontaje = factores.op;
      cambio = true;
    }
  });
  if (cambio) await quote.save();
}

function sumaMontaje(items) {
  const total = items.reduce((acc, item) => {
    if (item.automatico) return acc;
    const un = unidadesMontaje(item.dMontaje, item.opMontaje, item.cantidad);
    return un == null ? acc : acc + un;
  }, 0);
  return Math.round(total * 1000) / 1000;
}

function sumaDos(a, b) {
  if (a == null && b == null) return null;
  return Math.round(((a || 0) + (b || 0)) * 100) / 100;
}

function sumaLista(valores) {
  let hay = false;
  let total = 0;
  (valores || []).forEach((valor) => {
    if (valor == null || !Number.isFinite(Number(valor))) return;
    hay = true;
    total += Number(valor);
  });
  return hay ? Math.round(total * 100) / 100 : null;
}

async function colocarAuto(quote, activo, marca, precioVenta) {
  const actuales = quote.items.filter((item) => item.automatico === marca);
  if (!activo) {
    if (!actuales.length) return null;
    actuales.forEach((item) => quote.items.pull(item._id));
    return null;
  }
  const codigo = CODIGOS_AUTO[marca];
  const pieza = await piezaPorCodigo(codigo);
  if (!pieza) {
    const error = new Error(`No encontré ${codigo} en el campo Cod. Calipso.`);
    error.status = 400;
    throw error;
  }
  let item = actuales[0];
  const manual = !!(item && item.precioManual);
  const datos = {
    producto: pieza._id,
    cantidad: 1,
    precioVenta: manual ? item.precioVenta : precioVenta,
    modelo: pieza.modelo || '',
    nombre: pieza.nombre || '',
    familia: pieza.familia || '',
    precioEst: precioVenta,
    precioManual: manual,
    descripcion: armarDescripcion(pieza.campos, pieza.nombre),
    dMontaje: null,
    opMontaje: null,
    automatico: marca,
  };
  if (!item) {
    quote.items.push(datos);
    item = quote.items[quote.items.length - 1];
  } else {
    Object.assign(item, datos);
    actuales.slice(1).forEach((extra) => quote.items.pull(extra._id));
  }
  const resto = quote.items
    .filter((fila) => fila.automatico !== marca)
    .map((fila) => fila.toObject());
  quote.items = [...resto, item.toObject()];
  quote.markModified('items');
  return quote.items[quote.items.length - 1];
}

async function sincronizarMontajeMecanico(quote) {
  const unidades = sumaMontaje(quote.items);
  const dia = await valorIndice('montajeMecanico');
  const precio = dia == null ? null : Math.round(unidades * dia * 100) / 100;
  return colocarAuto(quote, quote.montajeMecanico, 'montaje-mecanico', precio);
}

function sumaCantidades(lineas) {
  let total = 0;
  let hay = false;
  (lineas || []).forEach((linea) => {
    const n = Number(linea.cantidad);
    if (!Number.isFinite(n)) return;
    hay = true;
    total += n;
  });
  return hay ? Math.round(total * 1000) / 1000 : 0;
}

async function extrasDe(quote) {
  const catalogo = await Sensor.find().select('campos').lean();
  return aportesFijos(catalogo, sumaCantidades(quote.electricos), !!quote.ceroVelocidad);
}

async function sincronizarMontajeElectrico(quote) {
  const [tableros, catalogo, extra] = await Promise.all([
    Tablero.find().select('campos').lean(),
    Sensor.find().select('campos').lean(),
    extrasDe(quote),
  ]);
  const tendido = sumaLista([
    sumaMoTendido(quote.electricos, tableros),
    sumaMoTendidoSensores(quote.sensores, catalogo),
    extra.moTendido,
  ]);
  const dia = await valorIndice('montajeElectrico');
  const precio = tendido == null || dia == null ? null : Math.round(tendido * dia * 100) / 100;
  return colocarAuto(quote, quote.montajeElectrico, 'montaje-electrico', precio);
}

async function sincronizarCablesMontaje(quote) {
  const extra = await extrasDe(quote);
  const precio = sumaLista([
    ...(quote.electricos || []).map((linea) => linea.costoCable),
    ...(quote.sensores || []).map((linea) => linea.costoCable),
    extra.costoCable,
  ]);
  return colocarAuto(quote, quote.cablesMontaje, 'cables-montaje', precio);
}

async function sincronizarPrecioEst(quote, activo, marca) {
  if (!activo) return colocarAuto(quote, false, marca, null);
  const pieza = await piezaPorCodigo(CODIGOS_AUTO[marca]);
  const precio = pieza && pieza.precioEst != null ? pieza.precioEst : null;
  return colocarAuto(quote, true, marca, precio);
}

function modulosPlc(quote) {
  const tableros = sumaCantidades(quote.electricos);
  const sensores = sumaCantidades(quote.sensores) + tableros + (quote.ceroVelocidad ? tableros : 0);
  return Math.ceil((tableros + sensores) / 16);
}

async function sincronizarPlc(quote) {
  if (!quote.plc) return colocarAuto(quote, false, 'plc', null);
  const pieza = await piezaPorCodigo('EC-001857');
  const est = pieza && pieza.precioEst != null ? Number(pieza.precioEst) : null;
  const precio = est == null ? null : Math.round(modulosPlc(quote) * est * 100) / 100;
  return colocarAuto(quote, true, 'plc', precio);
}

async function precioTablerosPotencia(quote) {
  const [tableros, catalogo, gabinete, extra] = await Promise.all([
    Tablero.find().select('campos').lean(),
    Sensor.find().select('campos').lean(),
    piezaPorCodigo('EC-001856'),
    extrasDe(quote),
  ]);
  const mo = sumaLista([
    sumaCampo(quote.electricos, tableros, 'MO'),
    sumaCampoSensores(quote.sensores, catalogo, 'MO'),
    extra.mo,
  ]);
  const hora = await valorIndice('electricidad');
  const costoHs = mo == null || hora == null ? null : Math.round(mo * hora * 100) / 100;
  const materiales = sumaLista((quote.electricos || []).map((linea) => linea.costoArrancador));
  let espacios = sumaLista([
    sumaCampo(quote.electricos, tableros, 'Espacio'),
    sumaCampoSensores(quote.sensores, catalogo, 'Espacio'),
    extra.espacio,
  ]);
  if (quote.plc) espacios = Math.round(((espacios || 0) + 0.5) * 10000) / 10000;
  const cantidad = espacios == null ? null : Math.ceil(espacios);
  const est = gabinete && gabinete.precioEst != null ? Number(gabinete.precioEst) : null;
  const costoGabinetes = cantidad == null || est == null
    ? null
    : Math.round(cantidad * est * 100) / 100;
  return sumaLista([costoHs, materiales, costoGabinetes]);
}

async function sincronizarTablerosPotencia(quote) {
  const precio = quote.tablerosPotencia ? await precioTablerosPotencia(quote) : null;
  return colocarAuto(quote, quote.tablerosPotencia, 'tableros-potencia', precio);
}

async function sincronizarAdicionales(quote) {
  return {
    montaje: await sincronizarMontajeMecanico(quote),
    electrico: await sincronizarMontajeElectrico(quote),
    cables: await sincronizarCablesMontaje(quote),
    tableros: await sincronizarTablerosPotencia(quote),
    hmi: await sincronizarPrecioEst(quote, quote.tableroHmi, 'tablero-hmi'),
    plc: await sincronizarPlc(quote),
    scada: await sincronizarPrecioEst(quote, quote.scada, 'scada'),
    cero: await sincronizarPrecioEst(quote, quote.ceroVelocidad, 'cero-velocidad'),
  };
}

router.get('/cotizaciones', requireSeccion('preeditor'), asyncRoute(async (req, res) => {
  const filtro = veTodas(req.session.user) ? {} : { usuario: req.session.user.id };
  const total = await Quote.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / LIST_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const cotizaciones = await Quote.find(filtro)
    .select('titulo numero cliente usuario createdAt empresa')
    .populate('usuario', 'email')
    .sort({ createdAt: -1 })
    .skip((pagina - 1) * LIST_SIZE)
    .limit(LIST_SIZE)
    .lean();
  res.render('cotizaciones', {
    title: 'Pre Cotizaciones',
    seccion: 'cotizaciones',
    cotizaciones,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, ''),
  });
}));

router.post('/cotizaciones', requireSeccion('preeditor'), asyncRoute(async (req, res) => {
  const quote = await Quote.create({
    titulo: 'Nueva cotización',
    numero: '',
    cliente: '',
    nota: '',
    usuario: req.session.user.id,
    items: [],
  });
  await anotar(quote._id, req.session.user.id, { tipo: 'cambio', cambios: ['Creó la cotización.'] });
  res.redirect(`/cotizaciones/${quote._id}`);
}));

router.get('/cotizaciones/:id/pdf', requireSeccion('preeditor'), asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return denegada(req, res);
  const pdf = await generarPdf(quote);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${archivoPdf(quote.titulo)}"`);
  res.send(pdf);
}));

router.post('/cotizaciones/:id/whatsapp', requireSeccion('preeditor'), asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return denegada(req, res);
  const volver = `/cotizaciones/${quote._id}`;
  try {
    const usuario = await User.findById(req.session.user.id).select('nombre email nivel whatsapp whatsappCanon').lean();
    const telefono = telefonoDeUsuario(usuario);
    if (!telefono) {
      avisar(req, 'error', 'Tu usuario no tiene un WhatsApp cargado.');
      return res.redirect(volver);
    }
    if (estadoSesion().estado !== 'conectado') {
      avisar(req, 'error', 'El bot de WhatsApp no está conectado.');
      return res.redirect(volver);
    }
    const buffer = await generarPdf(quote);
    const nombre = archivoPdf(quote.titulo);
    await enviarDocumento(telefono, buffer, nombre);
    const titulo = quote.titulo || 'la pre-edición';
    await enviarTexto(telefono, `Te mando el PDF de ${titulo}.`);
    await guardarMensajeBot({
      clave: `web:preeditor:${quote._id}:${Date.now()}:enviado`,
      telefonoCanon: telefono,
      usuario,
      direccion: 'enviado',
      texto: `PDF de ${titulo}`,
      tokens: 0,
    });
    avisar(req, 'ok', 'Te mandé el PDF a tu WhatsApp.');
  } catch (err) {
    avisar(req, 'error', err.message || 'No se pudo enviar el PDF por WhatsApp.');
  }
  return res.redirect(volver);
}));

router.get('/cotizaciones/:id/buscar', requireSeccion('preeditor'), asyncRoute(async (req, res) => {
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

router.post('/cotizaciones/:id/items', requireSeccion('preeditor'), asyncRoute(async (req, res) => {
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
    dMontaje: factoresMontaje(product.campos).d,
    opMontaje: factoresMontaje(product.campos).op,
    automatico: '',
  });
  await quote.save();
  const item = quote.items[quote.items.length - 1];
  const actividad = await anotar(quote._id, req.session.user.id, {
    tipo: 'cambio',
    cambios: [`Se agregó «${item.nombre || item.modelo || 'Ítem'}».`],
  });
  res.json({ item: { ...itemJson(item), sensores: referenciasDe(product.campos) }, actividad });
}));

router.delete('/cotizaciones/:id/items/:itemId', requireSeccion('preeditor'), asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return denegada(req, res);
  const item = quote.items.id(req.params.itemId);
  if (!item) return res.status(404).json({ error: 'El ítem no está en la cotización.' });
  const nombreItem = item.nombre || item.modelo || 'Ítem';
  const flag = FLAGS_AUTO[item.automatico];
  if (flag) quote[flag] = false;
  quote.items.pull(req.params.itemId);
  await sincronizarCableado(quote);
  await quote.save();
  const actividad = await anotar(quote._id, req.session.user.id, {
    tipo: 'cambio',
    cambios: [`Se quitó «${nombreItem}».`],
  });
  res.json({ ok: true, actividad });
}));

router.post('/cotizaciones/:id/guardar', requireSeccion('preeditor'), asyncRoute(async (req, res) => {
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
  const antes = fotoCotizacion(fresh);
  fresh.empresa = String(req.body.empresa || '').toLowerCase() === 'ec2' ? 'ec2' : 'ec';
  fresh.titulo = titulo;
  fresh.numero = numero;
  fresh.cliente = cliente;
  fresh.nota = nota;
  fresh.montajeMecanico = req.body.montajeMecanico === true || req.body.montajeMecanico === '1';
  fresh.montajeElectrico = req.body.montajeElectrico === true || req.body.montajeElectrico === '1';
  fresh.cablesMontaje = req.body.cablesMontaje === true || req.body.cablesMontaje === '1';
  fresh.tablerosPotencia = req.body.tablerosPotencia === true || req.body.tablerosPotencia === '1';
  fresh.tableroHmi = req.body.tableroHmi === true || req.body.tableroHmi === '1';
  fresh.plc = req.body.plc === true || req.body.plc === '1';
  fresh.scada = req.body.scada === true || req.body.scada === '1';
  fresh.ceroVelocidad = req.body.ceroVelocidad === true || req.body.ceroVelocidad === '1';
  const porId = new Map(fresh.items.map((item) => [String(item._id), item]));
  const ordenados = [];
  const items = Array.isArray(req.body.items) ? req.body.items : [];
  for (const row of items) {
    if (!row || !mongoose.isValidObjectId(row.id)) continue;
    const sub = porId.get(String(row.id));
    if (!sub) continue;
    sub.cantidad = parseCantidad(row.cantidad);
    sub.precioVenta = parsePrecio(row.precioVenta);
    if (sub.automatico) {
      sub.precioManual = row.precioManual === true || row.precioManual === '1';
    }
    ordenados.push(sub.toObject());
    porId.delete(String(row.id));
  }
  for (const sub of porId.values()) ordenados.push(sub.toObject());
  fresh.items = ordenados;
  fresh.markModified('items');
  await sincronizarCableado(
    fresh,
    edicionesElectricas(req.body.electricos),
    edicionesSensores(req.body.sensores)
  );
  let montaje = null;
  let electrico = null;
  let cables = null;
  let tableros = null;
  let hmi = null;
  let plc = null;
  let scada = null;
  let cero = null;
  try {
    ({ montaje, electrico, cables, tableros, hmi, plc, scada, cero } = await sincronizarAdicionales(fresh));
  } catch (err) {
    if (err.status) {
      if (quiereJson(req)) return res.status(err.status).json({ error: err.message });
      avisar(req, 'error', err.message);
      return res.redirect(`/cotizaciones/${quote._id}`);
    }
    throw err;
  }
  await fresh.save();
  const actividades = await registrarDiferencias(fresh._id, req.session.user.id, antes, fotoCotizacion(fresh));
  if (quiereJson(req)) {
    return res.json({
      ok: true,
      actividades,
      montaje: montaje ? itemJson(montaje) : null,
      electrico: electrico ? itemJson(electrico) : null,
      cables: cables ? itemJson(cables) : null,
      tableros: tableros ? itemJson(tableros) : null,
      hmi: hmi ? itemJson(hmi) : null,
      plc: plc ? itemJson(plc) : null,
      scada: scada ? itemJson(scada) : null,
      cero: cero ? itemJson(cero) : null,
      electricos: fresh.electricos.map(lineaJson),
      sensores: fresh.sensores.map(lineaSensorJson),
    });
  }
  avisar(req, 'ok', 'Cotización guardada.');
  res.redirect(`/cotizaciones/${quote._id}`);
}));

router.post('/cotizaciones/:id/crear-venta', requireSeccion('preeditor'), asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return denegada(req, res);
  if (String(quote.numero || '').trim()) {
    const mensaje = 'Esta precotización ya tiene número. Usá Pasar a cotización.';
    if (quiereJson(req)) return res.status(400).json({ error: mensaje });
    avisar(req, 'error', mensaje);
    return res.redirect(`/cotizaciones/${quote._id}`);
  }
  try {
    const vendedor = await vendedorPorNombre(req.session.user && req.session.user.nombre);
    const resultado = await crearDesdePrecotizacion(quote, {
      titulo: quote.titulo,
      equipo: true,
      via2: false,
      vendedorId: vendedor && vendedor.id,
    });
    await anotar(quote._id, req.session.user.id, {
      tipo: 'cambio',
      cambios: [`Se creó la cotización${resultado.numero ? ` ${resultado.numero}` : ''}.`],
    });
    const mensaje = resultado.numero
      ? `Se creó la cotización ${resultado.numero}.`
      : 'Se creó la cotización.';
    if (quiereJson(req)) {
      return res.json({ ok: true, mensaje, numero: resultado.numero, id: resultado.id });
    }
    avisar(req, 'ok', mensaje);
    return res.redirect(`/cotizaciones/${quote._id}`);
  } catch (err) {
    if (!err.status) console.error(err);
    const mensaje = err.status ? err.message : 'No se pudo crear la cotización.';
    if (quiereJson(req)) return res.status(err.status || 500).json({ error: mensaje });
    avisar(req, 'error', mensaje);
    return res.redirect(`/cotizaciones/${quote._id}`);
  }
}));

router.post('/cotizaciones/:id/odoo', requireSeccion('preeditor'), asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return denegada(req, res);
  try {
    const modo = String(req.body.modo || '');
    const antes = fotoCotizacion(quote);
    const resultado = await enviarCotizacion(quote, modo);
    const cambios = { odooId: resultado.id, odooNombre: resultado.nombre };
    if (resultado.cliente) cambios.cliente = clip(resultado.cliente, 300);
    if (resultado.titulo) cambios.titulo = clip(resultado.titulo, 300);
    await Quote.updateOne({ _id: quote._id }, { $set: cambios });
    const despues = quote.toObject();
    if (cambios.cliente) despues.cliente = cambios.cliente;
    if (cambios.titulo) despues.titulo = cambios.titulo;
    const actividades = await registrarDiferencias(quote._id, req.session.user.id, antes, fotoCotizacion(despues), [
      `Pasó a cotización${resultado.nombre ? ` (${resultado.nombre})` : ''}.`,
    ]);
    const mensaje = resultado.mensaje;
    if (quiereJson(req)) {
      return res.json({
        ok: true,
        mensaje,
        nombre: resultado.nombre,
        cliente: cambios.cliente || '',
        titulo: cambios.titulo || '',
        actividades,
      });
    }
    avisar(req, 'ok', mensaje);
    return res.redirect(`/cotizaciones/${quote._id}`);
  } catch (err) {
    if (!err.status) console.error(err);
    const mensaje = err.status ? err.message : 'No se pudo pasar a cotización.';
    if (quiereJson(req)) return res.status(err.status || 500).json({ error: mensaje });
    avisar(req, 'error', mensaje);
    return res.redirect(`/cotizaciones/${quote._id}`);
  }
}));

router.get('/cotizaciones/:id/adjuntos', requireSeccion('preeditor'), asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return res.status(404).json({ error: 'La cotización no existe.' });
  res.json({ adjuntos: await listarAdjuntosLocales(quote._id) });
}));

router.post('/cotizaciones/:id/adjuntos', requireSeccion('preeditor'), recibirAdjunto, asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return res.status(404).json({ error: 'La cotización no existe.' });
  try {
    const adjunto = await subirAdjuntoLocal(quote._id, req.file, req.session.user.nombre || req.session.user.email);
    return res.json({ adjunto });
  } catch (err) {
    const mensaje = err.status ? err.message : 'No se pudo subir el adjunto.';
    return res.status(err.status || 500).json({ error: mensaje });
  }
}));

router.get('/cotizaciones/:id/adjuntos/:adjuntoId', requireSeccion('preeditor'), asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return res.status(404).json({ error: 'La cotización no existe.' });
  if (!mongoose.isValidObjectId(req.params.adjuntoId)) return res.status(404).json({ error: 'El adjunto no existe.' });
  try {
    return enviarAdjunto(res, await bajarAdjuntoLocal(quote._id, req.params.adjuntoId));
  } catch (err) {
    const mensaje = err.status ? err.message : 'No se pudo abrir el adjunto.';
    return res.status(err.status || 500).json({ error: mensaje });
  }
}));

router.delete('/cotizaciones/:id/adjuntos/:adjuntoId', requireSeccion('preeditor'), asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return res.status(404).json({ error: 'La cotización no existe.' });
  if (!mongoose.isValidObjectId(req.params.adjuntoId)) return res.status(404).json({ error: 'El adjunto no existe.' });
  try {
    await borrarAdjuntoLocal(quote._id, req.params.adjuntoId);
    return res.json({ ok: true });
  } catch (err) {
    const mensaje = err.status ? err.message : 'No se pudo borrar el adjunto.';
    return res.status(err.status || 500).json({ error: mensaje });
  }
}));

router.post('/cotizaciones/:id/borrar', requireSeccion('preeditor'), asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return denegada(req, res);
  await borrarAdjuntosLocales(quote._id);
  await quote.deleteOne();
  avisar(req, 'ok', 'Cotización borrada.');
  res.redirect('/cotizaciones');
}));

async function indicesDeMontaje() {
  const indices = await leerIndices();
  return {
    montajeMecanico: indices.montajeMecanico == null ? null : indices.montajeMecanico,
    montajeElectrico: indices.montajeElectrico == null ? null : indices.montajeElectrico,
    electricidad: indices.electricidad == null ? null : indices.electricidad,
  };
}

router.get('/cotizaciones/:id/actividad', requireSeccion('preeditor'), asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return denegada(req, res);
  res.json({ actividades: await listar(quote._id) });
}));

router.post('/cotizaciones/:id/actividad', requireSeccion('preeditor'), asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return denegada(req, res);
  const tipo = req.body.tipo === 'nota' ? 'nota' : req.body.tipo === 'mensaje' ? 'mensaje' : '';
  const texto = clip(req.body.texto, 5000);
  if (!tipo || !texto) return res.status(400).json({ error: 'Escribí el mensaje o la nota.' });
  const actividad = await anotar(quote._id, req.session.user.id, { tipo, texto });
  res.json({ actividad });
}));

router.get('/cotizaciones/:id', requireSeccion('preeditor'), asyncRoute(async (req, res) => {
  const quote = await cargar(req, req.params.id);
  if (!quote) return denegada(req, res);
  let avisoMontaje = '';
  const hayAdicional = Object.values(FLAGS_AUTO).some((flag) => quote[flag]);
  if (hayAdicional) {
    try {
      await sincronizarAdicionales(quote);
      await quote.save();
    } catch (err) {
      avisoMontaje = err.status ? err.message : 'No se pudo agregar un ítem de adicionales.';
    }
  }
  const [mecanico, electrico, cables, gabinete, plc, hmi, scada, cero] = await Promise.all([
    piezaPorCodigo('EC-001854'),
    piezaPorCodigo('EC-001855'),
    piezaPorCodigo('EC-001861'),
    piezaPorCodigo('EC-001856'),
    piezaPorCodigo('EC-001857'),
    piezaPorCodigo('EC-001858'),
    piezaPorCodigo('EC-001859'),
    piezaPorCodigo('EC-001860'),
  ]);
  const [tableros, catalogo] = await Promise.all([
    Tablero.find().select('campos').lean(),
    Sensor.find().select('campos').lean(),
  ]);
  res.render('cotizacion', {
    title: quote.titulo || 'Cotización',
    seccion: 'cotizaciones',
    claseCuerpo: 'con-actividad',
    quote,
    piezasAuto: {
      mecanico: datosPieza(mecanico, 'EC-001854'),
      electrico: datosPieza(electrico, 'EC-001855'),
      cables: datosPieza(cables, 'EC-001861'),
      tableros: datosPieza(gabinete, 'EC-001856'),
      plc: datosPieza(plc, 'EC-001857'),
      hmi: datosPieza(hmi, 'EC-001858'),
      scada: datosPieza(scada, 'EC-001859'),
      cero: datosPieza(cero, 'EC-001860'),
      gabineteEst: gabinete && gabinete.precioEst != null ? gabinete.precioEst : null,
    },
    indicesMontaje: await indicesDeMontaje(),
    avisoMontaje,
    claveSensor,
    tarifasElectricas: tableros.map(tarifaPublica).filter((tarifa) => tarifa.potencia != null),
    tarifasSensores: catalogo.map(tarifaSensor).filter(Boolean),
  });
}));

module.exports = router;
