const Actividad = require('../models/ActividadCotizacion');
const { formatPrecio, formatCantidad, formatFecha } = require('./format');
const { fotoVisible } = require('./foto');

const FLAGS = [
  ['montajeMecanico', 'Montaje mecánico'],
  ['montajeElectrico', 'Montaje eléctrico'],
  ['cablesMontaje', 'Cables de montaje'],
  ['tablerosPotencia', 'Tableros de potencia'],
  ['tableroHmi', 'Tablero HMI'],
  ['plc', 'PLC'],
  ['scada', 'SCADA'],
  ['ceroVelocidad', 'Cero velocidad'],
];

function num(value, decimales) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const factor = 10 ** decimales;
  return Math.round(n * factor) / factor;
}

function nombreDe(item, respaldo) {
  return String(item.nombre || item.modelo || item.potencia || respaldo).trim() || respaldo;
}

function claveUnica(lineas, armar) {
  const usadas = new Map();
  return lineas.map((linea) => {
    const base = armar(linea);
    const n = usadas.get(base) || 0;
    usadas.set(base, n + 1);
    return { ...linea, clave: n ? `${base}#${n}` : base };
  });
}

function fotoCotizacion(quote) {
  const doc = quote && quote.toObject ? quote.toObject() : (quote || {});
  return {
    empresa: doc.empresa === 'ec2' ? 'ECU' : 'EC',
    titulo: doc.titulo || '',
    numero: doc.numero || '',
    cliente: doc.cliente || '',
    nota: doc.nota || '',
    flags: Object.fromEntries(FLAGS.map(([campo]) => [campo, !!doc[campo]])),
    items: (doc.items || []).map((item) => ({
      id: String(item._id || ''),
      nombre: nombreDe(item, 'Ítem'),
      cantidad: num(item.cantidad, 3),
      precio: item.precioVenta == null ? null : num(item.precioVenta, 2),
    })),
    electricos: claveUnica(doc.electricos || [], (linea) => (
      `${linea.manual ? 'm' : String(linea.item || '')}:${linea.orden || 0}:${linea.nombre || ''}:${linea.potencia || ''}`
    )).map((linea) => ({
      clave: linea.clave,
      nombre: nombreDe(linea, 'Eléctrico'),
      cantidad: num(linea.cantidad, 3),
      variador: !!linea.variador,
      arranqueSuave: !!linea.arranqueSuave,
      largo: num(linea.largoCable, 2),
    })),
    sensores: claveUnica(doc.sensores || [], (linea) => (
      `${String(linea.item || '')}:${linea.orden || 0}:${linea.sensorId || ''}:${linea.nombre || ''}`
    )).map((linea) => ({
      clave: linea.clave,
      nombre: nombreDe(linea, 'Sensor'),
      cantidad: num(linea.cantidad, 3),
      largo: num(linea.largoCable, 2),
    })),
  };
}

function textoCampo(label, antes, despues) {
  if (antes === despues) return '';
  if (!antes) return `${label}: ${despues}`;
  if (!despues) return `${label}: se vació (era ${antes})`;
  return `${label}: ${antes} → ${despues}`;
}

function precioTexto(valor) {
  return valor == null ? 'vacío' : formatPrecio(valor);
}

function diferenciasLineas(antes, despues, etiqueta) {
  const lineas = [];
  const previas = new Map(antes.map((linea) => [linea.clave, linea]));
  const actuales = new Map(despues.map((linea) => [linea.clave, linea]));
  despues.forEach((linea) => {
    const previa = previas.get(linea.clave);
    if (!previa) {
      lineas.push(`Se agregó el ${etiqueta} «${linea.nombre}».`);
      return;
    }
    if (previa.cantidad !== linea.cantidad) {
      lineas.push(`${etiqueta} «${linea.nombre}»: cantidad ${formatCantidad(previa.cantidad)} → ${formatCantidad(linea.cantidad)}`);
    }
    if (previa.largo !== linea.largo) {
      lineas.push(`${etiqueta} «${linea.nombre}»: largo de cable ${formatCantidad(previa.largo)} → ${formatCantidad(linea.largo)}`);
    }
    if (previa.variador !== linea.variador) {
      lineas.push(`${etiqueta} «${linea.nombre}»: variador ${linea.variador ? 'activado' : 'desactivado'}`);
    }
    if (previa.arranqueSuave !== linea.arranqueSuave) {
      lineas.push(`${etiqueta} «${linea.nombre}»: arranque suave ${linea.arranqueSuave ? 'activado' : 'desactivado'}`);
    }
  });
  antes.forEach((linea) => {
    if (!actuales.has(linea.clave)) lineas.push(`Se quitó el ${etiqueta} «${linea.nombre}».`);
  });
  return lineas;
}

function diferencias(antes, despues) {
  const cambios = [];
  const empresa = textoCampo('Empresa', antes.empresa, despues.empresa);
  const titulo = textoCampo('Título', antes.titulo, despues.titulo);
  const numero = textoCampo('Número', antes.numero, despues.numero);
  const cliente = textoCampo('Cliente', antes.cliente, despues.cliente);
  if (empresa) cambios.push(empresa);
  if (titulo) cambios.push(titulo);
  if (numero) cambios.push(numero);
  if (cliente) cambios.push(cliente);
  if ((antes.nota || '') !== (despues.nota || '')) cambios.push('Cambió las aclaraciones.');
  FLAGS.forEach(([campo, label]) => {
    if (!!antes.flags[campo] === !!despues.flags[campo]) return;
    cambios.push(despues.flags[campo] ? `Activó ${label}.` : `Desactivó ${label}.`);
  });

  const previas = new Map(antes.items.map((item) => [item.id, item]));
  const actuales = new Map(despues.items.map((item) => [item.id, item]));
  despues.items.forEach((item) => {
    const previa = previas.get(item.id);
    if (!previa) {
      cambios.push(`Se agregó «${item.nombre}».`);
      return;
    }
    if (previa.cantidad !== item.cantidad) {
      cambios.push(`«${item.nombre}»: cantidad ${formatCantidad(previa.cantidad)} → ${formatCantidad(item.cantidad)}`);
    }
    if (previa.precio !== item.precio) {
      cambios.push(`«${item.nombre}»: precio ${precioTexto(previa.precio)} → ${precioTexto(item.precio)}`);
    }
  });
  antes.items.forEach((item) => {
    if (!actuales.has(item.id)) cambios.push(`Se quitó «${item.nombre}».`);
  });
  const comunesAntes = antes.items.filter((item) => actuales.has(item.id)).map((item) => item.id).join();
  const comunesDespues = despues.items.filter((item) => previas.has(item.id)).map((item) => item.id).join();
  if (comunesAntes && comunesAntes !== comunesDespues) cambios.push('Cambió el orden de los ítems.');

  cambios.push(...diferenciasLineas(antes.electricos, despues.electricos, 'eléctrico'));
  cambios.push(...diferenciasLineas(antes.sensores, despues.sensores, 'sensor'));
  if (cambios.length > 40) {
    const extra = cambios.length - 39;
    return cambios.slice(0, 39).concat(`Y ${extra} cambios más.`);
  }
  return cambios;
}

function serializar(doc) {
  const usuario = doc.usuario || {};
  const nombre = usuario.nombre || usuario.email || 'Usuario';
  const avatar = typeof usuario.avatar === 'string' ? usuario.avatar : '';
  return {
    id: String(doc._id),
    tipo: doc.tipo,
    texto: doc.texto || '',
    cambios: (doc.cambios || []).map((cambio) => cambio.texto).filter(Boolean),
    nombre,
    avatar: avatar.startsWith('/') || avatar.startsWith('https://') || avatar.startsWith('http://') ? avatar : '',
    inicial: nombre.charAt(0).toUpperCase() || '?',
    fecha: formatFecha(doc.createdAt),
  };
}

async function conFoto(doc) {
  const item = serializar(doc);
  if (!item.avatar && doc.usuario) item.avatar = await fotoVisible(doc.usuario);
  return item;
}

async function anotar(destinoId, userId, { tipo, texto = '', cambios = [], venta = false }) {
  const limpios = cambios.map((linea) => String(linea).trim().slice(0, 300)).filter(Boolean).slice(0, 40);
  const cuerpo = String(texto || '').trim().slice(0, 5000);
  if (tipo === 'cambio' && !limpios.length) return null;
  if ((tipo === 'mensaje' || tipo === 'nota') && !cuerpo) return null;
  const doc = await Actividad.create({
    ...(venta ? { venta: destinoId } : { quote: destinoId }),
    usuario: userId,
    tipo,
    texto: cuerpo,
    cambios: limpios.map((linea) => ({ texto: linea })),
  });
  await doc.populate('usuario', 'nombre email avatar');
  return conFoto(doc);
}

async function registrarDiferencias(quoteId, userId, antes, despues, extra = []) {
  const cambios = [...extra, ...diferencias(antes, despues)];
  const item = await anotar(quoteId, userId, { tipo: 'cambio', cambios });
  return item ? [item] : [];
}

function fotoVenta(orden) {
  return {
    empresa: orden.empresa === 'ec2' ? 'ECU' : 'EC',
    cliente: orden.cliente || '',
    titulo: orden.titulo || '',
    referencia: orden.referencia || '',
    vendedor: orden.vendedor || '',
    moneda: orden.moneda || '',
    plazo: orden.plazo || '',
    entrega: orden.entregaDia || '',
    estado: orden.estadoEtiqueta || orden.estado || '',
    lineas: (orden.lineas || []).filter((linea) => !linea.tipo).map((linea) => ({
      id: linea.id,
      nombre: linea.producto || linea.detalle || 'Línea',
      detalle: linea.detalle || '',
      cantidad: num(linea.cantidad, 3),
      precio: num(linea.precio, 2),
      descuento: num(linea.descuento, 2),
    })),
  };
}

function textoCorto(antes, despues) {
  const largo = Math.max(String(antes).length, String(despues).length);
  if (largo > 80) return 'cambió la descripción';
  return `${antes || 'vacío'} → ${despues || 'vacío'}`;
}

function diferenciasVenta(antes, despues) {
  const cambios = [];
  const empresa = textoCampo('Empresa', antes.empresa, despues.empresa);
  const cliente = textoCampo('Cliente', antes.cliente, despues.cliente);
  const titulo = textoCampo('Título', antes.titulo, despues.titulo);
  const referencia = textoCampo('Referencia', antes.referencia, despues.referencia);
  const vendedor = textoCampo('Vendedor', antes.vendedor, despues.vendedor);
  const moneda = textoCampo('Moneda', antes.moneda, despues.moneda);
  const plazo = textoCampo('Fecha', antes.plazo, despues.plazo);
  const entrega = textoCampo('Entrega', antes.entrega, despues.entrega);
  const estado = textoCampo('Estado', antes.estado, despues.estado);
  [empresa, cliente, titulo, referencia, vendedor, moneda, plazo, entrega, estado].forEach((linea) => {
    if (linea) cambios.push(linea);
  });
  const previas = new Map(antes.lineas.map((linea) => [linea.id, linea]));
  const actuales = new Map(despues.lineas.map((linea) => [linea.id, linea]));
  despues.lineas.forEach((linea) => {
    const previa = previas.get(linea.id);
    if (!previa) {
      cambios.push(`Se agregó «${linea.nombre}».`);
      return;
    }
    if (previa.cantidad !== linea.cantidad) {
      cambios.push(`«${linea.nombre}»: cantidad ${formatCantidad(previa.cantidad)} → ${formatCantidad(linea.cantidad)}`);
    }
    if (previa.precio !== linea.precio) {
      cambios.push(`«${linea.nombre}»: precio ${precioTexto(previa.precio)} → ${precioTexto(linea.precio)}`);
    }
    if (previa.descuento !== linea.descuento) {
      cambios.push(`«${linea.nombre}»: descuento ${precioTexto(previa.descuento)}% → ${precioTexto(linea.descuento)}%`);
    }
    if (previa.detalle !== linea.detalle) {
      cambios.push(`«${linea.nombre}»: ${textoCorto(previa.detalle, linea.detalle)}`);
    }
  });
  antes.lineas.forEach((linea) => {
    if (!actuales.has(linea.id)) cambios.push(`Se quitó «${linea.nombre}».`);
  });
  return cambios.slice(0, 40);
}

async function listar(destinoId, opciones = {}) {
  const filtro = opciones.venta ? { venta: destinoId } : { quote: destinoId };
  const docs = await Actividad.find(filtro)
    .sort({ createdAt: -1 })
    .limit(80)
    .populate('usuario', 'nombre email avatar');
  return Promise.all(docs.map(conFoto));
}

async function registrarDiferenciasVenta(ventaId, userId, antes, despues, extra = []) {
  const cambios = [...extra, ...diferenciasVenta(antes, despues)];
  const item = await anotar(ventaId, userId, { tipo: 'cambio', venta: true, cambios });
  return item ? [item] : [];
}

module.exports = {
  fotoCotizacion,
  diferencias,
  anotar,
  registrarDiferencias,
  listar,
  fotoVenta,
  diferenciasVenta,
  registrarDiferenciasVenta,
};
