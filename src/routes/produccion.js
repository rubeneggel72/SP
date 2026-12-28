const express = require('express');
const mongoose = require('mongoose');
const OrdenManufactura = require('../models/OrdenManufactura');
const Empleado = require('../models/Empleado');
const RegistroTercerizacion = require('../models/RegistroTercerizacion');
const TiempoProduccion = require('../models/TiempoProduccion');
const Corte = require('../models/Corte');
const Documento = require('../models/Documento');
const User = require('../models/User');
const Notificacion = require('../models/Notificacion');
const { requireProduccionNav, requireAlgunaSeccion, quiereJson } = require('../middleware/auth');
const { terminarActualizacion } = require('../lib/actualizar');
const { veSeccion } = require('../lib/navVisibilidad');
const { asyncRoute } = require('../lib/asyncRoute');
const { avisar } = require('../lib/flash');
const { pageNum, paginar } = require('../lib/paginacion');
const { filtroOrdenes, fold, terminosBusqueda, coincideBusqueda } = require('../lib/texto');
const { urlBom, urlVenta, sesion, ejecutar } = require('../lib/odoo');
const { sincronizarOrdenes, clavesOrigen, leerVentas, olvidarVentas, materialesDeOrden, borrarOrdenFabricacion, agregarMaterialOrden, editarCantidadMaterialOrden, quitarMaterialOrden } = require('../lib/manufactura');
const { sincronizarCompras } = require('../lib/compras');
const { sincronizarVentas } = require('../lib/ventas');
const { sincronizarStock } = require('../lib/stock');
const { sincronizarContactos } = require('../lib/contactos');
const { sincronizarProyectos } = require('../lib/proyectos');
const { sincronizarCrm } = require('../lib/crm');
const { sincronizarContabilidad } = require('../lib/contabilidad');
const DespieceGenerico = require('../models/DespieceGenerico');
const { buscarProductos, leerFichaProducto, leerListasMaterial } = require('../lib/stock');
const { volverConDestino, renderElegirProductos } = require('../lib/elegirProductos');
const ProductoStock = require('../models/ProductoStock');
const ListaMaterial = require('../models/ListaMaterial');
const { enlaceDrive, nombreDesdeDrive } = require('../lib/drive');
const { clip, parseCantidad, formatCantidad, formatDia, formatFecha, parsePrecio } = require('../lib/format');
const { ROLES: ROLES_EMPLEADO, costosDeOrdenes, leerValores, leerIndices, guardarValores } = require('../lib/manoObra');
const { leerOrdenCompra, agregarCorteACompra, leerCantidadesRecibidas, asignarUrlCompra } = require('../lib/compra');
const { crearOrdenTercerizacion, anularOrdenTercerizacion, comprasVivas } = require('../lib/compras');
const { listarReposicionProduccion, recibidoDeAlmacen, aplicarEntregasReparacionPendientes } = require('../lib/materialesCompra');
const { etiquetaNivel } = require('../lib/roles');
const { notificarCorteNuevo, notificarDocumentoNuevo } = require('../lib/notificar');
const { crearProyectoOrden, eliminarProyectoOrden, nombreProyectoOrden } = require('../lib/proyectos');
const { aplicarPerfilEnHistorial } = require('../lib/perfil');
const { cotizacionOficial } = require('../lib/dolar');
const { filasRegistros, excelRegistros } = require('../lib/registrosAsignacion');
const { armarCierre, crearOrdenDeposito } = require('../lib/produccionDeposito');
const { leerChatter, publicarChatter, marcarPropias, borrarNota } = require('../lib/chatter');
const { leerAdjuntosOdoo, bajarAdjuntoOdoo, subirAdjuntoOdoo, borrarAdjuntoOdoo, enviarAdjunto } = require('../lib/adjuntos');
const { recibirAdjunto } = require('../lib/subirAdjunto');

const PAGE_SIZE = 20;
const ESTADOS_PRODUCCION = [
  { id: 'sin-comenzar', etiqueta: 'Sin comenzar' },
  { id: 'comenzado', etiqueta: 'En proceso' },
  { id: 'pausado', etiqueta: 'Pausado' },
  { id: 'completado', etiqueta: 'Completado' },
  { id: 'completo-parcial', etiqueta: 'Completo parcial' },
  { id: 'anulado', etiqueta: 'Anulado' },
];
const IDS_ESTADO = new Set(ESTADOS_PRODUCCION.map((estado) => estado.id));

function historialProduccion(orden) {
  return (orden.estadosProduccion || []).slice().sort((a, b) => new Date(b.creadoEn || 0) - new Date(a.creadoEn || 0));
}
const router = express.Router();

function cantidadCorte(valor) {
  if (String(valor ?? '').trim() === '') return 1;
  const n = parseCantidad(valor);
  return n > 0 ? n : 1;
}

function borradorCorte(body) {
  return {
    link: String(body.link || ''),
    cantidad: String(body.cantidad ?? '1'),
    nota: clip(body.nota, 4000),
  };
}

function ordenVisible(corte, ordenFija) {
  if (ordenFija) return ordenFija;
  const orden = corte.orden;
  if (orden && typeof orden === 'object' && orden.referencia != null) return orden;
  return null;
}

function textoCorte(corte, orden) {
  const pedida = corte.cantidad == null ? 1 : corte.cantidad;
  const partes = [
    corte.numero,
    corte.nombre,
    formatCantidad(pedida),
    corte.cantidadRecibida == null ? '' : formatCantidad(corte.cantidadRecibida),
    formatFecha(corte.createdAt),
    corte.ordenCompra,
    corte.confirmada == null ? '' : (corte.confirmada ? 'si' : 'no'),
    formatDia(corte.fechaEsperada),
    corte.proveedor,
    formatDia(corte.fechaCompra),
    corte.nota,
    orden && orden.referencia,
    orden && orden.origen,
    orden && orden.cliente,
    orden && orden.titulo,
    orden && orden.producto,
  ];
  return fold(partes.filter((parte) => parte != null && String(parte).trim()).join(' '));
}

function mismaRecibida(a, b) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return Math.abs(Number(a) - Number(b)) < 0.0005;
}

function diasDeAtraso(inicio) {
  const desde = diaIso(inicio);
  const hoy = diaIso(new Date());
  if (!desde || !hoy) return null;
  const [anio, mes, dia] = desde.split('-').map(Number);
  const [anioHoy, mesHoy, diaHoy] = hoy.split('-').map(Number);
  return Math.round((Date.UTC(anioHoy, mesHoy - 1, diaHoy) - Date.UTC(anio, mes - 1, dia)) / 86400000);
}

function signoReclamo(corte) {
  const pedida = Number(corte.cantidad == null ? 1 : corte.cantidad);
  const recibida = Number(corte.cantidadRecibida);
  if (corte.cantidadRecibida == null || !Number.isFinite(recibida) || !(recibida + 0.0005 < pedida)) return '';
  const dias = diasDeAtraso(corte.orden && corte.orden.fechaEstimadaInicio);
  if (dias == null || dias < 0) return '';
  if (dias >= 15) return '!!!';
  if (dias >= 6) return '!!';
  return '!';
}

function pintar(corte) {
  const pedida = Number(corte.cantidad == null ? 1 : corte.cantidad);
  if (corte.cantidadRecibida == null || !Number.isFinite(Number(corte.cantidadRecibida))) {
    corte.recibidaClase = '';
  } else {
    corte.recibidaClase = Math.abs(pedida - Number(corte.cantidadRecibida)) < 0.0005 ? 'bien' : 'mal';
  }
  if (corte.confirmada === true) corte.confirmadaClase = 'bien';
  else if (corte.confirmada === false) corte.confirmadaClase = 'mal';
  else corte.confirmadaClase = '';
  const esperada = diaIso(corte.fechaEsperada);
  const inicio = diaIso(corte.orden && corte.orden.fechaEstimadaInicio);
  corte.esperadaTardia = Boolean(esperada && inicio && esperada > inicio);
  corte.reclamoDias = diasDeAtraso(corte.orden && corte.orden.fechaEstimadaInicio);
  corte.reclamo = signoReclamo(corte);
}

async function aplicarRecibidas(cortes, ordenFija) {
  if (!cortes.length) return;
  let consultaOk = false;
  let mapa = new Map();
  const conCompra = cortes.some((corte) => String(corte.ordenCompra || '').trim());
  if (conCompra) {
    try {
      mapa = await leerCantidadesRecibidas(cortes);
      consultaOk = true;
    } catch (err) {
      consultaOk = false;
    }
  } else {
    consultaOk = true;
  }
  const ops = [];
  for (const corte of cortes) {
    const anterior = corte.cantidadRecibida;
    if (!String(corte.ordenCompra || '').trim()) corte.cantidadRecibida = null;
    else if (mapa.has(String(corte._id))) corte.cantidadRecibida = mapa.get(String(corte._id));
    else if (consultaOk) corte.cantidadRecibida = null;
    const texto = textoCorte(corte, ordenVisible(corte, ordenFija));
    if (!mismaRecibida(anterior, corte.cantidadRecibida) || texto !== (corte.textoFold || '')) {
      ops.push({
        updateOne: {
          filter: { _id: corte._id },
          update: { $set: { cantidadRecibida: corte.cantidadRecibida, textoFold: texto } },
        },
      });
    }
    corte.textoFold = texto;
    pintar(corte);
  }
  if (ops.length) await Corte.bulkWrite(ops);
}

async function completarTextosPendientes() {
  const pendientes = await Corte.find({
    $or: [{ textoFold: '' }, { textoFold: null }, { textoFold: { $exists: false } }],
  }).populate('orden').limit(500).lean();
  if (!pendientes.length) return;
  await Corte.bulkWrite(pendientes.map((corte) => ({
    updateOne: {
      filter: { _id: corte._id },
      update: { $set: { textoFold: textoCorte(corte, ordenVisible(corte)) } },
    },
  })));
}

function etiquetaRol(nivel) {
  return etiquetaNivel(nivel);
}

function textoDocumento(doc, orden) {
  const partes = [
    doc.numero,
    doc.nombre,
    formatFecha(doc.createdAt),
    doc.nota,
    doc.rol,
  ];
  const areas = [
    ['compras', 'porcentajeCompras', 'compras'],
    ['produccion', 'porcentajeProduccion', 'produccion'],
    ['calidad', 'porcentajeCalidad', 'calidad'],
    ['ingenieria', 'porcentajeIngenieria', 'ingenieria'],
  ];
  areas.forEach(([flag, campo, nombre]) => {
    if (!doc[flag]) return;
    const n = doc[campo] != null ? doc[campo] : (doc.porcentaje || 0);
    partes.push(nombre, `${n}%`);
  });
  if (orden) {
    partes.push(orden.referencia, orden.origen, orden.cliente, orden.titulo, orden.producto);
  }
  return fold(partes.filter((parte) => parte != null && String(parte).trim()).join(' '));
}

function porcentajeDoc(valor) {
  const n = Math.round(Number(valor) / 25) * 25;
  if (!Number.isFinite(n)) return 0;
  return Math.min(100, Math.max(0, n));
}

function borradorDocumento(body) {
  const compras = body.compras === '1';
  const produccion = body.produccion === '1';
  const calidad = body.calidad === '1';
  const ingenieria = body.ingenieria === '1';
  return {
    link: String(body.link || ''),
    compras,
    produccion,
    calidad,
    ingenieria,
    porcentajeCompras: compras ? porcentajeDoc(body.porcentajeCompras) : 0,
    porcentajeProduccion: produccion ? porcentajeDoc(body.porcentajeProduccion) : 0,
    porcentajeCalidad: calidad ? porcentajeDoc(body.porcentajeCalidad) : 0,
    porcentajeIngenieria: ingenieria ? porcentajeDoc(body.porcentajeIngenieria) : 0,
  };
}

function puedeCambiarDocumento(user, doc) {
  if (!user) return false;
  if (user.nivel === 'administrador' || user.nivel === 'supervisor') return true;
  return !!doc.creadoPor && String(doc.creadoPor) === String(user.id);
}

function etiquetaRolEmpleado(rol) {
  return (ROLES_EMPLEADO.find((item) => item.id === rol) || {}).etiqueta || '';
}

async function personalDeOrden(ordenId) {
  const id = String(ordenId);
  const registros = await TiempoProduccion.find({ 'horas.orden': ordenId }).select('empleado nombre rol horas').lean();
  const totales = new Map();
  registros.forEach((registro) => {
    const clave = String(registro.empleado || '');
    if (!clave) return;
    const horas = (registro.horas || []).filter((hora) => hora && String(hora.orden || '') === id).length;
    if (!horas) return;
    const previo = totales.get(clave) || { empleado: registro.empleado, nombre: registro.nombre || '', rol: registro.rol || '', horas: 0 };
    previo.horas += horas;
    if (!previo.nombre && registro.nombre) previo.nombre = registro.nombre;
    if (!previo.rol && registro.rol) previo.rol = registro.rol;
    totales.set(clave, previo);
  });
  const ids = [...totales.values()].map((item) => item.empleado).filter(Boolean);
  const [empleados, indices] = await Promise.all([
    ids.length ? Empleado.find({ _id: { $in: ids } }).select('nombre rol').lean() : [],
    leerIndices(),
  ]);
  const porId = new Map(empleados.map((empleado) => [String(empleado._id), empleado]));
  const personas = [...totales.values()].map((item) => {
    const empleado = porId.get(String(item.empleado || ''));
    const rolId = (empleado && empleado.rol) || item.rol || '';
    const indice = indices[rolId];
    const costo = indice == null ? null : Math.round(item.horas * Number(indice) * 100) / 100;
    return {
      nombre: (empleado && empleado.nombre) || item.nombre || '—',
      rol: etiquetaRolEmpleado(rolId) || 'Sin rol',
      rolId,
      horas: item.horas,
      costo,
    };
  }).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  const roles = ROLES_EMPLEADO.map((rol) => {
    const delRol = personas.filter((persona) => persona.rolId === rol.id);
    const horas = delRol.reduce((suma, persona) => suma + persona.horas, 0);
    const costo = delRol.some((persona) => persona.costo != null)
      ? Math.round(delRol.reduce((suma, persona) => suma + (persona.costo || 0), 0) * 100) / 100
      : null;
    return { etiqueta: rol.etiqueta, horas, costo };
  }).filter((rol) => rol.horas > 0);
  const horasTotal = personas.reduce((suma, persona) => suma + persona.horas, 0);
  const costoTotal = personas.some((persona) => persona.costo != null)
    ? Math.round(personas.reduce((suma, persona) => suma + (persona.costo || 0), 0) * 100) / 100
    : null;
  return { personas, roles, horasTotal, costoTotal };
}

function numeroLinea(valor) {
  const s = String(valor ?? '').trim();
  if (!s) return null;
  let limpio = s.replace(/\s/g, '');
  if (limpio.includes(',') && limpio.includes('.')) limpio = limpio.replace(/\./g, '').replace(',', '.');
  else if (limpio.includes(',')) limpio = limpio.replace(',', '.');
  const n = Number(limpio);
  if (!Number.isFinite(n) || n < 0 || n > 1e6) return null;
  return Math.round(n * 1000) / 1000;
}

function redondearCantidad(valor) {
  return Math.round((Number(valor) || 0) * 1000) / 1000;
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
        usado: Number(linea.usado) || 0,
      });
      ordenIds.push(clave);
      return;
    }
    previa.porUsar = redondearCantidad(previa.porUsar + (Number(linea.porUsar) || 0));
    previa.usado = redondearCantidad(previa.usado + (Number(linea.usado) || 0));
  });
  return ordenIds.map((clave) => {
    const linea = mapa.get(clave);
    return {
      ...linea,
      porUsar: redondearCantidad(linea.porUsar * factor),
      usado: redondearCantidad(linea.usado * factor),
    };
  });
}

function tituloDeLista(lista, indice, total) {
  const titulo = String(lista.titulo || '').trim();
  if (titulo) return titulo;
  return total === 1 ? 'Lista de materiales' : `Lista ${indice + 1}`;
}

async function productoDeOrden(nombre) {
  const limpio = String(nombre || '').replace(/\s+/g, ' ').trim();
  if (!limpio) return null;
  const exacto = await ProductoStock.findOne({ nombre: limpio }).lean();
  if (exacto) return exacto;
  const seguro = limpio.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return ProductoStock.findOne({ nombre: new RegExp(`^${seguro}$`, 'i') }).lean();
}

async function listasDelProducto(nombre) {
  const local = await productoDeOrden(nombre);
  if (!local) return [];
  const tiene = await ListaMaterial.exists({ productoId: local.odooId });
  if (!tiene) return [];
  const ficha = await leerFichaProducto(local.odooId);
  if (!ficha) return [];
  const listas = await leerListasMaterial(ficha);
  return listas.map((lista, i) => ({
    id: lista.id,
    titulo: tituloDeLista(lista, i, listas.length),
    lineas: (lista.lineas || []).map((linea) => ({
      productoId: linea.id,
      nombre: linea.nombre || '',
      codigo: linea.codigo || '',
      unidad: linea.unidad || '',
      porUsar: Number(linea.porUsar) || 0,
      usado: Number(linea.usado) || 0,
    })),
  }));
}

async function materialesArmados(orden) {
  const listas = await listasDelProducto(orden.producto);
  const elegida = Number(orden.listaElegidaId) || null;
  let lista = listas.find((item) => item.id === elegida) || null;
  if (!lista && listas.length === 1) lista = listas[0];
  const extras = lista
    ? (orden.lineasExtra || []).filter((linea) => Number(linea.listaId) === Number(lista.id))
    : [];
  const lineas = lista ? totalDeOrden([...(lista.lineas || []), ...extras], orden.cantidad) : [];
  const producto = await productoDeOrden(orden.producto);
  return { lineas, producto };
}

async function mostrarOrden(res, orden, extra) {
  const cortes = await Corte.find({ orden: orden._id }).sort({ numero: 1 }).lean();
  const documentos = await Documento.find({ orden: orden._id }).sort({ numero: 1 }).lean();
  const usuario = res.req.session && res.req.session.user;
  const sector = sectorDe(res.req);
  const permisos = permisosSector(usuario, sector);
  documentos.forEach((doc) => {
    doc.puedeCambiar = permisos.agregarDocumentos && puedeCambiarDocumento(usuario, doc);
  });
  await aplicarRecibidas(cortes, orden);
  await asignarUrlCompra(cortes);
  const historial = historialProduccion(orden);
  await aplicarPerfilEnHistorial(historial);
  const personalHoras = await personalDeOrden(orden._id);
  const productoLocal = await productoDeOrden(orden.producto);
  let listasProducto = [];
  let listasError = '';
  let materialesOdoo = [];
  let materialesOdooError = '';
  try {
    listasProducto = await listasDelProducto(orden.producto);
  } catch (err) {
    listasError = 'No se pudieron leer las listas de materiales.';
  }
  let recibidoAlmacen = new Map();
  try {
    await aplicarEntregasReparacionPendientes();
    recibidoAlmacen = await recibidoDeAlmacen(orden._id);
    materialesOdoo = await materialesDeOrden(orden.odooId);
    const idsOdoo = [...new Set(materialesOdoo.map((linea) => Number(linea.productoId)).filter(Boolean))];
    if (idsOdoo.length) {
      const productos = await ProductoStock.find({ odooId: { $in: idsOdoo } }).select('odooId codigo').lean();
      const codigos = new Map(productos.map((producto) => [producto.odooId, producto.codigo || '']));
      materialesOdoo.forEach((linea) => { linea.codigo = codigos.get(linea.productoId) || ''; });
    }
    const recibido = recibidoAlmacen;
    const necesario = new Map();
    materialesOdoo.forEach((linea) => {
      const id = Number(linea.productoId);
      if (!id) return;
      necesario.set(id, Math.round(((necesario.get(id) || 0) + (Number(linea.cantidad) || 0)) * 1000) / 1000);
    });
    materialesOdoo.forEach((linea) => {
      const id = Number(linea.productoId);
      const pide = id ? (necesario.get(id) || 0) : (Number(linea.cantidad) || 0);
      const hay = id ? (recibido.get(id) || 0) : 0;
      linea.recibida = hay;
      linea.necesaria = pide;
      linea.luzRecibida = hay <= 0.0001 ? 'no' : (hay + 0.0001 >= pide ? 'hay' : 'parcial');
    });
  } catch (err) {
    materialesOdooError = 'No se pudieron leer los materiales cargados en Odoo.';
  }
  const materialesRecibidos = materialesOdoo.filter((linea) => Number(linea.productoId));
  let luzMateriales = '';
  if (materialesRecibidos.length) {
    const completos = materialesRecibidos.every((linea) => linea.luzRecibida === 'hay');
    const alguno = materialesRecibidos.some((linea) => (Number(linea.recibida) || 0) > 0.0001);
    luzMateriales = completos ? 'hay' : (alguno ? 'parcial' : 'no');
  }
  const elegida = Number(orden.listaElegidaId) || null;
  let listaVista = listasProducto.find((lista) => lista.id === elegida) || null;
  if (!listaVista && listasProducto.length === 1) listaVista = listasProducto[0];
  const lineasExtra = listaVista
    ? (orden.lineasExtra || []).filter((linea) => Number(linea.listaId) === Number(listaVista.id))
    : [];
  const totalLista = listaVista
    ? totalDeOrden([...(listaVista.lineas || []), ...lineasExtra], orden.cantidad)
    : [];
  const idsStock = [...new Set(
    [...(listaVista ? listaVista.lineas : []), ...lineasExtra, ...totalLista]
      .map((linea) => Number(linea.productoId))
      .filter(Boolean)
  )];
  const necesario = new Map(totalLista.map((linea) => [Number(linea.productoId), Number(linea.porUsar) || 0]));
  if (idsStock.length) {
    const existencias = await ProductoStock.find({ odooId: { $in: idsStock } }).select('odooId existencia').lean();
    const stock = new Map(existencias.map((producto) => [producto.odooId, Number(producto.existencia) || 0]));
    const marcar = (linea) => {
      const id = Number(linea.productoId);
      const hay = stock.get(id) || 0;
      const pide = necesario.get(id) || 0;
      linea.existencia = hay;
      linea.necesario = pide;
      linea.hayStock = hay + 0.0001 >= pide;
    };
    if (listaVista) listaVista.lineas.forEach(marcar);
    lineasExtra.forEach(marcar);
    totalLista.forEach(marcar);
  }
  const marcarRecibida = (linea, pide) => {
    const id = Number(linea.productoId);
    const hay = id ? (recibidoAlmacen.get(id) || 0) : 0;
    const necesarioLinea = Number(pide) || 0;
    linea.recibida = hay;
    linea.luzRecibida = hay <= 0.0001 ? 'no' : (hay + 0.0001 >= necesarioLinea ? 'hay' : 'parcial');
  };
  if (listaVista) {
    listaVista.lineas.forEach((linea) => marcarRecibida(linea, (Number(linea.porUsar) || 0) * (Number(orden.cantidad) || 0)));
  }
  lineasExtra.forEach((linea) => marcarRecibida(linea, (Number(linea.porUsar) || 0) * (Number(orden.cantidad) || 0)));
  totalLista.forEach((linea) => marcarRecibida(linea, linea.porUsar));
  res.render('orden', {
    title: orden.referencia || 'Orden de manufactura',
    seccion: sector,
    claseCuerpo: 'con-actividad',
    desde: sector === 'produccion' ? '' : sector,
    permisos,
    orden: {
      ...orden,
      urlLista: urlBom(orden.bomId),
      fechaEstimadaInicioInput: diaIso(orden.fechaEstimadaInicio),
      fechaEstimadaInput: diaIso(orden.fechaEstimada),
    },
    cortes,
    documentos,
    estadosProduccion: ESTADOS_PRODUCCION,
    historialProduccion: historial,
    personalHoras,
    puedeEstado: permisos.editarEstado,
    borrador: extra && extra.borrador,
    listasProducto,
    listaVista,
    listasError,
    lineasExtra,
    totalLista,
    productoOrdenId: productoLocal ? productoLocal.odooId : null,
    materialesOdoo,
    materialesOdooError,
    luzMateriales,
  });
}

router.get('/produccion', requireProduccionNav, (req, res) => {
  res.render('produccion', { title: 'Producción', seccion: 'produccion' });
});

router.get('/produccion/stock-reponer', requireAlgunaSeccion(['produccion', 'manufactura']), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const terminos = terminosBusqueda(q);
  let filas = [];
  let aviso = '';
  try {
    filas = await listarReposicionProduccion();
  } catch (err) {
    aviso = 'No se pudo leer el stock a reponer.';
  }
  if (terminos.length) {
    filas = filas.filter((fila) => {
      const texto = fold([
        fila.origen,
        fila.referencia,
        fila.producto,
        ...fila.componentes.map((linea) => `${linea.nombre} ${linea.codigo}`),
      ].join(' '));
      return coincideBusqueda(texto, terminos);
    });
  }
  res.render('compras-materiales', {
    title: 'Stock a reponer',
    seccion: 'stock-reponer-produccion',
    filas,
    q,
    aviso,
    desde: '',
    puedeOperar: false,
    titulo: 'Stock a reponer',
    accionBusqueda: '/produccion/stock-reponer',
    vacio: q ? 'Ningún producto coincide con la búsqueda.' : 'No hay productos STK y FAP por debajo de la cantidad mínima.',
  });
}));

function esAdministrador(user) {
  return !!user && (user.nivel === 'administrador' || user.nivel === 'supervisor');
}

function puedeCargarPersonal(user) {
  return !!user && (user.nivel === 'produccion' || esAdministrador(user));
}

const IDS_ROL_EMPLEADO = new Set(ROLES_EMPLEADO.map((rol) => rol.id));

function rolEmpleado(valor) {
  const id = String(valor || '');
  return IDS_ROL_EMPLEADO.has(id) ? id : '';
}

const HORAS_DIA = 13;
const ZONA_DIA = 'America/Argentina/Buenos_Aires';
const TONOS_PROYECTO = ['#3B6DA8', '#0f8a4b', '#b45309', '#6d28d9', '#0e7490', '#be123c', '#4d7c0f', '#1d4ed8'];

function hoyISO() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONA_DIA,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function parseDia(valor) {
  const s = String(valor || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [anio, mes, dia] = s.split('-').map(Number);
  const fecha = new Date(Date.UTC(anio, mes - 1, dia));
  if (fecha.getUTCFullYear() !== anio || fecha.getUTCMonth() !== mes - 1 || fecha.getUTCDate() !== dia) return null;
  return s;
}

function sumarDia(iso, delta) {
  const [anio, mes, dia] = iso.split('-').map(Number);
  return new Date(Date.UTC(anio, mes - 1, dia + delta)).toISOString().slice(0, 10);
}

function etiquetaDia(iso) {
  const [anio, mes, dia] = iso.split('-').map(Number);
  const texto = new Intl.DateTimeFormat('es-AR', {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(Date.UTC(anio, mes - 1, dia)));
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

function etiquetaProyecto(orden) {
  const ref = String((orden && orden.referencia) || '').trim();
  const prod = String((orden && orden.producto) || '').trim();
  if (ref && prod) return `${ref} · ${prod}`;
  return ref || prod || 'Proyecto';
}

function tonoProyecto(id) {
  const s = String(id || '');
  let n = 0;
  for (let i = 0; i < s.length; i += 1) n = (n + s.charCodeAt(i)) % TONOS_PROYECTO.length;
  return TONOS_PROYECTO[n];
}

function horasEnBlanco() {
  return Array.from({ length: HORAS_DIA }, () => ({ orden: null, referencia: '', producto: '' }));
}

function normalizarHoras(horas) {
  const lista = horasEnBlanco();
  (horas || []).forEach((hora, i) => {
    if (i >= HORAS_DIA || !hora) return;
    lista[i] = {
      orden: hora.orden || null,
      referencia: hora.referencia || '',
      producto: hora.producto || '',
    };
  });
  return lista;
}

function leyendaHoras(horas) {
  const partes = [];
  let etiqueta = '';
  let n = 0;
  const cerrar = () => {
    if (n) partes.push(`${n} h · ${etiqueta}`);
  };
  horas.forEach((hora) => {
    const texto = hora && hora.orden ? etiquetaProyecto(hora) : '';
    if (!texto) {
      cerrar();
      etiqueta = '';
      n = 0;
      return;
    }
    if (texto === etiqueta) n += 1;
    else {
      cerrar();
      etiqueta = texto;
      n = 1;
    }
  });
  cerrar();
  return partes.join('  ·  ');
}

function puedeMarcarTiempo(user) {
  return !!user && (user.nivel === 'produccion' || esAdministrador(user));
}

async function proyectosEnProceso() {
  const ordenes = await OrdenManufactura.find({ oculto: { $ne: true } })
    .select('referencia producto estadosProduccion')
    .lean();
  return ordenes
    .filter((orden) => {
      const ultimo = historialProduccion(orden)[0];
      return ultimo && ultimo.estado === 'comenzado';
    })
    .map((orden) => ({
      id: String(orden._id),
      etiqueta: etiquetaProyecto(orden),
    }))
    .sort((a, b) => a.etiqueta.localeCompare(b.etiqueta, 'es'));
}

router.get('/produccion/asignacion', requireProduccionNav, asyncRoute(async (req, res) => {
  const hoy = hoyISO();
  const pedido = parseDia(req.query.dia);
  const dia = pedido && pedido <= hoy ? pedido : hoy;
  if (req.query.dia && pedido !== dia) return res.redirect('/produccion/asignacion');
  const empleados = await Empleado.find().sort({ createdAt: 1 }).lean();
  const registros = await TiempoProduccion.find({
    fecha: dia,
    empleado: { $in: empleados.map((empleado) => empleado._id) },
  }).lean();
  const porEmpleado = new Map(registros.map((registro) => [String(registro.empleado), registro]));
  const filaDe = (empleado) => {
    const registro = porEmpleado.get(String(empleado._id));
    const horas = normalizarHoras(registro && registro.horas).map((hora) => ({
      orden: hora.orden ? String(hora.orden) : '',
      etiqueta: hora.orden ? etiquetaProyecto(hora) : '',
      tono: hora.orden ? tonoProyecto(hora.orden) : '',
    }));
    return { empleado, horas, leyenda: leyendaHoras(normalizarHoras(registro && registro.horas)) };
  };
  const propios = empleados.filter((empleado) => !empleado.tercero).map(filaDe);
  const terceros = empleados.filter((empleado) => empleado.tercero).map(filaDe);
  const filas = propios.slice();
  if (terceros.length) {
    filas.push({ tipo: 'terceros' });
    terceros.forEach((fila) => filas.push(fila));
  }
  res.render('asignacion', {
    title: 'Asignación de trabajos',
    seccion: 'produccion',
    dia,
    hoy,
    anterior: sumarDia(dia, -1),
    siguiente: dia < hoy ? sumarDia(dia, 1) : '',
    etiquetaDia: etiquetaDia(dia),
    filas,
    proyectos: await proyectosEnProceso(),
    puedeMarcar: puedeMarcarTiempo(req.session.user),
    total: empleados.length,
    empleados: empleados
      .map((empleado) => ({ id: String(empleado._id), nombre: empleado.nombre || '' }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')),
    rolesEmpleado: ROLES_EMPLEADO,
  });
}));

router.get('/produccion/asignacion/registros', requireProduccionNav, asyncRoute(async (req, res) => {
  const hoy = hoyISO();
  const desde = parseDia(req.query.desde);
  const hasta = parseDia(req.query.hasta);
  if (!desde || !hasta) {
    avisar(req, 'error', 'Elegí desde qué fecha hasta qué fecha.');
    return res.redirect('/produccion/asignacion');
  }
  if (desde > hoy || hasta > hoy) {
    avisar(req, 'error', 'Las fechas tienen que ser de hoy o de un día anterior.');
    return res.redirect('/produccion/asignacion');
  }
  if (desde > hasta) {
    avisar(req, 'error', 'La fecha desde tiene que ser anterior o igual a la hasta.');
    return res.redirect('/produccion/asignacion');
  }
  const alcance = ['rol', 'empleado'].includes(req.query.alcance) ? req.query.alcance : 'todo';
  const roles = [].concat(req.query.rol || []).map((rol) => rolEmpleado(rol)).filter(Boolean);
  const empleadoId = String(req.query.empleado || '');
  if (alcance === 'rol' && !roles.length) {
    avisar(req, 'error', 'Elegí al menos un rol.');
    return res.redirect('/produccion/asignacion');
  }
  if (alcance === 'empleado' && !mongoose.isValidObjectId(empleadoId)) {
    avisar(req, 'error', 'Elegí un empleado.');
    return res.redirect('/produccion/asignacion');
  }
  const filas = await filasRegistros({ desde, hasta, alcance, roles, empleadoId });
  const archivo = excelRegistros(filas);
  const nombre = desde === hasta
    ? `registros-${desde}.xlsx`
    : `registros-${desde}-al-${hasta}.xlsx`;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${nombre}"`);
  return res.send(archivo);
}));

router.post('/produccion/asignacion/hora', requireProduccionNav, asyncRoute(async (req, res) => {
  if (!puedeMarcarTiempo(req.session.user)) {
    return res.status(403).json({ error: 'Solo Producción o un administrador puede cargar las horas.' });
  }
  const fecha = parseDia(req.body.fecha);
  const hoy = hoyISO();
  if (!fecha || fecha > hoy) return res.status(400).json({ error: 'Elegí hoy o un día anterior.' });
  const desde = Number(req.body.desde ?? req.body.indice);
  const hasta = Number(req.body.hasta ?? req.body.indice);
  if (!Number.isInteger(desde) || !Number.isInteger(hasta) || desde < 0 || hasta > HORAS_DIA - 1 || desde > hasta) {
    return res.status(400).json({ error: 'La hora no es válida.' });
  }
  if (!mongoose.isValidObjectId(req.body.empleado)) {
    return res.status(400).json({ error: 'El empleado no existe.' });
  }
  const empleado = await Empleado.findById(req.body.empleado).select('nombre tercero rol').lean();
  if (!empleado) return res.status(404).json({ error: 'El empleado no existe.' });

  let marca = { orden: null, referencia: '', producto: '' };
  const ordenId = String(req.body.orden || '');
  if (ordenId) {
    if (!mongoose.isValidObjectId(ordenId)) return res.status(400).json({ error: 'El proyecto no existe.' });
    const orden = await OrdenManufactura.findById(ordenId)
      .select('referencia producto estadosProduccion oculto')
      .lean();
    const ultimo = orden && historialProduccion(orden)[0];
    if (!orden || orden.oculto || !ultimo || ultimo.estado !== 'comenzado') {
      return res.status(400).json({ error: 'Ese proyecto no está en proceso.' });
    }
    marca = { orden: orden._id, referencia: orden.referencia || '', producto: orden.producto || '' };
  }

  let doc = await TiempoProduccion.findOne({ empleado: empleado._id, fecha });
  if (!doc) doc = new TiempoProduccion({ empleado: empleado._id, fecha, horas: horasEnBlanco() });
  const horas = normalizarHoras(doc.horas);
  for (let i = desde; i <= hasta; i += 1) horas[i] = { ...marca };
  if (!horas.some((hora) => hora.orden)) {
    if (!doc.isNew) await TiempoProduccion.deleteOne({ _id: doc._id });
    return res.json({ ok: true, desde, hasta, orden: '', etiqueta: '', tono: '' });
  }
  doc.nombre = empleado.nombre || '';
  doc.rol = empleado.rol || '';
  doc.tercero = !!empleado.tercero;
  doc.horas = horas;
  doc.markModified('horas');
  await doc.save();
  return res.json({
    ok: true,
    desde,
    hasta,
    orden: marca.orden ? String(marca.orden) : '',
    etiqueta: marca.orden ? etiquetaProyecto(marca) : '',
    tono: marca.orden ? tonoProyecto(marca.orden) : '',
  });
}));

router.get('/produccion/personal', requireProduccionNav, asyncRoute(async (req, res) => {
  const empleados = await Empleado.find().sort({ createdAt: 1 }).lean();
  res.render('personal', {
    title: 'Personal',
    seccion: 'produccion',
    empleados,
    rolesEmpleado: ROLES_EMPLEADO,
    puedeCargar: puedeCargarPersonal(req.session.user),
    puedeEditar: esAdministrador(req.session.user),
  });
}));

router.post('/produccion/personal', requireProduccionNav, asyncRoute(async (req, res) => {
  if (!puedeCargarPersonal(req.session.user)) {
    avisar(req, 'error', 'Solo Producción o un administrador puede agregar empleados.');
    return res.redirect('/produccion/personal');
  }
  const nombre = String(req.body.nombre || '').trim().slice(0, 120);
  if (!nombre) {
    avisar(req, 'error', 'Escribí el nombre completo.');
    return res.redirect('/produccion/personal');
  }
  const rol = rolEmpleado(req.body.rol);
  if (!rol) {
    avisar(req, 'error', 'Elegí el rol del empleado.');
    return res.redirect('/produccion/personal');
  }
  await Empleado.create({
    nombre,
    rol,
    tercero: req.body.tercero === '1',
    creadoPor: String(req.session.user.id),
  });
  avisar(req, 'ok', 'Se agregó el empleado.');
  return res.redirect('/produccion/personal');
}));

router.post('/produccion/personal/guardar', requireProduccionNav, asyncRoute(async (req, res) => {
  if (!esAdministrador(req.session.user)) {
    avisar(req, 'error', 'Solo un administrador puede modificar el personal.');
    return res.redirect('/produccion/personal');
  }
  const ids = [].concat(req.body.ids || []);
  const nombres = [].concat(req.body.nombre || []);
  const roles = [].concat(req.body.rol || []);
  const terceros = new Set([].concat(req.body.tercero || []).map(String));
  for (let i = 0; i < ids.length; i += 1) {
    if (!mongoose.isValidObjectId(ids[i])) continue;
    const nombre = String(nombres[i] || '').trim().slice(0, 120);
    if (!nombre) continue;
    await Empleado.updateOne(
      { _id: ids[i] },
      { $set: { nombre, rol: rolEmpleado(roles[i]), tercero: terceros.has(String(ids[i])) } }
    );
  }
  avisar(req, 'ok', 'Se guardó el personal.');
  return res.redirect('/produccion/personal');
}));

router.post('/produccion/personal/:id/borrar', requireProduccionNav, asyncRoute(async (req, res) => {
  if (!esAdministrador(req.session.user)) {
    avisar(req, 'error', 'Solo un administrador puede modificar el personal.');
    return res.redirect('/produccion/personal');
  }
  if (!mongoose.isValidObjectId(req.params.id)) {
    avisar(req, 'error', 'El empleado no existe.');
    return res.redirect('/produccion/personal');
  }
  const resultado = await Empleado.deleteOne({ _id: req.params.id });
  if (!resultado.deletedCount) {
    avisar(req, 'error', 'El empleado no existe.');
    return res.redirect('/produccion/personal');
  }
  avisar(req, 'ok', 'Se borró el empleado.');
  return res.redirect('/produccion/personal');
}));

const ESTADOS_TERCERIZACION = [
  { id: 'pendiente', etiqueta: 'Pendiente' },
  { id: 'en-proceso', etiqueta: 'En proceso' },
  { id: 'terminado', etiqueta: 'Terminado' },
  { id: 'finalizado', etiqueta: 'Finalizado' },
];
const IDS_TERCERIZACION = new Set(ESTADOS_TERCERIZACION.map((estado) => estado.id));

function cierraTercerizacion(estado) {
  return estado === 'terminado' || estado === 'finalizado';
}

function diaEstimado(valor) {
  const texto = String(valor || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(texto) ? texto : '';
}

function marcaDia(iso) {
  const partes = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!partes) return '';
  return String(Date.UTC(Number(partes[1]), Number(partes[2]) - 1, Number(partes[3])));
}

function textoDia(iso) {
  const partes = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!partes) return '';
  return `${partes[3]}/${partes[2]}/${partes[1]}`;
}

function diaAR(fecha) {
  if (!fecha) return '';
  const date = new Date(fecha);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function instanteDia(iso) {
  const partes = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!partes) return null;
  return new Date(Date.UTC(Number(partes[1]), Number(partes[2]) - 1, Number(partes[3]), 15, 0, 0));
}

const ORDEN_TERCERIZACION = {
  orden: (item) => item.ordenTexto || '',
  empleado: (item) => item.empleadoTexto || '',
  precio: (item) => (item.precio == null ? null : item.precio),
  creacion: (item) => (item.createdAt ? new Date(item.createdAt).getTime() : null),
  dolar: (item) => (item.cotizacionDolar == null ? null : item.cotizacionDolar),
  dolares: (item) => (item.precioDolares == null ? null : item.precioDolares),
  estimada: (item) => (marcaDia(item.fechaEstimada) ? Number(marcaDia(item.fechaEstimada)) : null),
  finalizacion: (item) => (item.fechaFinalizacion ? new Date(item.fechaFinalizacion).getTime() : null),
  estado: (item) => item.estado || '',
  compra: (item) => item.compraNumero || '',
};

function compararTercerizacion(col, dir) {
  const valor = ORDEN_TERCERIZACION[col];
  if (!valor) return () => 0;
  const factor = dir === 'desc' ? -1 : 1;
  return (a, b) => {
    const va = valor(a);
    const vb = valor(b);
    const vacioA = va == null || va === '';
    const vacioB = vb == null || vb === '';
    if (vacioA && vacioB) return 0;
    if (vacioA) return 1;
    if (vacioB) return -1;
    const cmp = typeof va === 'number'
      ? va - vb
      : String(va).localeCompare(String(vb), 'es', { sensitivity: 'base', numeric: true });
    return cmp * factor;
  };
}

async function datosTercerizacion() {
  const [todas, empleados] = await Promise.all([
    OrdenManufactura.find({ oculto: { $ne: true } }).select('referencia producto estadosProduccion').lean(),
    Empleado.find({ tercero: true }).select('nombre').sort({ nombre: 1 }).lean(),
  ]);
  const ordenes = todas
    .filter((orden) => {
      const ultimo = historialProduccion(orden)[0];
      return ultimo && ultimo.estado === 'comenzado';
    })
    .sort((a, b) => etiquetaProyecto(a).localeCompare(etiquetaProyecto(b), 'es'));
  return { ordenes, empleados };
}

router.get('/produccion/tercerizacion', requireProduccionNav, asyncRoute(async (req, res) => {
  const columnas = new Set(Object.keys(ORDEN_TERCERIZACION));
  const col = columnas.has(req.query.col) ? req.query.col : '';
  const dir = req.query.dir === 'desc' ? 'desc' : 'asc';
  const registros = await RegistroTercerizacion.find()
    .populate('orden', 'referencia')
    .populate('empleado', 'nombre')
    .lean();
  registros.forEach((item) => {
    item.ordenTexto = (item.orden && item.orden.referencia) || item.ordenReferencia || '';
    item.empleadoTexto = (item.empleado && item.empleado.nombre) || item.empleadoNombre || '';
    item.precioDolares = item.precio != null && item.cotizacionDolar
      ? Math.round((item.precio / item.cotizacionDolar) * 100) / 100
      : null;
    item.estadoEtiqueta = (ESTADOS_TERCERIZACION.find((estado) => estado.id === item.estado) || {}).etiqueta || item.estado;
    item.fechaEstimadaTexto = textoDia(item.fechaEstimada);
    item.creacionISO = diaAR(item.createdAt);
    item.finalizacionISO = diaAR(item.fechaFinalizacion);
    item.cerrado = cierraTercerizacion(item.estado);
  });
  let comprasAbiertas;
  try {
    comprasAbiertas = await comprasVivas(registros.map((item) => item.compraId));
  } catch (err) {
    comprasAbiertas = new Set(registros.map((item) => Number(item.compraId)).filter((id) => id > 0));
  }
  registros.forEach((item) => {
    item.tieneCompra = comprasAbiertas.has(Number(item.compraId));
  });
  if (col) registros.sort(compararTercerizacion(col, dir));
  else registros.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  const puedeEditar = puedeCargarPersonal(req.session.user);
  const datos = puedeEditar ? await datosTercerizacion() : { ordenes: [], empleados: [] };
  if (puedeEditar) {
    const vistos = new Set(datos.ordenes.map((orden) => String(orden._id)));
    registros.forEach((item) => {
      if (!item.orden || !item.orden._id || vistos.has(String(item.orden._id))) return;
      datos.ordenes.push(item.orden);
      vistos.add(String(item.orden._id));
    });
  }
  res.render('tercerizacion', {
    title: 'Tercerización',
    seccion: 'produccion',
    puedeEditar,
    esAdmin: esAdministrador(req.session.user),
    registros,
    estados: ESTADOS_TERCERIZACION,
    opciones: {
      ordenes: datos.ordenes.map((orden) => ({
        id: String(orden._id),
        etiqueta: orden.producto ? `${orden.referencia || 'Orden'} · ${orden.producto}` : (orden.referencia || 'Orden'),
      })),
      empleados: datos.empleados.map((empleado) => ({
        id: String(empleado._id),
        etiqueta: empleado.nombre,
      })),
      estados: ESTADOS_TERCERIZACION,
    },
    col,
    dir,
    marcaDia,
  });
}));

router.get('/produccion/tercerizacion/nuevo', requireProduccionNav, asyncRoute(async (req, res) => {
  if (!puedeCargarPersonal(req.session.user)) {
    avisar(req, 'error', 'Solo Producción o un administrador puede agregar un registro.');
    return res.redirect('/produccion/tercerizacion');
  }
  const datos = await datosTercerizacion();
  return res.render('agregar-tercerizacion', {
    title: 'Agregar registro',
    seccion: 'produccion',
    ordenes: datos.ordenes,
    empleados: datos.empleados,
    estados: ESTADOS_TERCERIZACION,
  });
}));

async function idUsuarioOdoo(persona) {
  if (!persona) return null;
  const uid = await sesion();
  const email = String(persona.email || '').trim();
  if (email) {
    const porLogin = await ejecutar(uid, 'res.users', 'search_read', [[
      ['share', '=', false],
      ['active', '=', true],
      ['login', '=ilike', email],
    ]], { fields: ['id'], limit: 1 });
    if (porLogin[0]) return porLogin[0].id;
  }
  const nombre = fold(persona.nombre || '');
  if (!nombre) return null;
  const filas = await ejecutar(uid, 'res.users', 'search_read', [[['share', '=', false], ['active', '=', true]]], {
    fields: ['name'],
    limit: 200,
  });
  const igual = filas.find((fila) => fold(fila.name) === nombre);
  return igual ? igual.id : null;
}

async function compradorProduccion(usuario) {
  const personas = [];
  const vistos = new Set();
  const sumar = (persona) => {
    if (!persona) return;
    const clave = String(persona.email || persona.id || persona.nombre || '').toLowerCase();
    if (!clave || vistos.has(clave)) return;
    vistos.add(clave);
    personas.push(persona);
  };
  if (usuario && usuario.nivel === 'produccion') sumar(usuario);
  const deProduccion = await User.find({ nivel: 'produccion' }).select('email nombre nivel').lean();
  deProduccion.forEach(sumar);
  if (usuario) sumar(usuario);
  for (const persona of personas) {
    const id = await idUsuarioOdoo(persona);
    if (id) return id;
  }
  return null;
}

function mensajeCompra(err, respaldo) {
  const texto = err && err.status ? err.message : respaldo;
  return String(texto || respaldo).replace(/\s+/g, ' ').trim().slice(0, 400);
}

router.post('/produccion/tercerizacion/nuevo', requireProduccionNav, asyncRoute(async (req, res) => {
  if (!puedeCargarPersonal(req.session.user)) {
    avisar(req, 'error', 'Solo Producción o un administrador puede agregar un registro.');
    return res.redirect('/produccion/tercerizacion');
  }
  const volver = () => res.redirect('/produccion/tercerizacion/nuevo');
  const estado = IDS_TERCERIZACION.has(req.body.estado) ? req.body.estado : '';
  const precio = parsePrecio(req.body.precio);
  const fechaEstimada = diaEstimado(req.body.fechaEstimada);
  if (!mongoose.isValidObjectId(req.body.orden) || !mongoose.isValidObjectId(req.body.empleado)) {
    avisar(req, 'error', 'Elegí la orden y el empleado tercero.');
    return volver();
  }
  if (precio == null) {
    avisar(req, 'error', 'Escribí el precio acordado.');
    return volver();
  }
  if (!fechaEstimada) {
    avisar(req, 'error', 'Elegí la fecha estimada de entrega.');
    return volver();
  }
  if (!estado) {
    avisar(req, 'error', 'Elegí el estado.');
    return volver();
  }
  const [orden, empleado] = await Promise.all([
    OrdenManufactura.findOne({ _id: req.body.orden, oculto: { $ne: true } }).select('referencia estadosProduccion').lean(),
    Empleado.findOne({ _id: req.body.empleado, tercero: true }).select('nombre').lean(),
  ]);
  const ultimo = orden && historialProduccion(orden)[0];
  if (!orden || !ultimo || ultimo.estado !== 'comenzado' || !empleado) {
    avisar(req, 'error', !empleado ? 'Elegí un empleado tercero.' : 'Elegí una orden de fabricación en proceso.');
    return volver();
  }
  const compradorId = await compradorProduccion(req.session.user);
  if (!compradorId) {
    avisar(req, 'error', 'No encontré el usuario de producción en Odoo.');
    return volver();
  }
  const nota = clip(req.body.nota, 4000);
  const dolar = await cotizacionOficial();
  let compra;
  try {
    compra = await crearOrdenTercerizacion({
      proveedor: empleado.nombre || '',
      compradorId,
      nota,
      precio,
      llegada: fechaEstimada,
      titulo: orden.referencia || '',
    });
  } catch (err) {
    avisar(req, 'error', mensajeCompra(err, 'No se pudo crear la orden de compra.'));
    return volver();
  }
  try {
    await RegistroTercerizacion.create({
      orden: orden._id,
      ordenReferencia: orden.referencia || '',
      empleado: empleado._id,
      empleadoNombre: empleado.nombre || '',
      precio,
      cotizacionDolar: dolar ? dolar.venta : null,
      fechaEstimada,
      fechaFinalizacion: cierraTercerizacion(estado) ? new Date() : null,
      estado,
      nota,
      compraId: compra.id,
      compraNumero: compra.numero || '',
      creadoPor: String(req.session.user.id),
    });
  } catch (err) {
    try { await anularOrdenTercerizacion(compra.id); } catch (anularErr) { /* la orden queda en Odoo */ }
    avisar(req, 'error', 'No se pudo guardar el registro de tercerización.');
    return volver();
  }
  avisar(req, 'ok', compra.numero
    ? `Se agregó el registro. Orden de compra ${compra.numero}.`
    : 'Se agregó el registro de tercerización.');
  return res.redirect('/produccion/tercerizacion');
}));

router.post('/produccion/tercerizacion/:id/campo', requireProduccionNav, asyncRoute(async (req, res) => {
  if (!puedeCargarPersonal(req.session.user)) {
    return res.status(403).json({ error: 'Solo Producción o un administrador puede editar.' });
  }
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).json({ error: 'El registro no existe.' });
  }
  const registro = await RegistroTercerizacion.findById(req.params.id);
  if (!registro) return res.status(404).json({ error: 'El registro no existe.' });
  if (cierraTercerizacion(registro.estado) && !esAdministrador(req.session.user)) {
    return res.status(400).json({ error: 'Ese registro ya está cerrado y no se puede editar.' });
  }
  const campo = String(req.body.campo || '');
  const valor = req.body.valor;
  if (campo === 'orden') {
    if (!mongoose.isValidObjectId(valor)) return res.status(400).json({ error: 'Elegí una orden de fabricación.' });
    if (String(registro.orden) !== String(valor)) {
      const orden = await OrdenManufactura.findOne({ _id: valor, oculto: { $ne: true } }).select('referencia estadosProduccion').lean();
      const ultimo = orden && historialProduccion(orden)[0];
      if (!orden || !ultimo || ultimo.estado !== 'comenzado') {
        return res.status(400).json({ error: 'Elegí una orden de fabricación en proceso.' });
      }
      registro.orden = orden._id;
      registro.ordenReferencia = orden.referencia || '';
    }
  } else if (campo === 'empleado') {
    if (!mongoose.isValidObjectId(valor)) return res.status(400).json({ error: 'Elegí un empleado tercero.' });
    const empleado = await Empleado.findOne({ _id: valor, tercero: true }).select('nombre').lean();
    if (!empleado) return res.status(400).json({ error: 'Elegí un empleado tercero.' });
    registro.empleado = empleado._id;
    registro.empleadoNombre = empleado.nombre || '';
  } else if (campo === 'precio') {
    const precio = parsePrecio(valor);
    if (precio == null) return res.status(400).json({ error: 'Escribí el precio acordado.' });
    registro.precio = precio;
  } else if (campo === 'dolar') {
    const cotizacion = parsePrecio(valor);
    if (cotizacion == null || cotizacion <= 0) return res.status(400).json({ error: 'Escribí la cotización del dólar.' });
    registro.cotizacionDolar = cotizacion;
  } else if (campo === 'dolares') {
    const dolares = parsePrecio(valor);
    if (dolares == null) return res.status(400).json({ error: 'Escribí el precio en dólares.' });
    if (!registro.cotizacionDolar) return res.status(400).json({ error: 'Falta la cotización del dólar.' });
    registro.precio = Math.round(dolares * registro.cotizacionDolar * 100) / 100;
  } else if (campo === 'creacion') {
    const fecha = instanteDia(valor);
    if (!fecha) return res.status(400).json({ error: 'Elegí la fecha de creación.' });
    registro.createdAt = fecha;
  } else if (campo === 'estimada') {
    const fecha = diaEstimado(valor);
    if (!fecha) return res.status(400).json({ error: 'Elegí la fecha estimada de entrega.' });
    registro.fechaEstimada = fecha;
  } else if (campo === 'finalizacion') {
    registro.fechaFinalizacion = valor ? instanteDia(valor) : null;
    if (valor && !registro.fechaFinalizacion) return res.status(400).json({ error: 'Elegí la fecha de finalización.' });
  } else if (campo === 'estado') {
    if (!IDS_TERCERIZACION.has(valor)) return res.status(400).json({ error: 'Elegí un estado válido.' });
    registro.estado = valor;
    if (cierraTercerizacion(valor) && !registro.fechaFinalizacion) registro.fechaFinalizacion = new Date();
  } else if (campo === 'nota') {
    registro.nota = clip(valor, 4000);
  } else {
    return res.status(400).json({ error: 'Ese dato no se puede editar.' });
  }
  await registro.save();
  return res.json({ ok: true });
}));

router.post('/produccion/tercerizacion/:id/nota', requireProduccionNav, asyncRoute(async (req, res) => {
  if (!puedeCargarPersonal(req.session.user)) {
    avisar(req, 'error', 'Solo Producción o un administrador puede editar la nota.');
    return res.redirect('/produccion/tercerizacion');
  }
  if (!mongoose.isValidObjectId(req.params.id)) {
    avisar(req, 'error', 'El registro no existe.');
    return res.redirect('/produccion/tercerizacion');
  }
  const registro = await RegistroTercerizacion.findById(req.params.id);
  if (!registro) {
    avisar(req, 'error', 'El registro no existe.');
    return res.redirect('/produccion/tercerizacion');
  }
  if (cierraTercerizacion(registro.estado) && !esAdministrador(req.session.user)) {
    avisar(req, 'error', 'Ese registro ya está cerrado y no se puede editar.');
    return res.redirect('/produccion/tercerizacion');
  }
  registro.nota = clip(req.body.nota, 4000);
  await registro.save();
  avisar(req, 'ok', 'Se guardó la nota.');
  return res.redirect('/produccion/tercerizacion');
}));

router.post('/produccion/tercerizacion/:id/estado', requireProduccionNav, asyncRoute(async (req, res) => {
  if (!puedeCargarPersonal(req.session.user)) {
    avisar(req, 'error', 'Solo Producción o un administrador puede cambiar el estado.');
    return res.redirect('/produccion/tercerizacion');
  }
  const estado = IDS_TERCERIZACION.has(req.body.estado) ? req.body.estado : '';
  if (!mongoose.isValidObjectId(req.params.id) || !estado) {
    avisar(req, 'error', 'Elegí un estado válido.');
    return res.redirect('/produccion/tercerizacion');
  }
  const registro = await RegistroTercerizacion.findById(req.params.id);
  if (!registro) {
    avisar(req, 'error', 'El registro no existe.');
    return res.redirect('/produccion/tercerizacion');
  }
  if (cierraTercerizacion(registro.estado) && !esAdministrador(req.session.user)) {
    avisar(req, 'error', 'Ese registro ya está cerrado y no se puede editar.');
    return res.redirect('/produccion/tercerizacion');
  }
  registro.estado = estado;
  if (cierraTercerizacion(estado) && !registro.fechaFinalizacion) registro.fechaFinalizacion = new Date();
  await registro.save();
  avisar(req, 'ok', 'Se actualizó el estado.');
  return res.redirect('/produccion/tercerizacion');
}));

router.post('/produccion/tercerizacion/:id/borrar', requireProduccionNav, asyncRoute(async (req, res) => {
  if (!puedeCargarPersonal(req.session.user)) {
    avisar(req, 'error', 'Solo Producción o un administrador puede borrar un registro.');
    return res.redirect('/produccion/tercerizacion');
  }
  if (!mongoose.isValidObjectId(req.params.id)) {
    avisar(req, 'error', 'El registro no existe.');
    return res.redirect('/produccion/tercerizacion');
  }
  const registro = await RegistroTercerizacion.findById(req.params.id).select('compraId').lean();
  if (!registro) {
    avisar(req, 'error', 'El registro no existe.');
    return res.redirect('/produccion/tercerizacion');
  }
  if (registro.compraId) {
    let abiertas;
    try {
      abiertas = await comprasVivas([registro.compraId]);
    } catch (err) {
      avisar(req, 'error', 'No pude verificar la orden de compra.');
      return res.redirect('/produccion/tercerizacion');
    }
    if (abiertas.has(Number(registro.compraId))) {
      avisar(req, 'error', 'No se puede borrar mientras exista la orden de compra.');
      return res.redirect('/produccion/tercerizacion');
    }
  }
  const resultado = await RegistroTercerizacion.deleteOne({ _id: req.params.id });
  if (!resultado.deletedCount) {
    avisar(req, 'error', 'El registro no existe.');
    return res.redirect('/produccion/tercerizacion');
  }
  avisar(req, 'ok', 'Se borró el registro de tercerización.');
  return res.redirect('/produccion/tercerizacion');
}));

router.post('/produccion/tercerizacion', requireProduccionNav, asyncRoute(async (req, res) => {
  if (!puedeCargarPersonal(req.session.user)) {
    avisar(req, 'error', 'Solo Producción o un administrador puede cargar la tercerización.');
    return res.redirect('/produccion/tercerizacion');
  }
  const valores = {};
  for (let i = 0; i < ROLES_EMPLEADO.length; i += 1) {
    const rol = ROLES_EMPLEADO[i];
    const valor = parsePrecio(req.body[rol.id]);
    if (valor == null) {
      avisar(req, 'error', `Escribí el valor hora de ${rol.etiqueta}.`);
      return res.redirect('/produccion/tercerizacion');
    }
    valores[rol.id] = valor;
  }
  await guardarValores('tercerizacion', valores);
  avisar(req, 'ok', 'Se guardaron los valores de tercerización.');
  return res.redirect('/produccion/tercerizacion');
}));

router.post('/produccion/actualizar', requireAlgunaSeccion(['actualizar', 'ingenieria', 'compras']), asyncRoute(async (req, res) => {
  const desde = String(req.body.desde || '');
  const sector = desde === 'ingenieria' || desde === 'compras' ? desde : '';
  const permitido = sector
    ? veSeccion(req.session.user, sector)
    : veSeccion(req.session.user, 'actualizar');
  if (!permitido) {
    if (quiereJson(req)) return res.status(403).json({ error: 'Esta sección no está habilitada para tu rol.' });
    return res.status(403).render('error', {
      title: 'Acceso denegado',
      mensaje: 'Esta sección no está habilitada para tu rol.',
    });
  }
  const respaldo = sector ? `/produccion/ordenes?desde=${sector}` : '/produccion/ordenes';
  const volver = volverActualizar(req, respaldo);
  const pasos = [
    ['contactos', sincronizarContactos],
    ['compras', sincronizarCompras],
    ['ventas', sincronizarVentas],
    ['manufactura', sincronizarOrdenes],
    ['stock', async () => {
      const resultado = await sincronizarStock();
      return { mensaje: `Stock actualizado: ${resultado.productos} productos, ${resultado.recepciones} recepciones y ${resultado.entregas} entregas.` };
    }],
    ['proyectos', sincronizarProyectos],
    ['CRM', sincronizarCrm],
    ['contabilidad', sincronizarContabilidad],
  ];
  const hechos = [];
  const fallas = [];
  for (const [nombre, paso] of pasos) {
    try {
      await paso();
      hechos.push(nombre);
    } catch (err) {
      const detalle = err && err.status ? err.message : `No se pudo actualizar ${nombre}.`;
      fallas.push(String(detalle).replace(/\s+/g, ' ').trim().slice(0, 180));
    }
  }
  if (fallas.length && hechos.length) avisar(req, 'error', `Se actualizó ${hechos.join(', ')}. ${fallas.join(' ')}`);
  else if (fallas.length) avisar(req, 'error', fallas.join(' '));
  else avisar(req, 'ok', `Se actualizó todo: ${hechos.join(', ')}.`);
  return terminarActualizacion(req, res, volver);
}));

function volverActualizar(req, respaldo) {
  const ref = String(req.get('Referer') || '');
  try {
    const url = new URL(ref);
    if (url.host === req.get('host') && url.pathname.startsWith('/') && !url.pathname.startsWith('//')) {
      return `${url.pathname}${url.search}`;
    }
  } catch (err) {
    return respaldo;
  }
  return respaldo;
}

const COLUMNAS_ORDEN = new Set([
  'origen', 'cliente', 'producto', 'titulo', 'venta', 'entrega', 'inicio', 'estimada', 'referencia',
  'estado', 'costo', 'cantidad', 'equipo', 'responsable', 'lista', 'oculto',
]);

function diaIso(fecha) {
  if (!fecha) return '';
  const texto = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(fecha);
  return /^\d{4}-\d{2}-\d{2}$/.test(texto) ? texto : '';
}

function leerFechaEstimada(valor) {
  const s = String(valor ?? '').trim();
  if (!s) return null;
  const partes = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!partes) return false;
  const anio = Number(partes[1]);
  const mes = Number(partes[2]);
  const dia = Number(partes[3]);
  const fecha = new Date(Date.UTC(anio, mes - 1, dia, 15, 0, 0));
  if (fecha.getUTCFullYear() !== anio || fecha.getUTCMonth() !== mes - 1 || fecha.getUTCDate() !== dia) return false;
  return fecha;
}

function ambitoManufactura(valor) {
  const ambito = String(valor || '');
  return ambito === 'compras' || ambito === 'ingenieria' ? ambito : '';
}

function sectorDe(req) {
  const pedido = ambitoManufactura((req.body && req.body.desde) || (req.query && req.query.desde));
  if (pedido) return pedido;
  const user = req.session && req.session.user;
  if (user && veSeccion(user, 'ingenieria') && !veSeccion(user, 'manufactura')) return 'ingenieria';
  return 'produccion';
}

function permisosSector(user, sector) {
  const produccion = sector === 'produccion' && veSeccion(user, 'manufactura');
  const ingenieria = sector === 'ingenieria' && veSeccion(user, 'ingenieria');
  return {
    sector,
    editarFechas: produccion,
    editarEstado: produccion,
    ocultar: produccion,
    editarMateriales: produccion || ingenieria,
    agregarCortes: produccion || ingenieria,
    agregarDocumentos: produccion || ingenieria,
    editarCortes: produccion || ingenieria,
    borrarOrden: produccion || ingenieria,
    editarDetalleCorte: sector === 'compras' && veSeccion(user, 'compras'),
  };
}

function consultaSector(sector) {
  return sector === 'compras' || sector === 'ingenieria' ? `?desde=${sector}` : '';
}

function urlOrden(id, sector) {
  return `/produccion/ordenes/${id}${consultaSector(sector)}`;
}

function urlCorte(ordenId, corteId, sector) {
  return `/produccion/ordenes/${ordenId}/cortes/${corteId}${consultaSector(sector)}`;
}

function urlListadoCortes(sector) {
  return `/produccion/cortes${consultaSector(sector)}`;
}

function rechazarDetalleCorte(req, res) {
  const permisos = permisosSector(req.session.user, sectorDe(req));
  if (permisos.editarDetalleCorte) return null;
  const mensaje = 'Solo Compras puede abrir o modificar el detalle de un corte.';
  if (String(req.get('Accept') || '').includes('application/json')) {
    return res.status(403).json({ error: mensaje });
  }
  avisar(req, 'error', mensaje);
  return res.redirect(urlListadoCortes(permisos.sector));
}

function exigirSector(req, res, flag, mensaje) {
  const permisos = permisosSector(req.session.user, sectorDe(req));
  if (permisos[flag]) return null;
  const json = String(req.get('Accept') || '').includes('application/json');
  if (json) return res.status(403).json({ error: mensaje });
  avisar(req, 'error', mensaje);
  const id = req.params && req.params.id;
  const volver = id && mongoose.isValidObjectId(id)
    ? urlOrden(id, permisos.sector)
    : `/produccion/ordenes${consultaSector(permisos.sector)}`;
  return res.redirect(volver);
}

function volverOrdenes(req) {
  const params = new URLSearchParams();
  const ambito = ambitoManufactura(req.body.desde || req.query.desde);
  if (ambito) params.set('desde', ambito);
  const q = String(req.body.q || req.query.q || '');
  if (q) params.set('q', q);
  const pagina = pageNum(req.body.page || req.query.page);
  if (pagina > 1) params.set('page', String(pagina));
  if (String(req.body.ocultos || req.query.ocultos || '') === '1') params.set('ocultos', '1');
  const col = COLUMNAS_ORDEN.has(req.body.col) ? req.body.col : '';
  if (col) {
    params.set('col', col);
    params.set('dir', req.body.dir === 'desc' ? 'desc' : 'asc');
  }
  const consulta = params.toString();
  return `/produccion/ordenes${consulta ? `?${consulta}` : ''}`;
}

function compararOrdenes(col, dir) {
  const leer = {
    origen: (orden) => orden.origen,
    cliente: (orden) => orden.cliente,
    producto: (orden) => orden.producto,
    titulo: (orden) => orden.titulo,
    venta: (orden) => (orden.fechaVenta ? new Date(orden.fechaVenta).getTime() : null),
    entrega: (orden) => (orden.fechaEntrega ? new Date(orden.fechaEntrega).getTime() : null),
    inicio: (orden) => (orden.fechaEstimadaInicio ? new Date(orden.fechaEstimadaInicio).getTime() : null),
    estimada: (orden) => (orden.fechaEstimada ? new Date(orden.fechaEstimada).getTime() : null),
    referencia: (orden) => orden.referencia,
    estado: (orden) => orden.estadoEtiqueta,
    costo: (orden) => (orden.costoManoObra == null ? null : orden.costoManoObra),
    cantidad: (orden) => Number(orden.cantidad) || 0,
    equipo: (orden) => (orden.equipo ? 'Sí' : 'No'),
    responsable: (orden) => orden.responsable,
    lista: (orden) => orden.listaMateriales,
    oculto: (orden) => (orden.oculto ? 'Sí' : 'No'),
  }[col];
  const signo = dir === 'desc' ? -1 : 1;
  return (a, b) => {
    const va = leer(a);
    const vb = leer(b);
    const vacioA = va == null || va === '';
    const vacioB = vb == null || vb === '';
    if (vacioA && vacioB) return 0;
    if (vacioA) return 1;
    if (vacioB) return -1;
    if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * signo;
    return String(va).localeCompare(String(vb), 'es', { sensitivity: 'base', numeric: true }) * signo;
  };
}

const ORDEN_VENTAS = {
  numero: (venta) => venta.numero,
  venta: (venta) => venta.ventaMs || 0,
  entrega: (venta) => venta.entregaMs || 0,
  vendedor: (venta) => venta.vendedor,
  cliente: (venta) => venta.cliente,
  titulo: (venta) => venta.titulo,
  despacho: (venta) => venta.entregaEtiqueta,
  costo: (venta) => (venta.costoManoObra == null ? null : venta.costoManoObra),
};

function compararVentas(col, dir) {
  const leer = ORDEN_VENTAS[col];
  const signo = dir === 'desc' ? -1 : 1;
  return (a, b) => {
    const va = leer(a);
    const vb = leer(b);
    const vacioA = va == null || va === '';
    const vacioB = vb == null || vb === '';
    if (vacioA && vacioB) return 0;
    if (vacioA) return 1;
    if (vacioB) return -1;
    if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * signo;
    return String(va).localeCompare(String(vb), 'es', { sensitivity: 'base', numeric: true }) * signo;
  };
}

async function costosDeVentas(numeros) {
  const buscadas = new Set(numeros.map((numero) => String(numero || '').trim().toUpperCase()).filter(Boolean));
  const sumas = new Map();
  if (!buscadas.size) return sumas;
  const ordenes = await OrdenManufactura.find({ origen: { $nin: ['', null] } }).select('_id origen').lean();
  const idsPorVenta = new Map();
  const ids = [];
  ordenes.forEach((orden) => {
    const exacta = String(orden.origen || '').trim().toUpperCase();
    const claves = clavesOrigen(orden.origen).map((clave) => clave.toUpperCase());
    const numero = buscadas.has(exacta) ? exacta : claves.find((clave) => buscadas.has(clave));
    if (!numero) return;
    const lista = idsPorVenta.get(numero) || [];
    lista.push(String(orden._id));
    idsPorVenta.set(numero, lista);
    ids.push(orden._id);
  });
  const costos = await costosDeOrdenes(ids);
  idsPorVenta.forEach((lista, numero) => {
    let costo = 0;
    let horas = 0;
    const vistos = new Set();
    lista.forEach((id) => {
      if (vistos.has(id)) return;
      vistos.add(id);
      const dato = costos.get(id);
      if (!dato) return;
      costo += dato.costo;
      horas += dato.horas;
    });
    if (costo || horas) sumas.set(numero, { costo: Math.round(costo * 100) / 100, horas });
  });
  return sumas;
}

function aplicarCostos(ventas, sumas) {
  ventas.forEach((venta) => {
    const dato = sumas.get(String(venta.numero || '').trim().toUpperCase());
    venta.horasManoObra = dato ? dato.horas : 0;
    venta.costoManoObra = dato && (dato.horas || dato.costo) ? dato.costo : null;
  });
}

function textoVenta(venta) {
  return fold([
    venta.numero,
    formatDia(venta.fechaVenta),
    formatDia(venta.fechaEntrega),
    venta.vendedor,
    venta.cliente,
    venta.titulo,
    venta.estadoEtiqueta,
    venta.entregaEtiqueta,
  ].filter((parte) => parte != null && String(parte).trim()).join(' '));
}

router.post('/produccion/ventas/actualizar', requireProduccionNav, (req, res) => {
  olvidarVentas();
  return terminarActualizacion(req, res, '/produccion/ventas');
});

router.get('/produccion/ventas', requireProduccionNav, asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const col = Object.prototype.hasOwnProperty.call(ORDEN_VENTAS, req.query.col) ? req.query.col : '';
  const dir = req.query.dir === 'asc' ? 'asc' : 'desc';
  let aviso = '';
  let ventas = [];
  try {
    ventas = await leerVentas();
  } catch (err) {
    aviso = err.status ? err.message : 'No se pudieron leer las órdenes de venta.';
  }
  const terminos = terminosBusqueda(q);
  let lista = ventas.filter((venta) => venta.estado === 'sale' && coincideBusqueda(textoVenta(venta), terminos));
  const total = lista.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  if (col === 'costo') {
    aplicarCostos(lista, await costosDeVentas(lista.map((venta) => venta.numero)));
    lista.sort(compararVentas(col, dir));
    lista = lista.slice((pagina - 1) * PAGE_SIZE, pagina * PAGE_SIZE);
  } else {
    lista.sort(compararVentas(col || 'numero', col ? dir : 'desc'));
    lista = lista.slice((pagina - 1) * PAGE_SIZE, pagina * PAGE_SIZE);
    aplicarCostos(lista, await costosDeVentas(lista.map((venta) => venta.numero)));
  }
  const hrefColumna = (clave) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    params.set('col', clave);
    params.set('dir', col === clave && dir === 'asc' ? 'desc' : 'asc');
    return `/produccion/ventas?${params}`;
  };
  const extra = {};
  if (col) {
    extra.col = col;
    extra.dir = dir;
  }
  res.render('ventas', {
    title: 'Órdenes de venta',
    seccion: 'produccion',
    ventas: lista,
    q,
    col,
    dir: col ? dir : 'desc',
    aviso,
    total,
    pagina,
    paginas,
    hrefColumna,
    paginacion: paginar(pagina, paginas, q, extra),
    claseCuerpo: 'lista-fit',
  });
}));

router.get('/produccion/ordenes', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const ambito = ambitoManufactura(req.query.desde);
  const verOcultos = String(req.query.ocultos || '') === '1';
  const col = COLUMNAS_ORDEN.has(req.query.col) ? req.query.col : '';
  const dir = req.query.dir === 'desc' ? 'desc' : 'asc';
  const filtro = filtroOrdenes(q);
  if (!verOcultos) filtro.oculto = { $ne: true };
  const todas = await OrdenManufactura.find(filtro).lean();
  const total = todas.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const etiquetas = new Map(ESTADOS_PRODUCCION.map((estado) => [estado.id, estado.etiqueta]));
  todas.forEach((orden) => {
    orden.urlLista = urlBom(orden.bomId);
    const ultimo = historialProduccion(orden)[0];
    orden.estadoActual = ultimo ? ultimo.estado : '';
    orden.estadoEtiqueta = etiquetas.get(orden.estadoActual) || orden.estadoActual || '';
  });
  const costos = await costosDeOrdenes(todas.map((orden) => orden._id));
  todas.forEach((orden) => {
    const dato = costos.get(String(orden._id));
    orden.horasManoObra = dato ? dato.horas : 0;
    orden.costoManoObra = dato && (dato.horas || dato.costo) ? dato.costo : null;
  });
  if (col) todas.sort(compararOrdenes(col, dir));
  else todas.sort((a, b) => String(b.referencia).localeCompare(String(a.referencia), 'es', { numeric: true }));
  const ordenes = todas.slice((pagina - 1) * PAGE_SIZE, pagina * PAGE_SIZE);
  ordenes.forEach((orden) => {
    orden.fechaEstimadaInicioInput = diaIso(orden.fechaEstimadaInicio);
    orden.fechaEstimadaInput = diaIso(orden.fechaEstimada);
  });
  const hrefColumna = (clave) => {
    const params = new URLSearchParams();
    if (ambito) params.set('desde', ambito);
    if (q) params.set('q', q);
    if (verOcultos) params.set('ocultos', '1');
    params.set('col', clave);
    params.set('dir', col === clave && dir === 'asc' ? 'desc' : 'asc');
    return `/produccion/ordenes?${params}`;
  };
  const extra = {};
  if (ambito) extra.desde = ambito;
  if (verOcultos) extra.ocultos = '1';
  if (col) {
    extra.col = col;
    extra.dir = dir;
  }
  const limpiar = new URLSearchParams();
  if (ambito) limpiar.set('desde', ambito);
  if (verOcultos) limpiar.set('ocultos', '1');
  res.render('ordenes', {
    title: 'Ordenes de manufactura',
    seccion: ambito || 'produccion',
    desde: ambito,
    permisos: permisosSector(req.session.user, ambito || 'produccion'),
    ordenes,
    q,
    col,
    dir,
    verOcultos,
    total,
    pagina,
    paginas,
    hrefColumna,
    paginacion: paginar(pagina, paginas, q, extra),
    hrefLimpiar: `/produccion/ordenes${limpiar.toString() ? `?${limpiar}` : ''}`,
    estadosProduccion: ESTADOS_PRODUCCION,
    claseCuerpo: 'lista-fit',
  });
}));

router.post('/produccion/ordenes/:id/estado', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const rechazo = exigirSector(req, res, 'editarEstado', 'Solo Producción puede cambiar el estado.');
  if (rechazo) return rechazo;
  const estado = IDS_ESTADO.has(req.body.estado) ? req.body.estado : '';
  if (!estado) {
    avisar(req, 'error', 'Elegí un estado de producción.');
    return res.redirect(urlOrden(req.params.id, sectorDe(req)));
  }
  const orden = await OrdenManufactura.findById(req.params.id);
  if (!orden) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  if (estado === 'completado' || estado === 'completo-parcial') {
    try {
      const { lineas, producto } = await materialesArmados(orden);
      if (!producto) {
        avisar(req, 'error', 'No encontré el producto de la orden para sumar la cantidad.');
        return res.redirect(urlOrden(req.params.id, sectorDe(req)));
      }
      const cierre = armarCierre(estado, orden, lineas, req.body);
      await crearOrdenDeposito({
        orden,
        producto,
        cantidad: cierre.cantidad,
        parcial: cierre.parcial,
        lineas: cierre.lineas,
        autor: req.session.user,
      });
    } catch (err) {
      avisar(req, 'error', err.status ? String(err.message || '').replace(/\s+/g, ' ').trim().slice(0, 400) : 'No se pudo cerrar la orden.');
      return res.redirect(urlOrden(req.params.id, sectorDe(req)));
    }
  }
  const autor = req.session.user || {};
  const resultado = await OrdenManufactura.updateOne(
    { _id: req.params.id },
    {
      $push: {
        estadosProduccion: {
          estado,
          autor: autor.id || null,
          autorNombre: autor.nombre || autor.email || '',
          autorAvatar: autor.avatar || '',
          creadoEn: new Date(),
        },
      },
    }
  );
  if (!resultado.matchedCount) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  avisar(req, 'ok', estado === 'completado' || estado === 'completo-parcial'
    ? 'Se agregó el estado y se generó la orden de producción a depósito.'
    : 'Se agregó el estado de producción.');
  return res.redirect(urlOrden(req.params.id, sectorDe(req)));
}));

router.post('/produccion/ordenes/:id/ocultar', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const rechazo = exigirSector(req, res, 'ocultar', 'Solo Producción puede ocultar una orden.');
  if (rechazo) return rechazo;
  const resultado = await OrdenManufactura.updateOne(
    { _id: req.params.id },
    { $set: { oculto: req.body.oculto === '1' } }
  );
  if (!resultado.matchedCount) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  return res.redirect(volverOrdenes(req));
}));

const ORDEN_CORTES = {
  usuario: (corte) => corte.autorNombre || '',
  origen: (corte) => (corte.orden && corte.orden.origen) || '',
  orden: (corte) => (corte.orden && corte.orden.referencia) || '',
  nombre: (corte) => corte.nombre || '',
  creacion: (corte) => (corte.createdAt ? new Date(corte.createdAt).getTime() : null),
  proveedor: (corte) => corte.proveedor || '',
  compra: (corte) => (corte.fechaCompra ? new Date(corte.fechaCompra).getTime() : null),
  esperada: (corte) => (corte.fechaEsperada ? new Date(corte.fechaEsperada).getTime() : null),
};

function presentarAutor(corte) {
  const usuario = corte.autor && typeof corte.autor === 'object' ? corte.autor : null;
  const nombre = usuario ? (usuario.nombre || usuario.email || '') : '';
  corte.autorNombre = nombre;
  corte.autorFoto = usuario && usuario.avatar ? usuario.avatar : '';
  corte.autorInicial = nombre ? nombre.charAt(0).toUpperCase() : '';
}

async function presentarAutoresPorId(lista, campo) {
  const ids = [...new Set(lista.map((item) => String(item[campo] || '')).filter((id) => mongoose.isValidObjectId(id)))];
  const usuarios = ids.length
    ? await User.find({ _id: { $in: ids } }).select('nombre email avatar').lean()
    : [];
  const mapa = new Map(usuarios.map((usuario) => [String(usuario._id), usuario]));
  lista.forEach((item) => {
    const usuario = mapa.get(String(item[campo] || ''));
    const nombre = usuario ? (usuario.nombre || usuario.email || '') : '';
    item.autorNombre = nombre;
    item.autorFoto = usuario && usuario.avatar ? usuario.avatar : '';
    item.autorInicial = nombre ? nombre.charAt(0).toUpperCase() : '';
  });
}

function compararCortes(col, dir) {
  const valor = ORDEN_CORTES[col];
  const factor = dir === 'desc' ? -1 : 1;
  return (a, b) => {
    const va = valor(a);
    const vb = valor(b);
    const vacioA = va == null || va === '';
    const vacioB = vb == null || vb === '';
    if (vacioA && vacioB) return 0;
    if (vacioA) return 1;
    if (vacioB) return -1;
    const cmp = typeof va === 'number'
      ? va - vb
      : String(va).localeCompare(String(vb), 'es', { sensitivity: 'base', numeric: true });
    return cmp * factor;
  };
}

async function completarAutores() {
  const sinAutor = await Corte.find({ $or: [{ autor: null }, { autor: { $exists: false } }] }).select('_id').lean();
  if (!sinAutor.length) return;
  const ids = sinAutor.map((corte) => corte._id);
  const avisos = await Notificacion.find({ corte: { $in: ids } }).select('corte autorEmail').lean();
  const emailPorCorte = new Map();
  for (const aviso of avisos) {
    const email = String(aviso.autorEmail || '').trim().toLowerCase();
    if (email && aviso.corte) emailPorCorte.set(String(aviso.corte), email);
  }
  const huerfanos = ids.filter((id) => !emailPorCorte.has(String(id)));
  if (huerfanos.length) {
    const distintos = await Notificacion.distinct('autorEmail');
    const unicos = [...new Set(distintos.map((email) => String(email || '').trim().toLowerCase()).filter(Boolean))];
    if (unicos.length === 1) {
      for (const id of huerfanos) emailPorCorte.set(String(id), unicos[0]);
    }
  }
  const emails = [...new Set(emailPorCorte.values())];
  if (!emails.length) return;
  const usuarios = await User.find({ email: { $in: emails } }).select('_id email').lean();
  const porEmail = new Map(usuarios.map((usuario) => [usuario.email, usuario._id]));
  const ops = [];
  for (const [corteId, email] of emailPorCorte) {
    const autor = porEmail.get(email);
    if (!autor) continue;
    ops.push({
      updateOne: {
        filter: { _id: corteId, $or: [{ autor: null }, { autor: { $exists: false } }] },
        update: { $set: { autor } },
      },
    });
  }
  if (ops.length) await Corte.bulkWrite(ops);
}

async function asignarUrlOrigen(cortes) {
  const lista = cortes || [];
  for (const corte of lista) {
    if (corte.orden && typeof corte.orden === 'object') corte.orden.urlOrigen = '';
  }
  const grupos = lista.filter((corte) => corte.orden && typeof corte.orden === 'object' && String(corte.orden.origen || '').trim());
  if (!grupos.length) return;
  try {
    const uid = await sesion();
    const claves = [...new Set(grupos.flatMap((corte) => clavesOrigen(corte.orden.origen)))];
    const mapa = new Map();
    for (let i = 0; i < claves.length; i += 40) {
      const grupo = claves.slice(i, i + 40);
      const dominio = [];
      for (let n = 1; n < grupo.length; n += 1) dominio.push('|');
      for (const nombre of grupo) dominio.push(['name', '=ilike', nombre]);
      const pedidos = await ejecutar(uid, 'sale.order', 'search_read', [dominio], {
        fields: ['id', 'name'],
        limit: grupo.length,
      });
      for (const pedido of pedidos) mapa.set(String(pedido.name || '').trim().toUpperCase(), pedido.id);
    }
    for (const corte of grupos) {
      let ventaId = 0;
      for (const clave of clavesOrigen(corte.orden.origen)) {
        ventaId = mapa.get(clave.toUpperCase()) || 0;
        if (ventaId) break;
      }
      corte.orden.urlOrigen = ventaId ? urlVenta(ventaId) : '';
    }
  } catch (err) {
    for (const corte of grupos) corte.orden.urlOrigen = '';
  }
}

router.get('/produccion/cortes', requireAlgunaSeccion(['cortes', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  await completarTextosPendientes();
  const vinculados = await Corte.find({ ordenCompra: { $nin: ['', null] } }).populate('orden').lean();
  if (vinculados.length) await aplicarRecibidas(vinculados);
  const sueltos = await Corte.find({ $or: [{ ordenCompra: '' }, { ordenCompra: null }] }).populate('orden').lean();
  const textos = sueltos.flatMap((corte) => {
    const texto = textoCorte(corte, ordenVisible(corte));
    if (texto === (corte.textoFold || '')) return [];
    return [{ updateOne: { filter: { _id: corte._id }, update: { $set: { textoFold: texto } } } }];
  });
  if (textos.length) await Corte.bulkWrite(textos);
  await completarAutores();
  const q = String(req.query.q || '');
  const col = Object.prototype.hasOwnProperty.call(ORDEN_CORTES, req.query.col) ? req.query.col : '';
  const dir = req.query.dir === 'desc' ? 'desc' : 'asc';
  const filtro = filtroOrdenes(q);
  const total = await Corte.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  let cortes;
  if (col) {
    cortes = await Corte.find(filtro).populate('orden').populate('autor', 'nombre email avatar').lean();
    cortes.forEach(presentarAutor);
    cortes.sort(compararCortes(col, dir));
    cortes = cortes.slice((pagina - 1) * PAGE_SIZE, pagina * PAGE_SIZE);
  } else {
    cortes = await Corte.find(filtro)
      .sort({ numero: -1 })
      .skip((pagina - 1) * PAGE_SIZE)
      .limit(PAGE_SIZE)
      .populate('orden')
      .populate('autor', 'nombre email avatar')
      .lean();
    cortes.forEach(presentarAutor);
  }
  cortes.forEach(pintar);
  await asignarUrlCompra(cortes);
  await asignarUrlOrigen(cortes);
  const ambito = ambitoManufactura(req.query.desde);
  const sector = ambito || 'produccion';
  const permisos = permisosSector(req.session.user, sector);
  const hrefColumna = (clave) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (ambito) params.set('desde', ambito);
    params.set('col', clave);
    params.set('dir', col === clave && dir === 'asc' ? 'desc' : 'asc');
    return `/produccion/cortes?${params}`;
  };
  const extra = {};
  if (ambito) extra.desde = ambito;
  if (col) {
    extra.col = col;
    extra.dir = dir;
  }
  const limpiar = new URLSearchParams();
  if (ambito) limpiar.set('desde', ambito);
  if (col) {
    limpiar.set('col', col);
    limpiar.set('dir', dir);
  }
  res.render('cortes', {
    title: 'Listado de cortes',
    seccion: sector,
    desde: ambito,
    puedeEditar: permisos.editarDetalleCorte,
    cortes,
    q,
    col,
    dir,
    hrefColumna,
    hrefLimpiar: `/produccion/cortes${limpiar.toString() ? `?${limpiar}` : ''}`,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q, Object.keys(extra).length ? extra : null),
    corteMarcado: mongoose.isValidObjectId(req.query.corte) ? String(req.query.corte) : '',
  });
}));

router.get('/produccion/documentos', requireProduccionNav, asyncRoute(async (req, res) => {
  const todos = await Documento.find().populate('orden').lean();
  const usuario = req.session.user;
  const ops = todos.flatMap((doc) => {
    const texto = textoDocumento(doc, ordenVisible(doc));
    if (texto === (doc.textoFold || '')) return [];
    return [{ updateOne: { filter: { _id: doc._id }, update: { $set: { textoFold: texto } } } }];
  });
  if (ops.length) await Documento.bulkWrite(ops);
  const q = String(req.query.q || '');
  const columnasDoc = new Set(['usuario', 'origen', 'orden', 'nombre', 'creacion']);
  const col = columnasDoc.has(req.query.col) ? req.query.col : '';
  const dir = req.query.dir === 'desc' ? 'desc' : 'asc';
  const filtro = filtroOrdenes(q);
  const total = await Documento.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  let documentos;
  if (col) {
    documentos = await Documento.find(filtro).populate('orden').lean();
    await presentarAutoresPorId(documentos, 'creadoPor');
    documentos.sort(compararCortes(col, dir));
    documentos = documentos.slice((pagina - 1) * PAGE_SIZE, pagina * PAGE_SIZE);
  } else {
    documentos = await Documento.find(filtro)
      .sort({ numero: -1 })
      .skip((pagina - 1) * PAGE_SIZE)
      .limit(PAGE_SIZE)
      .populate('orden')
      .lean();
    await presentarAutoresPorId(documentos, 'creadoPor');
  }
  documentos.forEach((doc) => {
    doc.puedeCambiar = puedeCambiarDocumento(usuario, doc);
  });
  await asignarUrlOrigen(documentos);
  const hrefColumna = (clave) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    params.set('col', clave);
    params.set('dir', col === clave && dir === 'asc' ? 'desc' : 'asc');
    return `/produccion/documentos?${params}`;
  };
  res.render('documentos', {
    title: 'Documentos',
    seccion: 'produccion',
    documentos,
    q,
    col,
    dir,
    hrefColumna,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q, col ? { col, dir } : null),
    documentoMarcado: mongoose.isValidObjectId(req.query.documento) ? String(req.query.documento) : '',
  });
}));

router.get('/produccion/ordenes/elegir-productos', requireAlgunaSeccion(['manufactura', 'ingenieria']), asyncRoute(async (req, res) => {
  const volver = volverConDestino(
    req.query.volver,
    (ruta) => /^\/produccion\/ordenes\/[a-f0-9]{24}$/i.test(ruta),
    '/produccion/ordenes',
  );
  return renderElegirProductos(req, res, {
    seccion: 'manufactura',
    accion: '/produccion/ordenes/elegir-productos',
    volver,
    filtro: { activo: { $ne: false } },
  });
}));

router.get('/produccion/ordenes/productos', requireAlgunaSeccion(['manufactura', 'ingenieria']), asyncRoute(async (req, res) => {
  const productos = await buscarProductos(req.query.q);
  res.json(productos.map((producto) => ({
    id: producto.odooId,
    codigo: producto.codigo,
    nombre: producto.nombre,
    unidad: producto.unidad,
    unidadId: producto.unidadId,
    existencia: Number(producto.existencia) || 0,
  })));
}));

router.post('/produccion/ordenes/:id/fecha-estimada', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  const rechazo = exigirSector(req, res, 'editarFechas', 'Solo Producción puede cambiar las fechas.');
  if (rechazo) return rechazo;
  const json = String(req.get('Accept') || '').includes('application/json');
  if (!mongoose.isValidObjectId(req.params.id)) {
    if (json) return res.status(404).json({ error: 'La orden no existe.' });
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const orden = await OrdenManufactura.findById(req.params.id).select('_id').lean();
  if (!orden) {
    if (json) return res.status(404).json({ error: 'La orden no existe.' });
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const campo = req.body.campo === 'inicio' ? 'fechaEstimadaInicio' : 'fechaEstimada';
  const nombre = campo === 'fechaEstimadaInicio' ? 'inicio' : 'fin';
  if (req.body.campo && req.body.campo !== 'inicio' && req.body.campo !== 'fin') {
    const mensaje = 'La fecha estimada no es válida.';
    if (json) return res.status(400).json({ error: mensaje });
    avisar(req, 'error', mensaje);
    return res.redirect(urlOrden(orden._id, sectorDe(req)));
  }
  const fecha = leerFechaEstimada(req.body.fecha);
  if (fecha === false) {
    const mensaje = 'La fecha estimada no es válida.';
    if (json) return res.status(400).json({ error: mensaje });
    avisar(req, 'error', mensaje);
    return res.redirect(urlOrden(orden._id, sectorDe(req)));
  }
  await OrdenManufactura.updateOne({ _id: orden._id }, { $set: { [campo]: fecha } });
  if (json) return res.json({ ok: true, fecha: diaIso(fecha) });
  avisar(req, 'ok', fecha ? `Se guardó la fecha estimada de ${nombre}.` : `Se borró la fecha estimada de ${nombre}.`);
  return res.redirect(urlOrden(orden._id, sectorDe(req)));
}));

router.post('/produccion/ordenes/:id/proyecto', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const orden = await OrdenManufactura.findById(req.params.id).select('referencia producto proyectoId').lean();
  if (!orden) {
    avisar(req, 'error', 'La orden no existe.');
    return res.redirect('/produccion/ordenes');
  }
  const volver = urlOrden(orden._id, sectorDe(req));
  const sector = sectorDe(req);
  const usuario = req.session.user;
  const puedeCrear = usuario && usuario.nivel !== 'compras' && sector !== 'compras' && (
    (sector === 'ingenieria' && veSeccion(usuario, 'ingenieria'))
    || (sector === 'produccion' && (veSeccion(usuario, 'manufactura') || veSeccion(usuario, 'produccion')))
  );
  if (!puedeCrear) {
    avisar(req, 'error', 'Solo Ingeniería o Producción puede crear el proyecto.');
    return res.redirect(volver);
  }
  if (orden.proyectoId) return res.redirect(volver);
  if (req.body.proyecto !== '1' && req.body.proyecto !== 'on') return res.redirect(volver);
  if (!String(orden.referencia || '').trim()) {
    avisar(req, 'error', 'La orden no tiene número.');
    return res.redirect(volver);
  }
  try {
    const nombre = nombreProyectoOrden(`OF-${orden.referencia}`, [orden.producto]);
    const creado = await crearProyectoOrden({ nombre });
    await OrdenManufactura.updateOne({ _id: orden._id }, { $set: { proyecto: true, proyectoId: creado.id } });
    const mensaje = creado.aviso ? `Se creó el proyecto. ${creado.aviso}` : 'Se creó el proyecto.';
    avisar(req, creado.aviso ? 'error' : 'ok', mensaje);
  } catch (err) {
    const texto = err && err.status ? err.message : 'No se pudo crear el proyecto.';
    avisar(req, 'error', String(texto).replace(/\s+/g, ' ').trim().slice(0, 400));
  }
  return res.redirect(volver);
}));

router.post('/produccion/ordenes/:id/proyecto/borrar', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const orden = await OrdenManufactura.findById(req.params.id).select('proyectoId').lean();
  if (!orden) {
    avisar(req, 'error', 'La orden no existe.');
    return res.redirect('/produccion/ordenes');
  }
  const volver = urlOrden(orden._id, sectorDe(req));
  if (!req.session.user || req.session.user.nivel !== 'administrador') {
    avisar(req, 'error', 'Solo un administrador puede eliminar el proyecto.');
    return res.redirect(volver);
  }
  if (!orden.proyectoId) return res.redirect(volver);
  try {
    await eliminarProyectoOrden(orden.proyectoId);
    await OrdenManufactura.updateOne({ _id: orden._id }, { $set: { proyecto: false, proyectoId: null } });
    avisar(req, 'ok', 'Se eliminó el proyecto.');
  } catch (err) {
    const texto = err && err.status ? err.message : 'No se pudo eliminar el proyecto.';
    avisar(req, 'error', String(texto).replace(/\s+/g, ' ').trim().slice(0, 400));
  }
  return res.redirect(volver);
}));

router.post('/produccion/ordenes/:id/borrar', requireAlgunaSeccion(['manufactura', 'ingenieria']), asyncRoute(async (req, res) => {
  const rechazo = exigirSector(req, res, 'borrarOrden', 'Solo Ingeniería o Producción puede borrar una orden de fabricación.');
  if (rechazo) return rechazo;
  const sector = sectorDe(req);
  const volver = `/produccion/ordenes${consultaSector(sector)}`;
  if (!mongoose.isValidObjectId(req.params.id)) {
    avisar(req, 'error', 'La orden no existe.');
    return res.redirect(volver);
  }
  const orden = await OrdenManufactura.findById(req.params.id).select('odooId').lean();
  if (!orden) {
    avisar(req, 'error', 'La orden no existe.');
    return res.redirect(volver);
  }
  try {
    if (orden.odooId) await borrarOrdenFabricacion(orden.odooId);
    else await OrdenManufactura.deleteOne({ _id: orden._id });
    if (orden.odooId) {
      await DespieceGenerico.updateMany(
        { 'lineas.ordenOdooId': orden.odooId },
        { $set: { 'lineas.$[linea].ordenOdooId': null } },
        { arrayFilters: [{ 'linea.ordenOdooId': orden.odooId }] }
      );
    }
    avisar(req, 'ok', 'Se borró la orden de fabricación.');
    return res.redirect(volver);
  } catch (err) {
    avisar(req, 'error', err.status ? err.message : 'No se pudo borrar la orden de fabricación.');
    return res.redirect(urlOrden(req.params.id, sector));
  }
}));

router.post('/produccion/ordenes/:id/materiales', requireAlgunaSeccion(['manufactura', 'ingenieria']), asyncRoute(async (req, res) => {
  const rechazo = exigirSector(req, res, 'editarMateriales', 'Solo Producción o Ingeniería puede modificar la lista de materiales.');
  if (rechazo) return rechazo;
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const orden = await OrdenManufactura.findById(req.params.id).select('odooId').lean();
  const volver = orden ? urlOrden(orden._id, sectorDe(req)) : '/produccion/ordenes';
  if (!orden) {
    avisar(req, 'error', 'La orden no existe.');
    return res.redirect(volver);
  }
  const cantidad = numeroLinea(req.body.cantidad);
  try {
    if (cantidad == null || cantidad <= 0) throw Object.assign(new Error('Indicá la cantidad del material.'), { status: 400 });
    await agregarMaterialOrden(orden.odooId, req.body.productoId, cantidad);
    avisar(req, 'ok', 'Se agregó el material a la orden.');
  } catch (err) {
    avisar(req, 'error', err.status ? err.message : 'No se pudo agregar el material.');
  }
  return res.redirect(volver);
}));

router.post('/produccion/ordenes/:id/materiales/cantidad', requireAlgunaSeccion(['manufactura', 'ingenieria']), asyncRoute(async (req, res) => {
  const rechazo = exigirSector(req, res, 'editarMateriales', 'Solo Producción o Ingeniería puede modificar la lista de materiales.');
  if (rechazo) return rechazo;
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const orden = await OrdenManufactura.findById(req.params.id).select('odooId').lean();
  const volver = orden ? urlOrden(orden._id, sectorDe(req)) : '/produccion/ordenes';
  if (!orden) {
    avisar(req, 'error', 'La orden no existe.');
    return res.redirect(volver);
  }
  const cantidad = numeroLinea(req.body.cantidad);
  try {
    if (cantidad == null || cantidad <= 0) throw Object.assign(new Error('Indicá la cantidad del material.'), { status: 400 });
    await editarCantidadMaterialOrden(orden.odooId, req.body.moveId, cantidad);
    avisar(req, 'ok', 'Se actualizó la cantidad.');
  } catch (err) {
    avisar(req, 'error', err.status ? err.message : 'No se pudo cambiar la cantidad.');
  }
  return res.redirect(volver);
}));

router.post('/produccion/ordenes/:id/materiales/quitar', requireAlgunaSeccion(['manufactura', 'ingenieria']), asyncRoute(async (req, res) => {
  const rechazo = exigirSector(req, res, 'editarMateriales', 'Solo Producción o Ingeniería puede modificar la lista de materiales.');
  if (rechazo) return rechazo;
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const orden = await OrdenManufactura.findById(req.params.id).select('odooId').lean();
  const volver = orden ? urlOrden(orden._id, sectorDe(req)) : '/produccion/ordenes';
  if (!orden) {
    avisar(req, 'error', 'La orden no existe.');
    return res.redirect(volver);
  }
  try {
    await quitarMaterialOrden(orden.odooId, req.body.moveId);
    avisar(req, 'ok', 'Se quitó el material de la orden.');
  } catch (err) {
    avisar(req, 'error', err.status ? err.message : 'No se pudo quitar el material.');
  }
  return res.redirect(volver);
}));

function mensajeError(err, respaldo) {
  const texto = err && err.status ? err.message : respaldo;
  return String(texto || respaldo).replace(/\s+/g, ' ').trim().slice(0, 400);
}

router.get('/produccion/ordenes/:id/actividad', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'La orden no existe.' });
  const orden = await OrdenManufactura.findById(req.params.id).select('odooId').lean();
  if (!orden || !orden.odooId) return res.status(404).json({ error: 'La orden no existe.' });
  try {
    const leidas = await leerChatter('mrp.production', orden.odooId);
    const actividades = await marcarPropias('mrp.production', orden.odooId, leidas, req.session.user.email);
    return res.json({ actividades });
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo leer la actividad.') });
  }
}));

router.post('/produccion/ordenes/:id/actividad', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'La orden no existe.' });
  const orden = await OrdenManufactura.findById(req.params.id).select('odooId').lean();
  if (!orden || !orden.odooId) return res.status(404).json({ error: 'La orden no existe.' });
  const texto = clip(req.body.texto, 5000);
  if (!texto) return res.status(400).json({ error: 'Escribí la nota.' });
  try {
    const actividad = await publicarChatter('mrp.production', orden.odooId, {
      tipo: 'nota',
      texto,
      email: req.session.user.email,
      nombre: req.session.user.nombre || req.session.user.email,
    });
    return res.json({ actividad });
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo publicar en Odoo.') });
  }
}));

router.get('/produccion/ordenes/:id/adjuntos', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'La orden no existe.' });
  const orden = await OrdenManufactura.findById(req.params.id).select('odooId').lean();
  if (!orden || !orden.odooId) return res.status(404).json({ error: 'La orden no existe.' });
  try {
    return res.json({ adjuntos: await leerAdjuntosOdoo('mrp.production', orden.odooId) });
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudieron leer los adjuntos.') });
  }
}));

router.post('/produccion/ordenes/:id/adjuntos', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), recibirAdjunto, asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'La orden no existe.' });
  const orden = await OrdenManufactura.findById(req.params.id).select('odooId').lean();
  if (!orden || !orden.odooId) return res.status(404).json({ error: 'La orden no existe.' });
  try {
    const adjunto = await subirAdjuntoOdoo('mrp.production', orden.odooId, req.file);
    return res.json({ adjunto });
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo subir el adjunto.') });
  }
}));

router.get('/produccion/ordenes/:id/adjuntos/:adjuntoId', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'La orden no existe.' });
  const orden = await OrdenManufactura.findById(req.params.id).select('odooId').lean();
  if (!orden || !orden.odooId) return res.status(404).json({ error: 'La orden no existe.' });
  try {
    return enviarAdjunto(res, await bajarAdjuntoOdoo('mrp.production', orden.odooId, req.params.adjuntoId));
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo abrir el adjunto.') });
  }
}));

router.delete('/produccion/ordenes/:id/adjuntos/:adjuntoId', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'La orden no existe.' });
  const orden = await OrdenManufactura.findById(req.params.id).select('odooId').lean();
  if (!orden || !orden.odooId) return res.status(404).json({ error: 'La orden no existe.' });
  try {
    await borrarAdjuntoOdoo('mrp.production', orden.odooId, req.params.adjuntoId);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo borrar el adjunto.') });
  }
}));

router.delete('/produccion/ordenes/:id/actividad/:mensajeId', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'La orden no existe.' });
  const orden = await OrdenManufactura.findById(req.params.id).select('odooId').lean();
  if (!orden || !orden.odooId) return res.status(404).json({ error: 'La orden no existe.' });
  try {
    await borrarNota('mrp.production', orden.odooId, req.params.mensajeId, req.session.user.email);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(err.status || 502).json({ error: mensajeError(err, 'No se pudo borrar la nota.') });
  }
}));

router.get('/produccion/ordenes/:id', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const orden = await OrdenManufactura.findById(req.params.id).lean();
  if (!orden) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  return mostrarOrden(res, orden);
}));

router.post('/produccion/ordenes/:id/lista', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const orden = await OrdenManufactura.findById(req.params.id);
  if (!orden) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const rechazo = exigirSector(req, res, 'editarMateriales', 'Solo Producción o Ingeniería puede modificar la lista de materiales.');
  if (rechazo) return rechazo;
  const volver = urlOrden(orden._id, sectorDe(req));
  const listaId = Number(req.body.listaId) || null;
  if (!listaId) {
    await OrdenManufactura.updateOne({ _id: orden._id }, { $unset: { listaElegidaId: '' } });
    return res.redirect(volver);
  }
  try {
    const listas = await listasDelProducto(orden.producto);
    if (!listas.some((lista) => lista.id === listaId)) {
      avisar(req, 'error', 'Esa lista no es de este producto.');
      return res.redirect(volver);
    }
    orden.listaElegidaId = listaId;
    await orden.save();
  } catch (err) {
    avisar(req, 'error', (err && err.message) || 'No se pudo enlazar la lista.');
  }
  return res.redirect(volver);
}));

router.post('/produccion/ordenes/:id/lista/lineas', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  const rechazo = exigirSector(req, res, 'editarMateriales', 'Solo Producción o Ingeniería puede modificar la lista de materiales.');
  if (rechazo) return rechazo;
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).json({ error: 'La orden no existe.' });
  }
  const orden = await OrdenManufactura.findById(req.params.id);
  if (!orden) return res.status(404).json({ error: 'La orden no existe.' });
  const listaId = Number(req.body.listaId);
  try {
    const listas = await listasDelProducto(orden.producto);
    if (!listas.some((lista) => lista.id === listaId)) {
      return res.status(400).json({ error: 'Esa lista no es de este producto.' });
    }
    const crudas = Array.isArray(req.body.lineas) ? req.body.lineas : [];
    const pedidas = [];
    for (const linea of crudas) {
      const productoId = Number(linea.productoId);
      if (!productoId) continue;
      const porUsar = numeroLinea(linea.porUsar);
      const usado = numeroLinea(linea.usado == null || linea.usado === '' ? 0 : linea.usado);
      if (porUsar == null || porUsar <= 0) {
        return res.status(400).json({ error: 'Indicá cuánto hay por usar en cada material.' });
      }
      if (usado == null) return res.status(400).json({ error: 'La cantidad usada no es válida.' });
      pedidas.push({ productoId, porUsar, usado });
    }
    const productos = pedidas.length
      ? await ProductoStock.find({ odooId: { $in: pedidas.map((linea) => linea.productoId) } }).lean()
      : [];
    const porId = new Map(productos.map((producto) => [producto.odooId, producto]));
    const propias = pedidas.map((linea) => {
      const local = porId.get(linea.productoId);
      if (!local) {
        const error = new Error('Ese material no está en el stock.');
        error.status = 400;
        throw error;
      }
      return {
        listaId,
        productoId: local.odooId,
        nombre: local.nombre || '',
        codigo: local.codigo || '',
        unidad: local.unidad || '',
        porUsar: linea.porUsar,
        usado: linea.usado,
      };
    });
    const otras = (orden.lineasExtra || []).filter((linea) => Number(linea.listaId) !== listaId);
    orden.lineasExtra = otras.concat(propias);
    orden.listaElegidaId = listaId;
    await orden.save();
    return res.json({ ok: true });
  } catch (err) {
    const status = err && err.status ? err.status : 500;
    return res.status(status).json({ error: (err && err.message) || 'No se pudieron guardar los materiales.' });
  }
}));

router.post('/produccion/ordenes/:id/cortes', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  const rechazo = exigirSector(req, res, 'agregarCortes', 'Solo Ingeniería o Producción puede agregar cortes.');
  if (rechazo) return rechazo;
  const sector = sectorDe(req);
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const orden = await OrdenManufactura.findById(req.params.id).lean();
  if (!orden) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const form = borradorCorte(req.body);
  const link = enlaceDrive(form.link);
  if (!link) {
    res.locals.flash = { tipo: 'error', mensaje: 'Pegá un enlace de Google Drive.' };
    return res.render('agregar-corte', {
      title: 'Agregar corte',
      seccion: sector,
      desde: sector === 'produccion' ? '' : sector,
      orden,
      borrador: form,
    });
  }
  const nombre = clip(await nombreDesdeDrive(link), 300);
  const ultimo = await Corte.findOne().sort({ numero: -1 }).select('numero').lean();
  const numero = (ultimo && ultimo.numero || 0) + 1;
  const creado = await Corte.create({
    numero,
    orden: orden._id,
    link,
    nombre,
    cantidad: cantidadCorte(form.cantidad),
    nota: form.nota,
    autor: req.session.user.id,
  });
  await Corte.updateOne({ _id: creado._id }, {
    $set: { textoFold: textoCorte(creado.toObject(), orden) },
  });
  await notificarCorteNuevo({
    autor: req.session.user,
    titulo: nombre,
    ordenId: orden._id,
    corteId: creado._id,
  });
  avisar(req, 'ok', nombre
    ? 'Se agregó el corte. El nombre del archivo se leyó desde Drive.'
    : 'Se agregó el corte. Drive no informó el nombre del archivo.');
  return res.redirect(urlOrden(orden._id, sector));
}));

async function cargarCorte(req, res) {
  if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.corteId)) return null;
  const orden = await OrdenManufactura.findById(req.params.id).lean();
  if (!orden) return null;
  const corte = await Corte.findOne({ _id: req.params.corteId, orden: orden._id }).lean();
  if (!corte) return null;
  return { orden, corte };
}

router.get('/produccion/ordenes/:id/documentos/nuevo', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const orden = await OrdenManufactura.findById(req.params.id).lean();
  if (!orden) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const rechazo = exigirSector(req, res, 'agregarDocumentos', 'Solo Ingeniería o Producción puede agregar documentos.');
  if (rechazo) return rechazo;
  const sector = sectorDe(req);
  return res.render('agregar-documento', {
    title: 'Agregar documento',
    seccion: sector,
    desde: sector === 'produccion' ? '' : sector,
    orden,
    rol: etiquetaRol(req.session.user && req.session.user.nivel),
    borrador: null,
  });
}));

router.post('/produccion/ordenes/:id/documentos', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  const rechazo = exigirSector(req, res, 'agregarDocumentos', 'Solo Ingeniería o Producción puede agregar documentos.');
  if (rechazo) return rechazo;
  const sector = sectorDe(req);
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const orden = await OrdenManufactura.findById(req.params.id).lean();
  if (!orden) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const borrador = borradorDocumento(req.body);
  const link = enlaceDrive(borrador.link);
  if (!link) {
    res.locals.flash = { tipo: 'error', mensaje: 'Pegá un enlace de Google Drive.' };
    return res.render('agregar-documento', {
      title: 'Agregar documento',
      seccion: sector,
      desde: sector === 'produccion' ? '' : sector,
      orden,
      rol: etiquetaRol(req.session.user && req.session.user.nivel),
      borrador,
    });
  }
  const nombre = clip(await nombreDesdeDrive(link), 300);
  const ultimo = await Documento.findOne().sort({ numero: -1 }).select('numero').lean();
  const numero = (ultimo && ultimo.numero || 0) + 1;
  const datosDoc = {
    numero,
    orden: orden._id,
    link,
    nombre,
    rol: etiquetaRol(req.session.user && req.session.user.nivel),
    creadoPor: String(req.session.user.id),
    porcentajeCompras: borrador.porcentajeCompras,
    porcentajeProduccion: borrador.porcentajeProduccion,
    porcentajeCalidad: borrador.porcentajeCalidad,
    porcentajeIngenieria: borrador.porcentajeIngenieria,
    compras: borrador.compras,
    produccion: borrador.produccion,
    calidad: borrador.calidad,
    ingenieria: borrador.ingenieria,
  };
  datosDoc.textoFold = textoDocumento(datosDoc, orden);
  const creadoDoc = await Documento.create(datosDoc);
  await notificarDocumentoNuevo({
    autor: req.session.user,
    titulo: nombre,
    ordenId: orden._id,
    documentoId: creadoDoc._id,
    areas: {
      compras: datosDoc.compras,
      produccion: datosDoc.produccion,
      calidad: datosDoc.calidad,
      ingenieria: datosDoc.ingenieria,
    },
  });
  avisar(req, 'ok', nombre
    ? 'Se agregó el documento. El nombre del archivo se leyó desde Drive.'
    : 'Se agregó el documento. Drive no informó el nombre del archivo.');
  return res.redirect(urlOrden(orden._id, sector));
}));

async function cargarDocumento(req) {
  if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.docId)) return null;
  const orden = await OrdenManufactura.findById(req.params.id).lean();
  if (!orden) return null;
  const documento = await Documento.findOne({ _id: req.params.docId, orden: orden._id }).lean();
  if (!documento) return null;
  return { orden, documento };
}

router.get('/produccion/ordenes/:id/documentos/:docId', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  const datos = await cargarDocumento(req);
  if (!datos) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'El documento no existe.' });
  const sector = sectorDe(req);
  const permisos = permisosSector(req.session.user, sector);
  const puede = permisos.agregarDocumentos && puedeCambiarDocumento(req.session.user, datos.documento);
  return res.render('agregar-documento', {
    title: puede ? 'Cambiar documento' : 'Documento',
    seccion: sector,
    desde: sector === 'produccion' ? '' : sector,
    orden: datos.orden,
    rol: datos.documento.rol || etiquetaRol(null),
    documento: datos.documento,
    puedeCambiar: puede,
    borrador: null,
  });
}));

router.post('/produccion/ordenes/:id/documentos/:docId', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  const datos = await cargarDocumento(req);
  if (!datos) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'El documento no existe.' });
  const rechazo = exigirSector(req, res, 'agregarDocumentos', 'Solo Ingeniería o Producción puede cambiar documentos.');
  if (rechazo) return rechazo;
  const sector = sectorDe(req);
  if (!puedeCambiarDocumento(req.session.user, datos.documento)) {
    avisar(req, 'error', 'Solo el usuario que lo creó o un administrador puede cambiar este documento.');
    return res.redirect(`/produccion/ordenes/${datos.orden._id}/documentos/${datos.documento._id}${consultaSector(sector)}`);
  }
  const borrador = borradorDocumento(req.body);
  const link = enlaceDrive(borrador.link);
  if (!link) {
    res.locals.flash = { tipo: 'error', mensaje: 'Pegá un enlace de Google Drive.' };
    return res.render('agregar-documento', {
      title: 'Cambiar documento',
      seccion: sector,
      desde: sector === 'produccion' ? '' : sector,
      orden: datos.orden,
      rol: datos.documento.rol,
      documento: datos.documento,
      puedeCambiar: true,
      borrador,
    });
  }
  const nombre = clip(await nombreDesdeDrive(link), 300);
  const cambios = {
    link,
    nombre,
    porcentajeCompras: borrador.porcentajeCompras,
    porcentajeProduccion: borrador.porcentajeProduccion,
    porcentajeCalidad: borrador.porcentajeCalidad,
    porcentajeIngenieria: borrador.porcentajeIngenieria,
    compras: borrador.compras,
    produccion: borrador.produccion,
    calidad: borrador.calidad,
    ingenieria: borrador.ingenieria,
  };
  cambios.textoFold = textoDocumento({ ...datos.documento, ...cambios }, datos.orden);
  await Documento.updateOne({ _id: datos.documento._id }, { $set: cambios });
  avisar(req, 'ok', 'Se actualizó el documento.');
  return res.redirect(urlOrden(datos.orden._id, sector));
}));

router.get('/produccion/ordenes/:id/cortes/nuevo', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const orden = await OrdenManufactura.findById(req.params.id).lean();
  if (!orden) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'La orden no existe.' });
  }
  const rechazo = exigirSector(req, res, 'agregarCortes', 'Solo Ingeniería o Producción puede agregar cortes.');
  if (rechazo) return rechazo;
  const sector = sectorDe(req);
  return res.render('agregar-corte', {
    title: 'Agregar corte',
    seccion: sector,
    desde: sector === 'produccion' ? '' : sector,
    orden,
    borrador: null,
  });
}));

router.get('/produccion/ordenes/:id/cortes/:corteId', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria', 'cortes']), asyncRoute(async (req, res) => {
  const datos = await cargarCorte(req, res);
  if (!datos) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'El corte no existe.' });
  const rechazo = rechazarDetalleCorte(req, res);
  if (rechazo) return rechazo;
  await aplicarRecibidas([datos.corte], datos.orden);
  const sector = sectorDe(req);
  return res.render('corte', {
    title: datos.corte.nombre || `Corte ${datos.corte.numero}`,
    seccion: sector,
    desde: sector === 'produccion' ? '' : sector,
    editable: true,
    orden: datos.orden,
    corte: datos.corte,
  });
}));

router.post('/produccion/ordenes/:id/cortes/:corteId/nota', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  const datos = await cargarCorte(req, res);
  const json = String(req.get('Accept') || '').includes('application/json');
  if (!datos) {
    if (json) return res.status(404).json({ error: 'El corte no existe.' });
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'El corte no existe.' });
  }
  const permisos = permisosSector(req.session.user, sectorDe(req));
  if (!permisos.editarCortes && !permisos.editarDetalleCorte) {
    const mensaje = 'No podés cambiar la nota de este corte.';
    if (json) return res.status(403).json({ error: mensaje });
    avisar(req, 'error', mensaje);
    return res.redirect(urlOrden(datos.orden._id, permisos.sector));
  }
  const nota = clip(req.body.nota, 4000);
  await Corte.updateOne({ _id: datos.corte._id }, {
    $set: { nota, textoFold: textoCorte({ ...datos.corte, nota }, datos.orden) },
  });
  if (json) return res.json({ ok: true, nota });
  avisar(req, 'ok', 'Se guardó la nota.');
  return res.redirect(urlOrden(datos.orden._id, permisos.sector));
}));

router.post('/produccion/ordenes/:id/cortes/:corteId', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria', 'cortes']), asyncRoute(async (req, res) => {
  const datos = await cargarCorte(req, res);
  if (!datos) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'El corte no existe.' });
  const rechazo = rechazarDetalleCorte(req, res);
  if (rechazo) return rechazo;
  const sector = sectorDe(req);
  const cantidad = cantidadCorte(req.body.cantidad);
  const ordenCompra = clip(req.body.ordenCompra, 80);
  const nota = clip(req.body.nota, 4000);
  const cambios = {
    cantidad,
    ordenCompra,
    nota,
    proveedor: '',
    fechaEsperada: null,
    confirmada: null,
    cantidadRecibida: null,
  };
  const guardarLocal = async () => {
    cambios.textoFold = textoCorte({ ...datos.corte, ...cambios }, datos.orden);
    await Corte.updateOne({ _id: datos.corte._id }, { $set: cambios });
  };
  if (!ordenCompra) {
    await guardarLocal();
    avisar(req, 'ok', 'Se guardó el corte.');
    return res.redirect(urlCorte(datos.orden._id, datos.corte._id, sector));
  }
  let compra;
  try {
    compra = await leerOrdenCompra(ordenCompra);
  } catch (err) {
    res.locals.flash = { tipo: 'error', mensaje: err.status ? err.message : 'No se pudo consultar la orden de compra en Odoo.' };
    const corteVista = { ...datos.corte, cantidad, ordenCompra, nota };
    pintar(corteVista);
    return res.render('corte', {
      title: datos.corte.nombre || `Corte ${datos.corte.numero}`,
      seccion: sector,
      desde: sector === 'produccion' ? '' : sector,
      editable: true,
      orden: datos.orden,
      corte: corteVista,
    });
  }
  if (!compra) {
    await guardarLocal();
    res.locals.flash = { tipo: 'error', mensaje: 'No coincide con ninguna orden de compra.' };
    const corteVista = { ...datos.corte, ...cambios };
    pintar(corteVista);
    return res.render('corte', {
      title: datos.corte.nombre || `Corte ${datos.corte.numero}`,
      seccion: sector,
      desde: sector === 'produccion' ? '' : sector,
      editable: true,
      orden: datos.orden,
      corte: corteVista,
    });
  }
  cambios.ordenCompra = compra.nombre;
  cambios.proveedor = compra.proveedor;
  cambios.fechaEsperada = compra.fechaEsperada;
  cambios.confirmada = compra.confirmada;
  await guardarLocal();
  try {
    const publicado = await agregarCorteACompra({
      compra,
      numero: datos.corte.numero,
      link: datos.corte.link,
      cantidad,
      archivo: datos.corte.nombre,
    });
    cambios.cantidadRecibida = publicado.cantidadRecibida;
    await guardarLocal();
    const accion = publicado.nueva
      ? `Se agregó ${publicado.nombre} a ${compra.nombre}.`
      : `Se actualizó la cantidad de ${publicado.nombre} en ${compra.nombre}.`;
    avisar(req, 'ok', `Se completaron el proveedor y la fecha esperada desde ${compra.nombre}. ${accion}`);
  } catch (err) {
    avisar(req, 'error', err.status ? err.message : 'Se guardó el corte, pero no se pudo agregar el producto a la orden de compra.');
  }
  return res.redirect(urlCorte(datos.orden._id, datos.corte._id, sector));
}));

router.post('/produccion/ordenes/:id/cortes/:corteId/borrar', requireAlgunaSeccion(['manufactura', 'compras', 'ingenieria']), asyncRoute(async (req, res) => {
  const datos = await cargarCorte(req, res);
  if (!datos) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'El corte no existe.' });
  const rechazo = exigirSector(req, res, 'editarCortes', 'Solo Ingeniería o Producción puede borrar cortes.');
  if (rechazo) return rechazo;
  const sector = sectorDe(req);
  if (datos.corte.confirmada) {
    avisar(req, 'error', 'No se puede borrar un corte de una orden de compra confirmada.');
    return res.redirect(`/produccion/ordenes/${datos.orden._id}`);
  }
  await Corte.deleteOne({ _id: datos.corte._id });
  avisar(req, 'ok', 'Se borró el corte.');
  return res.redirect(`/produccion/ordenes/${datos.orden._id}`);
}));

module.exports = router;
