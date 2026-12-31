const { sesion, ejecutar, texto } = require('./odoo');
const { fold, termRegex, termRegexInicio, terminosBusqueda, terminosSugerencia, coincideBusqueda } = require('./texto');
const { parsePrecio, formatDia, ivaDe } = require('./format');
const Almacen = require('../models/Almacen');
const ProductoStock = require('../models/ProductoStock');
const OperacionStock = require('../models/OperacionStock');
const ListaMaterial = require('../models/ListaMaterial');
const OrdenManufactura = require('../models/OrdenManufactura');
const OrdenVenta = require('../models/OrdenVenta');
const OrdenEntrega = require('../models/OrdenEntrega');
const OrdenCompra = require('../models/OrdenCompra');
const OrdenAlmacenProduccion = require('../models/OrdenAlmacenProduccion');
const Ajuste = require('../models/Ajuste');

const IDIOMA = { lang: 'es_419' };
const CONTEXTO_INVENTARIO = { inventory_mode: true, lang: 'es_419' };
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

function opdfInicial(nombre) {
  const n = String(nombre || '').trim().toLocaleLowerCase('es-AR');
  if (n.startsWith('matriz') || n.startsWith('camisa de rolos') || n.startsWith('camisa rolo')) return 'stk';
  return 'fap';
}

async function asegurarOpdfInicial() {
  const clave = 'opdfInicial';
  const hecho = await Ajuste.findOne({ clave }).select('_id').lean();
  if (hecho) return { aplicado: false };
  const productos = await ProductoStock.find({}).select('odooId nombre').lean();
  const ops = productos.map((producto) => ({
    updateOne: {
      filter: { odooId: producto.odooId },
      update: {
        $set: {
          opdf: opdfInicial(producto.nombre),
          ...(opdfInicial(producto.nombre) === 'stk' ? { fap: false } : {}),
        },
      },
    },
  }));
  for (let i = 0; i < ops.length; i += 400) {
    await ProductoStock.bulkWrite(ops.slice(i, i + 400), { ordered: false });
  }
  await Ajuste.updateOne({ clave }, { $set: { valor: '1' } }, { upsert: true });
  const stk = productos.filter((producto) => opdfInicial(producto.nombre) === 'stk').length;
  return { aplicado: true, total: productos.length, stk, fap: productos.length - stk };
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
  const redondo = Math.round(n * 1000) / 1000;
  const entero = Math.round(redondo);
  if (Math.abs(redondo - entero) < 0.0005) {
    return entero.toLocaleString('es-AR', { maximumFractionDigits: 0 });
  }
  return redondo.toLocaleString('es-AR', { maximumFractionDigits: 3 });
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

function lineaDeMove(move) {
  const producto = texto(move.product_id);
  const codigo = producto.match(/^\[([^\]]+)\]/)?.[1] || '';
  const pedido = Math.round((Number(move.product_uom_qty) || 0) * 1000) / 1000;
  const procesada = Math.round((Number(move.quantity) || 0) * 1000) / 1000;
  const recibida = move.state === 'done' ? procesada : 0;
  return {
    moveId: Number(move.id) || null,
    productoId: idDe(move.product_id),
    codigo,
    producto: codigo ? producto.replace(/^\[[^\]]+\]\s*/, '') : producto,
    pedido,
    recibida,
    cantidad: move.state === 'done' ? recibida : pedido,
    unidad: texto(move.product_uom) || '',
  };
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
            codigoFold: fold(codigo),
            nombreFold: fold(nombre),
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
          $setOnInsert: { fap: false, stk: true, rv: true, opdf: opdfInicial(nombre), iva: 21 },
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
      'picking_id', 'product_id', 'product_uom_qty', 'quantity', 'state', 'product_uom',
    ]);
    moves.forEach((move) => {
      const pickingId = idDe(move.picking_id);
      if (!lineasPorPicking.has(pickingId)) lineasPorPicking.set(pickingId, []);
      lineasPorPicking.get(pickingId).push(lineaDeMove(move));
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

function filtroProducto(q, extra) {
  const filtro = { activo: { $ne: false }, ...extra };
  const partes = terminosBusqueda(q).map((termino) => {
    if (termino.prefijo) {
      const rx = termRegexInicio(termino);
      return { $or: [{ codigoFold: rx }, { nombreFold: rx }] };
    }
    return { texto: termRegex(termino) };
  });
  if (partes.length) filtro.$and = partes;
  return filtro;
}

async function asegurarFoldProductos() {
  const faltan = await ProductoStock.find({ nombreFold: { $exists: false } }).select('codigo nombre').lean();
  if (!faltan.length) return;
  const ops = faltan.map((producto) => ({
    updateOne: {
      filter: { _id: producto._id },
      update: { $set: { codigoFold: fold(producto.codigo), nombreFold: fold(producto.nombre) } },
    },
  }));
  for (let i = 0; i < ops.length; i += 400) {
    await ProductoStock.bulkWrite(ops.slice(i, i + 400), { ordered: false });
  }
}

async function asegurarStock() {
  const hay = await Almacen.exists({});
  if (!hay) await sincronizarStock();
  await asegurarFoldProductos();
}

async function almacenes() {
  return Almacen.find({}).sort({ codigo: 1 }).lean();
}

function ordenarSugerencias(filas, q, terminos) {
  const principal = terminos && (terminos.find((termino) => termino.prefijo) || terminos[0]);
  const clave = fold(principal ? principal.texto : q);
  return filas.slice().sort((a, b) => {
    const pa = fold(a.codigo).startsWith(clave) || fold(a.nombre).startsWith(clave) ? 0 : 1;
    const pb = fold(b.codigo).startsWith(clave) || fold(b.nombre).startsWith(clave) ? 0 : 1;
    if (pa !== pb) return pa - pb;
    return String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es', { sensitivity: 'base' });
  });
}

async function buscarProductos(q) {
  await asegurarFoldProductos();
  const crudo = String(q || '').trim();
  if (!crudo) return [];
  const campos = 'odooId codigo nombre unidad unidadId existencia fap stk rv opdf';
  const terminos = terminosSugerencia(crudo);
  if (terminos) {
    const filas = await ProductoStock.find(filtroProducto(crudo, {}))
      .sort({ codigo: 1, nombre: 1 })
      .limit(40)
      .select(campos)
      .lean();
    return ordenarSugerencias(filas, crudo, terminos).slice(0, 12);
  }
  const inicio = termRegexInicio({ texto: crudo });
  const prefijo = await ProductoStock.find({
    activo: { $ne: false },
    $or: [{ codigoFold: inicio }, { nombreFold: inicio }],
  })
    .sort({ codigo: 1, nombre: 1 })
    .limit(12)
    .select(campos)
    .lean();
  if (prefijo.length >= 12) return prefijo;
  const resto = await ProductoStock.find({
    ...filtroProducto(crudo, {}),
    odooId: { $nin: prefijo.map((fila) => fila.odooId) },
  })
    .sort({ codigo: 1, nombre: 1 })
    .limit(12 - prefijo.length)
    .select(campos)
    .lean();
  return prefijo.concat(resto);
}

async function buscarContactos(q, tipo) {
  const terminos = terminosSugerencia(q);
  const termino = terminos
    ? ((terminos.find((item) => item.prefijo) || terminos[0] || {}).texto || '')
    : String(q || '').trim();
  if (termino.length < 2) return [];
  const uid = await sesion();
  const principal = terminos && (terminos.find((item) => item.prefijo) || terminos[0]);
  const dominio = principal && principal.prefijo
    ? [['name', '=ilike', `${termino}%`]]
    : [['name', 'ilike', termino]];
  if (tipo === 'outgoing') dominio.push(['customer_rank', '>', 0]);
  else dominio.push(['supplier_rank', '>', 0]);
  const filas = await ejecutar(uid, 'res.partner', 'search_read', [dominio], {
    fields: ['name'],
    limit: terminos ? 40 : 12,
    context: IDIOMA,
  });
  return filas
    .filter((fila) => !terminos || coincideBusqueda(texto(fila.name), terminos))
    .slice(0, 12)
    .map((fila) => ({ id: fila.id, nombre: texto(fila.name) }));
}

async function crearOperacion({ tipo, almacenId, contactoId, origen, lineas, validar = true, ventaId = null }) {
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
    if (Number(linea.lineaVentaId)) move.sale_line_id = Number(linea.lineaVentaId);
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
  if (Number(ventaId)) valores.sale_id = Number(ventaId);

  let creado;
  try {
    creado = await ejecutar(uid, 'stock.picking', 'create', [valores], { context: IDIOMA });
  } catch (err) {
    if (!valores.sale_id && !lineas.some((linea) => Number(linea.lineaVentaId))) throw err;
    delete valores.sale_id;
    valores.move_ids = valores.move_ids.map((comando) => {
      const move = { ...comando[2] };
      delete move.sale_line_id;
      return [0, 0, move];
    });
    creado = await ejecutar(uid, 'stock.picking', 'create', [valores], { context: IDIOMA });
  }
  const pickingId = idCreado(creado);
  let aviso = '';
  try {
    await ejecutar(uid, 'stock.picking', 'action_confirm', [[pickingId]], { context: IDIOMA });
    if (validar) {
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

async function cerrarAsistente(uid, resultado) {
  let actual = resultado;
  for (let i = 0; i < 3; i += 1) {
    if (!actual || typeof actual !== 'object' || !actual.res_model || !actual.res_id) return actual;
    const modelo = actual.res_model;
    if (modelo !== 'stock.backorder.confirmation' && modelo !== 'stock.immediate.transfer') return actual;
    actual = await ejecutar(uid, modelo, 'process', [[actual.res_id]], { context: IDIOMA });
  }
  return actual;
}

async function guardarRecepcionLocal(uid, pickingId) {
  const [picking] = await ejecutar(uid, 'stock.picking', 'read', [[pickingId]], {
    fields: ['name', 'partner_id', 'picking_type_id', 'picking_type_code', 'state', 'origin', 'scheduled_date', 'date_done'],
    context: IDIOMA,
  });
  if (!picking) return null;
  const codigo = texto(picking.picking_type_code);
  if (codigo !== 'incoming' && codigo !== 'outgoing') return null;
  const moves = await leerTodo(uid, 'stock.move', [['picking_id', '=', pickingId], ['state', '!=', 'cancel']], [
    'product_id', 'product_uom_qty', 'quantity', 'state', 'product_uom',
  ]);
  const previa = await OperacionStock.findOne({ odooId: pickingId }).select('almacenId almacen').lean();
  let almacenId = previa ? previa.almacenId : null;
  let almacen = previa ? previa.almacen : '';
  if (!almacenId) {
    const tipoId = idDe(picking.picking_type_id);
    if (tipoId) {
      const [tipo] = await ejecutar(uid, 'stock.picking.type', 'read', [[tipoId]], {
        fields: ['warehouse_id'],
        context: IDIOMA,
      });
      almacenId = idDe(tipo && tipo.warehouse_id);
      if (almacenId) {
        const deposito = await Almacen.findOne({ odooId: almacenId }).select('codigo nombre').lean();
        almacen = deposito ? (deposito.codigo || deposito.nombre || '') : '';
      }
    }
  }
  const numero = texto(picking.name);
  const contacto = texto(picking.partner_id);
  const origen = texto(picking.origin);
  const doc = {
    tipo: codigo,
    numero,
    contacto,
    contactoId: idDe(picking.partner_id),
    almacenId,
    almacen,
    origen,
    estado: texto(picking.state),
    fecha: texto(picking.date_done) || texto(picking.scheduled_date),
    lineas: moves.map(lineaDeMove),
    activo: true,
    texto: fold([numero, contacto, origen, almacen].join(' ')),
  };
  await OperacionStock.updateOne({ odooId: pickingId }, { $set: doc }, { upsert: true });
  return OperacionStock.findOne({ odooId: pickingId }).lean();
}

async function actualizarExistencia(productoIds) {
  const ids = [...new Set((productoIds || []).map((id) => Number(id)).filter(Boolean))];
  if (!ids.length) return;
  const uid = await sesion();
  const quants = await leerTodo(uid, 'stock.quant', [
    ['product_id', 'in', ids],
    ['location_id.usage', '=', 'internal'],
  ], ['product_id', 'location_id', 'quantity']);
  const ubicacionesId = [...new Set(quants.map((quant) => idDe(quant.location_id)).filter(Boolean))];
  const ubicaciones = ubicacionesId.length
    ? await leerTodo(uid, 'stock.location', [['id', 'in', ubicacionesId]], ['warehouse_id'])
    : [];
  const almacenDeUbicacion = new Map();
  ubicaciones.forEach((ubicacion) => {
    const almacenId = idDe(ubicacion.warehouse_id);
    if (almacenId) almacenDeUbicacion.set(ubicacion.id, almacenId);
  });
  const almacenesLocal = await Almacen.find({}).select('odooId codigo nombre').lean();
  const porAlmacen = new Map(almacenesLocal.map((almacen) => [almacen.odooId, almacen]));
  const basesPorProducto = new Map(ids.map((id) => [id, new Map()]));
  quants.forEach((quant) => {
    const productoId = idDe(quant.product_id);
    const almacenId = almacenDeUbicacion.get(idDe(quant.location_id));
    if (!productoId || !almacenId || !basesPorProducto.has(productoId)) return;
    const bases = basesPorProducto.get(productoId);
    bases.set(almacenId, (bases.get(almacenId) || 0) + (Number(quant.quantity) || 0));
  });
  const ops = [...basesPorProducto.entries()].map(([productoId, basesMap]) => {
    const bases = [...basesMap.entries()].map(([almacenId, cantidadBase]) => ({
      almacenId,
      almacen: (porAlmacen.get(almacenId) || {}).codigo || (porAlmacen.get(almacenId) || {}).nombre || '',
      cantidad: cantidadBase,
    }));
    const existencia = bases.reduce((suma, base) => suma + base.cantidad, 0);
    return {
      updateOne: {
        filter: { odooId: productoId },
        update: { $set: { bases, existencia } },
      },
    };
  });
  if (ops.length) await guardarLote(ProductoStock, ops);
}

async function reflejarRecepcion(pickingId) {
  const uid = await sesion();
  const ids = [Number(pickingId)].filter(Boolean);
  for (const campo of ['backorder_id', 'return_id']) {
    try {
      const relacionados = await ejecutar(uid, 'stock.picking', 'search_read', [[[campo, '=', ids[0]]]], {
        fields: ['id'],
        context: IDIOMA,
      });
      (relacionados || []).forEach((fila) => ids.push(Number(fila.id)));
    } catch (err) { /* el campo puede no estar en esta versión de Odoo */ }
  }
  const docs = [];
  for (const id of [...new Set(ids)]) {
    const doc = await guardarRecepcionLocal(uid, id);
    if (doc) docs.push(doc);
  }
  const productos = docs.flatMap((doc) => (doc.lineas || []).map((linea) => linea.productoId));
  await actualizarExistencia(productos);
  return docs.find((doc) => doc.odooId === ids[0]) || null;
}

function pedidasDe(body) {
  const ids = [].concat((body && body.moveId) || []);
  const cantidades = [].concat((body && body.cantidad) || []);
  const pedidas = {};
  ids.forEach((id, i) => {
    const moveId = Number(id);
    if (!moveId) return;
    const qty = numeroLista(cantidades[i]);
    if (qty == null) throw new Error('La cantidad no es válida.');
    pedidas[moveId] = qty;
  });
  if (!Object.keys(pedidas).length) throw new Error('Esta operación no tiene líneas para modificar.');
  return pedidas;
}

function textosOperacion(codigo) {
  const entrega = codigo === 'outgoing';
  return {
    falta: entrega ? 'La entrega no existe.' : 'La recepción no existe.',
    cerrada: entrega ? 'Esta entrega ya no se puede aceptar.' : 'Esta recepción ya no se puede aceptar.',
    cantidad: entrega ? 'Indicá la cantidad entregada.' : 'Indicá la cantidad recibida.',
    tope: entrega ? 'La cantidad entregada no puede superar lo pedido.' : 'La cantidad recibida no puede superar lo pedido.',
    hecha: entrega ? 'Solo se puede devolver una entrega hecha.' : 'Solo se puede devolver una recepción hecha.',
    devuelve: entrega ? 'No se puede devolver más de lo entregado.' : 'No se puede devolver más de lo recibido.',
  };
}

async function aceptarOperacion(pickingId, body, codigo) {
  const textos = textosOperacion(codigo);
  const pedidas = pedidasDe(body);
  const id = Number(pickingId);
  if (!id) throw new Error(textos.falta);
  const uid = await sesion();
  const [picking] = await ejecutar(uid, 'stock.picking', 'read', [[id]], {
    fields: ['state', 'picking_type_code'],
    context: IDIOMA,
  });
  if (!picking || picking.picking_type_code !== codigo) throw new Error(textos.falta);
  if (picking.state === 'done' || picking.state === 'cancel') throw new Error(textos.cerrada);
  if (picking.state === 'draft') {
    await ejecutar(uid, 'stock.picking', 'action_confirm', [[id]], { context: IDIOMA });
  }
  const moves = await leerTodo(uid, 'stock.move', [['picking_id', '=', id], ['state', '!=', 'cancel']], [
    'product_uom_qty', 'state',
  ]);
  let alguna = false;
  for (const move of moves) {
    if (!Object.prototype.hasOwnProperty.call(pedidas, move.id)) continue;
    const qty = pedidas[move.id];
    const tope = Number(move.product_uom_qty) || 0;
    if (qty == null || qty < 0) throw new Error(textos.cantidad);
    if (qty - tope > 0.0001) throw new Error(textos.tope);
    if (qty > 0.0001) alguna = true;
    await ejecutar(uid, 'stock.move', 'write', [[move.id], {
      quantity: qty,
      picked: qty > 0.0001,
    }], { context: IDIOMA });
  }
  if (!alguna) throw new Error(textos.cantidad);
  const resultado = await ejecutar(uid, 'stock.picking', 'button_validate', [[id]], { context: IDIOMA });
  await cerrarAsistente(uid, resultado);
  return reflejarRecepcion(id);
}

async function devolverOperacion(pickingId, body, codigo) {
  const textos = textosOperacion(codigo);
  const pedidas = pedidasDe(body);
  const id = Number(pickingId);
  if (!id) throw new Error(textos.falta);
  const uid = await sesion();
  const [picking] = await ejecutar(uid, 'stock.picking', 'read', [[id]], {
    fields: ['state', 'picking_type_code'],
    context: IDIOMA,
  });
  if (!picking || picking.picking_type_code !== codigo) throw new Error(textos.falta);
  if (picking.state !== 'done') throw new Error(textos.hecha);
  const moves = await leerTodo(uid, 'stock.move', [['picking_id', '=', id], ['state', '=', 'done']], [
    'product_id', 'quantity',
  ]);
  const lineas = [];
  for (const move of moves) {
    if (!Object.prototype.hasOwnProperty.call(pedidas, move.id)) continue;
    const qty = pedidas[move.id];
    const tope = Number(move.quantity) || 0;
    if (qty == null || qty < 0) throw new Error('Indicá la cantidad a devolver.');
    if (qty - tope > 0.0001) throw new Error(textos.devuelve);
    if (qty <= 0.0001) continue;
    lineas.push([0, 0, {
      product_id: idDe(move.product_id),
      move_id: move.id,
      quantity: qty,
    }]);
  }
  if (!lineas.length) throw new Error('Indicá la cantidad a devolver.');
  const contexto = { ...IDIOMA, active_id: id, active_ids: [id], active_model: 'stock.picking' };
  const wizardId = idCreado(await ejecutar(uid, 'stock.return.picking', 'create', [{
    picking_id: id,
    product_return_moves: lineas,
  }], { context: contexto }));
  if (!wizardId) throw new Error('No se pudo armar la devolución.');
  let accion;
  try {
    accion = await ejecutar(uid, 'stock.return.picking', 'action_create_returns', [[wizardId]], { context: contexto });
  } catch (err) {
    accion = await ejecutar(uid, 'stock.return.picking', 'create_returns', [[wizardId]], { context: contexto });
  }
  const nuevoId = Number(accion && accion.res_id) || null;
  if (nuevoId) {
    const [nuevo] = await ejecutar(uid, 'stock.picking', 'read', [[nuevoId]], { fields: ['state'], context: IDIOMA });
    if (nuevo && nuevo.state !== 'done' && nuevo.state !== 'cancel') {
      const validado = await ejecutar(uid, 'stock.picking', 'button_validate', [[nuevoId]], { context: IDIOMA });
      await cerrarAsistente(uid, validado);
    }
  }
  return reflejarRecepcion(id);
}

function aceptarRecepcion(pickingId, body) {
  return aceptarOperacion(pickingId, body, 'incoming');
}

function devolverRecepcion(pickingId, body) {
  return devolverOperacion(pickingId, body, 'incoming');
}

function aceptarEntrega(pickingId, body) {
  return aceptarOperacion(pickingId, body, 'outgoing');
}

function devolverEntrega(pickingId, body) {
  return devolverOperacion(pickingId, body, 'outgoing');
}

async function prepararOperacion(pickingId, tipo) {
  const id = Number(pickingId);
  if (!id) return null;
  try {
    const doc = await reflejarRecepcion(id);
    if (doc && doc.tipo !== tipo) return null;
    return doc;
  } catch (err) {
    const local = await OperacionStock.findOne({ odooId: id, tipo, activo: { $ne: false } }).lean();
    if (!local) throw err;
    local.odooError = err.message || 'No se pudieron leer las cantidades en Odoo.';
    return local;
  }
}

function prepararRecepcion(pickingId) {
  return prepararOperacion(pickingId, 'incoming');
}

function prepararEntrega(pickingId) {
  return prepararOperacion(pickingId, 'outgoing');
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
    iva: ivaDe(body.iva),
    marcas: body.marcas === '1' ? marcasProducto(body.fap === '1', body.stk === '1', body.rv === '1', body.opdf) : null,
  };
}

function marcasProducto(fap, stk, rv, opdf) {
  const marcas = {
    fap: Boolean(fap),
    stk: Boolean(stk),
    rv: Boolean(rv),
    opdf: opdf === 'stk' || opdf === 'rv' ? opdf : 'fap',
  };
  if (marcas.stk && !marcas.fap && !marcas.rv) {
    throw new Error('Se necesita marcar algo más.');
  }
  return marcas;
}

function marcaActiva(valor) {
  return valor !== false;
}

async function aplicarInventario(uid, quantId, cantidadNueva) {
  await ejecutar(uid, 'stock.quant', 'write', [[quantId], { inventory_quantity: cantidadNueva }], { context: CONTEXTO_INVENTARIO });
  await ejecutar(uid, 'stock.quant', 'action_apply_inventory', [[quantId]], { context: CONTEXTO_INVENTARIO });
}

async function ubicacionStock(uid) {
  const almacen = await Almacen.findOne({ recepcionDestinoId: { $ne: null } }).select('recepcionDestinoId').lean();
  if (almacen && almacen.recepcionDestinoId) return almacen.recepcionDestinoId;
  const filas = await ejecutar(uid, 'stock.location', 'search_read', [[['usage', '=', 'internal']]], {
    fields: ['id'],
    limit: 1,
    order: 'id asc',
    context: IDIOMA,
  });
  if (!filas.length) throw new Error('No hay una ubicación interna para cargar la existencia.');
  return filas[0].id;
}

async function ajustarExistenciaOdoo(productoId, delta) {
  const id = Number(productoId);
  const cambio = redondearStock(delta);
  if (!id) throw new Error('Hay un producto inválido.');
  if (Math.abs(cambio) <= 0.0001) return null;
  const uid = await sesion();
  const quants = await ejecutar(uid, 'stock.quant', 'search_read', [[
    ['product_id', '=', id],
    ['location_id.usage', '=', 'internal'],
  ]], {
    fields: ['quantity'],
    limit: 80,
    context: IDIOMA,
  });
  const actual = redondearStock((quants || []).reduce((suma, quant) => suma + (Number(quant.quantity) || 0), 0));
  const objetivo = redondearStock(actual + cambio);
  if (objetivo < -0.0001) {
    const producto = await ProductoStock.findOne({ odooId: id }).select('nombre').lean();
    throw new Error(`No hay existencia suficiente de ${producto && producto.nombre ? producto.nombre : 'ese producto'}.`);
  }
  await fijarExistencia(id, Math.max(0, objetivo));
  return { antes: actual, despues: Math.max(0, objetivo) };
}

async function fijarExistencia(productoId, objetivo) {
  const id = Number(productoId);
  if (!id) throw new Error('Hay un producto inválido.');
  const uid = await sesion();
  const quants = await ejecutar(uid, 'stock.quant', 'search_read', [[
    ['product_id', '=', id],
    ['location_id.usage', '=', 'internal'],
  ]], {
    fields: ['quantity', 'location_id'],
    limit: 80,
    context: IDIOMA,
  });
  const lista = (quants || []).map((quant) => ({
    id: quant.id,
    quantity: Number(quant.quantity) || 0,
  }));
  const actual = Math.round(lista.reduce((suma, quant) => suma + quant.quantity, 0) * 1000) / 1000;
  if (Math.abs(actual - objetivo) > 0.0001) {
    if (!lista.length) {
      const locationId = await ubicacionStock(uid);
      const creado = await ejecutar(uid, 'stock.quant', 'create', [[{
        product_id: id,
        location_id: locationId,
        inventory_quantity: objetivo,
      }]], { context: CONTEXTO_INVENTARIO });
      const quantId = Array.isArray(creado) ? creado[0] : creado;
      await ejecutar(uid, 'stock.quant', 'action_apply_inventory', [[quantId]], { context: CONTEXTO_INVENTARIO });
    } else {
      const ordenados = lista.slice().sort((a, b) => b.quantity - a.quantity);
      let delta = Math.round((objetivo - actual) * 1000) / 1000;
      for (let i = 0; i < ordenados.length && Math.abs(delta) > 0.0001; i += 1) {
        const quant = ordenados[i];
        const nueva = Math.max(0, Math.round((quant.quantity + delta) * 1000) / 1000);
        const aplicado = Math.round((nueva - quant.quantity) * 1000) / 1000;
        if (Math.abs(aplicado) <= 0.0001) continue;
        await aplicarInventario(uid, quant.id, nueva);
        quant.quantity = nueva;
        delta = Math.round((delta - aplicado) * 1000) / 1000;
      }
      if (delta > 0.0001) {
        const quant = ordenados[0];
        await aplicarInventario(uid, quant.id, Math.round((quant.quantity + delta) * 1000) / 1000);
      }
    }
  }
  await actualizarExistencia([id]);
  return objetivo;
}

async function guardarAjustesLista(cambios, opciones) {
  const puedeExistencia = Boolean(opciones && opciones.puedeExistencia);
  const lista = [].concat(cambios || []).slice(0, 80);
  const ops = [];
  const existencias = [];
  for (const cambio of lista) {
    const id = Number(cambio && cambio.id);
    if (!id) throw new Error('Hay un producto inválido.');
    const update = {};
    ['importacion', 'fap', 'stk', 'rv'].forEach((campo) => {
      if (Object.prototype.hasOwnProperty.call(cambio, campo)) update[campo] = Boolean(cambio[campo]);
    });
    if (Object.prototype.hasOwnProperty.call(cambio, 'opdf')) {
      const opdf = String(cambio.opdf || '');
      if (opdf !== 'fap' && opdf !== 'stk' && opdf !== 'rv') throw new Error('La opción por defecto tiene que ser FAP, STK o RV.');
      update.opdf = opdf;
    }
    if (Object.prototype.hasOwnProperty.call(cambio, 'minReposicion')) {
      update.minReposicion = cantidadOpcional(cambio.minReposicion, 'La cantidad mínima para reposición');
    }
    if (Object.prototype.hasOwnProperty.call(cambio, 'existencia')) {
      if (!puedeExistencia) {
        const error = new Error('Solo un administrador puede modificar la existencia.');
        error.status = 403;
        throw error;
      }
      existencias.push({ id, cantidad: cantidadOpcional(cambio.existencia, 'La existencia') });
      if (existencias[existencias.length - 1].cantidad == null) throw new Error('La existencia no es válida.');
    }
    if (!Object.keys(update).length) continue;
    if (['fap', 'stk', 'rv'].some((campo) => Object.prototype.hasOwnProperty.call(update, campo))) {
      const actual = await ProductoStock.findOne({ odooId: id }).select('fap stk rv').lean();
      const fap = Object.prototype.hasOwnProperty.call(update, 'fap') ? update.fap : marcaActiva(actual && actual.fap);
      const stk = Object.prototype.hasOwnProperty.call(update, 'stk') ? update.stk : marcaActiva(actual && actual.stk);
      const rv = Object.prototype.hasOwnProperty.call(update, 'rv') ? update.rv : marcaActiva(actual && actual.rv);
      if (stk && !fap && !rv) throw new Error('Se necesita marcar algo más.');
    }
    ops.push({ updateOne: { filter: { odooId: id }, update: { $set: update } } });
  }
  let guardados = 0;
  if (ops.length) {
    const resultado = await ProductoStock.bulkWrite(ops);
    guardados += resultado.modifiedCount || ops.length;
  }
  for (const item of existencias) {
    await fijarExistencia(item.id, item.cantidad);
    guardados += 1;
  }
  return { guardados };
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
        codigoFold: fold(ficha.codigo),
        nombreFold: fold(ficha.nombre),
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
      $setOnInsert: { existencia: 0, bases: [], fap: false, stk: true, rv: true, opdf: opdfInicial(ficha.nombre), iva: 21 },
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
  const local = {
    minReposicion: datos.minReposicion,
    importacion: Boolean(datos.importacion),
    iva: datos.iva,
  };
  if (datos.marcas) {
    local.fap = Boolean(datos.marcas.fap);
    local.stk = Boolean(datos.marcas.stk);
    local.rv = Boolean(datos.marcas.rv);
    local.opdf = datos.marcas.opdf === 'stk' || datos.marcas.opdf === 'rv' ? datos.marcas.opdf : 'fap';
  }
  await ProductoStock.updateOne({ odooId: ficha.odooId }, { $set: local });
  ficha.minReposicion = datos.minReposicion;
  ficha.importacion = Boolean(datos.importacion);
  ficha.iva = datos.iva;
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

async function asegurarNumerosListas() {
  const faltan = await ListaMaterial.find({
    $or: [{ numero: { $exists: false } }, { numero: null }],
  }).sort({ orden: 1, bomId: 1 }).select('_id').lean();
  if (!faltan.length) return;
  const ultima = await ListaMaterial.findOne({ numero: { $gt: 0 } }).sort({ numero: -1 }).select('numero').lean();
  let n = ultima && ultima.numero ? ultima.numero : 0;
  await ListaMaterial.bulkWrite(faltan.map((doc) => ({
    updateOne: {
      filter: { _id: doc._id, $or: [{ numero: { $exists: false } }, { numero: null }] },
      update: { $set: { numero: ++n } },
    },
  })));
}

async function siguienteNumeroLista() {
  await asegurarNumerosListas();
  const ultima = await ListaMaterial.findOne({ numero: { $gt: 0 } }).sort({ numero: -1 }).select('numero').lean();
  return (ultima && ultima.numero ? ultima.numero : 0) + 1;
}

function nombreLista(doc, codigoOdoo) {
  const propio = String((doc && doc.nombre) || '').trim();
  if (propio) return propio;
  return String(codigoOdoo || '').trim();
}

async function usosDeListas(producto, bomIds, unica = false) {
  const usadas = new Set();
  const ids = [...new Set((bomIds || []).map((id) => Number(id)).filter(Boolean))];
  if (!ids.length) return usadas;
  const ordenes = await OrdenManufactura.find({
    $or: [
      { listaElegidaId: { $in: ids } },
      { 'lineasExtra.listaId': { $in: ids } },
      { bomId: { $in: ids } },
    ],
  }).select('listaElegidaId lineasExtra bomId').lean();
  ordenes.forEach((orden) => {
    const elegida = Number(orden.listaElegidaId);
    const propia = Number(orden.bomId);
    if (ids.includes(elegida)) usadas.add(elegida);
    if (ids.includes(propia)) usadas.add(propia);
    (orden.lineasExtra || []).forEach((linea) => {
      const id = Number(linea.listaId);
      if (ids.includes(id)) usadas.add(id);
    });
  });
  if (unica && ids.length === 1) {
    const nombre = String(producto.nombre || '').trim();
    if (nombre) {
      const seguro = nombre.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const implicita = await OrdenManufactura.exists({
        producto: new RegExp(`^${seguro}$`, 'i'),
        $or: [{ listaElegidaId: null }, { listaElegidaId: { $exists: false } }, { listaElegidaId: 0 }],
      });
      if (implicita) usadas.add(ids[0]);
    }
  }
  return usadas;
}

async function leerListasMaterial(producto) {
  await asegurarNumerosListas();
  const docs = await ListaMaterial.find({ productoId: producto.odooId }).sort({ numero: 1, orden: 1, bomId: 1 }).lean();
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
  const vigentesDocs = docs.filter((doc) => vigentes.has(doc.bomId));
  const usadas = await usosDeListas(producto, vigentesDocs.map((doc) => doc.bomId), vigentesDocs.length === 1);
  const sinNombre = vigentesDocs.filter((doc) => !String(doc.nombre || '').trim());
  if (sinNombre.length) {
    await ListaMaterial.bulkWrite(sinNombre.map((doc) => ({
      updateOne: {
        filter: { _id: doc._id, nombre: { $in: ['', null] } },
        update: { $set: { nombre: texto(vigentes.get(doc.bomId).code) || 'Lista de materiales' } },
      },
    })));
  }
  return vigentesDocs.map((doc) => {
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
    const nombre = nombreLista(doc, texto(vigentes.get(doc.bomId).code)) || 'Lista de materiales';
    return {
      id: doc.bomId,
      numero: doc.numero,
      nombre,
      titulo: doc.numero ? `${doc.numero} · ${nombre}` : nombre,
      enUso: usadas.has(doc.bomId),
      lineas,
    };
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
  let numero = null;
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
      numero = await siguienteNumeroLista();
      await ListaMaterial.create({
        bomId,
        numero,
        nombre: titulo,
        productoId: producto.odooId,
        orden: ultima ? ultima.orden + 1 : 1,
        lineas: guardadas,
      });
    } else {
      await ListaMaterial.updateOne({ bomId, productoId: producto.odooId }, { $set: { lineas: guardadas, nombre: titulo } });
      const actual = await ListaMaterial.findOne({ bomId, productoId: producto.odooId }).select('numero').lean();
      numero = actual && actual.numero;
    }
    const titulos = Array.isArray(datos.titulos) ? datos.titulos : [];
    for (const item of titulos) {
      const id = Number(item.bomId);
      if (!id || id === bomId) continue;
      const propia = await ListaMaterial.findOne({ bomId: id, productoId: producto.odooId }).lean();
      if (!propia) continue;
      const nombre = tituloListaSeguro(item.titulo);
      await ListaMaterial.updateOne({ _id: propia._id }, { $set: { nombre } });
      await ejecutar(uid, 'mrp.bom', 'write', [[id], { code: nombre }], { context: IDIOMA });
    }
  } catch (err) {
    if (creadoAhora) {
      try { await ejecutar(uid, 'mrp.bom', 'unlink', [[bomId]], { context: IDIOMA }); } catch (error) { /* la lista no llegó a quedar */ }
    }
    throw err;
  }
  return { id: bomId, numero, nombre: titulo };
}

async function borrarListaMaterial(producto, bomId) {
  const id = Number(bomId);
  if (!id) throw new Error('Esa lista no es de este producto.');
  const doc = await ListaMaterial.findOne({ bomId: id, productoId: producto.odooId }).lean();
  if (!doc) throw new Error('Esa lista no es de este producto.');
  const total = await ListaMaterial.countDocuments({ productoId: producto.odooId });
  const usadas = await usosDeListas(producto, [id], total === 1);
  if (usadas.has(id)) throw new Error('No se puede borrar: la lista está usada en una orden de manufactura.');
  const uid = await sesion();
  await ejecutar(uid, 'mrp.bom', 'unlink', [[id]], { context: IDIOMA });
  await ListaMaterial.deleteOne({ _id: doc._id });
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

async function ingresarExistencia(cantidades) {
  const invertidas = new Map();
  cantidades.forEach((cant, id) => {
    const n = Number(cant) || 0;
    if (n > 0.0001) invertidas.set(id, -n);
  });
  await descontarExistencia(invertidas);
}

async function normalizarEstadosAlmacen() {
  await OrdenAlmacenProduccion.updateMany(
    { estado: { $nin: ['aprobado', 'no-aprobado'] }, descontado: true },
    { $set: { estado: 'aprobado' } }
  );
  await OrdenAlmacenProduccion.updateMany(
    { estado: { $nin: ['aprobado', 'no-aprobado'] } },
    { $set: { estado: 'no-aprobado' } }
  );
}

async function aplicarEntregasProduccionPendientes() {
  await normalizarEstadosAlmacen();
  const docs = await OrdenAlmacenProduccion.find({ descontado: { $ne: true }, estado: 'aprobado' }).select('lineas').lean();
  if (!docs.length) return;
  await descontarExistencia(reservasDe(docs));
  await OrdenAlmacenProduccion.updateMany({ _id: { $in: docs.map((doc) => doc._id) } }, { $set: { descontado: true } });
}

async function reaplicarEntregasProduccion() {
  await normalizarEstadosAlmacen();
  const docs = await OrdenAlmacenProduccion.find({ estado: 'aprobado' }).select('lineas').lean();
  if (!docs.length) return;
  await descontarExistencia(reservasDe(docs));
  await OrdenAlmacenProduccion.updateMany({ _id: { $in: docs.map((doc) => doc._id) } }, { $set: { descontado: true } });
}

function diaTexto(valor) {
  if (!valor) return '';
  if (!(valor instanceof Date)) {
    const m = String(valor).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  }
  return formatDia(valor);
}

function tiempoDe(valor) {
  if (!valor) return 0;
  if (!(valor instanceof Date)) {
    const m = String(valor).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return new Date(`${m[1]}-${m[2]}-${m[3]}T12:00:00Z`).getTime();
  }
  const t = new Date(valor).getTime();
  return Number.isNaN(t) ? 0 : t;
}

function lineasDelProducto(lineas, productoId) {
  return (lineas || []).filter((linea) => !linea.tipo && Number(linea.productoId) === productoId);
}

async function usosDelProducto(producto) {
  const id = Number(producto && producto.odooId);
  if (!id) return { ventas: [], compras: [], manufactura: [] };
  const nombre = String(producto.nombre || '').replace(/\s+/g, ' ').trim();
  const seguro = nombre.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const condiciones = [{ 'listasMaterial.productoId': id }];
  if (nombre) condiciones.push({ producto: new RegExp(`^${seguro}$`, 'i') });
  const [ventas, compras, ordenes] = await Promise.all([
    OrdenVenta.find({ estado: { $ne: 'cancel' }, 'lineas.productoId': id })
      .select('numero cliente fecha moneda lineas.productoId lineas.precio lineas.tipo')
      .lean(),
    OrdenCompra.find({ estado: { $ne: 'cancel' }, 'lineas.productoId': id })
      .select('numero proveedor plazo confirmacion moneda lineas.productoId lineas.precio lineas.cantidad lineas.tipo')
      .lean(),
    OrdenManufactura.find({ $or: condiciones })
      .select('referencia cliente fechaVenta fechaCreacion cantidad')
      .lean(),
  ]);
  const filasVenta = [];
  ventas.forEach((orden) => {
    lineasDelProducto(orden.lineas, id).forEach((linea) => {
      filasVenta.push({
        numero: orden.numero || '',
        cliente: orden.cliente || '',
        fecha: diaTexto(orden.fecha),
        precio: Number(linea.precio) || 0,
        moneda: orden.moneda || '',
        orden: tiempoDe(orden.fecha),
      });
    });
  });
  const filasCompra = [];
  compras.forEach((orden) => {
    const cuando = orden.plazo || orden.confirmacion;
    lineasDelProducto(orden.lineas, id).forEach((linea) => {
      filasCompra.push({
        numero: orden.numero || '',
        proveedor: orden.proveedor || '',
        fecha: diaTexto(cuando),
        cantidad: Number(linea.cantidad) || 0,
        precio: Number(linea.precio) || 0,
        moneda: orden.moneda || '',
        orden: tiempoDe(cuando),
      });
    });
  });
  const filasManufactura = ordenes.map((orden) => {
    const cuando = orden.fechaVenta || orden.fechaCreacion;
    return {
      numero: orden.referencia || '',
      cliente: orden.cliente || '',
      fecha: diaTexto(cuando),
      cantidad: Number(orden.cantidad) || 0,
      orden: tiempoDe(cuando),
    };
  });
  const porFecha = (a, b) => b.orden - a.orden;
  return {
    ventas: filasVenta.sort(porFecha),
    compras: filasCompra.sort(porFecha),
    manufactura: filasManufactura.sort(porFecha),
  };
}

function estadoFabricacion(orden) {
  const lista = orden.estadosProduccion || [];
  if (!lista.length) return 'sin-comenzar';
  const ultimo = lista.slice().sort((a, b) => new Date(b.creadoEn || 0) - new Date(a.creadoEn || 0))[0];
  return (ultimo && ultimo.estado) || 'sin-comenzar';
}

function claveProducto(valor) {
  return String(valor || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

async function fabricacionAbierta(productos) {
  const totales = new Map();
  const detalles = new Map();
  const porNombre = new Map();
  (productos || []).forEach((producto) => {
    const id = Number(producto.odooId);
    if (!id) return;
    totales.set(id, 0);
    detalles.set(id, []);
    const nombre = claveProducto(producto.nombre);
    const codigo = String(producto.codigo || '').trim();
    [nombre, codigo && nombre ? claveProducto(`[${codigo}] ${producto.nombre}`) : ''].filter(Boolean).forEach((clave) => {
      if (!porNombre.has(clave)) porNombre.set(clave, []);
      porNombre.get(clave).push(id);
    });
  });
  if (!totales.size) return new Map();
  const ordenes = await OrdenManufactura.find({})
    .select('referencia producto productoId cantidad estadosProduccion')
    .lean();
  const sumar = (id, orden) => {
    if (!totales.has(id)) return;
    const cant = Math.round((Number(orden.cantidad) || 0) * 1000) / 1000;
    if (cant <= 0) return;
    totales.set(id, Math.round((totales.get(id) + cant) * 1000) / 1000);
    detalles.get(id).push({ numero: orden.referencia || 'Sin número', cantidad: cant });
  };
  ordenes.forEach((orden) => {
    const estado = estadoFabricacion(orden);
    if (estado === 'completado' || estado === 'anulado') return;
    const id = Number(orden.productoId);
    if (id) {
      sumar(id, orden);
      return;
    }
    const texto = claveProducto(orden.producto);
    const sinCodigo = claveProducto(String(orden.producto || '').replace(/^\[[^\]]+\]\s*/, ''));
    const candidatos = porNombre.get(texto) || porNombre.get(sinCodigo) || [];
    const unicos = [...new Set(candidatos)];
    if (unicos.length === 1) sumar(unicos[0], orden);
  });
  const resultado = new Map();
  totales.forEach((total, id) => {
    const ordenesProducto = detalles.get(id) || [];
    ordenesProducto.sort((a, b) => a.numero.localeCompare(b.numero, 'es'));
    resultado.set(id, { total, ordenes: ordenesProducto });
  });
  return resultado;
}

async function siguienteEntrega() {
  const ultima = await OrdenEntrega.findOne().sort({ seq: -1 }).select('seq').lean();
  const seq = ((ultima && ultima.seq) || 0) + 1;
  return { seq, numero: `E${String(seq).padStart(5, '0')}` };
}

async function despacharVenta({ ventaId, lineaId, productoId, cantidad, clienteId, cliente, numero, producto }) {
  const venta = await OrdenVenta.findOne({ odooId: Number(ventaId) }).select('estado numero cliente clienteId').lean();
  if (!venta) {
    const error = new Error('La venta no existe.');
    error.status = 404;
    throw error;
  }
  if (venta.estado !== 'sale') {
    const error = new Error('Solo se puede despachar una orden de venta.');
    error.status = 400;
    throw error;
  }
  let clave = await siguienteEntrega();
  let doc;
  try {
    doc = await OrdenEntrega.create({
      seq: clave.seq,
      numero: clave.numero,
      ventaId: Number(ventaId),
      ventaNumero: numero || venta.numero || '',
      cliente: cliente || venta.cliente || '',
      clienteId: Number(clienteId) || venta.clienteId || null,
      lineaId: Number(lineaId),
      productoId: Number(productoId),
      producto: producto || '',
      cantidad: Number(cantidad),
      fecha: new Date(),
    });
  } catch (err) {
    if (!err || err.code !== 11000) throw err;
    clave = await siguienteEntrega();
    doc = await OrdenEntrega.create({
      seq: clave.seq,
      numero: clave.numero,
      ventaId: Number(ventaId),
      ventaNumero: numero || venta.numero || '',
      cliente: cliente || venta.cliente || '',
      clienteId: Number(clienteId) || venta.clienteId || null,
      lineaId: Number(lineaId),
      productoId: Number(productoId),
      producto: producto || '',
      cantidad: Number(cantidad),
      fecha: new Date(),
    });
  }
  await OrdenVenta.updateOne(
    { odooId: Number(ventaId) },
    { $push: { despachos: {
      lineaId: Number(lineaId),
      productoId: Number(productoId),
      cantidad: Number(cantidad),
      entregaId: String(doc._id),
      numero: doc.numero,
    } } }
  );
  return { id: String(doc._id), numero: doc.numero };
}

module.exports = {
  sincronizarStock,
  aplicarEntregasProduccionPendientes,
  descontarExistencia,
  ingresarExistencia,
  ajustarExistenciaOdoo,
  asegurarStock,
  almacenes,
  buscarProductos,
  buscarContactos,
  crearOperacion,
  despacharVenta,
  prepararRecepcion,
  aceptarRecepcion,
  devolverRecepcion,
  prepararEntrega,
  aceptarEntrega,
  devolverEntrega,
  opcionesProducto,
  leerFichaProducto,
  guardarProducto,
  leerListasMaterial,
  guardarListaMaterial,
  borrarListaMaterial,
  usosDelProducto,
  fabricacionAbierta,
  datosProducto,
  guardarAjustesLista,
  asegurarOpdfInicial,
  resumenMovimientos,
  filtroTexto,
  filtroProducto,
  dia,
  cantidad,
  etiquetaEstado,
};
