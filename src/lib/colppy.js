const crypto = require('crypto');
const Ajuste = require('../models/Ajuste');
const ComprobanteColppy = require('../models/ComprobanteColppy');
const { rangoPorDefecto, parseFechaAr, formatFechaAr, ayerLocal } = require('./arca');
const { IVA_OPCIONES } = require('./format');

const URL_COLPPY = 'https://login.colppy.com/lib/frontera2/service.php';
const CLAVES = {
  authUsuario: 'colppy_auth_usuario',
  authClave: 'colppy_auth_clave',
  usuario: 'colppy_usuario',
  clave: 'colppy_clave',
  sync: 'colppy_sync',
};
const TIPOS = {
  1: 'Factura',
  2: 'Nota de crédito',
  3: 'Nota de débito',
  7: 'Factura contado',
};
const VIGENCIA_MS = 20 * 60 * 1000;
const STALE_MS = 3 * 60 * 60 * 1000;

let sesion = null;
let sincronizando = null;

function md5(texto) {
  return crypto.createHash('md5').update(String(texto || ''), 'utf8').digest('hex');
}

async function leerAjuste(clave) {
  const doc = await Ajuste.findOne({ clave }).lean();
  return doc && doc.valor ? String(doc.valor) : '';
}

async function guardarAjuste(clave, valor) {
  await Ajuste.findOneAndUpdate(
    { clave },
    { $set: { valor: String(valor || '') } },
    { upsert: true },
  );
}

function soloDigitos(valor) {
  return String(valor || '').replace(/\D/g, '');
}

function numero(valor) {
  if (valor == null || valor === '') return null;
  const n = Number(String(valor).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function fechaAr(valor) {
  const texto = String(valor || '').trim();
  const iso = texto.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  const ar = texto.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/);
  if (!ar) return '';
  const anio = ar[3].length === 2 ? `20${ar[3]}` : ar[3];
  return `${ar[1].padStart(2, '0')}/${ar[2].padStart(2, '0')}/${anio}`;
}

function fechaOrden(valor) {
  const texto = fechaAr(valor);
  const partes = texto.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!partes) return null;
  return new Date(Number(partes[3]), Number(partes[2]) - 1, Number(partes[1]));
}

function empresaDeCuit(cuit) {
  const digitos = soloDigitos(cuit);
  if (digitos === '20227156547') return 'ec';
  return '';
}

function esDemo(empresa) {
  const nombre = String((empresa && (empresa.Nombre || empresa.razonSocial)) || '').toUpperCase();
  return nombre.includes('DEMO') || String(empresa && (empresa.IdEmpresa || empresa.idEmpresa)) === '11675';
}

async function estadoColppy() {
  const authUsuario = await leerAjuste(CLAVES.authUsuario);
  const usuario = await leerAjuste(CLAVES.usuario);
  return {
    authUsuario,
    usuario,
    authClaveGuardada: Boolean(await leerAjuste(CLAVES.authClave)),
    claveGuardada: Boolean(await leerAjuste(CLAVES.clave)),
    sync: await leerAjuste(CLAVES.sync),
    listas: Boolean(authUsuario && usuario && (await leerAjuste(CLAVES.authClave)) && (await leerAjuste(CLAVES.clave))),
  };
}

async function credenciales() {
  const datos = {
    authUsuario: await leerAjuste(CLAVES.authUsuario),
    authClave: await leerAjuste(CLAVES.authClave),
    usuario: await leerAjuste(CLAVES.usuario),
    clave: await leerAjuste(CLAVES.clave),
  };
  datos.listas = Boolean(datos.authUsuario && datos.authClave && datos.usuario && datos.clave);
  return datos;
}

async function guardarCredenciales({ authUsuario, authClave, usuario, clave }) {
  const auth = String(authUsuario || '').trim();
  const operador = String(usuario || '').trim();
  if (!auth) throw new Error('Falta el usuario desarrollador de la API.');
  if (!operador) throw new Error('Falta el usuario de Colppy.');
  await guardarAjuste(CLAVES.authUsuario, auth);
  await guardarAjuste(CLAVES.usuario, operador);
  const claveApi = String(authClave || '');
  const claveOp = String(clave || '');
  if (claveApi) {
    if (claveApi.length > 80 || /[\u0000-\u001f]/.test(claveApi)) throw new Error('La clave de la API no es válida.');
    await guardarAjuste(CLAVES.authClave, claveApi);
  }
  if (claveOp) {
    if (claveOp.length > 80 || /[\u0000-\u001f]/.test(claveOp)) throw new Error('La clave de Colppy no es válida.');
    await guardarAjuste(CLAVES.clave, claveOp);
  }
  sesion = null;
}

async function llamar(cred, provision, operacion, parameters) {
  const res = await fetch(URL_COLPPY, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      auth: { usuario: cred.authUsuario, password: md5(cred.authClave) },
      service: { provision, operacion },
      parameters: parameters || {},
    }),
  });
  const json = await res.json();
  const estado = json && json.result && json.result.estado;
  if (estado !== 0 && estado !== '0') {
    throw new Error((json.result && json.result.mensaje) || 'Colppy no pudo completar la operación.');
  }
  if (json.response && json.response.success === false) {
    throw new Error(json.response.message || 'Colppy rechazó la operación.');
  }
  return json;
}

async function iniciarSesion(forzar) {
  const cred = await credenciales();
  if (!cred.listas) throw new Error('Faltan las credenciales de Colppy.');
  if (!forzar && sesion && sesion.clave && Date.now() - sesion.desde < VIGENCIA_MS) return sesion;
  const json = await llamar(cred, 'Usuario', 'iniciar_sesion', {
    usuario: cred.usuario,
    password: md5(cred.clave),
  });
  const claveSesion = json.response && json.response.data && json.response.data.claveSesion;
  if (!claveSesion) throw new Error('Colppy no devolvió la clave de sesión.');
  sesion = { cred, clave: claveSesion, desde: Date.now() };
  return sesion;
}

async function sesionColppy() {
  const actual = await iniciarSesion();
  return { usuario: actual.cred.usuario, clave: actual.clave };
}

async function pedir(provision, operacion, parameters) {
  const actual = await iniciarSesion();
  try {
    return await llamar(actual.cred, provision, operacion, {
      sesion: { usuario: actual.cred.usuario, claveSesion: actual.clave },
      ...(parameters || {}),
    });
  } catch (err) {
    const texto = String(err.message || '');
    if (!/sesi[oó]n/i.test(texto)) throw err;
    const nueva = await iniciarSesion(true);
    return llamar(nueva.cred, provision, operacion, {
      sesion: { usuario: nueva.cred.usuario, claveSesion: nueva.clave },
      ...(parameters || {}),
    });
  }
}

async function listarTodo(provision, operacion, idEmpresa, extra) {
  const filas = [];
  let start = 0;
  const limit = 500;
  for (;;) {
    const json = await pedir(provision, operacion, {
      idEmpresa: String(idEmpresa),
      start,
      limit,
      filter: [],
      ...(extra || {}),
    });
    const data = (json.response && json.response.data) || [];
    if (!Array.isArray(data) || !data.length) break;
    filas.push(...data);
    if (data.length < limit) break;
    start += data.length;
    const total = Number(json.response && json.response.total);
    if (Number.isFinite(total) && start >= total) break;
  }
  return filas;
}

async function listarEmpresas() {
  const json = await pedir('Empresa', 'listar_empresa', { start: 0, limit: 50 });
  return (json.response && json.response.data) || [];
}

async function probarConexion() {
  await iniciarSesion(true);
  const empresas = await listarEmpresas();
  return empresas.filter((fila) => !esDemo(fila)).map((fila) => ({
    idEmpresa: String(fila.IdEmpresa || fila.idEmpresa || ''),
    nombre: fila.razonSocial || fila.Nombre || '',
    cuit: fila.CUIT || '',
  }));
}

function tipoDe(fila) {
  return TIPOS[String(fila.idTipoComprobante || '')] || '';
}

async function guardarFacturas(empresa, idEmpresa, tipo, facturas, terceros, idTercero) {
  const porTercero = new Map(terceros.map((fila) => [String(fila[idTercero]), fila]));
  const ops = [];
  facturas.forEach((fila) => {
    const fecha = fechaAr(fila.fechaFactura || fila.fechaFacturaDoc);
    const orden = fechaOrden(fecha);
    if (!fecha || !orden || !fila.idFactura) return;
    const tercero = porTercero.get(String(fila[idTercero] || '')) || {};
    const cuit = soloDigitos(tercero.CUIT || fila.CUIT);
    const comprobante = String(fila.nroFactura || '').trim();
    const clave = tipo === 'emitidas'
      ? [empresa, idEmpresa, 'emitidas', fila.idFactura].join('|')
      : [empresa, idEmpresa, fila.idFactura].join('|');
    ops.push({
      updateOne: {
        filter: { clave },
        update: {
          $set: {
            empresa,
            tipo,
            idEmpresa: String(idEmpresa),
            idFactura: String(fila.idFactura),
            idProveedor: tipo === 'recibidas' ? String(fila.idProveedor || '') : '',
            idCliente: tipo === 'emitidas' ? String(fila.idCliente || '') : '',
            fecha,
            fechaOrden: orden,
            tipoComprobante: tipoDe(fila),
            comprobante,
            cuit,
            razonSocial: fila.RazonSocial || tercero.RazonSocial || '',
            neto: numero(fila.netoGravado),
            iva: numero(fila.totalIVA),
            percepcionIibb: numero(fila.percepcionIIBB),
            percepcionIva: numero(fila.percepcionIVA),
            total: numero(fila.totalFactura),
            clave,
          },
        },
        upsert: true,
      },
    });
  });
  for (let i = 0; i < ops.length; i += 400) {
    await ComprobanteColppy.bulkWrite(ops.slice(i, i + 400), { ordered: false });
  }
  return ops.length;
}

function alicuotaRegistrada(valor) {
  const n = Number(String(valor == null ? '' : valor).replace('%', '').replace(',', '.').trim());
  if (!Number.isFinite(n)) return null;
  return IVA_OPCIONES.find((opcion) => Math.abs(opcion - n) < 0.05) ?? null;
}

function alicuotaUnicaDe(neto, iva) {
  if (neto == null || iva == null || !Number(neto)) return null;
  const tasa = Math.round((Number(iva) / Number(neto)) * 10000) / 100;
  return IVA_OPCIONES.find((opcion) => Math.abs(opcion - tasa) < 0.15) ?? null;
}

function ivasDeItems(items, totalIva) {
  const mapa = new Map();
  (items || []).forEach((item) => {
    const tasa = alicuotaRegistrada(item && item.IVA);
    const neto = numero(item && (item.subtotal != null ? item.subtotal : item.ImporteUnitario));
    if (tasa == null || neto == null) return;
    const previo = mapa.get(tasa) || { alicuota: tasa, neto: 0, importe: 0 };
    previo.neto = Math.round((previo.neto + neto) * 100) / 100;
    previo.importe = Math.round((previo.importe + (neto * tasa) / 100) * 100) / 100;
    mapa.set(tasa, previo);
  });
  const ivas = [...mapa.values()].sort((a, b) => a.alicuota - b.alicuota);
  if (!ivas.length) return [];
  if (totalIva != null && ivas.length) {
    const suma = Math.round(ivas.reduce((total, item) => total + item.importe, 0) * 100) / 100;
    const diff = Math.round((Number(totalIva) - suma) * 100) / 100;
    if (diff && Math.abs(diff) <= 0.05) {
      const ultimo = ivas[ivas.length - 1];
      ultimo.importe = Math.round((ultimo.importe + diff) * 100) / 100;
    }
  }
  return ivas;
}

async function completarIvasColppy() {
  const cred = await credenciales();
  if (!cred.listas) return 0;
  const docs = await ComprobanteColppy.find({
    tipo: { $ne: 'emitidas' },
    iva: { $nin: [null, 0] },
    ivasBuscados: { $ne: true },
    $or: [{ ivas: { $exists: false } }, { ivas: { $size: 0 } }],
  }).select('idEmpresa idFactura neto iva').lean();
  const pendientes = docs.filter((doc) => alicuotaUnicaDe(doc.neto, doc.iva) == null);
  let hechos = 0;
  for (let i = 0; i < pendientes.length; i += 4) {
    const lote = pendientes.slice(i, i + 4);
    await Promise.all(lote.map(async (doc) => {
      try {
        const json = await pedir('FacturaCompra', 'leer_facturacompra', {
          idEmpresa: String(doc.idEmpresa),
          idFactura: String(doc.idFactura),
        });
        const items = (json.response && json.response.itemsFactura) || [];
        const ivas = ivasDeItems(items, doc.iva);
        await ComprobanteColppy.updateOne({ _id: doc._id }, { $set: { ivas, ivasBuscados: true } });
        if (ivas.length) hechos += 1;
      } catch (err) {
        // Si Colppy no lee esa factura, la fila sigue con el IVA total.
      }
    }));
  }
  return hechos;
}

async function sincronizarColppy({ forzar } = {}) {
  const cred = await credenciales();
  if (!cred.listas) return { ok: false, motivo: 'sin-credenciales', facturas: 0 };
  const ultimo = await leerAjuste(CLAVES.sync);
  if (!forzar && ultimo && Date.now() - new Date(ultimo).getTime() < STALE_MS) {
    return { ok: true, motivo: 'vigente', facturas: 0 };
  }
  if (sincronizando) return sincronizando;
  sincronizando = (async () => {
    await ComprobanteColppy.updateMany(
      { $or: [{ tipo: { $exists: false } }, { tipo: '' }, { tipo: null }] },
      { $set: { tipo: 'recibidas' } },
    );
    const empresas = (await listarEmpresas()).filter((fila) => !esDemo(fila));
    let facturas = 0;
    for (const empresaDoc of empresas) {
      const idEmpresa = String(empresaDoc.IdEmpresa || empresaDoc.idEmpresa || '');
      if (!idEmpresa) continue;
      const empresa = empresaDeCuit(empresaDoc.CUIT) || 'ec';
      const [proveedores, compras, clientes, ventas] = await Promise.all([
        listarTodo('Proveedor', 'listar_proveedor', idEmpresa, { order: [{ field: 'RazonSocial', dir: 'ASC' }] }),
        listarTodo('FacturaCompra', 'listar_facturasCompra', idEmpresa, { order: { field: ['idFactura'], order: 'desc' } }),
        listarTodo('Cliente', 'listar_cliente', idEmpresa, { order: [{ field: 'RazonSocial', dir: 'ASC' }] }),
        listarTodo('FacturaVenta', 'listar_facturasventa', idEmpresa, { order: { field: ['idFactura'], order: 'desc' } }),
      ]);
      facturas += await guardarFacturas(empresa, idEmpresa, 'recibidas', compras, proveedores, 'idProveedor');
      facturas += await guardarFacturas(empresa, idEmpresa, 'emitidas', ventas, clientes, 'idCliente');
    }
    await guardarAjuste(CLAVES.sync, new Date().toISOString());
    return { ok: true, motivo: 'actualizado', facturas, empresas: empresas.length };
  })().finally(() => {
    sincronizando = null;
  });
  return sincronizando;
}

async function leerComprobantesColppy(empresaId, tipo, desde, hasta) {
  const fin = new Date(hasta.getFullYear(), hasta.getMonth(), hasta.getDate(), 23, 59, 59, 999);
  const filtro = {
    empresa: empresaId,
    fechaOrden: { $gte: desde, $lte: fin },
    tipo: tipo === 'emitidas' ? 'emitidas' : { $ne: 'emitidas' },
  };
  const docs = await ComprobanteColppy.find(filtro).sort({ fechaOrden: -1, comprobante: -1 }).lean();
  return docs.map((doc) => ({
    id: String(doc._id),
    fecha: doc.fecha,
    tipo: doc.tipoComprobante,
    comprobante: doc.comprobante,
    cuit: doc.cuit,
    razonSocial: doc.razonSocial,
    total: doc.total,
  }));
}

async function listarComprobantesColppy(empresaId, tipo, desdeTexto, hastaTexto, opciones = {}) {
  const porDefecto = rangoPorDefecto();
  let desde = parseFechaAr(desdeTexto) || parseFechaAr(porDefecto.desde);
  let hasta = parseFechaAr(hastaTexto) || parseFechaAr(porDefecto.hasta);
  const ayer = ayerLocal();
  if (hasta > ayer) hasta = ayer;
  if (desde > hasta) desde = hasta;
  const cred = await credenciales();
  if (!cred.listas) {
    throw new Error('Faltan las credenciales de Colppy. Cargalas en Administrador, API Colppy.');
  }
  let aviso = '';
  try {
    await sincronizarColppy({ forzar: Boolean(opciones && opciones.forzar) });
  } catch (err) {
    const hay = await ComprobanteColppy.exists({ empresa: empresaId });
    if (!hay) throw err;
    aviso = err.message || 'No se pudieron actualizar los comprobantes de Colppy.';
  }
  return {
    desde: formatFechaAr(desde),
    hasta: formatFechaAr(hasta),
    filas: await leerComprobantesColppy(empresaId, tipo, desde, hasta),
    aviso,
  };
}

module.exports = {
  estadoColppy,
  guardarCredenciales,
  probarConexion,
  sincronizarColppy,
  completarIvasColppy,
  listarComprobantesColppy,
  pedir,
  sesionColppy,
  listarTodo,
  listarEmpresas,
  esDemo,
};
