const OrdenVenta = require('../models/OrdenVenta');
const Contacto = require('../models/Contacto');
const ProductoStock = require('../models/ProductoStock');
const { codigoMoneda, formatDia } = require('./format');
const { sesion, ejecutar, texto } = require('./odoo');

function redondo(valor) {
  return Math.round((Number(valor) || 0) * 100) / 100;
}

function importesOrden(orden, ivaProducto) {
  const unos = new Map(((orden && orden.lineasUno) || []).map((fila) => [Number(fila.lineaId), fila]));
  let precio1 = 0;
  let precio2 = 0;
  let iva = 0;
  ((orden && orden.lineas) || []).forEach((linea) => {
    if (!linea || linea.tipo) return;
    const guardada = unos.get(Number(linea.id));
    const unoPorc = guardada && Number.isFinite(Number(guardada.unoPorc)) ? Number(guardada.unoPorc) : 100;
    const ivaGuardado = guardada && guardada.iva != null && Number.isFinite(Number(guardada.iva))
      ? Number(guardada.iva)
      : null;
    const idProducto = Number(linea.productoId);
    const ivaLinea = ivaGuardado != null
      ? ivaGuardado
      : (idProducto && ivaProducto.has(idProducto) && Number.isFinite(Number(ivaProducto.get(idProducto)))
        ? Number(ivaProducto.get(idProducto))
        : 21);
    const subtotal = Number(linea.subtotal) || 0;
    const p1 = Math.round(subtotal * unoPorc) / 100;
    const p2 = Math.round(subtotal * (100 - unoPorc)) / 100;
    precio1 += p1;
    precio2 += p2;
    if (!orden || orden.requiereIva !== false) iva += Math.round(p1 * ivaLinea) / 100;
  });
  precio1 = redondo(precio1);
  precio2 = redondo(precio2);
  iva = redondo(iva);
  return {
    precio1,
    precio2,
    iva,
    total: redondo(precio1 + precio2),
  };
}

async function ordenesDeVenta(filtro) {
  const ordenes = await OrdenVenta.find({ estado: 'sale', ...(filtro || {}) })
    .select('odooId numero titulo cliente clienteId fecha entrega entregaDia moneda requiereIva lineas lineasUno')
    .lean();
  const ids = [...new Set(ordenes.flatMap((orden) => (orden.lineas || []).map((linea) => Number(linea && linea.productoId)).filter(Boolean)))];
  const productos = ids.length
    ? await ProductoStock.find({ odooId: { $in: ids } }).select('odooId iva').lean()
    : [];
  const ivaProducto = new Map(productos.map((producto) => [Number(producto.odooId), producto.iva]));
  return ordenes.map((orden) => {
    const importes = importesOrden(orden, ivaProducto);
    const fecha = orden.fecha || null;
    const entrega = orden.entrega || null;
    return {
      id: orden.odooId,
      numero: orden.numero || '',
      titulo: orden.titulo || '',
      cliente: orden.cliente || '',
      clienteId: Number(orden.clienteId) || null,
      fecha,
      fechaMs: fecha ? new Date(fecha).getTime() : 0,
      fechaTexto: formatDia(fecha),
      entrega,
      entregaMs: entrega ? new Date(entrega).getTime() : 0,
      entregaTexto: formatDia(entrega),
      moneda: codigoMoneda(orden.moneda) || 'USD',
      ...importes,
    };
  });
}

async function listarClientes() {
  const ordenes = await ordenesDeVenta();
  const ids = [...new Set(ordenes.map((orden) => orden.clienteId).filter(Boolean))];
  const contactos = ids.length
    ? await Contacto.find({ odooId: { $in: ids } }).select('odooId nombre fiscal').lean()
    : [];
  const porId = new Map(contactos.map((contacto) => [Number(contacto.odooId), contacto]));
  const clientes = new Map();
  ordenes.forEach((orden) => {
    if (!orden.clienteId) return;
    const contacto = porId.get(orden.clienteId);
    const actual = clientes.get(orden.clienteId) || {
      id: orden.clienteId,
      nombre: (contacto && contacto.nombre) || orden.cliente || '',
      cuit: (contacto && contacto.fiscal) || '',
      ordenes: 0,
      total: 0,
    };
    actual.ordenes += 1;
    actual.total = redondo(actual.total + orden.total);
    if (!actual.nombre) actual.nombre = orden.cliente || '';
    clientes.set(orden.clienteId, actual);
  });
  return [...clientes.values()];
}

function fechaDia(valor) {
  if (!valor || valor === false) return null;
  const dia = String(valor).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  if (!dia) return null;
  const fecha = new Date(`${dia[1]}T12:00:00Z`);
  return Number.isNaN(fecha.getTime()) ? null : fecha;
}

function ordenesDeOrigen(origen) {
  return [...new Set(String(origen || '').match(/\bS\d+\b/g) || [])];
}

function widgetPagos(valor) {
  if (!valor || valor === false) return [];
  let datos = valor;
  if (typeof valor === 'string') {
    try { datos = JSON.parse(valor); } catch (err) { return []; }
  }
  const contenido = datos && Array.isArray(datos.content) ? datos.content : [];
  return contenido.filter((fila) => fila && !fila.is_exchange && Number(fila.account_payment_id) > 0);
}

function metodoPago(pago) {
  const linea = texto(pago && pago.payment_method_line_id);
  const diario = texto(pago && pago.journal_id);
  if (linea && diario && linea.endsWith(` (${diario})`)) return linea.slice(0, -(diario.length + 3)).trim() || linea;
  return linea || diario || '';
}

function partirPago(importe, orden) {
  const total = redondo(importe);
  const base = redondo((Number(orden.precio1) || 0) + (Number(orden.iva) || 0) + (Number(orden.precio2) || 0));
  if (!(base > 0) || !(total > 0)) {
    return { importe1: total > 0 ? total : 0, iva: 0, importe2: 0 };
  }
  const importe1 = redondo(total * (Number(orden.precio1) || 0) / base);
  const iva = redondo(total * (Number(orden.iva) || 0) / base);
  return { importe1, iva, importe2: redondo(total - importe1 - iva) };
}

async function cobrosDeOrdenes(ordenes) {
  const vacio = () => ordenes.map((orden) => ({ ...orden, facturas: [], pagos: [] }));
  if (!ordenes.length) return { ordenes: vacio(), cobrosError: '' };
  try {
    const uid = await sesion();
    const [facturas, pagos] = await Promise.all([
      ejecutar(uid, 'account.move', 'search_read', [[
        ['move_type', '=', 'out_invoice'],
        ['state', '=', 'posted'],
        ['invoice_origin', '!=', false],
      ]], {
        fields: ['name', 'invoice_date', 'date', 'amount_total', 'amount_tax', 'invoice_origin', 'invoice_payments_widget'],
        order: 'invoice_date asc, id asc',
      }),
      ejecutar(uid, 'account.payment', 'search_read', [[
        ['partner_type', '=', 'customer'],
        ['payment_type', '=', 'inbound'],
        ['state', 'not in', ['cancel', 'draft']],
      ]], {
        fields: ['name', 'date', 'amount', 'payment_method_line_id', 'journal_id', 'state'],
        order: 'date asc, id asc',
      }),
    ]);
    const numeroPago = new Map();
    pagos.forEach((pago, indice) => numeroPago.set(Number(pago.id), indice + 1));
    const pagoPorId = new Map(pagos.map((pago) => [Number(pago.id), pago]));
    const porNumero = new Map(ordenes.map((orden) => [orden.numero, orden]));
    const facturasPorOrden = new Map(ordenes.map((orden) => [orden.numero, []]));
    const pagosPorOrden = new Map(ordenes.map((orden) => [orden.numero, new Map()]));

    facturas.forEach((factura) => {
      const numeros = ordenesDeOrigen(factura.invoice_origin).filter((numero) => porNumero.has(numero));
      if (!numeros.length) return;
      const fecha = fechaDia(factura.invoice_date) || fechaDia(factura.date);
      const fila = {
        id: factura.id,
        numero: texto(factura.name) || '',
        fecha,
        fechaTexto: formatDia(fecha),
        importe: redondo(factura.amount_total),
        iva: redondo(factura.amount_tax),
      };
      numeros.forEach((numero) => {
        facturasPorOrden.get(numero).push(fila);
        widgetPagos(factura.invoice_payments_widget).forEach((aplicado) => {
          const pagoId = Number(aplicado.account_payment_id);
          const pago = pagoPorId.get(pagoId);
          if (!pago || !numeroPago.has(pagoId)) return;
          const acumulado = pagosPorOrden.get(numero);
          const actual = acumulado.get(pagoId) || {
            id: pagoId,
            numero: numeroPago.get(pagoId),
            metodo: metodoPago(pago),
            importe: 0,
          };
          actual.importe = redondo(actual.importe + (Number(aplicado.amount) || 0));
          acumulado.set(pagoId, actual);
        });
      });
    });

    return {
      cobrosError: '',
      ordenes: ordenes.map((orden) => ({
        ...orden,
        facturas: facturasPorOrden.get(orden.numero) || [],
        pagos: [...(pagosPorOrden.get(orden.numero) || new Map()).values()]
          .sort((a, b) => a.numero - b.numero)
          .map((pago) => ({ ...pago, ...partirPago(pago.importe, orden) })),
      })),
    };
  } catch (err) {
    return { ordenes: vacio(), cobrosError: 'No se pudieron leer las facturas y los pagos.' };
  }
}

async function detalleCliente(clienteId) {
  const id = Number(clienteId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const [contacto, ordenes] = await Promise.all([
    Contacto.findOne({ odooId: id }).select('odooId nombre fiscal').lean(),
    ordenesDeVenta({ clienteId: id }),
  ]);
  if (!ordenes.length && !contacto) return null;
  const nombre = (contacto && contacto.nombre) || (ordenes[0] && ordenes[0].cliente) || '';
  if (!ordenes.length && !nombre) return null;
  const cobros = await cobrosDeOrdenes(ordenes);
  return {
    id,
    nombre,
    cuit: (contacto && contacto.fiscal) || '',
    ordenes: cobros.ordenes,
    cobrosError: cobros.cobrosError,
  };
}

module.exports = { listarClientes, detalleCliente, cobrosDeOrdenes };
