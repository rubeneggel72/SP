const bwipjs = require('bwip-js');
const PDFDocument = require('pdfkit');

const MM = 72 / 25.4;

function fallo(mensaje, status) {
  const err = new Error(mensaje);
  err.status = status;
  return err;
}

function texto(valor) {
  return String(valor || '').replace(/\s+/g, ' ').trim();
}

function valorDe(producto) {
  return texto(producto.barcode) || texto(producto.nombre) || texto(producto.codigo) || String(producto.odooId || '');
}

async function simbolo(tipo, valor) {
  if (tipo !== 'barra' && tipo !== 'qr') return null;
  if (!valor) throw fallo('El producto no tiene código para la etiqueta.', 400);
  const opciones = tipo === 'qr'
    ? { bcid: 'qrcode', text: valor, scale: 4 }
    : { bcid: 'code128', text: valor, scale: 2, height: 12, includetext: false };
  try {
    return await bwipjs.toBuffer(opciones);
  } catch (err) {
    throw fallo('Ese código no se puede dibujar en la etiqueta.', 400);
  }
}

function pdfDe(dibujar, opciones) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: opciones.size,
      margins: opciones.margins,
      info: { Title: opciones.titulo || 'Etiqueta' },
    });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    dibujar(doc);
    doc.end();
  });
}

function recortar(doc, textoLinea, ancho, fuente, tam) {
  doc.font(fuente).fontSize(tam);
  if (doc.widthOfString(textoLinea) <= ancho) return textoLinea;
  let corte = textoLinea;
  while (corte.length > 1 && doc.widthOfString(`${corte}…`) > ancho) corte = corte.slice(0, -1);
  return `${corte}…`;
}

function dibujarEtiqueta(doc, caja, datos) {
  const { x, y, w, h } = caja;
  doc.save();
  doc.rect(x, y, w, h).stroke('#94a3b8');
  const pad = 6;
  const ancho = w - pad * 2;
  let cursor = y + pad;
  doc.fillColor('#111827').font('Helvetica-Bold').fontSize(9);
  const nombre = recortar(doc, datos.nombre || 'Producto', ancho, 'Helvetica-Bold', 9);
  doc.text(nombre, x + pad, cursor, { width: ancho, height: 12, lineBreak: false });
  cursor += 12;
  doc.font('Helvetica').fontSize(8).fillColor('#334155');
  const linea = [datos.codigo, datos.valor && datos.valor !== datos.codigo ? datos.valor : ''].filter(Boolean).join('  ·  ');
  if (linea) {
    doc.text(recortar(doc, linea, ancho, 'Helvetica', 8), x + pad, cursor, { width: ancho, height: 11, lineBreak: false });
    cursor += 12;
  }
  if (datos.png) {
    const alto = Math.max(18, h - (cursor - y) - pad);
    const lado = datos.tipo === 'qr' ? Math.min(ancho, alto) : ancho;
    const ix = x + pad + (datos.tipo === 'qr' ? Math.max(0, (ancho - lado) / 2) : 0);
    doc.image(datos.png, ix, cursor, datos.tipo === 'qr' ? { fit: [lado, lado] } : { fit: [ancho, alto], align: 'center' });
  }
  doc.restore();
}

async function etiquetaProducto(producto, opciones) {
  const tipo = opciones.tipo === 'barra' || opciones.tipo === 'qr' ? opciones.tipo : '';
  const valor = valorDe(producto);
  const png = await simbolo(tipo, valor);
  const datos = {
    nombre: texto(producto.nombre) || 'Producto',
    codigo: texto(producto.codigo),
    valor,
    tipo,
    png,
  };
  const filas = Number(opciones.filas);
  const columnas = Number(opciones.columnas);
  const hoja = Number.isInteger(filas) && filas > 0 && Number.isInteger(columnas) && columnas > 0;
  if (hoja) {
    if (filas < 1 || filas > 20 || columnas < 1 || columnas > 8) {
      throw fallo('Las filas van de 1 a 20 y las columnas de 1 a 8.', 400);
    }
    const margen = 10 * MM;
    return pdfDe((doc) => {
      const ancho = doc.page.width - margen * 2;
      const alto = doc.page.height - margen * 2;
      const w = ancho / columnas;
      const h = alto / filas;
      for (let fila = 0; fila < filas; fila += 1) {
        for (let col = 0; col < columnas; col += 1) {
          dibujarEtiqueta(doc, { x: margen + col * w, y: margen + fila * h, w, h }, datos);
        }
      }
    }, { size: 'A4', margins: { top: 0, bottom: 0, left: 0, right: 0 }, titulo: 'Etiquetas' });
  }
  const ancho = 100 * MM;
  const alto = 54 * MM;
  return pdfDe((doc) => {
    dibujarEtiqueta(doc, { x: 0, y: 0, w: ancho, h: alto }, datos);
  }, { size: [ancho, alto], margins: { top: 0, bottom: 0, left: 0, right: 0 }, titulo: 'Etiqueta' });
}

module.exports = { etiquetaProducto };
