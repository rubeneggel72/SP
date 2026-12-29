const Captura = require('../models/Captura');
const ComprobanteArca = require('../models/ComprobanteArca');
const ComprobanteColppy = require('../models/ComprobanteColppy');
const { pedir, listarTodo, listarEmpresas, esDemo } = require('./colppy');
const { importesFactura } = require('./capturas');
const { claveDe } = require('./enlaceArca');

const CONDICIONES = [
  { id: '0', nombre: 'Contado', colppy: 'Contado', dias: 0 },
  { id: '7', nombre: 'a 7 Dias', colppy: 'a 7 Dias', dias: 7 },
  { id: '15', nombre: 'a 15 Dias', colppy: 'a 15 Dias', dias: 15 },
  { id: '30', nombre: 'a 30 Dias', colppy: 'a 30 Dias', dias: 30 },
  { id: '45', nombre: 'a 45 Dias', colppy: 'a 45 Dias', dias: 45 },
  { id: '60', nombre: 'a 60 Dias', colppy: 'a 60 Dias', dias: 60 },
  { id: '90', nombre: 'a 90 Dias', colppy: 'a 90 Dias', dias: 90 },
  { id: '120', nombre: 'a 120 Dias', colppy: 'a 120 Dias', dias: 120 },
  { id: '150', nombre: 'a 150 Dias', colppy: 'a 150 Dias', dias: 150 },
  { id: '180', nombre: 'a 180 Dias', colppy: 'a 180 Dias', dias: 180 },
];

function soloDigitos(valor) {
  return String(valor || '').replace(/\D/g, '');
}

function numero(valor) {
  if (valor == null || valor === '') return null;
  const n = Number(String(valor).replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

function plataColppy(valor) {
  const n = numero(valor);
  return (n == null ? 0 : n).toFixed(2);
}

function digitosFijos(valor, largo) {
  const digitos = soloDigitos(valor);
  if (!digitos) return '';
  return digitos.slice(-largo).padStart(largo, '0');
}

function partesNumero(valor) {
  const texto = String(valor || '');
  const trozos = texto.split(/[^\d]+/).filter(Boolean);
  if (trozos.length >= 2) {
    return { punto: digitosFijos(trozos[0], 5), numero: digitosFijos(trozos[trozos.length - 1], 8) };
  }
  const digitos = soloDigitos(texto);
  if (digitos.length < 9) return { punto: '', numero: digitosFijos(digitos, 8) };
  return { punto: digitosFijos(digitos.slice(0, -8), 5), numero: digitos.slice(-8) };
}

function fechaIso(valor) {
  const texto = String(valor || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) return texto;
  const ar = texto.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/);
  if (!ar) return '';
  return `${ar[3]}-${ar[2].padStart(2, '0')}-${ar[1].padStart(2, '0')}`;
}

function fechaColppy(iso) {
  const partes = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!partes) return '';
  return `${partes[3]}-${partes[2]}-${partes[1]}`;
}

function sumarDias(iso, dias) {
  const partes = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!partes) return iso || '';
  const fecha = new Date(Number(partes[1]), Number(partes[2]) - 1, Number(partes[3]) + Number(dias || 0));
  const mes = String(fecha.getMonth() + 1).padStart(2, '0');
  const dia = String(fecha.getDate()).padStart(2, '0');
  return `${fecha.getFullYear()}-${mes}-${dia}`;
}

function condicionDe(id) {
  const texto = String(id || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return CONDICIONES.find((item) => item.id === texto || item.colppy.toLowerCase() === texto) || CONDICIONES[2];
}

function tipoDeScan(scan) {
  const texto = `${scan.tipoComprobante || ''} ${scan.tipoFactura || ''}`.toLowerCase();
  if (texto.includes('crédito') || texto.includes('credito')) return { id: '2', vista: 'Nc' };
  if (texto.includes('débito') || texto.includes('debito')) return { id: '3', vista: 'Nd' };
  if (texto.includes('contado')) return { id: '7', vista: 'Fc' };
  return { id: '1', vista: 'Fa' };
}

function letraDe(scan) {
  const letra = String(scan.tipoFactura || '').trim().toUpperCase();
  return /^[ABCEM]$/.test(letra) ? letra : 'A';
}

function netoDeIva(item) {
  if (item && item.neto != null) return numero(item.neto);
  if (item && item.importe != null && Number(item.alicuota)) {
    return Math.round((Number(item.importe) / (Number(item.alicuota) / 100)) * 100) / 100;
  }
  return null;
}

function itemsDeScan(scan, importes) {
  const ivas = Array.isArray(scan.ivas) ? scan.ivas.filter((item) => item && item.alicuota != null) : [];
  const descripcion = ((scan.items || [])[0] && scan.items[0].descripcion) || scan.razonSocial || 'Factura';
  if (ivas.length > 1) {
    return ivas.map((item) => {
      const neto = netoDeIva(item);
      return {
        descripcion: `Neto gravado ${String(item.alicuota).replace('.', ',')}%`,
        unidad: '$',
        cantidad: 1,
        precio: neto,
        descuento: 0,
        iva: Number(item.alicuota),
        subtotal: neto,
      };
    }).filter((item) => item.precio != null);
  }
  const alicuota = ivas.length === 1 ? Number(ivas[0].alicuota) : (scan.alicuotaIva == null ? 21 : Number(scan.alicuotaIva));
  const neto = ivas.length === 1 ? (netoDeIva(ivas[0]) != null ? netoDeIva(ivas[0]) : importes.neto) : importes.neto;
  return [{
    descripcion,
    unidad: '$',
    cantidad: 1,
    precio: neto,
    descuento: 0,
    iva: alicuota,
    subtotal: neto,
  }];
}

function ivaDeItems(items) {
  return Math.round((items || []).reduce((suma, item) => {
    const base = numero(item.subtotal != null ? item.subtotal : item.precio) || 0;
    return suma + (base * (Number(item.iva) || 0)) / 100;
  }, 0) * 100) / 100;
}

function netoDeItems(items) {
  return Math.round((items || []).reduce((suma, item) => suma + (numero(item.subtotal != null ? item.subtotal : item.precio) || 0), 0) * 100) / 100;
}

async function idEmpresaColppy() {
  const empresas = (await listarEmpresas()).filter((fila) => !esDemo(fila));
  const empresa = empresas[0];
  const id = empresa && (empresa.IdEmpresa || empresa.idEmpresa);
  if (!id) throw new Error('Colppy no devolvió la empresa.');
  return String(id);
}

async function proveedorPorCuit(idEmpresa, cuit) {
  const digitos = soloDigitos(cuit);
  if (digitos.length !== 11) return null;
  const previo = await ComprobanteColppy.findOne({
    tipo: { $ne: 'emitidas' },
    cuit: digitos,
    idProveedor: { $nin: [null, ''] },
  }).sort({ fechaOrden: -1 }).select('idProveedor').lean();
  if (previo && previo.idProveedor) {
    const detalle = await leerProveedor(idEmpresa, previo.idProveedor);
    if (detalle) return { ...detalle, idProveedor: String(previo.idProveedor) };
  }
  const filas = await listarTodo('Proveedor', 'listar_proveedor', idEmpresa, { order: [{ field: 'RazonSocial', dir: 'ASC' }] });
  return filas.find((fila) => soloDigitos(fila.CUIT) === digitos) || null;
}

async function leerProveedor(idEmpresa, idProveedor) {
  const json = await pedir('Proveedor', 'leer_proveedor', { idEmpresa, idProveedor: String(idProveedor) });
  return (json.response && json.response.detalle) || null;
}

async function cuentasAsentables(idEmpresa) {
  const json = await pedir('Inventario', 'listar_cuentasAsentables', { idEmpresa });
  return (json.response && json.response.cuentas) || [];
}

function nombreCuenta(cuenta) {
  return String((cuenta && cuenta.Descripcion) || '').replace(/^\s*\d+\s*-\s*/, '').replace(/\s+/g, ' ').trim();
}

function cuentaDe(cuentas, valor) {
  const texto = String(valor || '').trim();
  if (!texto) return null;
  const bajo = texto.toLowerCase();
  return cuentas.find((fila) => String(fila.idPlanCuenta) === texto || String(fila.Id) === texto)
    || cuentas.find((fila) => nombreCuenta(fila).toLowerCase() === bajo)
    || cuentas.find((fila) => String(fila.Descripcion || '').toLowerCase().includes(bajo))
    || null;
}

async function ultimaFacturaProveedor(idProveedor) {
  if (!idProveedor) return null;
  return ComprobanteColppy.findOne({ tipo: { $ne: 'emitidas' }, idProveedor: String(idProveedor) }).sort({ fechaOrden: -1 }).lean();
}

function clavesDeFactura(cuit, numeros) {
  return [...new Set((numeros || []).map((numero) => claveDe(cuit, numero)).filter(Boolean))];
}

function errorYaExiste() {
  const error = new Error('Esa factura ya existe.');
  error.status = 400;
  return error;
}

async function facturaYaCargada(cuit, numeros, exceptoId) {
  const claves = clavesDeFactura(cuit, numeros);
  if (!claves.length) return false;
  const [colppy, scans] = await Promise.all([
    ComprobanteColppy.find({ tipo: { $ne: 'emitidas' } }).select('cuit comprobante').lean(),
    Captura.find({
      tipo: 'factura',
      colppyId: { $nin: [null, ''] },
      ...(exceptoId ? { _id: { $ne: exceptoId } } : {}),
    }).select('cuit numero').lean(),
  ]);
  if (colppy.some((doc) => claves.includes(claveDe(doc.cuit, doc.comprobante)))) return true;
  return scans.some((doc) => claves.includes(claveDe(doc.cuit, doc.numero)));
}

async function facturaEnColppy(idEmpresa, cuit, numeros, idProveedor) {
  const claves = clavesDeFactura(cuit, numeros);
  if (!idEmpresa || !claves.length) return false;
  try {
    const filas = await listarTodo('FacturaCompra', 'listar_facturasCompra', idEmpresa, { order: { field: ['idFactura'], order: 'desc' } });
    return filas.some((fila) => {
      const numero = String(fila.nroFactura || '').trim();
      const cuitFila = soloDigitos(fila.CUIT || fila.cuit);
      if (cuitFila) return claves.includes(claveDe(cuitFila, numero));
      return Boolean(idProveedor && String(fila.idProveedor || '') === String(idProveedor) && claves.includes(claveDe(cuit, numero)));
    });
  } catch (err) {
    return false;
  }
}

async function asegurarFacturaNueva(scan, numeros, idEmpresa, idProveedor) {
  if (scan.colppyId) throw errorYaExiste();
  if (await facturaYaCargada(scan.cuit, numeros, scan._id)) throw errorYaExiste();
  if (await facturaEnColppy(idEmpresa, scan.cuit, numeros, idProveedor)) throw errorYaExiste();
}

async function borradorDeCaptura(id) {
  const scan = await Captura.findById(id).lean();
  if (!scan || scan.tipo !== 'factura') {
    const error = new Error('No está esa factura.');
    error.status = 404;
    throw error;
  }
  const arca = scan.arcaId ? await ComprobanteArca.findById(scan.arcaId).lean() : null;
  const importes = importesFactura(scan);
  const idEmpresa = await idEmpresaColppy();
  await asegurarFacturaNueva(scan, [
    scan.numero,
    arca && (arca.comprobante || `${arca.puntoVenta || ''}-${arca.numero || ''}`),
  ], idEmpresa);
  const proveedorLista = await proveedorPorCuit(idEmpresa, scan.cuit);
  if (!proveedorLista) {
    const error = new Error('Ese proveedor no está en Colppy.');
    error.status = 400;
    throw error;
  }
  const proveedor = proveedorLista.RazonSocial
    ? proveedorLista
    : (await leerProveedor(idEmpresa, proveedorLista.idProveedor) || proveedorLista);
  const ultima = await ultimaFacturaProveedor(proveedorLista.idProveedor);
  let cuentaNombre = '';
  if (ultima) {
    try {
      const detalle = await pedir('FacturaCompra', 'leer_facturacompra', {
        idEmpresa,
        idFactura: String(ultima.idFactura),
      });
      const item = ((detalle.response && detalle.response.itemsFactura) || [])[0];
      cuentaNombre = (item && (item.descPlanCuenta || item.idPlanCuenta)) || '';
    } catch (err) {
      cuentaNombre = '';
    }
  }
  const cuentas = await cuentasAsentables(idEmpresa);
  const cuenta = cuentaDe(cuentas, proveedor.idPlanCuenta)
    || cuentaDe(cuentas, cuentaNombre)
    || cuentaDe(cuentas, 'Mercaderías');
  const items = itemsDeScan(scan, importes);
  const fecha = fechaIso(scan.fechaFactura) || fechaIso(arca && arca.fecha);
  const condicion = condicionDe(proveedor.idCondicionPago);
  const tipo = tipoDeScan(scan);
  const partes = partesNumero((arca && (arca.comprobante || `${arca.puntoVenta || ''}-${arca.numero || ''}`)) || scan.numero);
  const netoGravado = netoDeItems(items);
  const totalIva = importes.iva != null ? importes.iva : ivaDeItems(items);
  return {
    id: String(scan._id),
    idEmpresa,
    idProveedor: String(proveedorLista.idProveedor),
    razonSocial: proveedor.RazonSocial || scan.razonSocial || '',
    fechaContable: fecha,
    fechaFactura: fecha,
    puntoVenta: partes.punto,
    numero: partes.numero,
    tipoComprobante: tipo.id,
    tipoComprobanteVista: tipo.vista,
    tipoFactura: letraDe(scan),
    idCondicionPago: condicion.id,
    condiciones: CONDICIONES,
    fechaPago: sumarDias(fecha, condicion.dias),
    estado: 'Aprobada',
    idRetGanancias: String(proveedor.idRetGanancias || '0'),
    descripcion: 'Factura de Compras',
    moneda: 'Peso argentino',
    tipoOperacion: '0',
    idPlanCuenta: cuenta ? String(cuenta.idPlanCuenta) : '',
    cuenta: cuenta ? String(cuenta.Descripcion || '') : cuentaNombre,
    items,
    netoGravado,
    netoNoGravado: 0,
    totalIva,
    percepcionIva: scan.percepcionIva == null ? 0 : scan.percepcionIva,
    percepcionIibb: scan.percepcionIibb == null ? 0 : scan.percepcionIibb,
    total: importes.total,
    archivo: `/capturas/${scan._id}/archivo`,
  };
}

function itemsDeCuerpo(body) {
  const lista = Array.isArray(body && body.items) ? body.items : [];
  return lista.map((item) => {
    const cantidad = numero(item.cantidad) == null ? 1 : numero(item.cantidad);
    const precio = numero(item.precio);
    const descuento = numero(item.descuento) || 0;
    const bruto = precio == null ? null : precio * cantidad;
    const subtotal = bruto == null ? numero(item.subtotal) : Math.round(bruto * (1 - descuento / 100) * 100) / 100;
    return {
      Descripcion: String(item.descripcion || '').trim().slice(0, 120),
      unidadMedida: String(item.unidad || '$').slice(0, 8),
      Cantidad: plataColppy(cantidad),
      ImporteUnitario: plataColppy(precio),
      porcDesc: plataColppy(descuento),
      IVA: plataColppy(numero(item.iva) == null ? 21 : numero(item.iva)),
      idPlanCuenta: String(item.idPlanCuenta || body.idPlanCuenta || ''),
      subtotal: plataColppy(subtotal),
    };
  }).filter((item) => item.Descripcion || item.ImporteUnitario != null);
}

async function altaDesdeCaptura(id, body) {
  const borrador = await borradorDeCaptura(id);
  const cuentas = await cuentasAsentables(borrador.idEmpresa);
  const cuenta = cuentaDe(cuentas, (body && body.idPlanCuenta) || borrador.idPlanCuenta);
  const nombrePlan = nombreCuenta(cuenta);
  if (!nombrePlan) {
    const error = new Error('Falta la cuenta contable de esa factura.');
    error.status = 400;
    throw error;
  }
  const items = itemsDeCuerpo({ ...borrador, ...(body || {}), idPlanCuenta: nombrePlan }).map((item) => ({
    ...item,
    idPlanCuenta: nombrePlan,
  }));
  if (!items.length) {
    const error = new Error('Faltan los ítems de la factura.');
    error.status = 400;
    throw error;
  }
  const fecha = fechaIso((body && body.fechaFactura) || borrador.fechaFactura);
  const fechaContable = fechaIso((body && body.fechaContable) || fecha);
  const fechaPago = fechaIso((body && body.fechaPago) || borrador.fechaPago);
  const punto = digitosFijos((body && body.puntoVenta) || borrador.puntoVenta, 5);
  const nro = digitosFijos((body && body.numero) || borrador.numero, 8);
  const scanActual = await Captura.findById(id).lean();
  if (!scanActual) {
    const error = new Error('No está esa factura.');
    error.status = 404;
    throw error;
  }
  await asegurarFacturaNueva(scanActual, [`${punto}-${nro}`, scanActual.numero], borrador.idEmpresa, borrador.idProveedor);
  const netoGravado = numero(body && body.netoGravado) != null ? numero(body.netoGravado) : netoDeItems(items);
  const totalIva = numero(body && body.totalIva) != null ? numero(body.totalIva) : ivaDeItems(items);
  const percepcionIva = numero(body && body.percepcionIva) || 0;
  const percepcionIibb = numero(body && body.percepcionIibb) || 0;
  const netoNoGravado = numero(body && body.netoNoGravado) || 0;
  const total = numero(body && body.total) != null
    ? numero(body.total)
    : Math.round((netoGravado + netoNoGravado + totalIva + percepcionIva + percepcionIibb) * 100) / 100;
  const iva21 = Math.round(items.filter((item) => Number(item.IVA) === 21).reduce((suma, item) => suma + (item.subtotal * 0.21), 0) * 100) / 100;
  const iva105 = Math.round(items.filter((item) => Number(item.IVA) === 10.5).reduce((suma, item) => suma + (item.subtotal * 0.105), 0) * 100) / 100;
  const iva27 = Math.round(items.filter((item) => Number(item.IVA) === 27).reduce((suma, item) => suma + (item.subtotal * 0.27), 0) * 100) / 100;
  const descripcion = String((body && body.descripcion) || borrador.descripcion || 'Factura de Compras').trim().slice(0, 100);
  const factura = {
    idEmpresa: borrador.idEmpresa,
    idProveedor: borrador.idProveedor,
    idTipoComprobante: String((body && body.tipoComprobante) || borrador.tipoComprobante),
    idTipoFactura: String((body && body.tipoFactura) || borrador.tipoFactura),
    nroFactura1: punto,
    nroFactura2: nro,
    nroFactura: `${punto}-${nro}`,
    fechaFactura: fechaColppy(fechaContable),
    fechaFacturaDoc: fechaColppy(fecha),
    idCondicionPago: condicionDe((body && body.idCondicionPago) || borrador.idCondicionPago).colppy,
    fechaPago: fechaColppy(fechaPago),
    idEstadoFactura: 'Aprobada',
    idMoneda: '1',
    valorCambio: '1',
    descripcion,
    netoGravado: plataColppy(netoGravado),
    netoNoGravado: plataColppy(netoNoGravado),
    IVA21: plataColppy(iva21),
    IVA105: plataColppy(iva105),
    IVA27: plataColppy(iva27),
    totalIVA: plataColppy(totalIva),
    percepcionIIBB: plataColppy(percepcionIibb),
    IIBBLocal: plataColppy(percepcionIibb),
    percepcionIVA: plataColppy(percepcionIva),
    percepcionIIBB1: '0.00',
    IIBBOtro: '0.00',
    percepcionIIBB2: '0.00',
    totalFactura: plataColppy(total),
    idPlanCuenta: nombrePlan,
    idRetGanancias: String((body && body.idRetGanancias) || borrador.idRetGanancias || '0'),
  };
  const json = await pedir('FacturaCompra', 'alta_facturacompra', {
    ...factura,
    idEmpresa: borrador.idEmpresa,
    itemsFactura: items,
  });
  const data = json.response && json.response.data;
  let idFactura = data && typeof data === 'object' ? String(data.idFactura || '') : String(data || '');
  if (!/^\d+$/.test(idFactura)) {
    const filas = await listarTodo('FacturaCompra', 'listar_facturasCompra', borrador.idEmpresa, { order: { field: ['idFactura'], order: 'desc' } });
    const hallada = filas.find((fila) => String(fila.nroFactura || '') === `${punto}-${nro}`);
    if (hallada && hallada.idFactura) idFactura = String(hallada.idFactura);
  }
  const scan = await Captura.findById(id);
  const fechaVista = fechaColppy(fecha).replace(/-/g, '/');
  const partesFecha = fecha.split('-');
  const fechaOrden = new Date(Number(partesFecha[0]), Number(partesFecha[1]) - 1, Number(partesFecha[2]));
  const clave = ['ec', borrador.idEmpresa, idFactura || `${punto}-${nro}`].join('|');
  const guardada = await ComprobanteColppy.findOneAndUpdate(
    { clave },
    {
      $set: {
        empresa: 'ec',
        tipo: 'recibidas',
        idEmpresa: borrador.idEmpresa,
        idFactura: idFactura || `${punto}-${nro}`,
        idProveedor: borrador.idProveedor,
        fecha: `${partesFecha[2]}/${partesFecha[1]}/${partesFecha[0]}`,
        fechaOrden,
        tipoComprobante: factura.idTipoComprobante === '7' ? 'Factura contado' : 'Factura',
        comprobante: `${punto}-${nro}`,
        cuit: soloDigitos(scan && scan.cuit),
        razonSocial: borrador.razonSocial,
        neto: netoGravado,
        iva: totalIva,
        percepcionIibb,
        percepcionIva,
        total,
        clave,
      },
    },
    { upsert: true, new: true },
  );
  if (scan) {
    scan.colppyId = String(guardada._id);
    await scan.save();
  }
  return { ok: true, colppyId: String(guardada._id), fechaVista };
}

function fechaVistaColppy(valor) {
  const iso = fechaIso(String(valor || '').replace(/-/g, '/')) || fechaIso(valor);
  return iso ? fechaColppy(iso) : '';
}

function tipoComprobanteVista(id) {
  const tipos = { 1: 'Fa', 2: 'Nc', 3: 'Nd', 7: 'Fc' };
  return tipos[String(id || '')] || String(id || '');
}

async function vistaColppy(id) {
  const doc = await ComprobanteColppy.findById(id).lean();
  if (!doc || !doc.idFactura || !doc.idEmpresa) {
    const error = new Error('No está esa factura de Colppy.');
    error.status = 404;
    throw error;
  }
  const json = await pedir('FacturaCompra', 'leer_facturacompra', {
    idEmpresa: String(doc.idEmpresa),
    idFactura: String(doc.idFactura),
  });
  const info = (json.response && json.response.infofactura) || {};
  let cuentas = [];
  try {
    cuentas = await cuentasAsentables(doc.idEmpresa);
  } catch (err) {
    cuentas = [];
  }
  const items = ((json.response && json.response.itemsFactura) || []).map((item) => {
    const cuenta = cuentaDe(cuentas, item.idPlanCuenta || item.descPlanCuenta || '');
    return {
      descripcion: item.Descripcion || '',
      unidad: item.unidadMedida || '$',
      cantidad: numero(item.Cantidad),
      precio: numero(item.ImporteUnitario),
      descuento: numero(item.porcDesc) || 0,
      iva: numero(item.IVA),
      subtotal: numero(item.subtotal),
      codigo: cuenta ? String(cuenta.idPlanCuenta || '') : '',
      cuenta: item.idPlanCuenta || item.descPlanCuenta || '',
    };
  });
  const proveedor = doc.idProveedor ? await leerProveedor(doc.idEmpresa, doc.idProveedor) : null;
  const retencion = String(info.idRetGanancias || '0');
  const operacion = String(info.codigoOperacion || '').trim();
  return {
    razonSocial: (proveedor && proveedor.RazonSocial) || doc.razonSocial || '',
    fechaContable: fechaVistaColppy(info.fechaFactura),
    fechaFactura: fechaVistaColppy(info.fechaFacturaDoc || info.fechaFactura),
    puntoVenta: String(info.nroFactura1 || '').padStart(5, '0'),
    numero: String(info.nroFactura2 || '').padStart(8, '0'),
    tipoComprobante: tipoComprobanteVista(info.idTipoComprobante || '1'),
    tipoFactura: String(info.idTipoFactura || 'A'),
    idCondicionPago: info.idCondicionPago || '',
    fechaPago: fechaVistaColppy(info.fechaPago),
    estado: info.idEstadoFactura || '',
    idRetGanancias: retencion === '0' ? '0 - No Alcanzado' : retencion,
    descripcion: info.descripcion || '',
    moneda: info.currencyDesc || 'Peso argentino',
    tipoOperacion: !operacion || operacion === '0' ? 'Seleccionar' : operacion,
    items,
    netoGravado: numero(info.netoGravado),
    netoNoGravado: numero(info.netoNoGravado),
    totalIva: numero(info.totalIVA),
    percepcionIva: numero(info.percepcionIVA),
    percepcionIibb: numero(info.percepcionIIBB),
    total: numero(info.totalFactura),
    cuenta: (items[0] && items[0].cuenta) || '',
  };
}

module.exports = { borradorDeCaptura, altaDesdeCaptura, vistaColppy, CONDICIONES };
