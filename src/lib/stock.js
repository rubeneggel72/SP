const { sesion, ejecutar, texto } = require('./odoo');
const { fold, termRegex, terminosBusqueda } = require('./texto');
const { parsePrecio } = require('./format');
const Almacen = require('../models/Almacen');
const ProductoStock = require('../models/ProductoStock');
const OperacionStock = require('../models/OperacionStock');
const ListaMaterial = require('../models/ListaMaterial');
const OrdenVenta = require('../models/OrdenVenta');
const OrdenAlmacenProduccion = require('../models/OrdenAlmacenProduccion');

const IDIOMA = { lang: 'es_419' };
const ESTADOS = {
  draft: 'Borrador',
  waiting: 'En espera de otra operación',
  confirmed: 'En espera',
  assigned: 'Listo',
  done: 'Hecho',
  cancel: 'Cancelado',
};

function idDe(valor) {
  return Array.isArray(valor) ? Number(valor[0]) || null : null;
}

function idCreado(valor) {
  return Array.isArray(valor) ? Number(valor[0]) : Number(valor);
}

function dia(valor) {
  const s = texto(valor);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

function cantidad(valor) {
  const n = Number(valor) || 0;
  return n.toLocaleString('es-AR', { maximumFractionDigits: 3 });
}

function etiquetaEstado(estado) {
  return ESTADOS[estado] || estado || '';
}

async function leerPagina(uid, modelo, dominio, fields, offset) {
  const pedido = () => ejecutar(uid, modelo, 'search_read', [dominio], {
    fields,
    limit: 80,
    offset,
    order: 'id asc',
    context: IDIOMA,
  });
  try {
    return await pedido();
  } catch (err) {
    if (err.status !== 502) throw err;
    return pedido();
  }
}

async function leerTodo(uid, modelo, dominio, fields) {
  const filas = [];
  let offset = 0;
  for (;;) {
    const lote = await leerPagina(uid, modelo, dominio, fields, offset);
    filas.push(...lote);
    if (lote.length < 80) break;
    offset += lote.length;
  }
  return filas;
}

async function guardarLote(modelo, ops) {
  for (let i = 0; i < ops.length; i += 400) {
    await modelo.bulkWrite(ops.slice(i, i + 400), { ordered: false });
  }
}

function elegirTipo(tipos, codigo, nombrePreferido) {
  const delCodigo = tipos.filter((tipo) => tipo.code === codigo);
  const preferido = delCodigo.find((tipo) => fold(tipo.name) === fold(nombrePreferido));
  return preferido || delCodigo[0] || null;
}

async function sincronizarStock() {
  const uid = await sesion();
  const almacenes = await leerTodo(uid, 'stock.warehouse', [], ['name', 'code']);
  const tipos = await leerTodo(uid, 'stock.picking.type', [['code', 'in', ['incoming', 'outgoing']]], [
    'name', 'code', 'warehouse_id', 'default_location_src_id', 'default_location_dest_id',
  ]);
  const ubicaciones = await leerTodo(uid, 'stock.location', [['usage', '=', 'internal']], ['warehouse_id']);
  const productos = await leerTodo(uid, 'product.product', [['is_storable', '=', true]], [
    'name', 'default_code', 'barcode', 'categ_id', 'uom_id', 'list_price', 'standard_price', 'description_sale', 'sale_ok', 'purchase_ok', 'active',
  ]);
  const quants = await leerTodo(uid, 'stock.quant', [['location_id.usage', '=', 'internal'], ['quantity', '!=', 0]], [
    'product_id', 'location_id', 'quantity',
  ]);
  const operaciones = await leerTodo(uid, 'stock.picking', [['picking_type_code', 'in', ['incoming', 'outgoing']], ['state', '!=', 'cancel']], [
    'name', 'partner_id', 'picking_type_id', 'picking_type_code', 'state', 'origin', 'scheduled_date', 'date_done',
  ]);

  const porAlmacen = new Map(almacenes.map((almacen) => [almacen.id, {
    odooId: almacen.id,
    nombre: texto(almacen.name),
    codigo: texto(almacen.code),
    recepcionTipoId: null,
    entregaTipoId: null,
    recepcionOrigenId: null,
    recepcionDestinoId: null,
    entregaOrigenId: null,
    entregaDestinoId: null,
  }]));
  const tiposPorId = new Map();
  for (const almacen of porAlmacen.values()) {
    const propios = tipos.filter((tipo) => idDe(tipo.warehouse_id) === almacen.odooId);
    const recepcion = elegirTipo(propios, 'incoming', 'Recepciones');
    const entrega = elegirTipo(propios, 'outgoing', 'Órdenes de entrega');
    if (recepcion) {
      almacen.recepcionTipoId = recepcion.id;
      almacen.recepcionOrigenId = idDe(recepcion.default_location_src_id);
      almacen.recepcionDestinoId = idDe(recepcion.default_location_dest_id);
    }
    if (entrega) {
      almacen.entregaTipoId = entrega.id;
      almacen.entregaOrigenId = idDe(entrega.default_location_src_id);
      almacen.entregaDestinoId = idDe(entrega.default_location_dest_id);
    }
  }
  tipos.forEach((tipo) => tiposPorId.set(tipo.id, tipo));

  const almacenDeUbicacion = new Map();
  ubicaciones.forEach((ubicacion) => {
    const almacenId = idDe(ubicacion.warehouse_id);
    if (almacenId) almacenDeUbicacion.set(ubicacion.id, almacenId);
  });

  const basesPorProducto = new Map();
  quants.forEach((quant) => {
    const productoId = idDe(quant.product_id);
    const almacenId = almacenDeUbicacion.get(idDe(quant.location_id));
    if (!productoId || !almacenId) return;
    if (!basesPorProducto.has(productoId)) basesPorProducto.set(productoId, new Map());
    const bases = basesPorProducto.get(productoId);
    bases.set(almacenId, (bases.get(almacenId) || 0) + (Number(quant.quantity) || 0));
  });

  const opsProductos = productos.map((producto) => {
    const basesMap = basesPorProducto.get(producto.id) || new Map();
    const bases = [...basesMap.entries()].map(([almacenId, cantidadBase]) => ({
      almacenId,
      almacen: (porAlmacen.get(almacenId) || {}).codigo || (porAlmacen.get(almacenId) || {}).nombre || '',
      cantidad: cantidadBase,
    }));
    const existencia = bases.reduce((suma, base) => suma + base.cantidad, 0);
    const codigo = texto(producto.default_code);
    const nombre = texto(producto.name);
    const categoria = texto(producto.categ_id);
    const barcode = texto(producto.barcode);
    return {
      updateOne: {
        filter: { odooId: producto.id },
        update: {
          $set: {
            codigo,
            nombre,
            categoria,
            categoriaId: idDe(producto.categ_id),
            unidad: texto(producto.uom_id),
            unidadId: idDe(producto.uom_id),
            barcode,
            precio: Number(producto.list_price) || 0,
            costo: Number(producto.standard_price) || 0,
            descripcion: texto(producto.description_sale),
            venta: producto.sale_ok !== false,
            compra: producto.purchase_ok !== false,
            existencia,
            bases,
            activo: producto.active !== false,
            texto: fold([codigo, nombre, categoria, barcode].join(' ')),
          },
        },
        upsert: true,
      },
    };
  });
  await guardarLote(ProductoStock, opsProductos);
  const idsProducto = productos.map((producto) => producto.id);
  if (idsProducto.length) await ProductoStock.updateMany({ odooId: { $nin: idsProducto } }, { $set: { activo: false } });

  const idsOperacion = operaciones.map((operacion) => operacion.id);
  const lineasPorPicking = new Map();
  for (let i = 0; i < idsOperacion.length; i += 200) {
    const lote = idsOperacion.slice(i, i + 200);
    const moves = await leerTodo(uid, 'stock.move', [['picking_id', 'in', lote], ['state', '!=', 'cancel']], [
      'picking_id', 'product_id', 'product_uom_qty', 'quantity',
    ]);
    moves.forEach((move) => {
      const pickingId = idDe(move.picking_id);
      if (!lineasPorPicking.has(pickingId)) lineasPorPicking.set(pickingId, []);
      const producto = texto(move.product_id);
      const codigo = producto.match(/^\[([^\]]+)\]/)?.[1] || '';
      lineasPorPicking.get(pickingId).push({
        productoId: idDe(move.product_id),
        codigo,
        producto: codigo ? producto.replace(/^\[[^\]]+\]\s*/, '') : producto,
        cantidad: Number(move.quantity) || Number(move.product_uom_qty) || 0,
      });
    });
  }

  const opsOperaciones = operaciones.map((operacion) => {
    const tipo = tiposPorId.get(idDe(operacion.picking_type_id));
    const almacenId = tipo ? idDe(tipo.warehouse_id) : null;
    const almacen = almacenId ? (porAlmacen.get(almacenId) || {}) : {};
    const numero = texto(operacion.name);
    const contacto = texto(operacion.partner_id);
    const origen = texto(operacion.origin);
    const nombreAlmacen = almacen.codigo || almacen.nombre || '';
    return {
      updateOne: {
        filter: { odooId: operacion.id },
        update: {
          $set: {
            tipo: operacion.picking_type_code === 'outgoing' ? 'outgoing' : 'incoming',
            numero,
            contacto,
            contactoId: idDe(operacion.partner_id),
            almacenId,
            almacen: nombreAlmacen,
            origen,
            estado: texto(operacion.state),
            fecha: texto(operacion.date_done) || texto(operacion.scheduled_date),
            lineas: lineasPorPicking.get(operacion.id) || [],
            activo: true,
            texto: fold([numero, contacto, origen, nombreAlmacen].join(' ')),
          },
        },
        upsert: true,
      },
    };
  });
  await guardarLote(OperacionStock, opsOperaciones);
  if (idsOperacion.length) await OperacionStock.updateMany({ odooId: { $nin: idsOperacion } }, { $set: { activo: false } });

  const opsAlmacenes = [...porAlmacen.values()].map((almacen) => ({
    updateOne: {
      filter: { odooId: almacen.odooId },
      update: { $set: almacen },
      upsert: true,
    },
  }));
  await guardarLote(Almacen, opsAlmacenes);
  await reaplicarEntregasProduccion();

  return {
    almacenes: porAlmacen.size,
    productos: productos.length,
    recepciones: operaciones.filter((op) => op.picking_type_code === 'incoming').length,
    entregas: operaciones.filter((op) => op.picking_type_code === 'outgoing').length,
  };
}

function filtroTexto(q, extra) {
  const filtro = { activo: { $ne: false }, ...extra };
  const partes = terminosBusqueda(q).map((termino) => ({ texto: termRegex(termino) }));
  if (partes.length) filtro.$and = partes;
  return filtro;
}

async function asegurarStock() {
  const hay = await Almacen.exists({});
  if (!hay) await sincronizarStock();
}

async function almacenes() {
  return Almacen.find({}).sort({ codigo: 1 }).lean();
}

async function buscarProductos(q) {
  const filtro = filtroTexto(q, {});
  return ProductoStock.find(filtro)
    .sort({ codigo: 1, nombre: 1 })
    .limit(12)
    .select('odooId codigo nombre unidad unidadId existencia')
    .lean();
}

async function buscarContactos(q, tipo) {
  const termino = String(q || '').trim();
  if (termino.length < 2) return [];
  const uid = await sesion();
  const dominio = [['name', 'ilike', termino]];
  if (tipo === 'outgoing') dominio.push(['customer_rank', '>', 0]);
  else dominio.push(['supplier_rank', '>', 0]);
  const filas = await ejecutar(uid, 'res.partner', 'search_read', [dominio], {
    fields: ['name'],
    limit: 12,
    context: IDIOMA,
  });
  return filas.map((fila) => ({ id: fila.id, nombre: texto(fila.name) }));
}

async function crearOperacion({ tipo, almacenId, contactoId, origen, lineas }) {
  const almacen = await Almacen.findOne({ odooId: Number(almacenId) }).lean();
  if (!almacen) throw new Error('Elegí un almacén.');
  const esEntrega = tipo === 'outgoing';
  const tipoId = esEntrega ? almacen.entregaTipoId : almacen.recepcionTipoId;
  const locationId = esEntrega ? almacen.entregaOrigenId : almacen.recepcionOrigenId;
  const locationDestId = esEntrega ? almacen.entregaDestinoId : almacen.recepcionDestinoId;
  if (!tipoId || !locationId || !locationDestId) throw new Error('Ese almacén no tiene configurada la operación.');
  const limpias = (lineas || []).filter((linea) => Number(linea.productoId) && Number(linea.cantidad) > 0);
  if (!limpias.length) throw new Error('Agregá al menos un producto con cantidad.');
  const productos = await ProductoStock.find({ odooId: { $in: limpias.map((linea) => Number(linea.productoId)) } }).lean();
  const porId = new Map(productos.map((producto) => [producto.odooId, producto]));

  const uid = await sesion();
  const [deposito] = await ejecutar(uid, 'stock.warehouse', 'read', [[almacen.odooId]], {
    fields: ['company_id'],
    context: IDIOMA,
  });
  const companyId = idDe(deposito && deposito.company_id);
  const ahora = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const moves = limpias.map((linea) => {
    const producto = porId.get(Number(linea.productoId));
    if (!producto || !producto.unidadId) throw new Error('Hay un producto que no está en el stock local.');
    const move = {
      product_id: producto.odooId,
      product_uom: producto.unidadId,
      product_uom_qty: Number(linea.cantidad),
      location_id: locationId,
      location_dest_id: locationDestId,
      procure_method: 'make_to_stock',
      date: ahora,
    };
    if (companyId) move.company_id = companyId;
    return [0, 0, move];
  });
  const valores = {
    picking_type_id: tipoId,
    location_id: locationId,
    location_dest_id: locationDestId,
    move_type: 'direct',
    origin: String(origen || '').trim(),
    move_ids: moves,
  };
  if (companyId) valores.company_id = companyId;
  if (Number(contactoId)) valores.partner_id = Number(contactoId);

  const creado = await ejecutar(uid, 'stock.picking', 'create', [valores], { context: IDIOMA });
  const pickingId = idCreado(creado);
  let aviso = '';
  try {
    await ejecutar(uid, 'stock.picking', 'action_confirm', [[pickingId]], { context: IDIOMA });
    const movesCreados = await ejecutar(uid, 'stock.move', 'search_read', [[['picking_id', '=', pickingId]]], {
      fields: ['id', 'product_uom_qty'],
      context: IDIOMA,
    });
    for (const move of movesCreados) {
      await ejecutar(uid, 'stock.move', 'write', [[move.id], { quantity: move.product_uom_qty, picked: true }], { context: IDIOMA });
    }
    const accion = await ejecutar(uid, 'stock.picking', 'button_validate', [[pickingId]], { context: IDIOMA });
    if (accion && accion.res_model && accion.res_id) {
      await ejecutar(uid, accion.res_model, 'process', [[accion.res_id]], { context: IDIOMA });
    }
  } catch (err) {
    aviso = err.message || 'No se pudo validar en Odoo.';
  }

  const [picking] = await ejecutar(uid, 'stock.picking', 'search_read', [[['id', '=', pickingId]]], {
    fields: ['name', 'partner_id', 'picking_type_code', 'state', 'origin', 'scheduled_date', 'date_done'],
    context: IDIOMA,
  });
  const lineasLocales = limpias.map((linea) => {
    const producto = porId.get(Number(linea.productoId));
    return {
      productoId: producto.odooId,
      codigo: producto.codigo,
      producto: producto.nombre,
      cantidad: Number(linea.cantidad),
    };
  });
  const numero = texto(picking && picking.name);
  const contacto = texto(picking && picking.partner_id);
  const origenDoc = texto(picking && picking.origin);
  const nombreAlmacen = almacen.codigo || almacen.nombre;
  await OperacionStock.updateOne(
    { odooId: pickingId },
    {
      $set: {
        tipo: esEntrega ? 'outgoing' : 'incoming',
        numero,
        contacto,
        contactoId: idDe(picking && picking.partner_id),
        almacenId: almacen.odooId,
        almacen: nombreAlmacen,
        origen: origenDoc,
        estado: texto(picking && picking.state) || 'assigned',
        fecha: texto(picking && picking.date_done) || texto(picking && picking.scheduled_date),
        lineas: lineasLocales,
        activo: true,
        texto: fold([numero, contacto, origenDoc, nombreAlmacen].join(' ')),
      },
    },
    { upsert: true }
  );

  if (texto(picking && picking.state) === 'done') {
  const signo = esEntrega ? -1 : 1;
  for (const linea of lineasLocales) {
    const producto = porId.get(linea.productoId);
    const bases = (producto.bases || []).map((base) => ({ ...base }));
    const base = bases.find((item) => item.almacenId === almacen.odooId);
    if (base) base.cantidad += signo * linea.cantidad;
    else bases.push({ almacenId: almacen.odooId, almacen: nombreAlmacen, cantidad: signo * linea.cantidad });
    const existencia = bases.reduce((suma, item) => suma + item.cantidad, 0);
    await ProductoStock.updateOne({ odooId: linea.productoId }, { $set: { bases, existencia } });
  }
  }

  return { id: pickingId, numero, aviso };
}

function datosProducto(body) {
  const nombre = String(body.nombre || '').trim();
  if (!nombre) throw new Error('El nombre es obligatorio.');
  const precio = parsePrecio(body.precio);
  const costo = parsePrecio(body.costo);
  if (String(body.precio || '').trim() && precio == null) throw new Error('El precio de venta no es válido.');
  if (String(body.costo || '').trim() && costo == null) throw new Error('El costo no es válido.');
  const minReposicion = cantidadOpcional(body.minReposicion, 'La cantidad mínima para reposición');
  const unidadId = Number(body.unidadId) || null;
  if (!unidadId) throw new Error('Elegí la unidad.');
  return {
    nombre,
    codigo: String(body.codigo || '').trim(),
    barcode: String(body.barcode || '').trim(),
    categoriaId: Number(body.categoriaId) || null,
    unidadId,
    precio: precio == null ? 0 : precio,
    costo: costo == null ? 0 : costo,
    descripcion: String(body.descripcion || '').trim(),
    venta: body.venta === '1',
    compra: body.compra === '1',
    minReposicion,
    importacion: body.importacion === '1',
  };
}

async function guardarAjustesLista(cambios) {
  const lista = [].concat(cambios || []).slice(0, 80);
  const ops = [];
  for (const cambio of lista) {
    const id = Number(cambio && cambio.id);
    if (!id) throw new Error('Hay un producto inválido.');
    const update = {};
    if (Object.prototype.hasOwnProperty.call(cambio, 'importacion')) update.importacion = Boolean(cambio.importacion);
    if (Object.prototype.hasOwnProperty.call(cambio, 'minReposicion')) {
      update.minReposicion = cantidadOpcional(cambio.minReposicion, 'La cantidad mínima para reposición');
    }
    if (!Object.keys(update).length) continue;
    ops.push({ updateOne: { filter: { odooId: id }, update: { $set: update } } });
  }
  if (!ops.length) return { guardados: 0 };
  const resultado = await ProductoStock.bulkWrite(ops);
  return { guardados: resultado.modifiedCount || ops.length };
}

function cantidadOpcional(valor, etiqueta) {
  const s = String(valor ?? '').trim();
  if (!s) return null;
  let limpio = s.replace(/\s/g, '');
  if (limpio.includes(',') && limpio.includes('.')) limpio = limpio.replace(/\./g, '').replace(',', '.');
  else if (limpio.includes(',')) limpio = limpio.replace(',', '.');
  const n = Number(limpio);
  if (!Number.isFinite(n) || n < 0 || n > 1e9) throw new Error(`${etiqueta} no es válida.`);
  return Math.round(n * 1000) / 1000;
}

function valoresOdoo(datos) {
  return {
    name: datos.nombre,
    default_code: datos.codigo || false,
    barcode: datos.barcode || false,
    categ_id: datos.categoriaId || false,
    uom_id: datos.unidadId,
    list_price: datos.precio,
    standard_price: datos.costo,
    description_sale: datos.descripcion || false,
    sale_ok: datos.venta,
    purchase_ok: datos.compra,
  };
}

async function opcionesProducto() {
  const uid = await sesion();
  const [categorias, unidades] = await Promise.all([
    ejecutar(uid, 'product.category', 'search_read', [[]], {
      fields: ['complete_name'],
      order: 'complete_name asc',
      context: IDIOMA,
    }),
    ejecutar(uid, 'uom.uom', 'search_read', [[]], {
      fields: ['name'],
      order: 'name asc',
      context: IDIOMA,
    }),
  ]);
  return {
    categorias: categorias.map((fila) => ({ id: fila.id, nombre: texto(fila.complete_name) })),
    unidades: unidades.map((fila) => ({ id: fila.id, nombre: texto(fila.name) })),
  };
}

async function leerFichaProducto(odooId) {
  const uid = await sesion();
  const filas = await ejecutar(uid, 'product.product', 'read', [[Number(odooId)]], {
    fields: ['name', 'default_code', 'barcode', 'categ_id', 'uom_id', 'list_price', 'standard_price', 'description_sale', 'sale_ok', 'purchase_ok', 'active', 'product_tmpl_id'],
    context: IDIOMA,
  });
  const fila = filas && filas[0];
  if (!fila || fila.active === false) return null;
  return {
    odooId: fila.id,
    plantillaId: idDe(fila.product_tmpl_id),
    nombre: texto(fila.name),
    codigo: texto(fila.default_code),
    barcode: texto(fila.barcode),
    categoriaId: idDe(fila.categ_id),
    categoria: texto(fila.categ_id),
    unidadId: idDe(fila.uom_id),
    unidad: texto(fila.uom_id),
    precio: Number(fila.list_price) || 0,
    costo: Number(fila.standard_price) || 0,
    descripcion: texto(fila.description_sale),
    venta: fila.sale_ok !== false,
    compra: fila.purchase_ok !== false,
  };
}

async function reflejarProducto(ficha) {
  await ProductoStock.updateOne(
    { odooId: ficha.odooId },
    {
      $set: {
        codigo: ficha.codigo,
        nombre: ficha.nombre,
        categoria: ficha.categoria,
        categoriaId: ficha.categoriaId,
        unidad: ficha.unidad,
        unidadId: ficha.unidadId,
        barcode: ficha.barcode,
        precio: ficha.precio,
        costo: ficha.costo,
        descripcion: ficha.descripcion,
        venta: ficha.venta,
        compra: ficha.compra,
        activo: true,
        texto: fold([ficha.codigo, ficha.nombre, ficha.categoria, ficha.barcode].join(' ')),
      },
      $setOnInsert: { existencia: 0, bases: [] },
    },
    { upsert: true }
  );
}

async function guardarProducto(odooId, datos) {
  const uid = await sesion();
  const vals = valoresOdoo(datos);
  let id = Number(odooId) || null;
  if (!id) {
    const creado = await ejecutar(uid, 'product.template', 'create', [{
      ...vals,
      is_storable: true,
      type: 'consu',
    }], { context: IDIOMA });
    const plantillaId = idCreado(creado);
    const variantes = await ejecutar(uid, 'product.product', 'search_read', [[['product_tmpl_id', '=', plantillaId]]], {
      fields: ['id'],
      limit: 1,
      context: IDIOMA,
    });
    id = variantes[0] && variantes[0].id;
    if (!id) throw new Error('Odoo creó el producto, pero no devolvió la variante.');
  } else {
    await ejecutar(uid, 'product.product', 'write', [[id], vals], { context: IDIOMA });
  }
  const ficha = await leerFichaProducto(id);
  if (!ficha) throw new Error('No se pudo leer el producto guardado.');
  await reflejarProducto(ficha);
  await ProductoStock.updateOne({ odooId: ficha.odooId }, { $set: {
    minReposicion: datos.minReposicion,
    importacion: Boolean(datos.importacion),
  } });
  ficha.minReposicion = datos.minReposicion;
  ficha.importacion = Boolean(datos.importacion);
  return ficha;
}

async function resumenMovimientos(ids) {
  const limpios = [...new Set((ids || []).map(Number).filter(Boolean))];
  const mapa = new Map(limpios.map((id) => [id, { vendidas: 0, entregadas: 0, ventas: [], entregas: [] }]));
  if (!limpios.length) return mapa;

  const origenes = new Map();
  const vendidas = await OrdenVenta.aggregate([
    { $match: { estado: 'sale', 'lineas.productoId': { $in: limpios } } },
    { $unwind: '$lineas' },
    { $match: { 'lineas.productoId': { $in: limpios } } },
    { $group: {
      _id: { productoId: '$lineas.productoId', numero: '$numero' },
      empresa: { $first: '$cliente' },
      cantidad: { $sum: '$lineas.cantidad' },
    } },
  ]);
  vendidas.forEach((fila) => {
    const productoId = fila._id.productoId;
    const item = mapa.get(productoId);
    const cantidadFila = Number(fila.cantidad) || 0;
    if (!item) return;
    item.vendidas += cantidadFila;
    if (!fila._id.numero) return;
    if (!origenes.has(productoId)) origenes.set(productoId, new Set());
    origenes.get(productoId).add(fila._id.numero);
    if (cantidadFila <= 0) return;
    item.ventas.push({
      origen: fila._id.numero || '',
      empresa: fila.empresa || '',
      cantidad: cantidadFila,
    });
  });

  const filas = await OperacionStock.aggregate([
    { $match: { tipo: 'outgoing', estado: 'done', activo: { $ne: false }, 'lineas.productoId': { $in: limpios } } },
    { $unwind: '$lineas' },
    { $match: { 'lineas.productoId': { $in: limpios } } },
    { $group: {
      _id: { productoId: '$lineas.productoId', id: '$odooId' },
      origen: { $first: '$origen' },
      empresa: { $first: '$contacto' },
      cantidad: { $sum: '$lineas.cantidad' },
    } },
  ]);
  filas.forEach((fila) => {
    const item = mapa.get(fila._id.productoId);
    const permitidos = origenes.get(fila._id.productoId);
    const cantidadFila = Number(fila.cantidad) || 0;
    if (!item || !permitidos || !permitidos.has(fila.origen) || cantidadFila <= 0) return;
    item.entregadas += cantidadFila;
    item.entregas.push({
      origen: fila.origen || '',
      empresa: fila.empresa || '',
      cantidad: cantidadFila,
    });
  });
  const porOrigen = (a, b) => String(a.origen).localeCompare(String(b.origen), 'es')
    || String(a.empresa).localeCompare(String(b.empresa), 'es');
  mapa.forEach((item) => {
    item.ventas.sort(porOrigen);
    item.entregas.sort(porOrigen);
  });
  return mapa;
}

function numeroLista(valor) {
  const s = String(valor ?? '').trim();
  if (!s) return null;
  let limpio = s.replace(/\s/g, '');
  if (limpio.includes(',') && limpio.includes('.')) limpio = limpio.replace(/\./g, '').replace(',', '.');
  else if (limpio.includes(',')) limpio = limpio.replace(',', '.');
  const n = Number(limpio);
  if (!Number.isFinite(n) || n < 0 || n > 1e6) return null;
  return Math.round(n * 1000) / 1000;
}

function tituloListaSeguro(valor) {
  const titulo = String(valor || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return titulo || 'Lista de materiales';
}

function bomDeProducto(bom, producto) {
  const variante = idDe(bom.product_id);
  if (variante) return variante === producto.odooId;
  return idDe(bom.product_tmpl_id) === producto.plantillaId;
}

async function leerListasMaterial(producto) {
  const docs = await ListaMaterial.find({ productoId: producto.odooId }).sort({ orden: 1, bomId: 1 }).lean();
  if (!docs.length) return [];
  const uid = await sesion();
  const ids = docs.map((doc) => doc.bomId);
  const boms = await ejecutar(uid, 'mrp.bom', 'search_read', [[['id', 'in', ids]]], {
    fields: ['id', 'code', 'bom_line_ids', 'product_id', 'product_tmpl_id'],
    context: IDIOMA,
  });
  const vigentes = new Map(boms.filter((bom) => bomDeProducto(bom, producto)).map((bom) => [bom.id, bom]));
  const huerfanos = docs.filter((doc) => !vigentes.has(doc.bomId)).map((doc) => doc.bomId);
  if (huerfanos.length) await ListaMaterial.deleteMany({ productoId: producto.odooId, bomId: { $in: huerfanos } });
  const lineaIds = [...vigentes.values()].flatMap((bom) => bom.bom_line_ids || []);
  const lineasOdoo = lineaIds.length
    ? await ejecutar(uid, 'mrp.bom.line', 'read', [lineaIds], {
      fields: ['bom_id', 'product_id', 'product_qty', 'product_uom_id'],
      context: IDIOMA,
    })
    : [];
  const productos = await ProductoStock.find({
    odooId: { $in: [...new Set(lineasOdoo.map((linea) => idDe(linea.product_id)).filter(Boolean))] },
  }).lean();
  const porProducto = new Map(productos.map((item) => [item.odooId, item]));
  const usadoDe = new Map();
  docs.forEach((doc) => {
    (doc.lineas || []).forEach((linea) => usadoDe.set(linea.lineaId, Number(linea.usado) || 0));
  });
  return docs.filter((doc) => vigentes.has(doc.bomId)).map((doc) => {
    const propias = new Set(vigentes.get(doc.bomId).bom_line_ids || []);
    const lineas = lineasOdoo.filter((linea) => propias.has(linea.id)).map((linea) => {
      const productoId = idDe(linea.product_id);
      const local = porProducto.get(productoId);
      return {
        lineaId: linea.id,
        id: productoId,
        nombre: local ? local.nombre : texto(linea.product_id),
        codigo: local ? local.codigo : '',
        unidad: local ? local.unidad : texto(linea.product_uom_id),
        unidadId: idDe(linea.product_uom_id) || (local && local.unidadId) || null,
        porUsar: Number(linea.product_qty) || 0,
        usado: usadoDe.get(linea.id) || 0,
      };
    });
    return { id: doc.bomId, titulo: texto(vigentes.get(doc.bomId).code), lineas };
  });
}

async function guardarListaMaterial(producto, datos) {
  const crudas = Array.isArray(datos.lineas) ? datos.lineas : [];
  const lineas = crudas.map((linea) => ({
    productoId: Number(linea.productoId),
    unidadId: Number(linea.unidadId) || null,
    porUsar: numeroLista(linea.porUsar),
    usado: numeroLista(linea.usado == null || linea.usado === '' ? 0 : linea.usado),
  })).filter((linea) => linea.productoId);
  if (!lineas.length) throw new Error('Agregá al menos un material.');
  if (lineas.some((linea) => linea.productoId === producto.odooId)) {
    throw new Error('El producto no puede ser material de su propia lista.');
  }
  if (lineas.some((linea) => linea.porUsar == null || linea.porUsar <= 0)) {
    throw new Error('Indicá cuánto hay por usar en cada material.');
  }
  if (lineas.some((linea) => linea.usado == null)) throw new Error('La cantidad usada no es válida.');
  if (!producto.plantillaId || !producto.unidadId) throw new Error('Al producto le falta la unidad o la plantilla.');

  const productos = await ProductoStock.find({ odooId: { $in: lineas.map((linea) => linea.productoId) } }).lean();
  const porProducto = new Map(productos.map((item) => [item.odooId, item]));
  lineas.forEach((linea) => {
    const local = porProducto.get(linea.productoId);
    if (!local) throw new Error('Ese material no está en el stock.');
    linea.unidadId = local.unidadId || linea.unidadId;
    if (!linea.unidadId) throw new Error(`A ${local.nombre || 'un material'} le falta la unidad.`);
  });

  const uid = await sesion();
  const titulo = tituloListaSeguro(datos.titulo);
  const comandos = lineas.map((linea) => [0, 0, {
    product_id: linea.productoId,
    product_qty: linea.porUsar,
    product_uom_id: linea.unidadId,
  }]);
  let bomId = Number(datos.bomId) || null;
  let creadoAhora = false;
  if (bomId) {
    const propia = await ListaMaterial.findOne({ bomId, productoId: producto.odooId }).lean();
    if (!propia) throw new Error('Esa lista no es de este producto.');
    await ejecutar(uid, 'mrp.bom', 'write', [[bomId], {
      code: titulo,
      bom_line_ids: [[5, 0, 0], ...comandos],
    }], { context: IDIOMA });
  } else {
    const creado = await ejecutar(uid, 'mrp.bom', 'create', [{
      product_tmpl_id: producto.plantillaId,
      product_id: producto.odooId,
      product_qty: 1,
      product_uom_id: producto.unidadId,
      type: 'normal',
      code: titulo,
      bom_line_ids: comandos,
    }], { context: IDIOMA });
    bomId = idCreado(creado);
    creadoAhora = true;
  }

  try {
    const odooLineas = await ejecutar(uid, 'mrp.bom.line', 'search_read', [[['bom_id', '=', bomId]]], {
      fields: ['product_id'],
      order: 'id asc',
      context: IDIOMA,
    });
    const pendientes = lineas.map((linea) => ({ productoId: linea.productoId, usado: linea.usado }));
    const guardadas = odooLineas.map((fila) => {
      const productoId = idDe(fila.product_id);
      const idx = pendientes.findIndex((linea) => linea.productoId === productoId);
      const origen = idx >= 0 ? pendientes.splice(idx, 1)[0] : null;
      return { lineaId: fila.id, productoId, usado: origen ? origen.usado : 0 };
    });
    if (creadoAhora) {
      const ultima = await ListaMaterial.findOne({ productoId: producto.odooId }).sort({ orden: -1 }).lean();
      await ListaMaterial.create({
        bomId,
        productoId: producto.odooId,
        orden: ultima ? ultima.orden + 1 : 1,
        lineas: guardadas,
      });
    } else {
      await ListaMaterial.updateOne({ bomId, productoId: producto.odooId }, { $set: { lineas: guardadas } });
    }
    const titulos = Array.isArray(datos.titulos) ? datos.titulos : [];
    for (const item of titulos) {
      const id = Number(item.bomId);
      if (!id || id === bomId) continue;
      const propia = await ListaMaterial.findOne({ bomId: id, productoId: producto.odooId }).lean();
      if (!propia) continue;
      await ejecutar(uid, 'mrp.bom', 'write', [[id], { code: tituloListaSeguro(item.titulo) }], { context: IDIOMA });
    }
  } catch (err) {
    if (creadoAhora) {
      try { await ejecutar(uid, 'mrp.bom', 'unlink', [[bomId]], { context: IDIOMA }); } catch (error) { /* la lista no llegó a quedar */ }
    }
    throw err;
  }
  return bomId;
}

function redondearStock(valor) {
  return Math.round((Number(valor) || 0) * 1000) / 1000;
}

function reservasDe(docs) {
  const cantidades = new Map();
  docs.forEach((doc) => {
    (doc.lineas || []).forEach((linea) => {
      const id = Number(linea.productoId);
      const cant = Number(linea.entregada) || 0;
      if (!id || !cant) return;
      cantidades.set(id, redondearStock((cantidades.get(id) || 0) + cant));
    });
  });
  return cantidades;
}

async function descontarExistencia(cantidades) {
  const ids = [...cantidades.keys()].filter((id) => Math.abs(cantidades.get(id) || 0) > 0.0001);
  if (!ids.length) return;
  const productos = await ProductoStock.find({ odooId: { $in: ids } }).select('odooId existencia bases').lean();
  const ops = [];
  productos.forEach((producto) => {
    const cant = cantidades.get(producto.odooId) || 0;
    if (Math.abs(cant) <= 0.0001) return;
    const bases = (producto.bases || []).map((base) => ({
      almacenId: base.almacenId,
      almacen: base.almacen || '',
      cantidad: Number(base.cantidad) || 0,
    }));
    let existencia;
    if (bases.length) {
      if (cant < 0) {
        const destino = [...bases].sort((a, b) => b.cantidad - a.cantidad)[0];
        destino.cantidad = redondearStock(destino.cantidad - cant);
      } else {
        let falta = cant;
        const orden = [...bases].sort((a, b) => b.cantidad - a.cantidad);
        orden.forEach((base) => {
          if (falta <= 0.0001) return;
          const toma = Math.min(Math.max(base.cantidad, 0), falta);
          base.cantidad = redondearStock(base.cantidad - toma);
          falta = redondearStock(falta - toma);
        });
        if (falta > 0.0001) orden[0].cantidad = redondearStock(orden[0].cantidad - falta);
      }
      existencia = redondearStock(bases.reduce((suma, base) => suma + base.cantidad, 0));
    } else {
      existencia = redondearStock((Number(producto.existencia) || 0) - cant);
    }
    ops.push({
      updateOne: {
        filter: { odooId: producto.odooId },
        update: { $set: { existencia, bases } },
      },
    });
  });
  if (ops.length) await ProductoStock.bulkWrite(ops);
}

async function aplicarEntregasProduccionPendientes() {
  const docs = await OrdenAlmacenProduccion.find({ descontado: { $ne: true } }).select('lineas').lean();
  if (!docs.length) return;
  await descontarExistencia(reservasDe(docs));
  await OrdenAlmacenProduccion.updateMany({ _id: { $in: docs.map((doc) => doc._id) } }, { $set: { descontado: true } });
}

async function reaplicarEntregasProduccion() {
  const docs = await OrdenAlmacenProduccion.find().select('lineas').lean();
  if (!docs.length) return;
  await descontarExistencia(reservasDe(docs));
  await OrdenAlmacenProduccion.updateMany({ _id: { $in: docs.map((doc) => doc._id) } }, { $set: { descontado: true } });
}

module.exports = {
  sincronizarStock,
  aplicarEntregasProduccionPendientes,
  asegurarStock,
  almacenes,
  buscarProductos,
  buscarContactos,
  crearOperacion,
  opcionesProducto,
  leerFichaProducto,
  guardarProducto,
  leerListasMaterial,
  guardarListaMaterial,
  datosProducto,
  guardarAjustesLista,
  resumenMovimientos,
  filtroTexto,
  dia,
  cantidad,
  etiquetaEstado,
};
