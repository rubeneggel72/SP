const express = require('express');
const multer = require('multer');
const mongoose = require('mongoose');
const { requireSeccion } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { pageNum, paginar } = require('../lib/paginacion');
const { terminosBusqueda, termRegex, coincideBusqueda, fold } = require('../lib/texto');
const ComprobanteArca = require('../models/ComprobanteArca');
const ComprobanteColppy = require('../models/ComprobanteColppy');
const Captura = require('../models/Captura');
const Ajuste = require('../models/Ajuste');
const User = require('../models/User');
const { etiquetaTipo, etiquetaClase, etiquetaCategoria, importesFactura, importeIvaAlicuota, alicuotaUnicaDe } = require('../lib/capturas');
const { formatPrecio } = require('../lib/format');
const { enlazarGastosArca, urlsArcaDe, claveDe, elegir } = require('../lib/enlaceArca');
const { enlazarGastosColppy } = require('../lib/enlaceColppy');
const { sincronizarColppy, completarIvasColppy } = require('../lib/colppy');
const { borradorDeCaptura, altaDesdeCaptura, altaProveedorDeCaptura, vistaColppy } = require('../lib/facturaColppy');
const { vistaArca, actualizarRecibidas } = require('../lib/arca');
const { terminarActualizacion } = require('../lib/actualizar');

const router = express.Router();
const PAGE = 20;
const subirArchivoFactura = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
}).single('archivo');

function recibirArchivoFactura(req, res, next) {
  if (!String(req.headers['content-type'] || '').includes('multipart/form-data')) return next();
  subirArchivoFactura(req, res, (err) => {
    if (!err) return next();
    const mensaje = err.code === 'LIMIT_FILE_SIZE' ? 'El archivo supera los 2 MB.' : (err.message || 'No se pudo leer el archivo.');
    return res.status(400).json({ error: mensaje });
  });
}

function cuerpoFactura(req) {
  if (req.body && typeof req.body.datos === 'string') {
    try {
      return JSON.parse(req.body.datos);
    } catch (err) {
      const error = new Error('No se pudieron leer los datos de la factura.');
      error.status = 400;
      throw error;
    }
  }
  return req.body || {};
}
const PAGE_USUARIOS = 40;

function filtroDe(clase, q, usuarioId) {
  const partes = [{ tipo: 'factura', clase }];
  if (usuarioId) partes.push({ usuarioId: String(usuarioId) });
  terminosBusqueda(q).forEach((termino) => partes.push({ texto: termRegex(termino) }));
  return { $and: partes };
}

function filtroGastos(q) {
  const partes = [{ tipo: 'factura' }];
  terminosBusqueda(q).forEach((termino) => partes.push({ texto: termRegex(termino) }));
  return { $and: partes };
}

function seCargaEnColppy(doc) {
  return Boolean(doc && doc._id && !doc.colppyId && doc.clase !== 'reciboadelanto');
}

function esPorCargar(fila) {
  if (seCargaEnColppy(fila)) return true;
  return Boolean(fila && (fila.arcaId || fila.arcaUrl) && !fila._id);
}

function esAdelanto(doc) {
  return doc && (doc.clase === 'reciboadelanto' || (doc.clase === 'viaticos' && !doc.numero && !doc.cuit));
}

function plata(valor) {
  return Math.round((Number(valor) || 0) * 100) / 100;
}

function importeDe(doc) {
  const monto = plata(doc && doc.precio);
  return esAdelanto(doc) ? monto : -monto;
}

function conSaldos(filas) {
  let saldo = 0;
  return (filas || []).map((fila) => {
    const importe = importeDe(fila);
    saldo = plata(saldo + importe);
    return { ...fila, importe, saldo };
  });
}

function idUsuario(valor) {
  return mongoose.isValidObjectId(valor) ? String(valor) : '';
}

async function totalesPorUsuario(clase) {
  const filas = await Captura.aggregate([
    { $match: { tipo: 'factura', clase, usuarioId: { $gt: '' } } },
    { $group: { _id: '$usuarioId', cantidad: { $sum: 1 }, total: { $sum: { $ifNull: ['$precio', 0] } } } },
  ]);
  return new Map(filas.map((fila) => [String(fila._id), {
    cantidad: fila.cantidad || 0,
    total: fila.total || 0,
  }]));
}

async function saldosViaticos() {
  const docs = await Captura.find({
    tipo: 'factura',
    usuarioId: { $gt: '' },
    clase: { $in: ['reciboadelanto', 'viaticos'] },
  }).select('usuarioId clase precio numero cuit').lean();
  const mapa = new Map();
  docs.forEach((doc) => {
    const id = String(doc.usuarioId);
    const actual = mapa.get(id) || { cantidad: 0, total: 0 };
    actual.cantidad += 1;
    actual.total = Math.round((actual.total + importeDe(doc)) * 100) / 100;
    mapa.set(id, actual);
  });
  return mapa;
}

async function totalDeUsuario(clase, usuarioId) {
  const filas = await Captura.aggregate([
    { $match: { tipo: 'factura', clase, usuarioId: String(usuarioId) } },
    { $group: { _id: null, total: { $sum: { $ifNull: ['$precio', 0] } } } },
  ]);
  return filas[0] ? filas[0].total || 0 : 0;
}

function textoTotal(valor) {
  return `${formatPrecio(valor || 0)} ARS`;
}

function importesGasto(doc) {
  const importes = importesFactura(doc);
  const total = importes.total;
  const iva = importes.iva;
  const otrosImpuestos = importes.otrosImpuestos;
  const precioNeto = importes.neto != null
    ? importes.neto
    : (total != null && iva != null && otrosImpuestos != null
      ? Math.round((total - iva - otrosImpuestos) * 100) / 100
      : null);
  const netoReal = total != null && iva != null
    ? Math.round((total - iva) * 100) / 100
    : null;
  const varias = Array.isArray(doc && doc.ivas) && doc.ivas.length > 1;
  const alicuota = varias
    ? null
    : (doc && doc.alicuotaIva != null
      ? doc.alicuotaIva
      : alicuotaUnicaDe(precioNeto, iva));
  return {
    ...doc,
    precio: total,
    precioNeto,
    iva,
    otrosImpuestos,
    netoReal,
    alicuotaIva: alicuota,
    iva0: importeIvaAlicuota({ ...doc, neto: precioNeto, alicuotaIva: alicuota, iva }, 0),
    iva25: importeIvaAlicuota({ ...doc, neto: precioNeto, alicuotaIva: alicuota, iva }, 2.5),
    iva105: importeIvaAlicuota({ ...doc, neto: precioNeto, alicuotaIva: alicuota, iva }, 10.5),
    iva21: importeIvaAlicuota({ ...doc, neto: precioNeto, alicuotaIva: alicuota, iva }, 21),
    iva27: importeIvaAlicuota({ ...doc, neto: precioNeto, alicuotaIva: alicuota, iva }, 27),
    tipoVista: (doc && doc.tipoComprobante) || (doc && doc.tipoFactura ? `Factura ${doc.tipoFactura}` : ''),
    claseVista: etiquetaClase(doc && doc.clase),
    razonSocial: (doc && doc.razonSocial) || ((doc && doc.clase === 'reciboadelanto' && doc.usuario) ? doc.usuario : ''),
    sumaNetoReal: doc && doc.clase !== 'recuperoiva' && doc.clase !== 'reciboadelanto',
  };
}

function completarIvasFila(fila) {
  const varias = Array.isArray(fila.ivas) && fila.ivas.length > 1;
  if (!varias && fila.alicuotaIva == null) fila.alicuotaIva = alicuotaUnicaDe(fila.precioNeto, fila.iva);
  const base = { ...fila, neto: fila.precioNeto, iva: fila.iva, alicuotaIva: fila.alicuotaIva };
  fila.iva0 = importeIvaAlicuota(base, 0);
  fila.iva25 = importeIvaAlicuota(base, 2.5);
  fila.iva105 = importeIvaAlicuota(base, 10.5);
  fila.iva21 = importeIvaAlicuota(base, 21);
  fila.iva27 = importeIvaAlicuota(base, 27);
  return fila;
}

function sumaNetoReal(filas) {
  return (filas || []).reduce((suma, fila) => {
    if (!fila.sumaNetoReal || fila.netoReal == null) return suma;
    return Math.round((suma + fila.netoReal) * 100) / 100;
  }, 0);
}

function sumaCampo(filas, campo) {
  return (filas || []).reduce((suma, fila) => {
    const valor = Number(fila && fila[campo]);
    if (!Number.isFinite(valor)) return suma;
    return Math.round((suma + valor) * 100) / 100;
  }, 0);
}

const COLUMNAS_GASTOS = [
  ['arca', 'ARCA', false],
  ['spnk', 'SPNK', false],
  ['cppy', 'COLPPY', false],
  ['fecha', 'Fecha Factura', false],
  ['tipo', 'Tipo', false],
  ['clase', 'Clase', false],
  ['comprobante', 'Comprobante', false],
  ['cuit', 'CUIT/DNI', false],
  ['razon', 'Razón Social', false],
  ['condicion', 'Condición IVA', false],
  ['neto', 'Neto', true],
  ['iva0', 'IVA 0%', true],
  ['iva25', 'IVA 2,5%', true],
  ['iva105', 'IVA 10,5%', true],
  ['iva21', 'IVA 21%', true],
  ['iva27', 'IVA 27%', true],
  ['iva', 'IVA', true],
  ['jurisdiccion', 'Jurisd. IIBB', false],
  ['percIibb', 'Perc. IIBB', true],
  ['percIva', 'Perc. IVA', true],
  ['total', 'Total', true],
];

function fechaIso(valor) {
  const texto = String(valor || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) return texto;
  const ar = texto.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!ar) return '';
  return `${ar[3]}-${ar[2].padStart(2, '0')}-${ar[1].padStart(2, '0')}`;
}

function mesActualGastos() {
  const hoy = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const [anio, mes] = hoy.split('-');
  const ultimo = new Date(Number(anio), Number(mes), 0).getDate();
  return {
    desde: `${anio}-${mes}-01`,
    hasta: `${anio}-${mes}-${String(ultimo).padStart(2, '0')}`,
  };
}

function rangoPedidoGastos(query) {
  const tieneDesde = Object.prototype.hasOwnProperty.call(query || {}, 'desde');
  const tieneHasta = Object.prototype.hasOwnProperty.call(query || {}, 'hasta');
  if (!tieneDesde && !tieneHasta) return mesActualGastos();
  let desde = fechaIso(query.desde);
  let hasta = fechaIso(query.hasta);
  if (desde && hasta && desde > hasta) {
    const tmp = desde;
    desde = hasta;
    hasta = tmp;
  }
  return { desde, hasta };
}

function fechaLocalIso(iso, finDia) {
  const partes = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!partes) return null;
  return finDia
    ? new Date(Number(partes[1]), Number(partes[2]) - 1, Number(partes[3]), 23, 59, 59, 999)
    : new Date(Number(partes[1]), Number(partes[2]) - 1, Number(partes[3]));
}

function filtroFechaOrden(desde, hasta) {
  if (!desde && !hasta) return null;
  const fechaOrden = {};
  const inicio = fechaLocalIso(desde, false);
  const fin = fechaLocalIso(hasta, true);
  if (inicio) fechaOrden.$gte = inicio;
  if (fin) fechaOrden.$lte = fin;
  return Object.keys(fechaOrden).length ? { fechaOrden } : null;
}

function digitosCuit(valor) {
  return String(valor || '').replace(/\D/g, '');
}

function cuitVista(valor) {
  const digitos = String(valor || '').replace(/\D/g, '');
  if (digitos.length === 11) return `${digitos.slice(0, 2)}-${digitos.slice(2, 10)}-${digitos.slice(10)}`;
  return String(valor || '');
}

function textoImporteGasto(valor) {
  if (valor == null || valor === '') return '—';
  return formatPrecio(valor);
}

function valorGasto(fila, col) {
  if (col === 'arca') return fila.arcaId || fila.arcaUrl ? 'Verde' : 'Roja';
  if (col === 'spnk') return fila._id ? 'Verde' : 'Roja';
  if (col === 'cppy') return fila.colppyId ? 'Verde' : 'Roja';
  if (col === 'fecha') return fila.fechaFactura || '—';
  if (col === 'tipo') return fila.tipoVista || '—';
  if (col === 'clase') return fila.claseVista || '—';
  if (col === 'comprobante') return fila.numero || '—';
  if (col === 'cuit') return fila.cuit || '—';
  if (col === 'razon') return fila.razonSocial || '—';
  if (col === 'condicion') return fila.condicionIva || '—';
  if (col === 'neto') return textoImporteGasto(fila.precioNeto);
  if (col === 'iva0') return textoImporteGasto(fila.iva0);
  if (col === 'iva25') return textoImporteGasto(fila.iva25);
  if (col === 'iva105') return textoImporteGasto(fila.iva105);
  if (col === 'iva21') return textoImporteGasto(fila.iva21);
  if (col === 'iva27') return textoImporteGasto(fila.iva27);
  if (col === 'iva') return textoImporteGasto(fila.iva);
  if (col === 'jurisdiccion') return fila.jurisdiccionIibb || '—';
  if (col === 'percIibb') return textoImporteGasto(fila.percepcionIibb);
  if (col === 'percIva') return textoImporteGasto(fila.percepcionIva);
  if (col === 'total') return textoImporteGasto(fila.precio);
  return '—';
}

function empresasDe(query) {
  const crudo = [].concat((query && query.empresa) || []).flatMap((item) => String(item).split(','));
  return [...new Set(crudo.map((item) => item.trim()).filter((item) => item === 'ec' || item === 'ecu'))];
}

function leerFiltrosGastos(query) {
  const filtros = {};
  COLUMNAS_GASTOS.forEach(([col]) => {
    const valor = String((query && query[`f_${col}`]) || '').trim().slice(0, 400);
    if (valor) filtros[col] = valor;
  });
  return filtros;
}

function empresaDeArca(valor) {
  return valor === 'ecu' ? 'ecu' : (valor === 'ec' ? 'ec' : '');
}

function nombreEmpresa(valor) {
  if (valor === 'ecu') return 'ECU';
  if (valor === 'ec') return 'EC';
  return '';
}

async function cuitsEmpresas() {
  const filas = await Ajuste.find({ clave: { $in: ['arca_ec_cuit', 'arca_ecu_cuit'] } }).select('clave valor').lean();
  const mapa = { ec: '', ecu: '' };
  filas.forEach((fila) => {
    const digitos = String(fila.valor || '').replace(/\D/g, '');
    if (fila.clave === 'arca_ec_cuit') mapa.ec = digitos;
    if (fila.clave === 'arca_ecu_cuit') mapa.ecu = digitos;
  });
  return mapa;
}

function empresaDeTexto(texto, cuits) {
  const plano = fold(texto);
  const digitos = String(texto || '').replace(/\D/g, '');
  const compacto = plano.replace(/[^a-z0-9]+/g, '');
  const hayEcCuit = Boolean(cuits.ec && digitos.includes(cuits.ec));
  const hayEcuCuit = Boolean(cuits.ecu && digitos.includes(cuits.ecu));
  const hayEcNombre = plano.includes('ec-ingenieria') || plano.includes('ec ingenieria')
    || compacto.includes('eggel') || compacto.includes('egel') || compacto.includes('eggei');
  const hayEcuNombre = /(^|[^a-z0-9])ecu([^a-z0-9]|$)/.test(plano);
  const hayEc = hayEcCuit || hayEcNombre;
  const hayEcu = hayEcuCuit || hayEcuNombre;
  if (hayEcu && !hayEc) return 'ecu';
  if (hayEc && !hayEcu) return 'ec';
  return '';
}

function filaColppy(doc) {
  return {
    _id: '',
    arcaId: '',
    arcaUrl: '',
    colppyId: String(doc._id),
    empresa: empresaDeArca(doc.empresa),
    fechaFactura: doc.fecha || '',
    fechaIso: fechaIso(doc.fecha),
    tipoVista: doc.tipoComprobante || '',
    claseVista: '',
    numero: doc.comprobante || '',
    cuit: cuitVista(doc.cuit),
    razonSocial: doc.razonSocial || '',
    condicionIva: '',
    precioNeto: doc.neto == null ? null : doc.neto,
    alicuotaIva: null,
    ivas: Array.isArray(doc.ivas) ? doc.ivas : [],
    iva: doc.iva == null ? null : doc.iva,
    jurisdiccionIibb: '',
    percepcionIibb: doc.percepcionIibb == null ? null : doc.percepcionIibb,
    percepcionIva: doc.percepcionIva == null ? null : doc.percepcionIva,
    precio: doc.total == null ? null : doc.total,
    moneda: 'ARS',
    sumaNetoReal: false,
    netoReal: null,
  };
}

function completarConColppy(fila, doc) {
  if (!fila.fechaFactura && doc.fecha) fila.fechaFactura = doc.fecha;
  if (!fila.tipoVista && doc.tipoComprobante) fila.tipoVista = doc.tipoComprobante;
  if (!fila.numero && doc.comprobante) fila.numero = doc.comprobante;
  if (!fila.cuit && doc.cuit) fila.cuit = cuitVista(doc.cuit);
  if (!fila.razonSocial && doc.razonSocial) fila.razonSocial = doc.razonSocial;
  if (fila.precioNeto == null && doc.neto != null) fila.precioNeto = doc.neto;
  if (fila.iva == null && doc.iva != null) fila.iva = doc.iva;
  if ((!fila.ivas || !fila.ivas.length) && Array.isArray(doc.ivas) && doc.ivas.length) fila.ivas = doc.ivas;
  if (fila.percepcionIibb == null && doc.percepcionIibb != null) fila.percepcionIibb = doc.percepcionIibb;
  if (fila.percepcionIva == null && doc.percepcionIva != null) fila.percepcionIva = doc.percepcionIva;
  if (fila.precio == null && doc.total != null) fila.precio = doc.total;
  fila.colppyId = String(doc._id);
  fila.empresa = empresaDeArca(doc.empresa) || fila.empresa || '';
  fila.fechaIso = fechaIso(fila.fechaFactura) || fila.fechaIso || '';
  return fila;
}

function filaArca(doc, url) {
  return {
    _id: '',
    arcaId: String(doc._id),
    arcaUrl: url,
    colppyId: '',
    empresa: empresaDeArca(doc.empresa),
    fechaFactura: doc.fecha || '',
    fechaIso: fechaIso(doc.fecha),
    tipoVista: doc.tipoComprobante || '',
    claseVista: '',
    numero: doc.comprobante || '',
    cuit: cuitVista(doc.cuit),
    razonSocial: doc.razonSocial || '',
    condicionIva: '',
    precioNeto: null,
    alicuotaIva: null,
    ivas: [],
    iva: null,
    jurisdiccionIibb: '',
    percepcionIibb: null,
    percepcionIva: null,
    precio: doc.total == null ? null : doc.total,
    moneda: 'ARS',
    sumaNetoReal: false,
    netoReal: null,
  };
}

function completarConArca(fila, doc) {
  if (!fila.fechaFactura && doc.fecha) fila.fechaFactura = doc.fecha;
  if (!fila.tipoVista && doc.tipoComprobante) fila.tipoVista = doc.tipoComprobante;
  if (!fila.numero && doc.comprobante) fila.numero = doc.comprobante;
  if (!fila.cuit && doc.cuit) fila.cuit = cuitVista(doc.cuit);
  if (!fila.razonSocial && doc.razonSocial) fila.razonSocial = doc.razonSocial;
  if (fila.precio == null && doc.total != null) fila.precio = doc.total;
  fila.empresa = empresaDeArca(doc.empresa) || fila.empresa || '';
  fila.fechaIso = fechaIso(fila.fechaFactura) || fila.fechaIso || '';
  return fila;
}

router.get('/administracion/gastos/colppy/:id', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  try {
    const borrador = await borradorDeCaptura(req.params.id);
    res.json(borrador);
  } catch (err) {
    res.status(err.status || 500).json({
      error: err.message || 'No se pudo armar la factura de Colppy.',
      faltaProveedor: !!err.faltaProveedor,
      proveedor: err.proveedor || null,
    });
  }
}));

router.post('/administracion/gastos/colppy/:id/proveedor', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  try {
    const resultado = await altaProveedorDeCaptura(req.params.id);
    res.json(resultado);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'Colppy no pudo crear el proveedor.' });
  }
}));

router.post('/administracion/gastos/colppy/:id', requireSeccion('administracion'), recibirArchivoFactura, asyncRoute(async (req, res) => {
  try {
    const resultado = await altaDesdeCaptura(req.params.id, cuerpoFactura(req), req.file);
    res.json(resultado);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'Colppy no pudo guardar la factura.' });
  }
}));

router.get('/administracion/gastos/vista/arca/:id', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  try {
    res.json(await vistaArca(req.params.id));
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'No se pudo leer el comprobante de ARCA.' });
  }
}));

router.get('/administracion/gastos/vista/colppy/:id', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  try {
    res.json(await vistaColppy(req.params.id));
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'No se pudo leer la factura de Colppy.' });
  }
}));

router.get('/administracion/gastos/vista/sputnik/:id', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const doc = await Captura.findById(req.params.id).lean();
  if (!doc) return res.status(404).json({ error: 'No está ese documento.' });
  const importes = importesFactura(doc);
  res.json({
    id: String(doc._id),
    archivo: `/capturas/${doc._id}/archivo`,
    fechaFactura: doc.fechaFactura || '',
    tipo: doc.tipoComprobante || (doc.tipoFactura ? `Factura ${doc.tipoFactura}` : ''),
    razonSocial: doc.razonSocial || '',
    cuit: doc.cuit || '',
    numero: doc.numero || '',
    condicionIva: doc.condicionIva || '',
    neto: importes.neto,
    iva: importes.iva,
    otrosImpuestos: importes.otrosImpuestos,
    total: importes.total,
    usuario: doc.usuario || '',
  });
}));

router.post('/administracion/gastos/actualizar', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const errores = [];
  try {
    await actualizarRecibidas();
  } catch (err) {
    errores.push(err.message || 'ARCA no pudo actualizar.');
  }
  try {
    await sincronizarColppy({ forzar: true });
    await completarIvasColppy();
  } catch (err) {
    errores.push(err.message || 'Colppy no pudo actualizar.');
  }
  await enlazarGastosArca();
  await enlazarGastosColppy();
  if (errores.length) {
    const error = new Error(errores.join(' '));
    error.status = 502;
    throw error;
  }
  const volver = String(req.body.volver || '');
  const destino = volver.startsWith('/administracion/gastos') ? volver : '/administracion/gastos';
  return terminarActualizacion(req, res, destino);
}));

router.get('/administracion/gastos', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const { desde, hasta } = rangoPedidoGastos(req.query);
  const luces = String(req.query.luz || '').split(',').map((item) => item.trim()).filter((item) => item === 'arca' || item === 'spnk' || item === 'cppy');
  const porCargar = String(req.query.cargar || '') === '1';
  const empresas = empresasDe(req.query);
  const empresa = empresas.join(',');
  const filtros = leerFiltrosGastos(req.query);
  const col = COLUMNAS_GASTOS.some(([clave]) => clave === req.query.col) ? req.query.col : 'fecha';
  const dir = req.query.dir === 'asc' ? 'asc' : 'desc';
  const lecturaLiviana = req.query.page != null && String(req.query.page) !== '';
  if (!lecturaLiviana) {
    await enlazarGastosArca();
    try {
      await sincronizarColppy();
      await completarIvasColppy();
      await enlazarGastosColppy();
    } catch (err) {
      console.error('Colppy: no se pudieron actualizar las facturas de compra.');
    }
  }
  const scans = await Captura.find(filtroGastos('')).select('-imagen').lean();
  const rango = filtroFechaOrden(desde, hasta);
  const idsArca = [...new Set(scans.map((doc) => String(doc.arcaId || '')).filter((id) => /^[a-f0-9]{24}$/i.test(id)))];
  const idsColppy = [...new Set(scans.map((doc) => String(doc.colppyId || '')).filter((id) => /^[a-f0-9]{24}$/i.test(id)))];
  const cuitsScan = [...new Set(scans.map((doc) => digitosCuit(doc.cuit)).filter((cuit) => cuit.length === 11))];
  const extraArca = [];
  const extraColppy = [];
  if (idsArca.length) extraArca.push({ _id: { $in: idsArca } });
  if (idsColppy.length) extraColppy.push({ _id: { $in: idsColppy } });
  if (cuitsScan.length) {
    extraArca.push({ cuit: { $in: cuitsScan } });
    extraColppy.push({ cuit: { $in: cuitsScan } });
  }
  const filtroArca = { tipo: 'recibidas' };
  const filtroColppy = { tipo: { $ne: 'emitidas' } };
  if (rango) {
    filtroArca.$or = [rango, ...extraArca];
    filtroColppy.$or = [rango, ...extraColppy];
  }
  const [arca, colppy, cuits] = await Promise.all([
    ComprobanteArca.find(filtroArca).lean(),
    ComprobanteColppy.find(filtroColppy).lean(),
    cuitsEmpresas(),
  ]);
  const urls = await urlsArcaDe(arca.map((doc) => String(doc._id)));
  const porArca = new Map(arca.map((doc) => [String(doc._id), doc]));
  const porColppy = new Map(colppy.map((doc) => [String(doc._id), doc]));
  const porClaveColppy = new Map();
  colppy.forEach((doc) => {
    const clave = claveDe(doc.cuit, doc.comprobante);
    if (!clave) return;
    if (!porClaveColppy.has(clave)) porClaveColppy.set(clave, []);
    porClaveColppy.get(clave).push(doc);
  });
  const usados = new Set();
  const usadosColppy = new Set();
  const tomarColppy = (fila) => {
    const directo = fila.colppyId ? porColppy.get(String(fila.colppyId)) : null;
    const clave = claveDe(fila.cuit, fila.numero);
    const elegido = directo || (clave ? elegir((porClaveColppy.get(clave) || []).map((doc) => ({
      ...doc,
      tipoComprobante: doc.tipoComprobante,
      total: doc.total,
    })), fila) : null);
    if (!elegido || usadosColppy.has(String(elegido._id))) return;
    usadosColppy.add(String(elegido._id));
    completarConColppy(fila, elegido);
  };
  const todos = [];
  scans.map(importesGasto).forEach((fila) => {
    const doc = fila.arcaId ? porArca.get(String(fila.arcaId)) : null;
    fila.arcaUrl = fila.arcaId ? (urls.get(String(fila.arcaId)) || '') : '';
    fila.fechaIso = fechaIso(fila.fechaFactura);
    if (!fila.fechaIso && fila.createdAt) {
      fila.fechaIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(fila.createdAt));
    }
    if (doc) {
      usados.add(String(doc._id));
      completarConArca(fila, doc);
    }
    if (!fila.empresa) fila.empresa = empresaDeTexto(`${fila.texto || ''} ${fila.lectura || ''} ${fila.cliente || ''}`, cuits);
    if (!fila.fechaFactura && fila.fechaIso) {
      const partes = fila.fechaIso.split('-');
      fila.fechaFactura = `${partes[2]}/${partes[1]}/${partes[0]}`;
    }
    tomarColppy(fila);
    todos.push(completarIvasFila(fila));
  });
  arca.forEach((doc) => {
    if (usados.has(String(doc._id))) return;
    const fila = filaArca(doc, urls.get(String(doc._id)) || '');
    tomarColppy(fila);
    todos.push(completarIvasFila(fila));
  });
  colppy.forEach((doc) => {
    if (usadosColppy.has(String(doc._id))) return;
    todos.push(completarIvasFila(filaColppy(doc)));
  });

  const terminos = terminosBusqueda(q);
  let filtradas = todos.filter((fila) => {
    if (desde && (!fila.fechaIso || fila.fechaIso < desde)) return false;
    if (hasta && (!fila.fechaIso || fila.fechaIso > hasta)) return false;
    if (luces.includes('arca') && !(fila.arcaId || fila.arcaUrl)) return false;
    if (luces.includes('spnk') && !fila._id) return false;
    if (luces.includes('cppy') && !fila.colppyId) return false;
    if (porCargar && !esPorCargar(fila)) return false;
    if (empresas.length && !empresas.includes(fila.empresa)) return false;
    if (!terminos.length) return true;
    const texto = fold([
      COLUMNAS_GASTOS.map(([clave]) => valorGasto(fila, clave)).join(' '),
      fila.cuit,
      String(fila.cuit || '').replace(/\D/g, ''),
      fila.numero,
      fila.razonSocial,
      fila.claseVista,
      nombreEmpresa(fila.empresa),
    ].join(' '));
    return coincideBusqueda(texto, terminos);
  });

  const valores = {};
  COLUMNAS_GASTOS.forEach(([clave]) => {
    const otros = { ...filtros };
    delete otros[clave];
    const base = filtradas.filter((fila) => COLUMNAS_GASTOS.every(([columna]) => !otros[columna] || fold(valorGasto(fila, columna)) === fold(otros[columna])));
    const vistos = new Map();
    base.forEach((fila) => {
      const texto = valorGasto(fila, clave);
      if (!vistos.has(fold(texto))) vistos.set(fold(texto), texto);
    });
    if (filtros[clave] && !vistos.has(fold(filtros[clave]))) vistos.set(fold(filtros[clave]), filtros[clave]);
    valores[clave] = [...vistos.values()].sort((a, b) => String(a).localeCompare(String(b), 'es', { sensitivity: 'base', numeric: true }));
  });
  filtradas = filtradas.filter((fila) => COLUMNAS_GASTOS.every(([clave]) => !filtros[clave] || fold(valorGasto(fila, clave)) === fold(filtros[clave])));
  filtradas.sort((a, b) => {
    if (porCargar) {
      const pa = a._id ? 0 : 1;
      const pb = b._id ? 0 : 1;
      if (pa !== pb) return pa - pb;
    }
    const va = valorGasto(a, col);
    const vb = valorGasto(b, col);
    const cmp = col === 'fecha'
      ? String(a.fechaIso || '').localeCompare(String(b.fechaIso || ''))
      : String(va).localeCompare(String(vb), 'es', { sensitivity: 'base', numeric: true });
    return dir === 'asc' ? cmp : -cmp;
  });

  const total = filtradas.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = filtradas.slice((pagina - 1) * PAGE, pagina * PAGE);
  const extra = { desde, hasta, luz: luces.join(','), empresa, cargar: porCargar ? '1' : '', col: col === 'fecha' && dir === 'desc' ? '' : col, dir: col === 'fecha' && dir === 'desc' ? '' : dir };
  COLUMNAS_GASTOS.forEach(([clave]) => {
    if (filtros[clave]) extra[`f_${clave}`] = filtros[clave];
  });
  if (q) extra.q = q;
  const volverGastos = `/administracion/gastos?${new URLSearchParams(extra).toString()}`;
  res.render('administracion-docs', {
    title: 'Facturas',
    seccion: 'gastos',
    titulo: 'Facturas',
    ayuda: `${total} ${total === 1 ? 'registro' : 'registros'}${q ? ` para «${q}»` : ''}.`,
    ayudaDetalle: 'Entran las facturas de Sputnik, incluidos viáticos, recupero IVA y recibos de adelanto, los comprobantes recibidos de ARCA y las facturas de compra de Colppy. La columna Clase dice de qué apartado es cada documento de Sputnik. El neto real suma las facturas de Sputnik, salvo recupero IVA y recibo adelanto.',
    totalTodo: textoTotal(sumaNetoReal(filtradas)),
    totalEtiqueta: 'Neto real',
    totalIvaFiltro: textoTotal(sumaCampo(filtradas, 'iva')),
    totalFiltro: textoTotal(sumaCampo(filtradas, 'precio')),
    ruta: '/administracion/gastos',
    volver: '',
    volverGastos,
    columnasGastos: true,
    filas,
    q,
    desde,
    hasta,
    luces,
    porCargar,
    empresa,
    empresas,
    filtros,
    col,
    dir,
    columnasFiltro: COLUMNAS_GASTOS,
    valores,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q, extra),
    etiquetaTipo,
    etiquetaClase,
    etiquetaCategoria,
  });
}));

router.get('/administracion/viaticos', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const terminos = terminosBusqueda(q);
  const usuarios = await User.find().select('nombre email').sort({ nombre: 1, email: 1 }).lean();
  const porUsuario = await saldosViaticos();
  let lista = usuarios.map((usuario) => {
    const dato = porUsuario.get(String(usuario._id)) || { cantidad: 0, total: 0 };
    return {
      id: String(usuario._id),
      nombre: usuario.nombre || usuario.email || 'Usuario',
      cantidad: dato.cantidad,
      totalTexto: textoTotal(dato.total),
    };
  });
  if (terminos.length) {
    lista = lista.filter((usuario) => coincideBusqueda(usuario.nombre, terminos));
  }
  const total = lista.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE_USUARIOS));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = lista.slice((pagina - 1) * PAGE_USUARIOS, pagina * PAGE_USUARIOS);
  res.render('viaticos-usuarios', {
    title: 'Viáticos',
    seccion: 'viaticos',
    titulo: 'Viáticos',
    ruta: '/administracion/viaticos',
    columna: 'Movimientos',
    columnaTotal: 'Saldo',
    ayudaSaldo: 'El adelanto suma y el viático resta.',
    filas,
    q,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q),
  });
}));

router.get('/administracion/viaticos/:id', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const id = idUsuario(req.params.id);
  const usuario = id ? await User.findById(id).select('nombre email').lean() : null;
  if (!usuario) return res.redirect('/administracion/viaticos');
  const q = String(req.query.q || '');
  const libro = conSaldos(await Captura.find({
    tipo: 'factura',
    usuarioId: id,
    clase: { $in: ['reciboadelanto', 'viaticos'] },
  }).select('-imagen').sort({ createdAt: 1, _id: 1 }).lean());
  const saldoActual = libro.length ? libro[libro.length - 1].saldo : 0;
  const visibles = q
    ? libro.filter((fila) => coincideBusqueda(fila.texto, terminosBusqueda(q)))
    : libro;
  const total = visibles.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = visibles.slice().reverse().slice((pagina - 1) * PAGE, pagina * PAGE);
  const nombre = usuario.nombre || usuario.email || 'Usuario';
  res.render('administracion-docs', {
    title: `Viáticos · ${nombre}`,
    seccion: 'viaticos',
    titulo: nombre,
    ayuda: `${total} ${total === 1 ? 'movimiento' : 'movimientos'}${q ? ` para «${q}»` : ''}.`,
    ayudaDetalle: 'El adelanto suma y el viático resta.',
    totalTodo: textoTotal(saldoActual),
    totalEtiqueta: 'Saldo',
    libro: true,
    ruta: `/administracion/viaticos/${id}`,
    volver: '/administracion/viaticos',
    filas,
    q,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q),
    etiquetaTipo,
    etiquetaClase,
    etiquetaCategoria,
  });
}));

router.get('/administracion/recupero-iva', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const terminos = terminosBusqueda(q);
  const usuarios = await User.find().select('nombre email').sort({ nombre: 1, email: 1 }).lean();
  const porUsuario = await totalesPorUsuario('recuperoiva');
  let lista = usuarios.map((usuario) => {
    const dato = porUsuario.get(String(usuario._id)) || { cantidad: 0, total: 0 };
    return {
      id: String(usuario._id),
      nombre: usuario.nombre || usuario.email || 'Usuario',
      cantidad: dato.cantidad,
      totalTexto: textoTotal(dato.total),
    };
  });
  if (terminos.length) {
    lista = lista.filter((usuario) => coincideBusqueda(usuario.nombre, terminos));
  }
  const total = lista.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE_USUARIOS));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = lista.slice((pagina - 1) * PAGE_USUARIOS, pagina * PAGE_USUARIOS);
  res.render('viaticos-usuarios', {
    title: 'Recupero IVA',
    seccion: 'recuperoiva',
    titulo: 'Recupero IVA',
    ruta: '/administracion/recupero-iva',
    columna: 'Recupero IVA',
    filas,
    q,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q),
  });
}));

router.get('/administracion/recupero-iva/:id', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const id = idUsuario(req.params.id);
  const usuario = id ? await User.findById(id).select('nombre email').lean() : null;
  if (!usuario) return res.redirect('/administracion/recupero-iva');
  const q = String(req.query.q || '');
  const filtro = filtroDe('recuperoiva', q, id);
  const total = await Captura.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / PAGE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = (await Captura.find(filtro).select('-imagen')
    .sort({ createdAt: -1 })
    .skip((pagina - 1) * PAGE)
    .limit(PAGE)
    .lean()).map((fila) => {
    const importes = importesFactura(fila);
    return { ...fila, neto: importes.neto, iva: importes.iva, otrosImpuestos: importes.otrosImpuestos, precio: importes.total };
  });
  const nombre = usuario.nombre || usuario.email || 'Usuario';
  const suma = await totalDeUsuario('recuperoiva', id);
  res.render('administracion-docs', {
    title: `Recupero IVA · ${nombre}`,
    seccion: 'recuperoiva',
    titulo: nombre,
    ayuda: `${total} ${total === 1 ? 'documento' : 'documentos'}${q ? ` para «${q}»` : ''}.`,
    totalTodo: textoTotal(suma),
    ruta: `/administracion/recupero-iva/${id}`,
    volver: '/administracion/recupero-iva',
    columnasImportes: true,
    filas,
    q,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q),
    etiquetaTipo,
    etiquetaClase,
    etiquetaCategoria,
  });
}));

router.get('/administracion/recibo-adelanto', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const terminos = terminosBusqueda(q);
  const usuarios = await User.find().select('nombre email').sort({ nombre: 1, email: 1 }).lean();
  const porUsuario = await totalesPorUsuario('reciboadelanto');
  let lista = usuarios.map((usuario) => {
    const dato = porUsuario.get(String(usuario._id)) || { cantidad: 0, total: 0 };
    return {
      id: String(usuario._id),
      nombre: usuario.nombre || usuario.email || 'Usuario',
      cantidad: dato.cantidad,
      totalTexto: textoTotal(dato.total),
    };
  });
  if (terminos.length) {
    lista = lista.filter((usuario) => coincideBusqueda(usuario.nombre, terminos));
  }
  const total = lista.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE_USUARIOS));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = lista.slice((pagina - 1) * PAGE_USUARIOS, pagina * PAGE_USUARIOS);
  res.render('viaticos-usuarios', {
    title: 'Recibo adelanto',
    seccion: 'reciboadelanto',
    titulo: 'Recibo adelanto',
    ruta: '/administracion/recibo-adelanto',
    columna: 'Recibo adelanto',
    filas,
    q,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q),
  });
}));

router.get('/administracion/recibo-adelanto/:id', requireSeccion('administracion'), asyncRoute(async (req, res) => {
  const id = idUsuario(req.params.id);
  const usuario = id ? await User.findById(id).select('nombre email').lean() : null;
  if (!usuario) return res.redirect('/administracion/recibo-adelanto');
  const q = String(req.query.q || '');
  const filtro = filtroDe('reciboadelanto', q, id);
  const total = await Captura.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / PAGE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = await Captura.find(filtro).select('-imagen')
    .sort({ createdAt: -1 })
    .skip((pagina - 1) * PAGE)
    .limit(PAGE)
    .lean();
  const nombre = usuario.nombre || usuario.email || 'Usuario';
  const suma = await totalDeUsuario('reciboadelanto', id);
  res.render('administracion-docs', {
    title: `Recibo adelanto · ${nombre}`,
    seccion: 'reciboadelanto',
    titulo: nombre,
    ayuda: `${total} ${total === 1 ? 'documento' : 'documentos'}${q ? ` para «${q}»` : ''}.`,
    totalTodo: textoTotal(suma),
    ruta: `/administracion/recibo-adelanto/${id}`,
    volver: '/administracion/recibo-adelanto',
    filas,
    q,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q),
    etiquetaTipo,
    etiquetaClase,
    etiquetaCategoria,
  });
}));

module.exports = router;
