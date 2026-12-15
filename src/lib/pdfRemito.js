const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');

const LOGO = path.join(__dirname, '../../assets/logo-cotizacion.png');
const AZUL = '#1e3a8a';
const TINTA = '#1f2937';
const SUAVE = '#64748b';
const LINEA = '#cbd5e1';
const MARGEN = 36;

const ROTULOS = {
  ec: {
    nombre: 'EC-INGENIERIA',
    lineas: ['Av. Camilo Aldao 58', 'Bella Italia Santa Fe 2301', 'Argentina'],
    email: 'ventas@ec-ingenieria.com',
    web: 'www.ec-ingenieria.com',
  },
  ec2: {
    nombre: 'ECU',
    lineas: ['Av. Camilo Aldao 58', 'Bella Italia Santa Fe 2301', 'Argentina'],
    email: 'ventas@ec-ingenieria.com',
    web: 'www.ec-ingenieria.com',
  },
};

function fuente(archivo, respaldo) {
  const ruta = path.join('C:/Windows/Fonts', archivo);
  return fs.existsSync(ruta) ? ruta : respaldo;
}

const FUENTE = fuente('arial.ttf', 'Helvetica');
const FUENTE_NEGRITA = fuente('arialbd.ttf', 'Helvetica-Bold');

function dia(fecha) {
  if (!fecha) return '';
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(fecha)).split('-');
  return `${partes[2]}/${partes[1]}/${partes[0]}`;
}

function cantidadPdf(valor) {
  return Number(valor || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function generar(remito, logo) {
  const empresa = ROTULOS[remito.empresa === 'ec2' ? 'ec2' : 'ec'];
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: MARGEN,
      bufferPages: true,
      info: { Title: `Remito ${remito.numero}`, Author: empresa.nombre },
    });
    const partes = [];
    doc.on('data', (parte) => partes.push(parte));
    doc.on('end', () => resolve(Buffer.concat(partes)));
    doc.on('error', reject);

    const derecha = doc.page.width - MARGEN;
    const ancho = derecha - MARGEN;
    const pie = doc.page.height - 32;
    const columnas = [
      { id: 'desc', titulo: 'DESCRIPCIÓN', flexible: true, align: 'left' },
      { id: 'cant', titulo: 'CANTIDAD', ancho: 68, align: 'center' },
    ];
    const fijo = columnas.reduce((suma, col) => suma + (col.ancho || 0), 0);
    const descAncho = Math.max(160, ancho - fijo);
    let x = MARGEN;
    columnas.forEach((col) => {
      col.x = x;
      col.w = col.flexible ? descAncho : col.ancho;
      x += col.w;
    });

    let y = MARGEN;

    function asegurar(alto) {
      if (y + alto <= pie) return;
      doc.addPage();
      y = MARGEN;
    }

    function bloqueDerecha(lineas, inicio) {
      let cursor = inicio;
      lineas.forEach((fila, indice) => {
        doc.font(indice === 0 ? FUENTE_NEGRITA : FUENTE).fontSize(9).fillColor(TINTA);
        const alto = doc.heightOfString(fila, { width: 230, align: 'right' });
        doc.text(fila, derecha - 230, cursor, { width: 230, align: 'right', lineGap: 1 });
        cursor += alto + 1;
      });
      return cursor;
    }

    if (logo) {
      try { doc.image(logo, MARGEN, y, { fit: [68, 68] }); } catch (err) { /* el logo no se pudo dibujar */ }
    }
    const finEmpresa = bloqueDerecha([empresa.nombre].concat(empresa.lineas), y);
    y = Math.max(y + 78, finEmpresa + 14);
    const clienteLineas = [remito.cliente || '—'];
    const finCliente = bloqueDerecha(clienteLineas, y);
    const tituloY = Math.max(MARGEN + 86, y);
    doc.font(FUENTE_NEGRITA).fontSize(15).fillColor(AZUL);
    doc.text(`Remito ${remito.numero}`, MARGEN, tituloY, { width: ancho - 240 });
    y = Math.max(finCliente + 16, tituloY + 28);

    const metas = [
      ['Fecha', dia(remito.fecha) || '—'],
      ['Orden de venta', remito.ventaNumero || '—'],
      ['Título', remito.titulo || '—'],
    ];
    const metaAncho = ancho / metas.length;
    metas.forEach((meta, indice) => {
      const mx = MARGEN + metaAncho * indice;
      doc.font(FUENTE).fontSize(8).fillColor(SUAVE).text(meta[0], mx, y, { width: metaAncho - 8 });
      doc.font(FUENTE).fontSize(10).fillColor(TINTA).text(meta[1], mx, y + 12, { width: metaAncho - 8 });
    });
    y += 36;

    function encabezadoTabla() {
      asegurar(22);
      doc.font(FUENTE_NEGRITA).fontSize(7.5).fillColor(SUAVE);
      columnas.forEach((col) => {
        doc.text(col.titulo, col.x + 3, y, { width: col.w - 6, align: col.align });
      });
      y += 14;
      doc.moveTo(MARGEN, y).lineTo(derecha, y).strokeColor(LINEA).lineWidth(0.6).stroke();
      y += 6;
    }

    encabezadoTabla();
    (remito.productos || []).forEach((linea) => {
      const detalle = linea.detalle && linea.detalle !== linea.producto ? linea.detalle : '';
      doc.font(FUENTE).fontSize(8);
      const detalleAlto = detalle ? doc.heightOfString(detalle, { width: columnas[0].w - 6 }) : 0;
      doc.font(FUENTE_NEGRITA).fontSize(9);
      const nombreAlto = doc.heightOfString(linea.producto || '—', { width: columnas[0].w - 6 });
      const alto = nombreAlto + detalleAlto + 10;
      asegurar(alto + 4);
      const inicio = y;
      doc.font(FUENTE_NEGRITA).fontSize(9).fillColor(TINTA);
      doc.text(linea.producto || '—', columnas[0].x + 3, y, { width: columnas[0].w - 6 });
      if (detalle) {
        doc.font(FUENTE).fontSize(8).fillColor(SUAVE);
        doc.text(detalle, columnas[0].x + 3, inicio + nombreAlto + 1, { width: columnas[0].w - 6 });
      }
      const cant = columnas[1];
      doc.font(FUENTE).fontSize(9).fillColor(TINTA);
      doc.text(cantidadPdf(linea.cantidad), cant.x + 3, inicio, { width: cant.w - 6, align: 'center' });
      y = inicio + alto;
    });

    const rango = doc.bufferedPageRange();
    for (let i = 0; i < rango.count; i += 1) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0;
      const base = doc.page.height - 36;
      doc.moveTo(MARGEN, base - 8).lineTo(derecha, base - 8).strokeColor(LINEA).lineWidth(0.4).stroke();
      const contacto = [`email: ${empresa.email}`, empresa.web].filter(Boolean).join(' - ');
      doc.font(FUENTE).fontSize(8).fillColor(SUAVE);
      doc.text(contacto, MARGEN, base, { width: ancho - 70, lineBreak: false });
      doc.text(`Página ${i + 1} / ${rango.count}`, MARGEN, base, { width: ancho, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}

async function generarPdfRemito(remito) {
  const logo = fs.existsSync(LOGO) ? fs.readFileSync(LOGO) : null;
  const buffer = await generar(remito, logo);
  const marca = remito.empresa === 'ec2' ? 'ECU' : 'EC';
  return { buffer, nombre: `remito-${marca}-${remito.numero || 'sin-numero'}.pdf` };
}

module.exports = { generarPdfRemito };
