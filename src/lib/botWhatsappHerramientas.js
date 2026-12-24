const Contacto = require('../models/Contacto');
const OrdenVenta = require('../models/OrdenVenta');
const OrdenCompra = require('../models/OrdenCompra');
const OrdenManufactura = require('../models/OrdenManufactura');
const Corte = require('../models/Corte');
const ListaMaterial = require('../models/ListaMaterial');
const ProductoStock = require('../models/ProductoStock');
const Product = require('../models/Product');
const Quote = require('../models/Quote');
const BotWhatsappCharla = require('../models/BotWhatsappCharla');
const { buscarProductos } = require('./stock');
const { crearCotizacion, leerOrden, buscarClientes, buscarProductos: buscarProductosVenta } = require('./ventas');
const { pasarPrecotizacion, vendedorPorNombre, porcentajeDe } = require('./precotizacionVenta');
const { fold, terminosBusqueda, coincideBusqueda } = require('./texto');
const { formatPrecio, formatCantidad, formatDia, parseCantidad } = require('./format');
const { puede, vePrecios } = require('./botWhatsapp');
const { generarPdfCotizacion } = require('./pdfCotizacion');
const { armarDescripcion, factoresMontaje } = require('./descripcion');
const { anotar } = require('./actividadCotizacion');

function termino(valor) {
  return String(valor || '').trim().replace(/[%\\]/g, '').slice(0, 80);
}

function regex(valor) {
  return new RegExp(termino(valor).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
}

function sinPermiso(zona) {
  return { error: `Este usuario no tiene permiso para ${zona}.` };
}

async function buscarClientesBot(consulta) {
  const q = termino(consulta);
  if (q.length < 2) return { error: 'Pedí al menos 2 letras del cliente.' };
  let filas = await Contacto.find({
    activo: { $ne: false },
    cliente: true,
    $or: [{ nombre: regex(q) }, { empresa: regex(q) }, { fiscal: regex(q) }],
  }).sort({ nombre: 1 }).limit(8).select('odooId nombre empresa ciudad telefono').lean();
  if (!filas.length) {
    const cerca = await clientesCerca(q);
    const ids = cerca.slice(0, 8).map((item) => item.fila.odooId);
    if (ids.length) {
      filas = await Contacto.find({ odooId: { $in: ids } }).select('odooId nombre empresa ciudad telefono').lean();
    }
  }
  return {
    clientes: filas.map((fila) => ({
      id: fila.odooId,
      nombre: fila.nombre,
      empresa: fila.empresa || '',
      ciudad: fila.ciudad || '',
      telefono: fila.telefono || '',
    })),
  };
}

async function buscarCotizaciones(consulta, usuario) {
  const q = termino(consulta);
  const filtro = {};
  if (q) {
    filtro.$or = [{ numero: regex(q) }, { cliente: regex(q) }, { titulo: regex(q) }, { referencia: regex(q) }];
  }
  const filas = await OrdenVenta.find(filtro).sort({ fecha: -1 }).limit(8)
    .select('odooId numero cliente titulo estado estadoEtiqueta total moneda esCotizacion fecha')
    .lean();
  const precios = vePrecios(usuario);
  return {
    cotizaciones: filas.map((fila) => ({
      id: fila.odooId,
      numero: fila.numero,
      cliente: fila.cliente,
      titulo: fila.titulo || '',
      estado: fila.estadoEtiqueta || fila.estado,
      cotizacion: Boolean(fila.esCotizacion),
      total: precios && fila.total != null ? formatPrecio(fila.total) : undefined,
      moneda: precios ? fila.moneda : undefined,
    })),
  };
}

function distancia(a, b) {
  const uno = String(a || '');
  const otro = String(b || '');
  const filas = Array.from({ length: uno.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= otro.length; j += 1) filas[0][j] = j;
  for (let i = 1; i <= uno.length; i += 1) {
    for (let j = 1; j <= otro.length; j += 1) {
      const costo = uno[i - 1] === otro[j - 1] ? 0 : 1;
      filas[i][j] = Math.min(filas[i - 1][j] + 1, filas[i][j - 1] + 1, filas[i - 1][j - 1] + costo);
    }
  }
  return filas[uno.length][otro.length];
}

const PALABRAS_CLIENTE = new Set([
  'hijos', 'hija', 'hijas', 'hnos', 'hermanos', 'sociedad', 'limitada',
  'cooperativa', 'asociacion', 'compania', 'argentina', 'srl', 'sas',
]);

function tokensNombre(valor) {
  return fold(valor).split(/[^a-z0-9]+/).filter((parte) => (
    parte.length >= 4 && !PALABRAS_CLIENTE.has(parte)
  ));
}

function puntajeCliente(pedidos, nombres) {
  if (!pedidos.length || !nombres.length) return null;
  let suma = 0;
  for (const pedido of pedidos) {
    let mejor = 99;
    nombres.forEach((nombre) => {
      mejor = Math.min(mejor, distancia(pedido, nombre));
    });
    const tope = pedido.length <= 5 ? 1 : 2;
    if (mejor > tope) return null;
    suma += mejor;
  }
  return suma;
}

async function clientesCerca(consulta) {
  const pedidos = tokensNombre(consulta);
  if (!pedidos.length) return [];
  const todos = await Contacto.find({ activo: { $ne: false }, cliente: true }).select('odooId nombre').lean();
  return todos.map((fila) => ({
    fila,
    puntaje: puntajeCliente(pedidos, tokensNombre(fila.nombre)),
  })).filter((item) => item.puntaje != null).sort((a, b) => a.puntaje - b.puntaje || a.fila.nombre.localeCompare(b.fila.nombre, 'es'));
}

async function clienteParecido(consulta) {
  const q = termino(consulta);
  if (q.length < 2) return { error: 'Pedí el nombre del cliente.' };
  const directos = await Contacto.find({
    activo: { $ne: false },
    cliente: true,
    $or: [{ nombre: regex(q) }, { empresa: regex(q) }],
  }).select('odooId nombre').limit(5).lean();
  if (directos.length === 1) return { cliente: directos[0] };
  if (directos.length > 1) return { error: 'Hay varios clientes con ese nombre. Pedí el nombre más completo.' };

  const cerca = await clientesCerca(q);
  if (!cerca.length) return { error: 'No encontré ese cliente.' };
  if (cerca.length > 1 && cerca[0].puntaje === cerca[1].puntaje) {
    return { error: 'Hay varios clientes parecidos. Pedí el nombre más completo.' };
  }
  return { cliente: cerca[0].fila };
}

async function comprasCliente(args, usuario) {
  if (!puede(usuario, ['ventas', 'ordenesVenta', 'ingenieria', 'compras', 'produccion', 'manufactura', 'stock'])) {
    return sinPermiso('consultar cotizaciones');
  }
  const hallado = await clienteParecido(args.cliente);
  if (hallado.error) return hallado;
  const filtroProducto = termino(args.producto);
  const precios = vePrecios(usuario);
  const ordenes = await OrdenVenta.find({
    estado: 'sale',
    $or: [{ clienteId: hallado.cliente.odooId }, { cliente: regex(hallado.cliente.nombre) }],
  }).sort({ fecha: -1 }).limit(80).select('numero fecha moneda lineas').lean();

  const porProducto = new Map();
  ordenes.forEach((orden) => {
    (orden.lineas || []).forEach((linea) => {
      if (!linea || linea.tipo) return;
      const producto = String(linea.producto || '').trim();
      if (!producto) return;
      if (filtroProducto && !fold(producto).includes(fold(filtroProducto))) return;
      const actual = porProducto.get(producto) || {
        producto,
        cantidad: 0,
        veces: 0,
        ultima: orden.fecha,
        ultimoPrecio: linea.precio,
        moneda: orden.moneda || '',
        ordenes: [],
        pagos: [],
      };
      actual.cantidad += Number(linea.cantidad) || 0;
      actual.veces += 1;
      if (orden.numero && !actual.ordenes.includes(orden.numero)) actual.ordenes.push(orden.numero);
      if (precios && actual.pagos.length < 6) {
        actual.pagos.push({
          orden: orden.numero,
          fecha: orden.fecha ? new Date(orden.fecha).toISOString().slice(0, 10) : '',
          cantidad: formatCantidad(linea.cantidad),
          precio: formatPrecio(linea.precio),
          moneda: orden.moneda || '',
        });
      }
      porProducto.set(producto, actual);
    });
  });

  const compras = [...porProducto.values()]
    .sort((a, b) => new Date(b.ultima || 0) - new Date(a.ultima || 0))
    .slice(0, 12)
    .map((item) => ({
      producto: item.producto,
      cantidad: formatCantidad(item.cantidad),
      veces: item.veces,
      ultima: item.ultima ? new Date(item.ultima).toISOString().slice(0, 10) : '',
      ultimoPrecio: precios && item.ultimoPrecio != null ? formatPrecio(item.ultimoPrecio) : undefined,
      moneda: precios ? item.moneda : undefined,
      ordenes: item.ordenes.slice(0, 6),
      pagos: precios ? item.pagos : undefined,
    }));

  return {
    cliente: hallado.cliente.nombre,
    producto: filtroProducto || '',
    puedeVerPrecios: precios,
    ordenesRevisadas: ordenes.length,
    compras,
  };
}

async function verCotizacion(consulta, usuario) {
  const q = termino(consulta);
  if (!q) return { error: 'Indicá el número de cotización, por ejemplo S00826.' };
  const orden = await OrdenVenta.findOne({
    $or: [{ numero: regex(q) }, { odooId: Number(q) || -1 }],
  }).lean();
  if (!orden) return { error: 'No encontré esa cotización u orden.' };
  const precios = vePrecios(usuario);
  return {
    id: orden.odooId,
    numero: orden.numero,
    cliente: orden.cliente,
    titulo: orden.titulo || '',
    estado: orden.estadoEtiqueta || orden.estado,
    total: precios && orden.total != null ? formatPrecio(orden.total) : undefined,
    moneda: precios ? orden.moneda : undefined,
    lineas: (orden.lineas || []).filter((linea) => linea && !linea.tipo).slice(0, 20).map((linea) => ({
      producto: linea.producto || '',
      cantidad: linea.cantidad,
      precio: precios ? linea.precio : undefined,
      descuento: precios ? linea.descuento : undefined,
    })),
  };
}

function puedeManufactura(usuario) {
  return puede(usuario, ['manufactura', 'compras', 'ingenieria']);
}

function puedeCompras(usuario) {
  return puede(usuario, ['compras']);
}

function puedeCortes(usuario) {
  return puede(usuario, ['cortes', 'compras', 'ingenieria']);
}

function puedeMateriales(usuario) {
  return puede(usuario, ['compras', 'ingenieria']);
}

function puedeStock(usuario) {
  return puede(usuario, ['stock', 'compras', 'ingenieria', 'manufactura', 'produccion', 'ventas', 'ordenesVenta', 'preeditor', 'crm']);
}

function estadoManufactura(orden) {
  const lista = (orden && orden.estadosProduccion) || [];
  const ultimo = lista[lista.length - 1];
  return (ultimo && ultimo.estado) || '';
}

function resumenManufactura(orden) {
  return {
    id: orden.odooId,
    referencia: orden.referencia || '',
    producto: orden.producto || '',
    cantidad: orden.cantidad,
    cliente: orden.cliente || '',
    origen: orden.origen || '',
    titulo: orden.titulo || '',
    estado: estadoManufactura(orden),
    responsable: orden.responsable || '',
    entrega: formatDia(orden.fechaEntrega),
    listaMateriales: orden.listaMateriales || '',
  };
}

async function buscarOrdenesManufactura(consulta, usuario) {
  if (!puedeManufactura(usuario)) return sinPermiso('consultar órdenes de manufactura');
  const q = termino(consulta);
  const filtro = { oculto: { $ne: true } };
  if (q) {
    filtro.$or = [
      { referencia: regex(q) },
      { producto: regex(q) },
      { cliente: regex(q) },
      { origen: regex(q) },
      { titulo: regex(q) },
      { responsable: regex(q) },
    ];
  }
  const filas = await OrdenManufactura.find(filtro).sort({ referencia: -1 }).limit(8).lean();
  return { ordenes: filas.map(resumenManufactura) };
}

async function verOrdenManufactura(consulta, usuario) {
  if (!puedeManufactura(usuario)) return sinPermiso('consultar órdenes de manufactura');
  const q = termino(consulta);
  if (!q) return { error: 'Indicá la orden, por ejemplo ALMAC/MNF/00198.' };
  const orden = await OrdenManufactura.findOne({
    oculto: { $ne: true },
    $or: [{ referencia: regex(q) }, { odooId: Number(q) || -1 }, { origen: regex(q) }],
  }).lean();
  if (!orden) return { error: 'No encontré esa orden de manufactura.' };
  const materiales = [];
  const listas = orden.listasMaterial && orden.listasMaterial.listas || [];
  listas.forEach((lista) => {
    (lista.lineas || []).forEach((linea) => {
      if (materiales.length < 20) {
        materiales.push({
          lista: lista.titulo || '',
          producto: linea.nombre || '',
          codigo: linea.codigo || '',
          porUsar: linea.porUsar,
          usado: linea.usado,
        });
      }
    });
  });
  (orden.lineasExtra || []).forEach((linea) => {
    if (materiales.length < 20) {
      materiales.push({
        lista: 'Extra',
        producto: linea.nombre || '',
        codigo: linea.codigo || '',
        porUsar: linea.porUsar,
        usado: linea.usado,
      });
    }
  });
  return { ...resumenManufactura(orden), materiales };
}

function resumenCompra(orden, precios) {
  return {
    id: orden.odooId,
    numero: orden.numero || '',
    proveedor: orden.proveedor || '',
    titulo: orden.titulo || '',
    estado: orden.estadoEtiqueta || orden.estado || '',
    recepcion: orden.recepcionEtiqueta || '',
    facturacion: orden.facturacionEtiqueta || '',
    total: precios && orden.total != null ? formatPrecio(orden.total) : undefined,
    moneda: precios ? orden.moneda : undefined,
  };
}

async function buscarOrdenesCompra(consulta, usuario) {
  if (!puedeCompras(usuario)) return sinPermiso('consultar órdenes de compra');
  const q = termino(consulta);
  const filtro = { estado: { $ne: 'cancel' } };
  if (q) {
    filtro.$or = [
      { numero: regex(q) },
      { proveedor: regex(q) },
      { titulo: regex(q) },
      { referencia: regex(q) },
    ];
  }
  const filas = await OrdenCompra.find(filtro).sort({ confirmacion: -1, numero: -1 }).limit(8).lean();
  return { ordenes: filas.map((fila) => resumenCompra(fila, true)) };
}

async function verOrdenCompra(consulta, usuario) {
  if (!puedeCompras(usuario)) return sinPermiso('consultar órdenes de compra');
  const q = termino(consulta);
  if (!q) return { error: 'Indicá la orden, por ejemplo P01401.' };
  const orden = await OrdenCompra.findOne({
    $or: [{ numero: regex(q) }, { odooId: Number(q) || -1 }],
  }).lean();
  if (!orden) return { error: 'No encontré esa orden de compra.' };
  return {
    ...resumenCompra(orden, true),
    lineas: (orden.lineas || []).slice(0, 20).map((linea) => ({
      producto: linea.producto || linea.detalle || '',
      cantidad: linea.cantidad,
      precio: linea.precio,
    })),
  };
}

async function buscarCortes(consulta, usuario) {
  if (!puedeCortes(usuario)) return sinPermiso('consultar cortes');
  const q = termino(consulta);
  const filtro = {};
  if (q) {
    filtro.$or = [
      { nombre: regex(q) },
      { proveedor: regex(q) },
      { ordenCompra: regex(q) },
      { textoFold: regex(q) },
    ];
    if (/^\d+$/.test(q)) filtro.$or.push({ numero: Number(q) });
  }
  const filas = await Corte.find(filtro).sort({ numero: -1 }).limit(8).populate('orden', 'referencia origen producto').lean();
  return {
    cortes: filas.map((fila) => ({
      numero: fila.numero,
      nombre: fila.nombre || '',
      cantidad: fila.cantidad,
      proveedor: fila.proveedor || '',
      ordenCompra: fila.ordenCompra || '',
      orden: fila.orden && fila.orden.referencia || '',
      origen: fila.orden && fila.orden.origen || '',
    })),
  };
}

async function buscarMateriales(consulta, usuario) {
  if (!puedeMateriales(usuario)) return sinPermiso('consultar listas de materiales');
  const q = termino(consulta);
  if (q.length < 2) return { error: 'Pedí al menos 2 letras o el nombre de la lista.' };
  const filas = await ListaMaterial.find({
    $or: [{ nombre: regex(q) }],
  }).sort({ orden: 1 }).limit(8).lean();
  return {
    listas: filas.map((fila) => ({
      id: fila.bomId,
      nombre: fila.nombre || '',
      productoId: fila.productoId,
      renglones: (fila.lineas || []).length,
    })),
  };
}

const RELLENO_PREEDITOR = new Set(['tn', 'ton', 'tonelada', 'toneladas', 'de', 'del', 'la', 'el', 'un', 'una', 'con', 'para', 'y', 'o', 'los', 'las']);

function textoCatalogo(producto) {
  const campos = (producto.campos || []).map((campo) => `${campo.nombre || ''} ${campo.valor || ''}`).join(' ');
  const base = fold([producto.codigo, producto.modelo, producto.nombre, producto.familia, producto.descripcion, campos].join(' '));
  return /[0-9]\s*°/.test(base) || base.includes('°') ? `${base} cono grados` : base;
}

function pedidoCapacidad(consulta) {
  const hallado = fold(consulta).match(/(\d+(?:[.,]\d+)?)\s*(?:tn|ton|toneladas?)/);
  return hallado ? Number(String(hallado[1]).replace(',', '.')) : null;
}

function pedidoAngulo(consulta) {
  const texto = fold(consulta);
  const hallado = texto.match(/(?:cono|angulo|inclinacion)\s*(?:de\s*)?(\d{2})/) || texto.match(/(\d{2})\s*(?:°|grados)/);
  return hallado ? Number(hallado[1]) : null;
}

function capacidadDe(producto) {
  const hallado = fold(`${producto.modelo || ''} ${producto.nombre || ''}`).match(/(\d+(?:[.,]\d+)?)\s*tn/);
  return hallado ? Number(String(hallado[1]).replace(',', '.')) : null;
}

function anguloDe(producto) {
  const hallado = String(`${producto.modelo || ''} ${producto.nombre || ''}`).match(/(\d+)\s*°/);
  return hallado ? Number(hallado[1]) : null;
}

function puntajePreeditor(producto, terminos, pedidoTn, pedidoGrados) {
  const texto = textoCatalogo(producto);
  let puntos = 0;
  terminos.forEach((termino) => {
    if (coincideBusqueda(texto, [termino])) puntos += 3;
  });
  const capacidad = capacidadDe(producto);
  if (pedidoTn != null && capacidad != null) puntos += Math.max(0, 10 - Math.abs(capacidad - pedidoTn));
  const angulo = anguloDe(producto);
  if (pedidoGrados != null && angulo != null) {
    puntos += angulo === pedidoGrados ? 12 : Math.max(0, 4 - Math.abs(angulo - pedidoGrados) / 10);
  }
  const clave = fold((terminos[0] && terminos[0].texto) || '');
  if (clave && (fold(producto.nombre).startsWith(clave) || fold(producto.familia).startsWith(clave))) puntos += 2;
  return puntos;
}

function descriptivoDe(producto) {
  const campo = (producto.campos || []).find((item) => /descriptivo/i.test(item.nombre || ''));
  return String((campo && campo.valor) || producto.descripcion || '').trim();
}

function veTodasPrecotizaciones(usuario) {
  return Boolean(usuario && (usuario.nivel === 'administrador' || usuario.nivel === 'supervisor'));
}

function claveCatalogo(valor) {
  return fold(valor).replace(/[^a-z0-9]+/g, '');
}

function fichaProductoVenta(producto, precios) {
  return {
    id: String(producto._id),
    codigo: producto.codigo || '',
    modelo: producto.modelo || '',
    nombre: producto.nombre || '',
    familia: producto.familia || '',
    descriptivo: descriptivoDe(producto).slice(0, 240),
    precioEst: precios && producto.precioEst != null ? formatPrecio(producto.precioEst) : undefined,
  };
}

function puntajeProductoVenta(producto, consulta) {
  const pedido = claveCatalogo(consulta);
  if (!pedido) return 0;
  const codigo = claveCatalogo(producto.codigo);
  const modelo = claveCatalogo(producto.modelo);
  const nombre = claveCatalogo(producto.nombre);
  if (fold(producto.codigo).trim() === fold(consulta).trim()) return 100;
  if (codigo && codigo === pedido) return 98;
  if (fold(producto.modelo).trim() === fold(consulta).trim()) return 96;
  if (modelo && modelo === pedido) return 90;
  if (modelo && pedido.includes(modelo) && modelo.length >= 6) return 80;
  if (modelo && modelo.includes(pedido) && pedido.length >= 6) return 70;
  if (nombre && nombre === pedido) return 60;
  const texto = claveCatalogo(`${producto.codigo || ''} ${producto.modelo || ''} ${producto.nombre || ''} ${producto.familia || ''}`);
  if (texto.includes(pedido) && pedido.length >= 4) return 40;
  return 0;
}

async function catalogoVenta() {
  return Product.find({}).select('codigo modelo nombre familia precioEst descripcion campos').lean();
}

async function hallarProductoVenta(consulta) {
  const q = termino(consulta);
  if (q.length < 2) return { error: 'Pedí el código o el modelo del equipo.' };
  const productos = await catalogoVenta();
  const ranking = productos
    .map((producto) => ({ producto, puntos: puntajeProductoVenta(producto, q) }))
    .filter((item) => item.puntos > 0)
    .sort((a, b) => b.puntos - a.puntos);
  if (!ranking.length) return { error: `No encontré ${q} en Producto-Venta.` };
  if (ranking.length > 1 && ranking[0].puntos === ranking[1].puntos) {
    return {
      error: `Hay varios equipos parecidos a ${q} en Producto-Venta.`,
      opciones: ranking.slice(0, 6).map((item) => ({
        codigo: item.producto.codigo || '',
        modelo: item.producto.modelo || '',
        nombre: item.producto.nombre || '',
      })),
    };
  }
  return { producto: ranking[0].producto };
}

async function buscarPreeditor(consulta, usuario) {
  if (!puede(usuario, ['preeditor'])) return sinPermiso('entrar al Pre-Editor');
  const q = termino(consulta);
  if (q.length < 2) return { error: 'Pedí al menos 2 letras del equipo, por ejemplo silo 30 tn.' };
  const busqueda = q.includes('+') ? q : q.replace(/\s+/g, '+');
  const todos = terminosBusqueda(busqueda);
  const terminos = todos.filter((termino) => !RELLENO_PREEDITOR.has(fold(termino.texto)));
  const usados = terminos.length ? terminos : todos;
  const pedidoTn = pedidoCapacidad(q);
  const pedidoGrados = pedidoAngulo(q);
  const productos = await catalogoVenta();
  let hallados = productos.filter((producto) => coincideBusqueda(textoCatalogo(producto), usados));
  if (!hallados.length && usados.length) {
    hallados = productos.filter((producto) => usados.some((termino) => coincideBusqueda(textoCatalogo(producto), [termino])));
  }
  if (!hallados.length) {
    hallados = productos
      .map((producto) => ({ producto, puntos: puntajeProductoVenta(producto, q) }))
      .filter((item) => item.puntos > 0)
      .sort((a, b) => b.puntos - a.puntos)
      .map((item) => item.producto);
  }
  hallados.sort((a, b) => {
    const puntos = puntajeProductoVenta(b, q) - puntajeProductoVenta(a, q);
    if (puntos) return puntos;
    return puntajePreeditor(b, usados, pedidoTn, pedidoGrados) - puntajePreeditor(a, usados, pedidoTn, pedidoGrados);
  });
  hallados = hallados.slice(0, 12);
  const precios = vePrecios(usuario);
  return {
    origen: 'Producto-Venta',
    productos: hallados.map((producto) => fichaProductoVenta(producto, precios)),
  };
}

async function buscarPrecotizaciones(consulta, usuario) {
  if (!puede(usuario, ['preeditor'])) return sinPermiso('entrar al Pre-Editor');
  const q = termino(consulta);
  const filtro = veTodasPrecotizaciones(usuario) ? {} : { usuario: usuario._id || usuario.id };
  if (q) {
    filtro.$or = [{ titulo: regex(q) }, { numero: regex(q) }, { cliente: regex(q) }];
  }
  const filas = await Quote.find(filtro).sort({ createdAt: -1 }).limit(8)
    .select('titulo numero cliente createdAt')
    .lean();
  return {
    precotizaciones: filas.map((fila) => ({
      id: String(fila._id),
      titulo: fila.titulo || '',
      numero: fila.numero || '',
      cliente: fila.cliente || '',
    })),
  };
}

async function verPrecotizacion(consulta, usuario) {
  if (!puede(usuario, ['preeditor'])) return sinPermiso('entrar al Pre-Editor');
  const q = termino(consulta);
  if (!q) return { error: 'Indicá el título, número o cliente de la precotización.' };
  const filtro = veTodasPrecotizaciones(usuario) ? {} : { usuario: usuario._id || usuario.id };
  const fila = await Quote.findOne({
    ...filtro,
    $or: [{ titulo: regex(q) }, { numero: regex(q) }, { cliente: regex(q) }],
  }).sort({ createdAt: -1 }).lean();
  if (!fila) return { error: 'No encontré esa precotización.' };
  const precios = vePrecios(usuario);
  return {
    id: String(fila._id),
    titulo: fila.titulo || '',
    numero: fila.numero || '',
    cliente: fila.cliente || '',
    nota: fila.nota || '',
    items: (fila.items || []).slice(0, 20).map((item) => ({
      cantidad: item.cantidad,
      modelo: item.modelo || '',
      nombre: item.nombre || '',
      precio: precios && item.precioVenta != null ? formatPrecio(item.precioVenta) : undefined,
    })),
  };
}

const RELLENO_ENTREGA = new Set([
  'de', 'del', 'la', 'el', 'los', 'las', 'un', 'una', 'que', 'eh', 'y', 'o',
  'tenemos', 'tiene', 'hay', 'entregar', 'entrega', 'entregas', 'pendiente', 'pendientes',
  'debemos', 'debe', 'deben', 'clientes', 'cliente', 'nuestros', 'nuestro', 'nuestras',
  'cuantas', 'cuantos', 'para', 'a', 'con', 'por', 'tipo',
]);

function claveEntrega(valor) {
  return fold(valor)
    .replace(/\bmatrices\b/g, 'matriz')
    .replace(/gh2[\s.\-]*super/g, 'gh2s')
    .replace(/gh2[\s.\-]+s\b/g, 'gh2s');
}

function terminosEntrega(consulta) {
  return claveEntrega(consulta)
    .split(/[^a-z0-9.]+/)
    .filter((parte) => parte && !RELLENO_ENTREGA.has(parte) && (parte.length >= 2 || /^\d/.test(parte)));
}

function coincideEntrega(nombre, terminos, pideRectificacion) {
  const texto = claveEntrega(nombre);
  if (!pideRectificacion && texto.includes('rectific')) return false;
  return terminos.every((termino) => texto.includes(termino));
}

function puedeEntregas(usuario) {
  return puede(usuario, ['stock', 'expedicion', 'ventas', 'ordenesVenta']);
}

async function entregasPendientes(args, usuario) {
  if (!puedeEntregas(usuario)) return sinPermiso('consultar entregas pendientes');
  const producto = termino(args.producto);
  const terminos = terminosEntrega(producto);
  if (!terminos.length) return { error: 'Pedí el producto, por ejemplo matriz GH2 Super.' };
  const pideRectificacion = terminos.some((item) => item.includes('rectific'));

  let clienteNombre = '';
  let clienteId = null;
  const clientePedido = termino(args.cliente);
  if (clientePedido) {
    const hallado = await clienteParecido(clientePedido);
    if (hallado.error) return hallado;
    clienteNombre = hallado.cliente.nombre;
    clienteId = hallado.cliente.odooId;
  }

  const filtro = { estado: 'sale' };
  if (clienteId) {
    filtro.$or = [{ clienteId }, { cliente: regex(clienteNombre) }];
  }
  const ordenes = await OrdenVenta.find(filtro).select('numero cliente clienteId lineas').lean();
  const porProducto = new Map();
  const porCliente = new Map();
  let total = 0;
  let lineas = 0;

  ordenes.forEach((orden) => {
    (orden.lineas || []).forEach((linea) => {
      if (!linea || linea.tipo) return;
      const nombre = String(linea.producto || '').trim();
      if (!nombre || !coincideEntrega(nombre, terminos, pideRectificacion)) return;
      const pedida = Number(linea.cantidad) || 0;
      const entregada = Number(linea.entregada) || 0;
      const pendiente = Math.max(0, Math.round((pedida - entregada) * 1000) / 1000);
      if (pendiente <= 0) return;
      total += pendiente;
      lineas += 1;
      const prod = porProducto.get(nombre) || { producto: nombre, pendiente: 0, ordenes: [] };
      prod.pendiente += pendiente;
      if (orden.numero && !prod.ordenes.includes(orden.numero)) prod.ordenes.push(orden.numero);
      porProducto.set(nombre, prod);
      const claveCliente = `${orden.clienteId || ''}::${orden.cliente || ''}`;
      const cli = porCliente.get(claveCliente) || {
        cliente: orden.cliente || '',
        pendiente: 0,
        productos: new Map(),
      };
      cli.pendiente += pendiente;
      cli.productos.set(nombre, (cli.productos.get(nombre) || 0) + pendiente);
      porCliente.set(claveCliente, cli);
    });
  });

  return {
    producto,
    cliente: clienteNombre,
    total: formatCantidad(total),
    lineas,
    productos: [...porProducto.values()]
      .sort((a, b) => b.pendiente - a.pendiente)
      .slice(0, 20)
      .map((item) => ({
        producto: item.producto,
        pendiente: formatCantidad(item.pendiente),
        ordenes: item.ordenes.slice(0, 8),
      })),
    clientes: [...porCliente.values()]
      .sort((a, b) => b.pendiente - a.pendiente)
      .slice(0, 20)
      .map((item) => ({
        cliente: item.cliente,
        pendiente: formatCantidad(item.pendiente),
        productos: [...item.productos.entries()].map(([nombre, cantidad]) => ({
          producto: nombre,
          pendiente: formatCantidad(cantidad),
        })),
      })),
  };
}

async function consultarStock(consulta, usuario) {
  const q = termino(consulta);
  if (q.length < 2) return { error: 'Pedí al menos 2 letras o el código del producto.' };
  const filas = await buscarProductos(q);
  const precios = vePrecios(usuario);
  const ids = filas.map((fila) => fila.odooId);
  const extras = await ProductoStock.find({ odooId: { $in: ids } }).select('odooId precio iva minReposicion').lean();
  const porId = new Map(extras.map((fila) => [fila.odooId, fila]));
  return {
    productos: filas.map((fila) => {
      const extra = porId.get(fila.odooId) || {};
      return {
        id: fila.odooId,
        codigo: fila.codigo || '',
        nombre: fila.nombre,
        existencia: formatCantidad(fila.existencia || 0),
        minimo: extra.minReposicion == null ? '' : formatCantidad(extra.minReposicion),
        precio: precios && extra.precio != null ? formatPrecio(extra.precio) : undefined,
        iva: extra.iva,
      };
    }),
  };
}

function lineasDe(args) {
  const crudas = Array.isArray(args.lineas) ? args.lineas : [];
  return crudas.map((linea) => ({
    producto: String(linea.producto || '').trim(),
    productoId: linea.productoId || linea.id || '',
    cantidad: linea.cantidad == null ? '1' : String(linea.cantidad),
    precio: linea.precio == null ? '' : String(linea.precio),
    descuento: linea.descuento == null ? '' : String(linea.descuento),
    detalle: String(linea.detalle || '').trim(),
  })).filter((linea) => linea.producto || linea.productoId);
}

async function resolverCliente(cliente, clienteId) {
  const id = Number(clienteId);
  if (Number.isInteger(id) && id > 0) return String(id);
  const nombre = String(cliente || '').trim();
  if (!nombre) return '';
  const hallados = await buscarClientes(nombre);
  const exactos = hallados.filter((fila) => fold(fila.nombre) === fold(nombre));
  if (exactos.length === 1) return String(exactos[0].id);
  if (hallados.length === 1) return String(hallados[0].id);
  return '';
}

async function resolverProducto(producto, productoId) {
  const id = Number(productoId);
  if (Number.isInteger(id) && id > 0) return String(id);
  const nombre = String(producto || '').trim();
  if (!nombre) return '';
  const hallados = await buscarProductosVenta(nombre);
  const exactos = hallados.filter((fila) => fold(fila.nombre) === fold(nombre) || fold(fila.codigo) === fold(nombre));
  if (exactos.length === 1) return String(exactos[0].id);
  if (hallados.length === 1) return String(hallados[0].id);
  return '';
}

async function completarPendiente(pendiente) {
  const clienteId = await resolverCliente(pendiente.cliente, pendiente.clienteId);
  const lineas = [];
  for (const linea of pendiente.lineas || []) {
    lineas.push({
      ...linea,
      productoId: await resolverProducto(linea.producto, linea.productoId),
    });
  }
  return { ...pendiente, clienteId, lineas };
}

async function prepararCotizacion(args, usuario, telefonoCanon) {
  if (!puede(usuario, ['ventas', 'ordenesVenta'])) return sinPermiso('armar cotizaciones');
  const cliente = String(args.cliente || '').trim();
  const clienteId = args.clienteId || '';
  const lineas = lineasDe(args);
  if (!cliente && !clienteId) return { error: 'Falta el cliente.' };
  if (!lineas.length) return { error: 'Falta al menos un producto.' };
  const pendiente = await completarPendiente({
    tipo: 'cotizacion',
    creado: Date.now(),
    cliente,
    clienteId,
    titulo: String(args.titulo || '').trim().slice(0, 200),
    lineas,
  });
  if (!pendiente.clienteId) return { error: 'No pude identificar un solo cliente. Pedile el nombre exacto.' };
  if (pendiente.lineas.some((linea) => !linea.productoId)) {
    return { error: 'No pude identificar un solo producto. Pedile el nombre exacto.' };
  }
  await BotWhatsappCharla.updateOne(
    { telefonoCanon },
    { $set: { pendiente } },
    { upsert: true }
  );
  return {
    pendiente: true,
    aviso: 'Todavía no se creó. Pedile al usuario que responda CONFIRMAR para crearla, o NO para cancelar.',
    cliente,
    titulo: pendiente.titulo,
    lineas,
  };
}

async function clientePrecotizacion(consulta) {
  const q = termino(consulta);
  if (q.length < 2) return { error: 'Pedí el nombre del cliente.' };
  const hallado = await clienteParecido(q);
  if (hallado.cliente) return { cliente: hallado.cliente.nombre };
  if (hallado.error && /varios/i.test(hallado.error)) return hallado;
  return { cliente: q };
}

async function completarPrecotizacion(pendiente) {
  const cliente = await clientePrecotizacion(pendiente.cliente);
  if (cliente.error) return cliente;
  const lineas = [];
  const faltantes = [];
  const sinPrecio = [];
  for (const linea of pendiente.lineas || []) {
    let hallado;
    if (linea.productoId) {
      const producto = await Product.findById(linea.productoId).lean();
      hallado = producto
        ? { producto }
        : { error: `No encontré ${linea.modelo || linea.producto || linea.codigo} en Producto-Venta.` };
    } else {
      hallado = await hallarProductoVenta(linea.codigo || linea.modelo || linea.producto);
    }
    if (hallado.error) {
      faltantes.push({
        pedido: linea.modelo || linea.producto || linea.codigo,
        cantidad: linea.cantidad,
        error: hallado.error,
        opciones: hallado.opciones,
      });
      continue;
    }
    const item = {
      producto: hallado.producto.nombre || linea.producto,
      codigo: hallado.producto.codigo || '',
      modelo: hallado.producto.modelo || '',
      productoId: String(hallado.producto._id),
      cantidad: parseCantidad(linea.cantidad),
      precioEst: hallado.producto.precioEst,
    };
    lineas.push(item);
    if (item.precioEst == null) sinPrecio.push(item.modelo || item.producto);
  }
  if (!lineas.length) {
    return {
      error: (faltantes[0] && faltantes[0].error) || 'Falta al menos un equipo de Producto-Venta.',
      faltantes,
    };
  }
  const faltantesPrevios = Array.isArray(pendiente.faltantes) ? pendiente.faltantes : [];
  const sinPrecioPrevios = Array.isArray(pendiente.sinPrecio) ? pendiente.sinPrecio : [];
  return {
    ...pendiente,
    cliente: cliente.cliente,
    lineas,
    faltantes: faltantes.length ? faltantes : faltantesPrevios,
    sinPrecio: sinPrecio.length ? sinPrecio : sinPrecioPrevios,
  };
}

async function prepararPrecotizacion(args, usuario, telefonoCanon) {
  if (!puede(usuario, ['preeditor'])) return sinPermiso('armar una pre-edición de cotización');
  const cliente = String(args.cliente || '').trim();
  const lineas = (Array.isArray(args.lineas) ? args.lineas : []).map((linea) => ({
    producto: String(linea.producto || '').trim(),
    codigo: String(linea.codigo || '').trim(),
    modelo: String(linea.modelo || '').trim(),
    cantidad: linea.cantidad == null ? '1' : String(linea.cantidad),
  })).filter((linea) => linea.producto || linea.codigo || linea.modelo);
  if (!cliente) return { error: 'Falta el cliente.' };
  if (!lineas.length) return { error: 'Falta al menos un equipo de Producto-Venta.' };
  const pendiente = await completarPrecotizacion({
    tipo: 'precotizacion',
    creado: Date.now(),
    cliente,
    titulo: String(args.titulo || '').trim().slice(0, 200),
    lineas,
  });
  if (pendiente.error) return pendiente;
  await BotWhatsappCharla.updateOne(
    { telefonoCanon },
    { $set: { pendiente } },
    { upsert: true }
  );
  const avisos = ['Todavía no se creó. Pedile al usuario que responda CONFIRMAR para crear la pre-edición, o NO para cancelar.'];
  if (pendiente.faltantes && pendiente.faltantes.length) {
    avisos.push(`No encontré: ${pendiente.faltantes.map((item) => item.pedido).join(', ')}. Avisale antes de pedir CONFIRMAR. Se puede armar igual con los equipos encontrados.`);
  }
  if (pendiente.sinPrecio && pendiente.sinPrecio.length) {
    avisos.push(`Faltan precios de: ${pendiente.sinPrecio.join(', ')}. Avisale que puede armarla igual y que esos precios hay que completarlos.`);
  }
  return {
    pendiente: true,
    aviso: avisos.join(' '),
    cliente: pendiente.cliente,
    titulo: pendiente.titulo,
    faltantes: pendiente.faltantes || [],
    sinPrecio: pendiente.sinPrecio || [],
    lineas: pendiente.lineas.map((linea) => ({
      codigo: linea.codigo,
      modelo: linea.modelo,
      producto: linea.producto,
      cantidad: formatCantidad(linea.cantidad),
      precioEst: linea.precioEst != null ? formatPrecio(linea.precioEst) : undefined,
    })),
  };
}

async function confirmarPrecotizacion(usuario, telefonoCanon) {
  if (!puede(usuario, ['preeditor'])) return sinPermiso('armar una pre-edición de cotización');
  const charla = await BotWhatsappCharla.findOne({ telefonoCanon }).lean();
  const pendiente = charla && charla.pendiente;
  if (!pendiente || pendiente.tipo !== 'precotizacion') return { error: 'No hay una pre-edición esperando confirmación.' };
  if (Date.now() - Number(pendiente.creado || 0) > 30 * 60 * 1000) {
    await BotWhatsappCharla.updateOne({ telefonoCanon }, { $set: { pendiente: null } });
    return { error: 'La pre-edición pendiente venció. Hay que armarla de nuevo.' };
  }
  const listo = await completarPrecotizacion(pendiente);
  if (listo.error) return listo;
  const usuarioId = usuario._id || usuario.id;
  if (!usuarioId) return { error: 'No pude identificar al usuario para crear la pre-edición.' };
  const quote = await Quote.create({
    titulo: listo.titulo || `Pre-edición ${listo.cliente}`,
    numero: '',
    cliente: listo.cliente,
    nota: '',
    usuario: usuarioId,
    items: [],
  });
  for (const linea of listo.lineas) {
    const product = await Product.findById(linea.productoId).lean();
    if (!product) {
      await Quote.deleteOne({ _id: quote._id });
      return { error: `No encontré ${linea.modelo || linea.producto} en Producto-Venta.` };
    }
    const factores = factoresMontaje(product.campos);
    quote.items.push({
      producto: product._id,
      cantidad: linea.cantidad,
      precioVenta: null,
      modelo: product.modelo || '',
      nombre: product.nombre || '',
      familia: product.familia || '',
      precioEst: product.precioEst == null ? null : product.precioEst,
      descripcion: armarDescripcion(product.campos, product.nombre),
      dMontaje: factores.d,
      opMontaje: factores.op,
      automatico: '',
    });
  }
  await quote.save();
  await anotar(quote._id, usuarioId, {
    tipo: 'cambio',
    cambios: ['Creó la cotización.', ...quote.items.map((item) => `Se agregó «${item.modelo || item.nombre || 'Ítem'}».`)],
  });
  await BotWhatsappCharla.updateOne({ telefonoCanon }, { $set: { pendiente: null } });
  const avisos = [`Listo. Creé la pre-edición de cotización para ${quote.cliente}.`];
  if (listo.faltantes && listo.faltantes.length) {
    avisos.push(`No incluí: ${listo.faltantes.map((item) => item.pedido).join(', ')}.`);
  }
  if (listo.sinPrecio && listo.sinPrecio.length) {
    avisos.push(`Faltan precios de: ${listo.sinPrecio.join(', ')}. Hay que completarlos.`);
  }
  return {
    creada: true,
    tipo: 'precotizacion',
    id: String(quote._id),
    titulo: quote.titulo,
    cliente: quote.cliente,
    faltantes: listo.faltantes || [],
    aviso: avisos.join(' '),
  };
}

function siNo(valor) {
  if (valor === true || valor === false) return valor;
  const limpio = String(valor || '').trim().toLowerCase();
  if (!limpio) return null;
  if (/^(s[ií]|si|dale|ok|correcto|true|1)$/i.test(limpio)) return true;
  if (/^(no|false|0)$/i.test(limpio)) return false;
  return null;
}

function preguntasPasar(pendiente) {
  const faltan = [];
  if (pendiente.mismoTitulo == null) faltan.push(`¿Usamos el mismo título «${pendiente.tituloActual || 'Sin título'}»?`);
  else if (pendiente.mismoTitulo === false && !pendiente.titulo) faltan.push('¿Qué título le ponemos?');
  if (pendiente.vendedorYo == null && !pendiente.vendedor) faltan.push('¿El vendedor sos vos?');
  else if (pendiente.vendedorYo === false && !pendiente.vendedor) faltan.push('¿Quién es el vendedor?');
  if (pendiente.equipo == null) faltan.push('¿Es una cotización de equipos?');
  if (pendiente.via2 == null) faltan.push('¿Incluye VIA 2?');
  else if (pendiente.via2 && pendiente.unoPorc == null) faltan.push('¿En qué porcentaje de UNO?');
  return faltan.slice(0, 2);
}

async function hallarPrecotizacion(consulta, usuario) {
  const q = termino(consulta);
  const filtro = veTodasPrecotizaciones(usuario) ? {} : { usuario: usuario._id || usuario.id };
  if (!q) {
    return Quote.findOne(filtro).sort({ createdAt: -1 });
  }
  return Quote.findOne({
    ...filtro,
    $or: [{ titulo: regex(q) }, { numero: regex(q) }, { cliente: regex(q) }],
  }).sort({ createdAt: -1 });
}

async function prepararPasarPrecotizacion(args, usuario, telefonoCanon) {
  if (!puede(usuario, ['preeditor'])) return sinPermiso('pasar una precotización a cotización');
  if (!puede(usuario, ['ventas', 'ordenesVenta'])) return sinPermiso('armar cotizaciones');
  const charla = await BotWhatsappCharla.findOne({ telefonoCanon }).lean();
  const previo = charla && charla.pendiente && charla.pendiente.tipo === 'pasar_precotizacion'
    ? charla.pendiente
    : null;
  let quote = null;
  if (previo && previo.quoteId) quote = await Quote.findById(previo.quoteId);
  if (!quote) quote = await hallarPrecotizacion(args.consulta, usuario);
  if (!quote) return { error: 'No encontré esa precotización.' };
  const pendiente = {
    tipo: 'pasar_precotizacion',
    creado: Date.now(),
    quoteId: String(quote._id),
    tituloActual: quote.titulo || '',
    cliente: quote.cliente || '',
    numero: quote.numero || '',
    mismoTitulo: previo && previo.mismoTitulo != null ? previo.mismoTitulo : siNo(args.mismoTitulo),
    titulo: String(args.titulo || (previo && previo.titulo) || '').trim().slice(0, 200),
    vendedorYo: previo && previo.vendedorYo != null ? previo.vendedorYo : siNo(args.vendedorYo),
    vendedor: String(args.vendedor || (previo && previo.vendedor) || '').trim(),
    equipo: previo && previo.equipo != null ? previo.equipo : siNo(args.equipo),
    via2: previo && previo.via2 != null ? previo.via2 : siNo(args.via2),
    unoPorc: porcentajeDe(args.unoPorc != null ? args.unoPorc : (previo && previo.unoPorc)),
  };
  if (pendiente.mismoTitulo === true) pendiente.titulo = pendiente.tituloActual;
  if (pendiente.via2 === false) pendiente.unoPorc = 100;
  const preguntas = preguntasPasar(pendiente);
  await BotWhatsappCharla.updateOne(
    { telefonoCanon },
    { $set: { pendiente } },
    { upsert: true }
  );
  if (preguntas.length) {
    return {
      pendiente: true,
      preguntar: preguntas,
      aviso: `Preguntale de a dos: ${preguntas.join(' ')}`,
      cliente: pendiente.cliente,
      titulo: pendiente.tituloActual,
      numero: pendiente.numero,
    };
  }
  return {
    pendiente: true,
    aviso: 'Todavía no se creó. Pedile al usuario que responda CONFIRMAR para pasar la precotización a cotización, o NO para cancelar.',
    cliente: pendiente.cliente,
    titulo: pendiente.titulo,
    vendedor: pendiente.vendedorYo ? (usuario.nombre || 'el usuario') : (pendiente.vendedor || 'sin vendedor'),
    equipo: pendiente.equipo,
    via2: pendiente.via2,
    unoPorc: pendiente.unoPorc,
    numero: pendiente.numero,
  };
}

async function confirmarPasarPrecotizacion(usuario, telefonoCanon) {
  if (!puede(usuario, ['preeditor'])) return sinPermiso('pasar una precotización a cotización');
  if (!puede(usuario, ['ventas', 'ordenesVenta'])) return sinPermiso('armar cotizaciones');
  const charla = await BotWhatsappCharla.findOne({ telefonoCanon }).lean();
  const pendiente = charla && charla.pendiente;
  if (!pendiente || pendiente.tipo !== 'pasar_precotizacion') {
    return { error: 'No hay una precotización esperando para pasar a cotización.' };
  }
  if (preguntasPasar(pendiente).length) {
    return { error: `Todavía faltan datos. ${preguntasPasar(pendiente).join(' ')}` };
  }
  if (Date.now() - Number(pendiente.creado || 0) > 30 * 60 * 1000) {
    await BotWhatsappCharla.updateOne({ telefonoCanon }, { $set: { pendiente: null } });
    return { error: 'El pedido venció. Hay que armarlo de nuevo.' };
  }
  const quote = await Quote.findById(pendiente.quoteId);
  if (!quote) return { error: 'No encontré esa precotización.' };
  let vendedorId = null;
  if (pendiente.vendedorYo) {
    const hallado = await vendedorPorNombre(usuario.nombre || usuario.email);
    vendedorId = hallado && hallado.id;
  } else if (pendiente.vendedor) {
    const hallado = await vendedorPorNombre(pendiente.vendedor);
    if (!hallado) return { error: 'No encontré ese vendedor.' };
    vendedorId = hallado.id;
  }
  try {
    const resultado = await pasarPrecotizacion(quote, {
      titulo: pendiente.titulo || quote.titulo,
      equipo: Boolean(pendiente.equipo),
      via2: Boolean(pendiente.via2),
      unoPorc: pendiente.unoPorc,
      vendedorId,
    });
    await BotWhatsappCharla.updateOne({ telefonoCanon }, { $set: { pendiente: null } });
    return {
      creada: true,
      numero: resultado.numero,
      aviso: resultado.numero
        ? `Listo. Quedó la cotización ${resultado.numero}.`
        : 'Listo. Quedó la cotización.',
    };
  } catch (err) {
    return { error: err.message || 'No se pudo pasar a cotización.' };
  }
}

async function confirmarCotizacion(usuario, telefonoCanon) {
  const charla = await BotWhatsappCharla.findOne({ telefonoCanon }).lean();
  const pendiente = charla && charla.pendiente;
  if (pendiente && pendiente.tipo === 'precotizacion') return confirmarPrecotizacion(usuario, telefonoCanon);
  if (pendiente && pendiente.tipo === 'pasar_precotizacion') return confirmarPasarPrecotizacion(usuario, telefonoCanon);
  if (!pendiente) return { error: 'No hay una cotización ni una pre-edición esperando confirmación.' };
  if (!puede(usuario, ['ventas', 'ordenesVenta'])) return sinPermiso('armar cotizaciones');
  if (pendiente.tipo !== 'cotizacion') return { error: 'No hay una cotización esperando confirmación.' };
  if (Date.now() - Number(pendiente.creado || 0) > 30 * 60 * 1000) {
    await BotWhatsappCharla.updateOne({ telefonoCanon }, { $set: { pendiente: null } });
    return { error: 'La cotización pendiente venció. Hay que armarla de nuevo.' };
  }
  const listo = await completarPendiente(pendiente);
  if (!listo.clienteId) return { error: 'No pude identificar un solo cliente. Hay que armarla de nuevo.' };
  if (listo.lineas.some((linea) => !linea.productoId)) {
    return { error: 'No pude identificar un solo producto. Hay que armarla de nuevo.' };
  }
  const body = {
    cliente: listo.cliente,
    clienteId: listo.clienteId,
    titulo: listo.titulo,
    lineaProducto: listo.lineas.map((linea) => linea.producto),
    lineaProductoId: listo.lineas.map((linea) => linea.productoId),
    lineaCantidad: listo.lineas.map((linea) => linea.cantidad),
    lineaPrecio: listo.lineas.map((linea) => linea.precio),
    lineaDescuento: listo.lineas.map((linea) => linea.descuento),
    lineaDetalle: listo.lineas.map((linea) => linea.detalle),
  };
  let id;
  try {
    id = await crearCotizacion(body);
  } catch (err) {
    return { error: err.message || 'No se pudo crear la cotización.' };
  }
  await BotWhatsappCharla.updateOne({ telefonoCanon }, { $set: { pendiente: null } });
  let numero = '';
  try {
    const orden = await leerOrden(id);
    numero = orden && orden.numero ? orden.numero : '';
  } catch (err) {
    numero = '';
  }
  return { creada: true, id, numero: numero || String(id) };
}

async function cancelarPendiente(telefonoCanon) {
  const charla = await BotWhatsappCharla.findOne({ telefonoCanon }).select('pendiente').lean();
  if (charla && charla.pendiente && charla.pendiente.tipo === 'documento') {
    const { limpiarPendiente } = require('./botWhatsappDocumento');
    await limpiarPendiente(telefonoCanon, charla.pendiente);
    return { cancelada: true };
  }
  if (charla && charla.pendiente && charla.pendiente.tipo === 'adelanto') {
    const { limpiarAdelanto } = require('./botWhatsappAdelanto');
    await limpiarAdelanto(telefonoCanon, charla.pendiente);
    return { cancelada: true };
  }
  await BotWhatsappCharla.updateOne({ telefonoCanon }, { $set: { pendiente: null } });
  return { cancelada: true };
}

function puedePdf(usuario) {
  if (!usuario) return false;
  if (usuario.nivel === 'ventas' || usuario.nivel === 'administrador' || usuario.nivel === 'supervisor') return true;
  return puede(usuario, ['ventas', 'ordenesVenta']);
}

async function enviarPdfCotizacion(consulta, usuario, telefonoCanon) {
  if (!puedePdf(usuario)) return sinPermiso('enviar el PDF de una cotización');
  const q = termino(consulta);
  if (!q) return { error: 'Indicá el número de cotización, por ejemplo S00856.' };
  const orden = await OrdenVenta.findOne({
    $or: [{ numero: regex(q) }, { odooId: Number(q) || -1 }],
  }).select('odooId numero').lean();
  if (!orden) return { error: 'No encontré esa cotización.' };
  const pdf = await generarPdfCotizacion(orden.odooId);
  const { enviarDocumento } = require('./botWhatsappApi');
  await enviarDocumento(telefonoCanon, pdf.buffer, pdf.nombre);
  return { enviado: true, numero: orden.numero, archivo: pdf.nombre };
}

function definiciones(usuario, opciones) {
  const tools = [];
  const soloConsulta = Boolean(opciones && opciones.soloConsulta);
  if (puede(usuario, ['ventas', 'ordenesVenta', 'contactos', 'crm'])) {
    tools.push({
      type: 'function',
      name: 'buscar_clientes',
      description: 'Busca clientes de Sputnik por nombre, empresa o CUIT.',
      parameters: {
        type: 'object',
        properties: { consulta: { type: 'string' } },
        required: ['consulta'],
      },
    });
  }
  if (puedeStock(usuario)) {
    tools.push({
      type: 'function',
      name: 'consultar_stock',
      description: 'Busca productos y su existencia. El precio solo aparece si el usuario puede ver precios.',
      parameters: {
        type: 'object',
        properties: { consulta: { type: 'string' } },
        required: ['consulta'],
      },
    });
  }
  if (puedeEntregas(usuario)) {
    tools.push({
      type: 'function',
      name: 'entregas_pendientes',
      description: 'Suma lo que falta entregar a los clientes de un producto, en órdenes de venta confirmadas. Usala cuando pregunten cuántas hay que entregar, qué se debe o qué está pendiente. GH2 Super es GH2 S. El cliente es opcional.',
      parameters: {
        type: 'object',
        properties: {
          producto: { type: 'string', description: 'Producto o tipo, por ejemplo matriz GH2 Super.' },
          cliente: { type: 'string', description: 'Cliente opcional. Vacío suma todos los clientes.' },
        },
        required: ['producto'],
      },
    });
  }
  if (puedeManufactura(usuario)) {
    tools.push({
      type: 'function',
      name: 'buscar_ordenes_manufactura',
      description: 'Busca órdenes de manufactura por referencia, producto, cliente, origen o título. Usala cuando pregunten por una orden de manufactura o ALMAC/MNF.',
      parameters: {
        type: 'object',
        properties: { consulta: { type: 'string', description: 'Referencia, producto, cliente u origen. Vacío lista las últimas.' } },
      },
    });
    tools.push({
      type: 'function',
      name: 'ver_orden_manufactura',
      description: 'Muestra una orden de manufactura, su estado y los materiales. Usala cuando pregunten el detalle de una orden ALMAC/MNF o de una orden de venta que la originó.',
      parameters: {
        type: 'object',
        properties: { consulta: { type: 'string', description: 'Referencia como ALMAC/MNF/00198, origen S00811 o id.' } },
        required: ['consulta'],
      },
    });
  }
  if (puedeCompras(usuario)) {
    tools.push({
      type: 'function',
      name: 'buscar_ordenes_compra',
      description: 'Busca órdenes de compra por número, proveedor o título.',
      parameters: {
        type: 'object',
        properties: { consulta: { type: 'string', description: 'Número P01401, proveedor o título. Vacío lista las últimas.' } },
      },
    });
    tools.push({
      type: 'function',
      name: 'ver_orden_compra',
      description: 'Muestra una orden de compra y sus renglones.',
      parameters: {
        type: 'object',
        properties: { consulta: { type: 'string', description: 'Número como P01401.' } },
        required: ['consulta'],
      },
    });
  }
  if (puedeCortes(usuario)) {
    tools.push({
      type: 'function',
      name: 'buscar_cortes',
      description: 'Busca cortes por número, plano, proveedor u orden de compra.',
      parameters: {
        type: 'object',
        properties: { consulta: { type: 'string', description: 'Número, plano, proveedor o P01307. Vacío lista los últimos.' } },
      },
    });
  }
  if (puedeMateriales(usuario)) {
    tools.push({
      type: 'function',
      name: 'buscar_materiales',
      description: 'Busca listas de materiales por nombre.',
      parameters: {
        type: 'object',
        properties: { consulta: { type: 'string', description: 'Nombre de la lista o del producto.' } },
        required: ['consulta'],
      },
    });
  }
  if (puede(usuario, ['ventas', 'ordenesVenta', 'ingenieria', 'compras', 'produccion', 'manufactura', 'stock'])) {
    tools.push({
      type: 'function',
      name: 'buscar_cotizaciones',
      description: 'Busca cotizaciones u órdenes de venta por número, cliente o título.',
      parameters: {
        type: 'object',
        properties: { consulta: { type: 'string', description: 'Número, cliente o título. Vacío lista las últimas.' } },
      },
    });
    tools.push({
      type: 'function',
      name: 'ver_cotizacion',
      description: 'Muestra una cotización u orden de venta y sus renglones.',
      parameters: {
        type: 'object',
        properties: { consulta: { type: 'string', description: 'Número como S00826 o id interno.' } },
        required: ['consulta'],
      },
    });
    tools.push({
      type: 'function',
      name: 'compras_cliente',
      description: 'Revisa las órdenes de venta confirmadas de un cliente y resume qué compró. Usala cuando pregunten qué vino comprando, por ejemplo matrices.',
      parameters: {
        type: 'object',
        properties: {
          cliente: { type: 'string', description: 'Nombre del cliente, aunque esté mal transcripto.' },
          producto: { type: 'string', description: 'Filtro opcional, por ejemplo matriz.' },
        },
        required: ['cliente'],
      },
    });
  }
  if (!soloConsulta && puedePdf(usuario)) {
    tools.push({
      type: 'function',
      name: 'enviar_pdf_cotizacion',
      description: 'Genera el PDF de una cotización y se lo manda por WhatsApp al usuario. Usala siempre que pida el PDF, enviarme pdf o enviarme por WhatsApp.',
      parameters: {
        type: 'object',
        properties: { consulta: { type: 'string', description: 'Número como S00856.' } },
        required: ['consulta'],
      },
    });
  }
  if (puede(usuario, ['preeditor'])) {
    tools.push({
      type: 'function',
      name: 'buscar_preeditor',
      description: 'Busca equipos del Pre-Editor en Producto-Venta por código, modelo, nombre, familia o descriptivo. Usala cuando pidan un silo, un equipo o una pre-edición de cotización.',
      parameters: {
        type: 'object',
        properties: { consulta: { type: 'string', description: 'Qué buscar, por ejemplo silo 30 tn cono 60.' } },
        required: ['consulta'],
      },
    });
    tools.push({
      type: 'function',
      name: 'buscar_precotizaciones',
      description: 'Lista precotizaciones del Pre-Editor por título, número o cliente.',
      parameters: {
        type: 'object',
        properties: { consulta: { type: 'string', description: 'Título, número o cliente. Vacío lista las últimas.' } },
      },
    });
    tools.push({
      type: 'function',
      name: 'ver_precotizacion',
      description: 'Muestra una precotización del Pre-Editor y sus equipos.',
      parameters: {
        type: 'object',
        properties: { consulta: { type: 'string', description: 'Título, número o cliente.' } },
        required: ['consulta'],
      },
    });
    if (!soloConsulta) tools.push({
      type: 'function',
      name: 'preparar_pasar_precotizacion',
      description: 'Pasa una precotización a cotización de venta. Si faltan datos, devuelve hasta dos preguntas. No crea nada hasta que el usuario confirme. Usala cuando digan crear la cotización, pasar esto a cotización o transformarla en cotización, si están hablando de una precotización.',
      parameters: {
        type: 'object',
        properties: {
          consulta: { type: 'string', description: 'Título, número o cliente de la precotización. Vacío usa la última.' },
          mismoTitulo: { type: 'string', description: 'sí o no, si usa el mismo título.' },
          titulo: { type: 'string', description: 'Título nuevo si no usa el mismo.' },
          vendedorYo: { type: 'string', description: 'sí si el vendedor es el usuario.' },
          vendedor: { type: 'string', description: 'Nombre del vendedor si no es el usuario.' },
          equipo: { type: 'string', description: 'sí o no, si es cotización de equipos.' },
          via2: { type: 'string', description: 'sí o no, si incluye VIA 2.' },
          unoPorc: { type: 'string', description: 'Porcentaje de UNO si incluye VIA 2.' },
        },
      },
    });
    if (!soloConsulta) tools.push({
      type: 'function',
      name: 'preparar_precotizacion',
      description: 'Arma una pre-edición de cotización del Pre-Editor con equipos de Producto-Venta y la deja pendiente. No la crea hasta que el usuario confirme. Usala cuando pidan una pre-edición, no una cotización de venta.',
      parameters: {
        type: 'object',
        properties: {
          cliente: { type: 'string' },
          titulo: { type: 'string' },
          lineas: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                producto: { type: 'string', description: 'Nombre, modelo o código de Producto-Venta.' },
                codigo: { type: 'string' },
                modelo: { type: 'string' },
                cantidad: { type: 'string' },
              },
            },
          },
        },
        required: ['cliente', 'lineas'],
      },
    });
  }
  if (!soloConsulta && puede(usuario, ['ventas', 'ordenesVenta'])) {
    tools.push({
      type: 'function',
      name: 'preparar_cotizacion',
      description: 'Arma una cotización y la deja pendiente. No la crea hasta que el usuario confirme.',
      parameters: {
        type: 'object',
        properties: {
          cliente: { type: 'string' },
          clienteId: { type: 'string' },
          titulo: { type: 'string' },
          lineas: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                producto: { type: 'string' },
                productoId: { type: 'string' },
                cantidad: { type: 'string' },
                precio: { type: 'string' },
                descuento: { type: 'string' },
                detalle: { type: 'string' },
              },
            },
          },
        },
        required: ['cliente', 'lineas'],
      },
    });
    tools.push({
      type: 'function',
      name: 'confirmar_cotizacion',
      description: 'Crea en Sputnik la cotización o pre-edición pendiente, solo después de que el usuario confirmó.',
      parameters: { type: 'object', properties: {} },
    });
    tools.push({
      type: 'function',
      name: 'cancelar_pendiente',
      description: 'Descarta la cotización que estaba esperando confirmación.',
      parameters: { type: 'object', properties: {} },
    });
  } else if (!soloConsulta && puede(usuario, ['preeditor'])) {
    tools.push({
      type: 'function',
      name: 'confirmar_cotizacion',
      description: 'Crea en Sputnik la pre-edición pendiente, solo después de que el usuario confirmó.',
      parameters: { type: 'object', properties: {} },
    });
    tools.push({
      type: 'function',
      name: 'cancelar_pendiente',
      description: 'Descarta la pre-edición que estaba esperando confirmación.',
      parameters: { type: 'object', properties: {} },
    });
  }
  return tools;
}

async function ejecutarHerramienta(nombre, args, usuario, telefonoCanon) {
  if (nombre === 'buscar_clientes') {
    if (!puede(usuario, ['ventas', 'ordenesVenta', 'contactos', 'crm'])) return sinPermiso('consultar clientes');
    return buscarClientesBot(args.consulta);
  }
  if (nombre === 'consultar_stock') {
    if (!puedeStock(usuario)) return sinPermiso('consultar stock');
    return consultarStock(args.consulta, usuario);
  }
  if (nombre === 'buscar_ordenes_manufactura') return buscarOrdenesManufactura(args.consulta, usuario);
  if (nombre === 'ver_orden_manufactura') return verOrdenManufactura(args.consulta, usuario);
  if (nombre === 'buscar_ordenes_compra') return buscarOrdenesCompra(args.consulta, usuario);
  if (nombre === 'ver_orden_compra') return verOrdenCompra(args.consulta, usuario);
  if (nombre === 'buscar_cortes') return buscarCortes(args.consulta, usuario);
  if (nombre === 'buscar_materiales') return buscarMateriales(args.consulta, usuario);
  if (nombre === 'entregas_pendientes') return entregasPendientes(args, usuario);
  if (nombre === 'buscar_preeditor') return buscarPreeditor(args.consulta, usuario);
  if (nombre === 'buscar_precotizaciones') return buscarPrecotizaciones(args.consulta, usuario);
  if (nombre === 'ver_precotizacion') return verPrecotizacion(args.consulta, usuario);
  if (nombre === 'preparar_precotizacion') return prepararPrecotizacion(args, usuario, telefonoCanon);
  if (nombre === 'preparar_pasar_precotizacion') return prepararPasarPrecotizacion(args, usuario, telefonoCanon);
  if (nombre === 'buscar_cotizaciones') {
    if (!puede(usuario, ['ventas', 'ordenesVenta', 'ingenieria', 'compras', 'produccion', 'manufactura', 'stock'])) {
      return sinPermiso('consultar cotizaciones');
    }
    return buscarCotizaciones(args.consulta, usuario);
  }
  if (nombre === 'ver_cotizacion') {
    if (!puede(usuario, ['ventas', 'ordenesVenta', 'ingenieria', 'compras', 'produccion', 'manufactura', 'stock'])) {
      return sinPermiso('consultar cotizaciones');
    }
    return verCotizacion(args.consulta, usuario);
  }
  if (nombre === 'compras_cliente') return comprasCliente(args, usuario);
  if (nombre === 'enviar_pdf_cotizacion') return enviarPdfCotizacion(args.consulta, usuario, telefonoCanon);
  if (nombre === 'preparar_cotizacion') return prepararCotizacion(args, usuario, telefonoCanon);
  if (nombre === 'confirmar_cotizacion') return confirmarCotizacion(usuario, telefonoCanon);
  if (nombre === 'cancelar_pendiente') return cancelarPendiente(telefonoCanon);
  return { error: 'Esa consulta no está disponible.' };
}

module.exports = { definiciones, ejecutarHerramienta, confirmarCotizacion, cancelarPendiente, enviarPdfCotizacion, preguntasPasar };
