function config() {
  const url = String(process.env.ODOO_URL || '').trim().replace(/\/$/, '');
  const db = String(process.env.ODOO_DB || '').trim();
  const user = String(process.env.ODOO_USER || '').trim();
  const key = String(process.env.ODOO_API_KEY || '').trim();
  const producto = String(process.env.ODOO_PRODUCTO || 'Equipo/s').trim() || 'Equipo/s';
  return { url, db, user, key, producto };
}

function urlBom(bomId) {
  const { url } = config();
  const id = Number(bomId);
  if (!url || !id) return '';
  return `${url}/odoo/boms/${id}`;
}

function urlCompra(compraId) {
  const { url } = config();
  const id = Number(compraId);
  if (!url || !id) return '';
  return `${url}/odoo/purchase/${id}`;
}

function urlFactura(facturaId, tipo) {
  const { url } = config();
  const id = Number(facturaId);
  if (!url || !id) return '';
  const camino = String(tipo || '').startsWith('out_') ? 'customer-invoices' : 'vendor-bills';
  return `${url}/odoo/${camino}/${id}`;
}

function urlVenta(ventaId) {
  const { url } = config();
  const id = Number(ventaId);
  if (!url || !id) return '';
  return `${url}/odoo/orders/${id}`;
}

function fallo(mensaje, status) {
  const error = new Error(mensaje);
  error.status = status;
  return error;
}

async function rpc(servicio, metodo, args) {
  const { url } = config();
  let res;
  try {
    res = await fetch(`${url}/jsonrpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        method: 'call',
        id: 1,
        params: { service: servicio, method: metodo, args },
      }),
    });
  } catch (err) {
    throw fallo('No se pudo conectar con Odoo.', 502);
  }
  if (!res.ok) throw fallo('Odoo no respondió.', 502);
  const data = await res.json();
  if (data.error) {
    const mensaje = (data.error.data && data.error.data.message) || data.error.message || 'Odoo rechazó la operación.';
    throw fallo(mensaje, 502);
  }
  return data.result;
}

let uidListo = null;

async function sesion() {
  if (uidListo) return uidListo;
  const { url, db, user, key } = config();
  if (!url || !db || !user || !key) {
    throw fallo('Falta configurar la conexión con Odoo.', 400);
  }
  const uid = await rpc('common', 'authenticate', [db, user, key, {}]);
  if (!uid) throw fallo('Odoo rechazó el usuario o la clave de API.', 400);
  uidListo = uid;
  return uid;
}

async function ejecutar(uid, modelo, metodo, args, kwargs) {
  const { db, key } = config();
  const params = kwargs ? [db, uid, key, modelo, metodo, args, kwargs] : [db, uid, key, modelo, metodo, args];
  return rpc('object', 'execute_kw', params);
}

function precioLinea(item) {
  if (item.precioVenta != null && item.precioVenta !== '') return Number(item.precioVenta);
  if (item.precioEst != null && item.precioEst !== '') return Number(item.precioEst);
  return 0;
}

function texto(valor) {
  if (valor == null || valor === false) return '';
  if (Array.isArray(valor)) return String(valor[1] || '').trim();
  return String(valor).trim();
}

let camposPedidoCache;

async function camposPedido(uid) {
  if (camposPedidoCache) return camposPedidoCache;
  const info = await ejecutar(uid, 'sale.order', 'fields_get', [], { attributes: ['string', 'type'] });
  const titulo = Object.keys(info).find((nombre) => nombre !== 'name' && /titulo|título|title/i.test(nombre));
  camposPedidoCache = {
    titulo: titulo || (info.client_order_ref ? 'client_order_ref' : ''),
    opportunity: info.opportunity_id ? 'opportunity_id' : '',
  };
  return camposPedidoCache;
}

function codigoDescripcion(valor) {
  const coincidencia = String(valor || '').trim().match(/\(([^)]+)\)\s*$/);
  return coincidencia ? coincidencia[1].trim().toUpperCase() : '';
}

function valoresLinea(equipo, item) {
  return {
    product_id: equipo.id,
    name: String(item.descripcion || '').trim() || item.nombre || equipo.name,
    product_uom_qty: Number(item.cantidad) || 0,
    price_unit: precioLinea(item),
  };
}

function hayDiferencia(linea, vals) {
  const cantidad = Math.abs(Number(linea.product_uom_qty) - vals.product_uom_qty) > 0.0001;
  const precio = Math.abs(Number(linea.price_unit) - vals.price_unit) > 0.009;
  const descripcion = texto(linea.name) !== vals.name;
  return cantidad || precio || descripcion;
}

async function lineasPedido(uid, pedidoId) {
  return ejecutar(uid, 'sale.order.line', 'search_read', [[['order_id', '=', pedidoId]]], {
    fields: ['id', 'name', 'product_uom_qty', 'price_unit', 'display_type'],
    order: 'sequence asc, id asc',
  });
}

function porCodigo(lineas) {
  const mapa = new Map();
  for (const linea of lineas) {
    if (linea.display_type) continue;
    const codigo = codigoDescripcion(linea.name);
    if (!codigo) continue;
    const grupo = mapa.get(codigo) || [];
    grupo.push(linea);
    mapa.set(codigo, grupo);
  }
  return mapa;
}

async function enviarCotizacion(quote, modo) {
  const numero = String(quote.numero || '').trim().toUpperCase();
  if (!numero) throw fallo('Completá el número de cotización.', 400);
  const modos = new Set(['todos', 'nuevos', 'actualizar', 'reemplazar']);
  if (!modos.has(modo)) throw fallo('Elegí cómo cargar los ítems en Odoo.', 400);
  const items = quote.items || [];

  const uid = await sesion();
  const { producto } = config();
  const campos = await camposPedido(uid);
  const lectura = ['name', 'partner_id'];
  if (campos.titulo) lectura.push(campos.titulo);
  if (campos.opportunity) lectura.push(campos.opportunity);

  const pedidos = await ejecutar(uid, 'sale.order', 'search_read', [[['name', '=ilike', numero]]], {
    fields: lectura,
    limit: 1,
  });
  if (!pedidos.length) throw fallo('No coincide con ningún número de cotización.', 404);
  const pedido = pedidos[0];

  let cliente = '';
  const partnerId = Array.isArray(pedido.partner_id) ? pedido.partner_id[0] : null;
  if (partnerId) {
    const partners = await ejecutar(uid, 'res.partner', 'read', [[partnerId], ['name']]);
    cliente = texto(partners[0] && partners[0].name);
  }

  let titulo = campos.titulo ? texto(pedido[campos.titulo]) : '';
  if (!titulo && campos.opportunity && Array.isArray(pedido.opportunity_id)) {
    titulo = texto(pedido.opportunity_id);
  }

  let mensaje = `Se completaron el cliente y el título desde ${texto(pedido.name) || numero}.`;
  if (!items.length && modo === 'reemplazar') {
    mensaje = 'No hay ítems en la cotización para cargar.';
  } else if (items.length) {
    const productos = await ejecutar(uid, 'product.product', 'search_read', [[['name', '=ilike', producto]]], {
      fields: ['id', 'name'],
      limit: 1,
    });
    if (!productos.length) throw fallo(`No encontré el producto genérico «${producto}» en Odoo.`, 400);
    const equipo = productos[0];
    const nuevas = items.map((item) => valoresLinea(equipo, item));
    const existentes = modo === 'todos' ? [] : await lineasPedido(uid, pedido.id);
    const grupos = porCodigo(existentes);
    const comandos = [];

    if (modo === 'todos') {
      nuevas.forEach((vals) => comandos.push([0, 0, vals]));
      mensaje = `Se agregaron ${comandos.length} ítems al final de ${texto(pedido.name) || numero}.`;
    } else if (modo === 'nuevos') {
      nuevas.forEach((vals) => {
        const codigo = codigoDescripcion(vals.name);
        if (!codigo || grupos.has(codigo)) return;
        comandos.push([0, 0, vals]);
      });
      mensaje = comandos.length
        ? `Se agregaron ${comandos.length} ítems nuevos a ${texto(pedido.name) || numero}.`
        : 'No había ítems nuevos para agregar.';
    } else if (modo === 'actualizar') {
      const vistos = new Set();
      nuevas.forEach((vals) => {
        const codigo = codigoDescripcion(vals.name);
        if (!codigo || vistos.has(codigo)) return;
        vistos.add(codigo);
        for (const linea of grupos.get(codigo) || []) {
          if (!hayDiferencia(linea, vals)) continue;
          comandos.push([1, linea.id, {
            name: vals.name,
            product_uom_qty: vals.product_uom_qty,
            price_unit: vals.price_unit,
          }]);
        }
      });
      mensaje = comandos.length
        ? `Se actualizaron ${comandos.length} ítems en ${texto(pedido.name) || numero}.`
        : 'No había ítems con diferencias para actualizar.';
    } else {
      existentes.forEach((linea) => comandos.push([2, linea.id, 0]));
      nuevas.forEach((vals) => comandos.push([0, 0, vals]));
      mensaje = `Se reemplazaron los ítems de ${texto(pedido.name) || numero}.`;
    }

    if (comandos.length) {
      await ejecutar(uid, 'sale.order', 'write', [[pedido.id], { order_line: comandos }]);
    }
  }

  return {
    id: pedido.id,
    nombre: texto(pedido.name) || numero,
    cliente,
    titulo,
    mensaje,
  };
}

function urlReporteCompra(compraId, estado) {
  const { url } = config();
  const id = Number(compraId);
  if (!url || !id) return '';
  const nombre = estado === 'purchase' ? 'purchase.report_purchaseorder' : 'purchase.report_purchasequotation';
  return `${url}/report/pdf/${nombre}/${id}`;
}

module.exports = { enviarCotizacion, sesion, ejecutar, texto, fallo, urlBom, urlCompra, urlVenta, urlFactura, urlReporteCompra };
