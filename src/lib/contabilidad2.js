const { pedir, listarTodo, listarEmpresas, esDemo } = require('./colppy');

const CACHE_MS = 2 * 60 * 1000;
let cacheProveedores = { desde: 0, idEmpresa: '', filas: [] };

function fallo(mensaje, status) {
  const err = new Error(mensaje);
  err.status = status;
  return err;
}

function numero(valor) {
  const n = Number(String(valor == null ? '' : valor).replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

function fechaCorta(valor) {
  const texto = String(valor || '').trim();
  const iso = texto.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  return texto;
}

function tipoFactura(fila) {
  const tipo = String(fila.idTipoComprobante || '');
  if (tipo === '2') return { tipo: 'NC', descripcion: 'Nota de Crédito', odoo: 'in_refund', signo: -1 };
  if (tipo === '3') return { tipo: 'ND', descripcion: 'Nota de Débito', odoo: 'in_invoice', signo: 1 };
  if (tipo === '7') return { tipo: 'FAC', descripcion: 'Factura de Contado', odoo: 'in_invoice', signo: 1 };
  return { tipo: 'FAC', descripcion: 'Factura de Compras', odoo: 'in_invoice', signo: 1 };
}

async function idEmpresaColppy() {
  const empresas = (await listarEmpresas()).filter((fila) => !esDemo(fila));
  const empresa = empresas[0];
  const idEmpresa = String((empresa && (empresa.IdEmpresa || empresa.idEmpresa)) || '');
  if (!idEmpresa) throw fallo('Colppy no devolvió la empresa.', 502);
  return idEmpresa;
}

function vistaProveedor(fila) {
  return {
    id: String(fila.idProveedor || ''),
    nombre: String(fila.NombreFantasia || fila.RazonSocial || '').trim(),
    razonSocial: String(fila.RazonSocial || fila.NombreFantasia || '').trim(),
    saldo: numero(fila.Saldo),
    activo: String(fila.Activo) === '1',
    cuit: String(fila.CUIT || '').trim(),
    email: String(fila.Email || '').trim(),
  };
}

async function listarProveedores() {
  const idEmpresa = await idEmpresaColppy();
  if (cacheProveedores.idEmpresa === idEmpresa && Date.now() - cacheProveedores.desde < CACHE_MS) {
    return cacheProveedores.filas;
  }
  const filas = await listarTodo('Proveedor', 'listar_proveedor', idEmpresa, {
    order: [{ field: 'RazonSocial', dir: 'ASC' }],
  });
  const proveedores = filas.map(vistaProveedor).filter((fila) => fila.id && (fila.nombre || fila.razonSocial));
  cacheProveedores = { desde: Date.now(), idEmpresa, filas: proveedores };
  return proveedores;
}

function vistaComprobante(fila) {
  const tipo = tipoFactura(fila);
  const total = Math.round(numero(fila.totalFactura) * tipo.signo * 100) / 100;
  const pagado = Math.round(numero(fila.totalaplicado) * tipo.signo * 100) / 100;
  const saldo = Math.round((total - pagado) * 100) / 100;
  const moneda = String(fila.idMoneda || '');
  return {
    id: String(fila.idFactura || ''),
    numero: String(fila.nroFactura || '').trim() || '—',
    tipo: tipo.tipo,
    tipoOdoo: tipo.odoo,
    fecha: fechaCorta(fila.fechaPago || fila.fechaFactura),
    fechaOrden: String(fila.fechaPago || fila.fechaFactura || ''),
    descripcion: String(fila.descripcion || '').trim() || tipo.descripcion,
    valorMe: moneda && moneda !== '1' && moneda !== '0' ? total : null,
    total,
    pagado,
    saldo,
    estado: String(fila.idEstadoFactura || ''),
  };
}

function conAcumulado(filas) {
  let acumulado = 0;
  return filas.map((fila) => {
    acumulado = Math.round((acumulado + fila.saldo) * 100) / 100;
    return { ...fila, acumulado };
  });
}

async function comprobantesProveedor(idProveedor) {
  const id = String(idProveedor || '').trim();
  if (!id) throw fallo('Falta el proveedor.', 400);
  const idEmpresa = await idEmpresaColppy();
  const filas = await listarTodo('FacturaCompra', 'listar_facturasCompra', idEmpresa, {
    filter: [{ field: 'idProveedor', op: '=', value: id }],
    order: { field: ['idFactura'], order: 'asc' },
  });
  return filas
    .map(vistaComprobante)
    .sort((a, b) => String(a.fechaOrden).localeCompare(String(b.fechaOrden)) || String(a.numero).localeCompare(String(b.numero)));
}

async function detalleProveedor(idProveedor) {
  const id = String(idProveedor || '').trim();
  if (!id) throw fallo('Falta el proveedor.', 400);
  const idEmpresa = await idEmpresaColppy();
  const [proveedores, comprobantes, leido] = await Promise.all([
    listarProveedores(),
    comprobantesProveedor(id),
    pedir('Proveedor', 'leer_proveedor', { idEmpresa, idProveedor: id }),
  ]);
  const proveedor = proveedores.find((fila) => fila.id === id);
  if (!proveedor) throw fallo('No se encontró el proveedor.', 404);
  const detalle = (leido.response && leido.response.detalle) || {};
  const cuenta = conAcumulado(comprobantes);
  const adeudadas = conAcumulado(comprobantes.filter((fila) => Math.abs(fila.saldo) > 0.009 && fila.estado !== '5'));
  return {
    proveedor: {
      ...proveedor,
      telefono: String(detalle.Telefono || '').trim(),
      direccion: String(detalle.DirFiscal || detalle.DirPostal || '').trim(),
      ciudad: String(detalle.DirFiscalCiudad || detalle.DirPostalCiudad || detalle.cityDesc || '').trim(),
      provincia: String(detalle.DirFiscalProvincia || detalle.DirPostalProvincia || detalle.regionDesc || '').trim(),
      cuit: String(detalle.CUIT || proveedor.cuit || '').trim(),
      email: String(detalle.Email || proveedor.email || '').trim(),
      condicionIva: String(detalle.idCondicionIva || '').trim(),
      condicionPago: String(detalle.idCondicionPago || '').trim(),
      retGanancias: String(detalle.idRetGanancias || '').trim(),
      porcentajeIva: String(detalle.porcentajeIVA || '').trim(),
      cbu: String(detalle.CBU || '').trim(),
      banco: String(detalle.DesBanco || detalle.Banco || '').trim(),
      cuenta: String(detalle.NroCuenta || '').trim(),
      planCuenta: String(detalle.planCuentaDescripcion || detalle.idPlanCuenta || '').trim(),
      activo: String(detalle.Activo == null ? (proveedor.activo ? '1' : '0') : detalle.Activo) === '1',
    },
    adeudadas,
    cuenta,
  };
}

module.exports = {
  listarProveedores,
  detalleProveedor,
};
