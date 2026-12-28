require('dotenv').config();
const mongoose = require('mongoose');
const { connectDB } = require('./src/db');
const Ajuste = require('./src/models/Ajuste');
const Captura = require('./src/models/Captura');
const ComprobanteArca = require('./src/models/ComprobanteArca');
const ComprobanteColppy = require('./src/models/ComprobanteColppy');
const crypto = require('crypto');

const URL_COLPPY = 'https://login.colppy.com/lib/frontera2/service.php';

function md5(texto) {
  return crypto.createHash('md5').update(String(texto || ''), 'utf8').digest('hex');
}

async function leer(clave) {
  const doc = await Ajuste.findOne({ clave }).lean();
  return doc && doc.valor ? String(doc.valor) : '';
}

async function llamar(auth, service, parameters) {
  const res = await fetch(URL_COLPPY, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ auth, service, parameters }),
  });
  return res.json();
}

function claves(obj) {
  return obj && typeof obj === 'object' && !Array.isArray(obj) ? Object.keys(obj) : [];
}

(async () => {
  await connectDB(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/sputnik');
  const scans = await Captura.find({ tipo: 'factura', clase: { $ne: 'reciboadelanto' } })
    .select('arcaId colppyId neto iva precio cuit numero tipoFactura items')
    .lean();
  const faltan = scans.filter((doc) => doc.arcaId && !doc.colppyId);
  const faltanConImportes = faltan.filter((doc) => doc.neto != null && doc.iva != null && doc.precio != null);
  const faltanConItems = faltan.filter((doc) => Array.isArray(doc.items) && doc.items.length);
  console.log(JSON.stringify({
    scans: scans.length,
    arcaSinColppy: faltan.length,
    conImportes: faltanConImportes.length,
    conItems: faltanConItems.length,
    arca: await ComprobanteArca.countDocuments({ tipo: 'recibidas' }),
    colppyRecibidas: await ComprobanteColppy.countDocuments({ tipo: { $ne: 'emitidas' } }),
  }));

  const authUsuario = await leer('colppy_auth_usuario');
  const authClave = await leer('colppy_auth_clave');
  const usuario = await leer('colppy_usuario');
  const clave = await leer('colppy_clave');
  const auth = { usuario: authUsuario, password: md5(authClave) };
  const login = await llamar(auth, { provision: 'Usuario', operacion: 'iniciar_sesion' }, {
    usuario,
    password: md5(clave),
  });
  const claveSesion = login.response && login.response.data && login.response.data.claveSesion;
  if (!claveSesion) {
    console.log('login-fallo');
    process.exit(1);
  }
  const sesion = { usuario, claveSesion };
  const idEmpresa = '62734';
  const proveedores = await llamar(auth, { provision: 'Proveedor', operacion: 'listar_proveedor' }, {
    sesion, idEmpresa, start: 0, limit: 5, filter: [], order: [{ field: 'RazonSocial', dir: 'ASC' }],
  });
  const listaProv = (proveedores.response && proveedores.response.data) || [];
  const conCuenta = listaProv.filter((fila) => fila.idPlanCuenta && String(fila.idPlanCuenta) !== '0').length;
  console.log(JSON.stringify({
    proveedorCampos: listaProv[0] ? Object.keys(listaProv[0]) : [],
    proveedoresMuestra: listaProv.length,
    proveedoresConCuentaEnMuestra: conCuenta,
    totalProveedores: proveedores.response && proveedores.response.total,
  }));

  const facturas = await llamar(auth, { provision: 'FacturaCompra', operacion: 'listar_facturasCompra' }, {
    sesion, idEmpresa, start: 0, limit: 1, filter: [], order: { field: ['idFactura'], order: 'desc' },
  });
  const una = ((facturas.response && facturas.response.data) || [])[0];
  if (una && una.idFactura) {
    const leida = await llamar(auth, { provision: 'FacturaCompra', operacion: 'leer_facturacompra' }, {
      sesion, idEmpresa, idFactura: String(una.idFactura),
    });
    const data = (leida.response && (leida.response.data || leida.response)) || {};
    const items = data.itemsFactura || data.items || data.Items || [];
    console.log(JSON.stringify({
      leerSuccess: leida.response && leida.response.success,
      leerCampos: claves(data),
      itemCampos: Array.isArray(items) && items[0] ? Object.keys(items[0]) : [],
      items: Array.isArray(items) ? items.length : 0,
    }));
  }
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err && err.message ? err.message : err);
  process.exit(1);
});
