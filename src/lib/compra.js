const { sesion, ejecutar, texto, urlCompra } = require('./odoo');
const { fold } = require('./texto');

function fechaOdoo(valor) {
  if (!valor || valor === false) return null;
  const s = String(valor).trim();
  const dia = s.match(/^(\d{4}-\d{2}-\d{2})$/);
  const fecha = dia ? new Date(`${dia[1]}T12:00:00Z`) : new Date(`${s.replace(' ', 'T')}Z`);
  return Number.isNaN(fecha.getTime()) ? null : fecha;
}

async function leerOrdenCompra(numero) {
  const nombre = String(numero || '').trim();
  if (!nombre) return null;
  const uid = await sesion();
  const pedidos = await ejecutar(uid, 'purchase.order', 'search_read', [[['name', '=ilike', nombre]]], {
    fields: ['name', 'partner_id', 'state', 'date_planned'],
    limit: 1,
  });
  if (!pedidos.length) return null;
  const pedido = pedidos[0];
  return {
    id: pedido.id,
    nombre: texto(pedido.name) || nombre,
    proveedor: texto(pedido.partner_id),
    fechaEsperada: fechaOdoo(pedido.date_planned),
    fechaPlaneada: pedido.date_planned && pedido.date_planned !== false ? pedido.date_planned : '',
    confirmada: pedido.state === 'purchase',
  };
}

const CAMPO_LINK = 'x_studio_char_field_8m2_1jp8j02ka';
const CAMPO_LINK_COPIA = 'x_studio_link_pinfo_proveedor';

function nombreProducto(numero, archivo) {
  const base = `Corte-${numero}`;
  const extra = String(archivo || '').replace(/\s+/g, ' ').trim();
  const nombre = extra ? `${base}-${extra}` : base;
  return nombre.slice(0, 250);
}

async function asegurarProducto(uid, numero, link, archivo) {
  const nombre = nombreProducto(numero, archivo);
  const productos = await ejecutar(uid, 'product.product', 'search_read', [[
    '|',
    ['name', '=', `Corte-${numero}`],
    ['name', '=like', `Corte-${numero}-%`],
  ]], {
    fields: ['id', 'name', 'uom_id', 'product_tmpl_id'],
    limit: 1,
  });
  let producto = productos.find((item) => item.name === nombre) || productos[0];
  if (!producto) {
    const plantillaId = await ejecutar(uid, 'product.template', 'create', [[{ name: nombre }]]);
    const creados = await ejecutar(uid, 'product.product', 'search_read', [[['product_tmpl_id', '=', plantillaId]]], {
      fields: ['id', 'name', 'uom_id', 'product_tmpl_id'],
      limit: 1,
    });
    producto = creados[0];
  }
  if (!producto) {
    const error = new Error('No se pudo crear el producto en Odoo.');
    error.status = 502;
    throw error;
  }
  const enlace = String(link || '');
  const plantillaId = Array.isArray(producto.product_tmpl_id) ? producto.product_tmpl_id[0] : null;
  await ejecutar(uid, 'product.product', 'write', [[producto.id], { name: nombre, [CAMPO_LINK]: enlace }]);
  if (plantillaId) {
    await ejecutar(uid, 'product.template', 'write', [[plantillaId], { name: nombre, [CAMPO_LINK_COPIA]: enlace }]);
  }
  producto.name = nombre;
  return producto;
}

async function cantidadDeLinea(uid, lineaId) {
  const filas = await ejecutar(uid, 'purchase.order.line', 'search_read', [[['id', '=', lineaId]]], {
    fields: ['qty_received'],
    limit: 1,
  });
  const cantidad = filas.length ? Number(filas[0].qty_received) : 0;
  return Number.isFinite(cantidad) ? cantidad : 0;
}

async function agregarCorteACompra({ compra, numero, link, cantidad, archivo }) {
  const uid = await sesion();
  const producto = await asegurarProducto(uid, numero, link, archivo);
  const lineas = await ejecutar(uid, 'purchase.order.line', 'search_read', [[
    ['order_id', '=', compra.id],
    ['product_id', '=', producto.id],
  ]], { fields: ['id'], limit: 1 });
  let lineaId;
  let nueva;
  if (lineas.length) {
    lineaId = lineas[0].id;
    nueva = false;
    await ejecutar(uid, 'purchase.order.line', 'write', [[lineaId], {
      product_qty: cantidad,
      name: producto.name,
    }]);
  } else {
    const valores = {
      order_id: compra.id,
      product_id: producto.id,
      name: producto.name,
      product_qty: cantidad,
      price_unit: 0,
    };
    const unidad = Array.isArray(producto.uom_id) ? producto.uom_id[0] : null;
    if (unidad) valores.product_uom_id = unidad;
    if (compra.fechaPlaneada) valores.date_planned = compra.fechaPlaneada;
    lineaId = await ejecutar(uid, 'purchase.order.line', 'create', [[valores]]);
    nueva = true;
  }
  return {
    nombre: producto.name,
    nueva,
    cantidadRecibida: await cantidadDeLinea(uid, lineaId),
  };
}

function puntajeNombre(valor, corte) {
  const nombre = String(valor || '').trim();
  if (!nombre || corte.numero == null) return 0;
  const exacto = nombreProducto(corte.numero, corte.nombre);
  const base = `Corte-${corte.numero}`;
  const exactoSeguro = exacto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`(?:^|[\\s\\]])${exactoSeguro}$`).test(nombre)) return 2;
  if (new RegExp(`(?:^|[\\s\\]])${base}(?:-|$)`).test(nombre)) return 1;
  return 0;
}

async function leerCantidadesRecibidas(cortes) {
  const mapa = new Map();
  const grupos = (cortes || []).filter((corte) => String(corte.ordenCompra || '').trim() && corte.numero != null);
  if (!grupos.length) return mapa;
  const uid = await sesion();
  const nombres = [...new Set(grupos.map((corte) => String(corte.ordenCompra).trim()))];
  const lineas = [];
  for (let i = 0; i < nombres.length; i += 40) {
    const lote = nombres.slice(i, i + 40);
    const filas = await ejecutar(uid, 'purchase.order.line', 'search_read', [[
      ['order_id.name', 'in', lote],
      '|',
      ['name', '=like', 'Corte-%'],
      ['product_id.name', '=like', 'Corte-%'],
    ]], {
      fields: ['name', 'order_id', 'product_id', 'qty_received'],
      limit: 500,
    });
    lineas.push(...filas);
  }
  for (const corte of grupos) {
    const pedido = fold(corte.ordenCompra);
    let mejor = null;
    let puntos = 0;
    for (const linea of lineas) {
      if (fold(texto(linea.order_id)) !== pedido) continue;
      const puntaje = Math.max(
        puntajeNombre(texto(linea.name), corte),
        puntajeNombre(texto(linea.product_id), corte)
      );
      if (puntaje > puntos) {
        puntos = puntaje;
        mejor = linea;
      }
    }
    if (!mejor) continue;
    const cantidad = Number(mejor.qty_received);
    mapa.set(String(corte._id), Number.isFinite(cantidad) ? cantidad : 0);
  }
  return mapa;
}

async function asignarUrlCompra(cortes) {
  const lista = cortes || [];
  for (const corte of lista) corte.urlCompra = '';
  const grupos = lista.filter((corte) => String(corte.ordenCompra || '').trim());
  if (!grupos.length) return;
  try {
    const uid = await sesion();
    const nombres = [...new Set(grupos.map((corte) => String(corte.ordenCompra).trim()))];
    const pedidos = [];
    for (let i = 0; i < nombres.length; i += 40) {
      const lote = nombres.slice(i, i + 40);
      const filas = await ejecutar(uid, 'purchase.order', 'search_read', [[['name', 'in', lote]]], {
        fields: ['id', 'name'],
        limit: lote.length,
      });
      pedidos.push(...filas);
    }
    const mapa = new Map(pedidos.map((pedido) => [fold(texto(pedido.name)), urlCompra(pedido.id)]));
    for (const corte of grupos) corte.urlCompra = mapa.get(fold(corte.ordenCompra)) || '';
  } catch (err) {
    for (const corte of lista) corte.urlCompra = '';
  }
}

module.exports = { leerOrdenCompra, agregarCorteACompra, leerCantidadesRecibidas, asignarUrlCompra };
