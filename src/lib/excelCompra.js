const XLSX = require('xlsx');
const { leerImpresion, flagImpresion, aplicarTotalesIva } = require('./pdfCompra');

function rotulos(ingles) {
  if (ingles) {
    return {
      producto: 'Product',
      descripcion: 'Description',
      notas: 'Notes',
      link: 'Link',
      cantidad: 'Qty',
      precio: 'Unit price',
      iva: 'VAT',
      importe: 'Subtotal',
      total: 'Total',
    };
  }
  return {
    producto: 'Producto',
    descripcion: 'Descripción',
    notas: 'Notas',
    link: 'Link',
    cantidad: 'Cantidad',
    precio: 'P. unitario',
    iva: 'IVA',
    importe: 'Subtotal',
    total: 'Total',
  };
}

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

function armarHoja(datos) {
  const t = rotulos(datos.ingles);
  const verPrecio = !datos.sinPrecios;
  const verLink = Boolean(datos.links);
  const encabezado = [t.producto, t.descripcion, t.notas];
  if (verLink) encabezado.push(t.link);
  encabezado.push(t.cantidad);
  if (verPrecio) encabezado.push(t.precio);
  if (verPrecio && !datos.sinIva) encabezado.push(t.iva);
  if (verPrecio) encabezado.push(t.importe);
  if (verPrecio && !datos.sinIva) encabezado.push(t.total);

  const filas = [encabezado];
  const links = [];
  (datos.lineas || []).forEach((linea) => {
    if (linea.tipo) return;
    const producto = datos.ingles ? (linea.nombre || '') : (linea.nombreEs || linea.nombre || '');
    const fila = [producto, linea.detalle || '', linea.notas || ''];
    if (verLink) {
      const url = linea.link || '';
      fila.push(url);
      if (/^https?:\/\//i.test(url)) links.push({ fila: filas.length, col: fila.length - 1, url });
    }
    fila.push(cantidadExcel(linea.cantidad));
    if (verPrecio) fila.push(precioExcel(linea.precio));
    if (verPrecio && !datos.sinIva) fila.push(precioExcel(linea.iva));
    if (verPrecio) fila.push(precioExcel(linea.neto == null ? linea.importe : linea.neto));
    if (verPrecio && !datos.sinIva) fila.push(precioExcel(linea.total));
    filas.push(fila);
  });
  if (verPrecio) {
    filas.push([]);
    if (!datos.sinIva) {
      filas.push([t.importe, precioExcel(datos.neto)]);
      filas.push([t.iva, precioExcel(datos.impuesto)]);
    }
    filas.push([t.total, precioExcel(datos.sinIva ? datos.neto : datos.total)]);
  }

  const hoja = XLSX.utils.aoa_to_sheet(filas);
  const anchos = [{ wch: 42 }, { wch: 48 }, { wch: 28 }];
  if (verLink) anchos.push({ wch: 42 });
  anchos.push({ wch: 12 });
  if (verPrecio) anchos.push({ wch: 14 });
  if (verPrecio && !datos.sinIva) anchos.push({ wch: 10 });
  if (verPrecio) anchos.push({ wch: 14 });
  if (verPrecio && !datos.sinIva) anchos.push({ wch: 14 });
  hoja['!cols'] = anchos;
  hoja['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(filas.length - 1, 0), c: encabezado.length - 1 } }) };
  hoja['!freeze'] = { xSplit: 0, ySplit: 1 };
  links.forEach((item) => {
    const celda = hoja[XLSX.utils.encode_cell({ r: item.fila, c: item.col })];
    if (celda) celda.l = { Target: item.url, Tooltip: item.url };
  });
  return hoja;
}

async function generarExcelCompra(id, opciones) {
  const datos = await leerImpresion(id);
  if (opciones) {
    datos.ingles = flagImpresion(opciones.ingles, datos.ingles);
    datos.links = flagImpresion(opciones.links, datos.links);
    datos.sinPrecios = flagImpresion(opciones.sinPrecios, datos.sinPrecios);
    datos.sinIva = flagImpresion(opciones.sinIva, datos.sinIva);
  }
  aplicarTotalesIva(datos);
  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, armarHoja(datos), datos.ingles ? 'Purchase' : 'Compra');
  const buffer = XLSX.write(libro, { bookType: 'xlsx', type: 'buffer' });
  const prefijo = datos.estado === 'purchase' ? 'orden-compra' : 'solicitud-compra';
  return { buffer, nombre: `${prefijo}-${datos.numero || id}.xlsx` };
}

module.exports = { generarExcelCompra };
