const XLSX = require('xlsx');
const { formatDia } = require('./format');
const { textoOrdenesCompra } = require('./pendienteEntrega');

function cantidadExcel(valor) {
  const num = Number(valor) || 0;
  const redondo = Math.round(num * 1000) / 1000;
  const entero = Math.round(redondo);
  if (Math.abs(redondo - entero) < 0.0005) return entero;
  return redondo;
}

function precioExcel(valor) {
  return Math.round((Number(valor) || 0) * 100) / 100;
}

function diaExcel(valor) {
  return valor ? formatDia(valor) : '—';
}

function generarExcelPendiente(filas) {
  const encabezado = [
    'Nº orden',
    'Cliente',
    'Fecha de venta',
    'Fecha de entrega',
    'Producto',
    'Cant',
    'Precio u. USD',
    'Descuento %',
    'Precio 1 USD',
    'Subtotal',
    'Despachado',
    'Pendiente',
    'EPC',
    'Órdenes EPC',
    'Comprado sin recibir',
    'Órdenes compradas',
    'En trámite de compras',
    'Órdenes en trámite',
  ];
  const datos = [encabezado];
  (filas || []).forEach((fila) => {
    datos.push([
      fila.numero || '—',
      fila.cliente || '—',
      diaExcel(fila.fecha),
      diaExcel(fila.entrega),
      fila.producto || '—',
      cantidadExcel(fila.cantidad),
      precioExcel(fila.precio),
      cantidadExcel(fila.descuento),
      precioExcel(fila.precio1),
      precioExcel(fila.subtotal),
      cantidadExcel(fila.despachado),
      cantidadExcel(fila.pendiente),
      cantidadExcel(fila.epc),
      textoOrdenesCompra(fila.epcOrdenes) || '—',
      cantidadExcel(fila.compradoSinRecibir && fila.compradoSinRecibir.cantidad),
      textoOrdenesCompra(fila.compradoSinRecibir && fila.compradoSinRecibir.ordenes) || '—',
      cantidadExcel(fila.tramiteCompras && fila.tramiteCompras.cantidad),
      textoOrdenesCompra(fila.tramiteCompras && fila.tramiteCompras.ordenes) || '—',
    ]);
  });
  const hoja = XLSX.utils.aoa_to_sheet(datos);
  hoja['!cols'] = [
    { wch: 12 },
    { wch: 36 },
    { wch: 16 },
    { wch: 18 },
    { wch: 42 },
    { wch: 10 },
    { wch: 14 },
    { wch: 13 },
    { wch: 14 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 10 },
    { wch: 28 },
    { wch: 22 },
    { wch: 36 },
    { wch: 22 },
    { wch: 36 },
  ];
  hoja['!autofilter'] = {
    ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(datos.length - 1, 0), c: encabezado.length - 1 } }),
  };
  hoja['!freeze'] = { xSplit: 0, ySplit: 1 };
  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, hoja, 'Pendiente');
  const buffer = XLSX.write(libro, { bookType: 'xlsx', type: 'buffer' });
  return { buffer, nombre: 'pendiente-entrega.xlsx' };
}

module.exports = { generarExcelPendiente };
