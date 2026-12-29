const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');
const { pedir, listarEmpresas, esDemo } = require('./colppy');
const { formatFecha, formatPrecio } = require('./format');
const OrdenPago = require('../models/OrdenPago');
const AdjuntoPago = require('../models/AdjuntoPago');

const RAIZ = path.resolve(__dirname, '../../data/adjuntos-pago');
const TOPE = 15 * 1024 * 1024;
const URL_RETENCIONES = 'https://login.colppy.com/resources/php/proveedores/AP_listadoTipoRetencion.php';
const RETENCIONES_RESPALDO = [
  { codigo: '0', Descripcion: '0 - No Alcanzado' },
  { codigo: '19', Descripcion: '19 - Intereses por operaciones realizadas en entidades financieras' },
  { codigo: '21', Descripcion: '21 - Intereses por otro tipo de operaciones' },
  { codigo: '25', Descripcion: '25 - Comisiones u otras retribuciones derivadas de la actividad de comisionista, rematador' },
  { codigo: '30', Descripcion: '30 - Alquiler bienes muebles e inmuebles Alquiler' },
  { codigo: '31', Descripcion: '31 - Bienes Inmuebles Urbanos, incluidos los efectuados bajo la modalidad de leasing' },
  { codigo: '32', Descripcion: '32 - Bienes Inmuebles Rurales, incluidos los efectuados bajo la modalidad de leasing' },
  { codigo: '35', Descripcion: '35 - Regalías' },
  { codigo: '43', Descripcion: '43 - Interés accionario, excedentes y retornos distribuidos entre asociados, cooperativas, —excep' },
  { codigo: '51', Descripcion: '51 - Obligaciones de no hacer, o por abandono o no ejercicio de una actividad' },
  { codigo: '53', Descripcion: '53 - Operaciones realizadas por intermedio de mercados de cereales a término que se resuelvan' },
  { codigo: '55', Descripcion: '55 - Distribución de películas. Transmisión de programación. Televisión vía satelital.' },
  { codigo: '78', Descripcion: '78 - Enajenación de bienes muebles y bienes de cambio' },
  { codigo: '86', Descripcion: '86 - Transferencia temporaria o definitiva de derechos de llave, marcas, patentes de invención, regal' },
  { codigo: '94', Descripcion: '94 - Locación de obras y servicios' },
  { codigo: '95', Descripcion: '95 - Transporte de carga entre Argentina y paises extranjeros' },
  { codigo: '99', Descripcion: '99 - Factura “M” - Ganancias - Emisión de comprobantes con discriminación del gravamen' },
  { codigo: '110', Descripcion: '110 - Explotación Derechos de Autor' },
  { codigo: '111', Descripcion: '111 - Cualquier otra cesión o locación de derechos' },
  { codigo: '112', Descripcion: '112 - Beneficios provenientes del cumplimiento de los requisitos de los planes de seguro de retiro' },
  { codigo: '113', Descripcion: '113 - Rescates —totales o parciales— por desistimiento de los planes de seguro de retiro a que se' },
  { codigo: '116', Descripcion: '116 - Síndicos y directores de sociedades anonimas' },
  { codigo: '119', Descripcion: '119 - Profesionales liberales y oficios' },
  { codigo: '124', Descripcion: '124 - Profesionales liberales, corredores, despachantes' },
  { codigo: '176', Descripcion: '176 - Películas cinematográficas, cintas magnéticas, transmisión de radio y TV, telex etc.' },
  { codigo: '499', Descripcion: '499 - Factura “M” - IVA - Emisión de comprobantes con discriminación del gravamen' },
  { codigo: '779', Descripcion: '779 - Rescates —totales o parciales— por desistimiento de los planes de seguro de retiro a que se' },
  { codigo: '780', Descripcion: '780 - Subsidios abonados por los estados Nacional, provinciales, municipales o el Gobierno de' },
  { codigo: '965', Descripcion: '965 - Factura “A” con leyenda “OPERACIÓN SUJETA A RETENCIÓN” - Ganancias - Emisión de comprobantes' },
  { codigo: '966', Descripcion: '966 - Factura “A” con leyenda “OPERACIÓN SUJETA A RETENCIÓN” - IVA - Emisión de comprobantes' },
  { codigo: '999', Descripcion: '999 - Otras Retenciones' },
];

let cacheRetenciones = { desde: 0, filas: null };

function fallo(mensaje, status) {
  const err = new Error(mensaje);
  err.status = status;
  return err;
}

function pad(valor, largo) {
  const digitos = String(valor || '').replace(/\D/g, '');
  if (!digitos) return '';
  return digitos.padStart(largo, '0').slice(-largo);
}

function numeroDe(valor) {
  if (typeof valor === 'number') return Number.isFinite(valor) ? valor : 0;
  const n = Number(String(valor || '').replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

function texto(valor, tope) {
  return String(valor || '').replace(/\s+/g, ' ').trim().slice(0, tope || 200);
}

function nombreLimpio(valor) {
  const base = path.basename(String(valor || 'archivo')).replace(/[\r\n"]/g, '').trim();
  return (base || 'archivo').slice(0, 180);
}

function tipoLimpio(valor) {
  const tipo = String(valor || '').trim().slice(0, 120);
  return tipo || 'application/octet-stream';
}

function publicoAdjunto(fila) {
  return {
    id: String(fila._id),
    nombre: nombreLimpio(fila.nombre),
    tipo: tipoLimpio(fila.tipo),
    peso: Number(fila.peso) || 0,
    fecha: formatFecha(fila.createdAt),
  };
}

function archivoValido(archivo) {
  if (!archivo || !archivo.buffer || !archivo.buffer.length) {
    throw fallo('Elegí un archivo para adjuntar.', 400);
  }
  if (archivo.buffer.length > TOPE) throw fallo('El archivo supera los 15 MB.', 400);
}

function rutaLocal(ordenId, archivo) {
  const destino = path.resolve(RAIZ, String(ordenId), String(archivo));
  const raizOrden = path.resolve(RAIZ, String(ordenId));
  if (!destino.startsWith(raizOrden + path.sep) && destino !== raizOrden) {
    throw fallo('El adjunto no existe.', 404);
  }
  return destino;
}

async function idEmpresaColppy() {
  const empresas = (await listarEmpresas()).filter((fila) => !esDemo(fila));
  const empresa = empresas[0];
  const id = empresa && (empresa.IdEmpresa || empresa.idEmpresa);
  if (!id) throw fallo('Colppy no devolvió la empresa.', 502);
  return String(id);
}

function normalizarRetenciones(filas) {
  return (Array.isArray(filas) ? filas : [])
    .map((fila) => ({
      codigo: String(fila && fila.codigo != null ? fila.codigo : '').trim(),
      descripcion: texto(fila && (fila.Descripcion || fila.descripcion), 240),
    }))
    .filter((fila) => fila.codigo && fila.descripcion);
}

async function leerRetenciones() {
  if (cacheRetenciones.filas && Date.now() - cacheRetenciones.desde < 30 * 60 * 1000) {
    return cacheRetenciones.filas;
  }
  try {
    const idEmpresa = await idEmpresaColppy();
    const cuerpo = new URLSearchParams({ idEmpresa, idTipoRetencion: '' });
    const res = await fetch(URL_RETENCIONES, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: cuerpo,
    });
    const filas = normalizarRetenciones(await res.json());
    if (filas.length) {
      cacheRetenciones = { desde: Date.now(), filas };
      return filas;
    }
  } catch (err) {
    // Si Colppy no responde, se usa la última lista conocida.
  }
  const respaldo = normalizarRetenciones(RETENCIONES_RESPALDO);
  cacheRetenciones = { desde: Date.now(), filas: respaldo };
  return respaldo;
}

async function proximoNumeroOp() {
  const idEmpresa = await idEmpresaColppy();
  const talonario = await pedir('Empresa', 'leer_talonario', {
    idEmpresa,
    comprobanteTipo: '',
    descTipoComprobante: 'op',
    talonarioDefault: 1,
  });
  const datosTalonario = talonario && talonario.response && talonario.response.data;
  const prefijo = pad(datosTalonario && datosTalonario.prefijo, 4) || '0001';
  const numeroJson = await pedir('Proveedor', 'buscar_numero_op', {
    idEmpresa,
    prefijo,
  });
  const datosNumero = numeroJson && numeroJson.response && numeroJson.response.data;
  const numero = pad((datosNumero && datosNumero.proximoNum) || (datosTalonario && datosTalonario.proximoNum), 8);
  if (!numero) throw fallo('Colppy no devolvió el próximo número de orden de pago.', 502);
  return { puntoOp: prefijo, numeroOp: numero };
}

async function datosPago() {
  const [numero, retenciones] = await Promise.all([proximoNumeroOp(), leerRetenciones()]);
  return { ...numero, retenciones };
}

function idOrden(valor) {
  const id = String(valor || '');
  if (!mongoose.isValidObjectId(id)) return null;
  return id;
}

async function crearBorrador(contacto, usuario) {
  const doc = await OrdenPago.create({
    contacto: texto(contacto, 180),
    estado: 'borrador',
    usuario: texto(usuario, 120),
  });
  return { id: String(doc._id) };
}

async function ordenVisible(id) {
  const clave = idOrden(id);
  if (!clave) throw fallo('La orden de pago no existe.', 404);
  const doc = await OrdenPago.findById(clave);
  if (!doc) throw fallo('La orden de pago no existe.', 404);
  return doc;
}

async function ordenGuardada(id) {
  const doc = await ordenVisible(id);
  if (doc.estado !== 'guardado') throw fallo('La orden de pago no existe.', 404);
  return doc;
}

function facturasLimpias(filas) {
  return (Array.isArray(filas) ? filas : []).slice(0, 200).map((fila) => ({
    numero: texto(fila && fila.numero, 80),
    tipo: texto(fila && fila.tipo, 20),
    fecha: texto(fila && fila.fecha, 20),
    total: numeroDe(fila && fila.total),
    aplicado: numeroDe(fila && fila.aplicado),
    saldoAnterior: numeroDe(fila && fila.saldoAnterior),
    estePago: Math.max(0, numeroDe(fila && fila.estePago)),
    saldo: Math.max(0, numeroDe(fila && fila.saldo)),
    aplicar: Boolean(fila && fila.aplicar),
  }));
}

function mediosLimpios(filas) {
  return (Array.isArray(filas) ? filas : []).slice(0, 40).map((fila) => ({
    medioPago: texto(fila && fila.medioPago, 80),
    origenFondo: texto(fila && fila.origenFondo, 120),
    numero: texto(fila && fila.numero, 40),
    fecha: texto(fila && fila.fecha, 20),
    importe: Math.max(0, numeroDe(fila && fila.importe)),
  })).filter((fila) => fila.importe > 0 || (fila.medioPago && fila.medioPago !== 'Seleccionar medio de pago'));
}

async function guardarOrden(id, cuerpo, usuario) {
  const datos = cuerpo || {};
  const facturas = facturasLimpias(datos.facturas);
  const aplicadas = facturas.filter((fila) => fila.aplicar && fila.estePago > 0);
  const anticipo = Math.max(0, numeroDe(datos.anticipo));
  if (!aplicadas.length && anticipo <= 0) throw fallo('Marcá una factura impaga.', 400);
  const medios = mediosLimpios(datos.medios);
  const totalPagado = medios.reduce((suma, fila) => suma + fila.importe, 0);
  if (totalPagado <= 0) throw fallo('Cargá un medio de pago.', 400);
  const totalEstePago = aplicadas.reduce((suma, fila) => suma + fila.estePago, 0);
  const retenciones = Math.max(0, numeroDe(datos.retGananciasImporte)) + Math.max(0, numeroDe(datos.retIibb));
  const totalPagar = totalEstePago - retenciones + anticipo - Math.max(0, numeroDe(datos.descuentos)) + Math.max(0, numeroDe(datos.intereses)) + numeroDe(datos.diferenciaCambio);
  if (Math.abs(totalPagado - totalPagar) > 0.009) {
    throw fallo('El total pagado tiene que coincidir con el total a pagar.', 400);
  }
  const numero = await proximoNumeroOp();
  const listaRet = await leerRetenciones();
  const codigoRet = texto(datos.retGanancias, 12);
  const retencion = listaRet.find((fila) => fila.codigo === codigoRet);
  const campos = {
    contacto: texto(datos.contacto, 180),
    puntoOp: numero.puntoOp,
    numeroOp: numero.numeroOp,
    fechaPago: texto(datos.fechaPago, 20),
    estadoPago: texto(datos.estadoPago, 40) || 'Aprobado',
    descripcion: texto(datos.descripcion, 200),
    retGanancias: retencion ? retencion.codigo : '',
    retGananciasEtiqueta: retencion ? retencion.descripcion : '',
    retGananciasImporte: Math.max(0, numeroDe(datos.retGananciasImporte)),
    retIibb: Math.max(0, numeroDe(datos.retIibb)),
    anticipo,
    descuentos: Math.max(0, numeroDe(datos.descuentos)),
    intereses: Math.max(0, numeroDe(datos.intereses)),
    diferenciaCambio: numeroDe(datos.diferenciaCambio),
    totalEstePago,
    saldoFacturas: facturas.reduce((suma, fila) => suma + Math.max(0, fila.saldoAnterior - fila.estePago), 0),
    totalPagar,
    totalPagado,
    facturas,
    medios,
    estado: 'guardado',
    usuario: texto(usuario, 120),
  };
  let doc;
  if (id) {
    doc = await ordenVisible(id);
    Object.assign(doc, campos);
    await doc.save();
  } else {
    doc = await OrdenPago.create(campos);
  }
  return { id: String(doc._id), puntoOp: doc.puntoOp, numeroOp: doc.numeroOp };
}

async function borrarBorrador(id) {
  const doc = await ordenVisible(id);
  if (doc.estado !== 'borrador') throw fallo('La orden de pago ya está guardada.', 400);
  await borrarAdjuntosPago(doc._id);
  await doc.deleteOne();
}

function vistaOrden(doc) {
  return {
    id: String(doc._id),
    contacto: doc.contacto || '',
    puntoOp: doc.puntoOp || '',
    numeroOp: doc.numeroOp || '',
    numero: `${doc.puntoOp || ''}-${doc.numeroOp || ''}`,
    fechaPago: doc.fechaPago || '',
    estadoPago: doc.estadoPago || '',
    descripcion: doc.descripcion || '',
    retGananciasEtiqueta: doc.retGananciasEtiqueta || '',
    retGananciasImporte: formatPrecio(doc.retGananciasImporte || 0),
    retIibb: formatPrecio(doc.retIibb || 0),
    anticipo: formatPrecio(doc.anticipo || 0),
    descuentos: formatPrecio(doc.descuentos || 0),
    intereses: formatPrecio(doc.intereses || 0),
    diferenciaCambio: formatPrecio(doc.diferenciaCambio || 0),
    totalEstePago: formatPrecio(doc.totalEstePago || 0),
    saldoFacturas: formatPrecio(doc.saldoFacturas || 0),
    totalPagar: formatPrecio(doc.totalPagar || 0),
    totalPagado: formatPrecio(doc.totalPagado || 0),
    facturas: (doc.facturas || []).map((fila) => ({
      ...fila,
      total: formatPrecio(fila.total || 0),
      aplicado: formatPrecio(fila.aplicado || 0),
      saldoAnterior: formatPrecio(fila.saldoAnterior || 0),
      estePago: formatPrecio(fila.estePago || 0),
      saldo: formatPrecio(fila.saldo || 0),
    })),
    medios: (doc.medios || []).map((fila) => ({
      ...fila,
      importe: formatPrecio(fila.importe || 0),
    })),
  };
}

async function listarAdjuntosPago(ordenId) {
  const filas = await AdjuntoPago.find({ orden: ordenId }).sort({ createdAt: -1 }).lean();
  return filas.map(publicoAdjunto);
}

async function subirAdjuntoPago(ordenId, archivo, usuario) {
  archivoValido(archivo);
  const guardado = `${crypto.randomBytes(16).toString('hex')}`;
  const destino = rutaLocal(ordenId, guardado);
  await fs.promises.mkdir(path.dirname(destino), { recursive: true });
  await fs.promises.writeFile(destino, archivo.buffer);
  const doc = await AdjuntoPago.create({
    orden: ordenId,
    nombre: nombreLimpio(archivo.originalname),
    tipo: tipoLimpio(archivo.mimetype),
    peso: archivo.buffer.length,
    archivo: guardado,
    usuario: texto(usuario, 120),
  });
  return publicoAdjunto(doc);
}

async function bajarAdjuntoPago(ordenId, adjuntoId) {
  if (!adjuntoId || !mongoose.isValidObjectId(adjuntoId)) throw fallo('El adjunto no existe.', 404);
  const doc = await AdjuntoPago.findOne({ _id: adjuntoId, orden: ordenId }).lean();
  if (!doc) throw fallo('El adjunto no existe.', 404);
  let buffer;
  try {
    buffer = await fs.promises.readFile(rutaLocal(ordenId, doc.archivo));
  } catch (err) {
    throw fallo('El adjunto no existe.', 404);
  }
  return {
    nombre: nombreLimpio(doc.nombre),
    tipo: tipoLimpio(doc.tipo),
    buffer,
  };
}

async function borrarAdjuntoPago(ordenId, adjuntoId) {
  if (!adjuntoId || !mongoose.isValidObjectId(adjuntoId)) throw fallo('El adjunto no existe.', 404);
  const doc = await AdjuntoPago.findOne({ _id: adjuntoId, orden: ordenId });
  if (!doc) throw fallo('El adjunto no existe.', 404);
  await fs.promises.unlink(rutaLocal(ordenId, doc.archivo)).catch(() => {});
  await doc.deleteOne();
}

async function borrarAdjuntosPago(ordenId) {
  const filas = await AdjuntoPago.find({ orden: ordenId }).select('archivo').lean();
  await AdjuntoPago.deleteMany({ orden: ordenId });
  await Promise.all(filas.map((fila) => fs.promises.unlink(rutaLocal(ordenId, fila.archivo)).catch(() => {})));
  await fs.promises.rm(path.resolve(RAIZ, String(ordenId)), { recursive: true, force: true }).catch(() => {});
}

module.exports = {
  datosPago,
  crearBorrador,
  ordenVisible,
  ordenGuardada,
  guardarOrden,
  borrarBorrador,
  vistaOrden,
  listarAdjuntosPago,
  subirAdjuntoPago,
  bajarAdjuntoPago,
  borrarAdjuntoPago,
};
