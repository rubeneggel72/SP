const path = require('path');
const PDFDocument = require('pdfkit');
const { formatPrecio, formatCantidad, formatFecha } = require('./format');

const ENCABEZADO = path.join(__dirname, '../../assets/encabezado.png');
const ALTO_ENCABEZADO = 120;

function pdfSafe(value) {
  return String(value ?? '')
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/\u2022/g, '*')
    .replace(/\u00a0/g, ' ')
    .replace(/[^\n\r\t\u0020-\u00ff]/g, '');
}

function archivoPdf(titulo) {
  const base = String(titulo || 'cotizacion')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 50) || 'cotizacion';
  return `cotizacion-${base}.pdf`;
}

function generarPdf(quote) {
  const data = {
    titulo: pdfSafe(quote.titulo),
    numero: pdfSafe(quote.numero),
    cliente: pdfSafe(quote.cliente),
    nota: pdfSafe(quote.nota),
    createdAt: quote.createdAt,
    usuario: { email: pdfSafe(quote.usuario && quote.usuario.email) },
    items: (quote.items || []).map((item) => ({
      cantidad: item.cantidad,
      precioVenta: item.precioVenta,
      precioEst: item.precioEst,
      descripcion: pdfSafe(item.descripcion),
    })),
  };
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: ALTO_ENCABEZADO + 16, bottom: 54, left: 40, right: 40 },
      bufferPages: true,
      info: {
        Title: data.titulo || 'Cotización',
        Author: data.usuario.email || 'Sputnik',
      },
    });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = doc.page.margins.left;
    const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const bottom = doc.page.height - doc.page.margins.bottom;
    const colCant = 52;
    const colUnit = 78;
    const colVenta = 84;
    const colDesc = width - colCant - colUnit - colVenta;
    const descWidth = colDesc - 8;
    const maxTextH = doc.page.height - doc.page.margins.top - doc.page.margins.bottom - 36;

    function ponerEncabezado() {
      doc.image(ENCABEZADO, 0, 0, { width: doc.page.width, height: ALTO_ENCABEZADO });
      doc.x = doc.page.margins.left;
      doc.y = doc.page.margins.top;
    }

    doc.on('pageAdded', ponerEncabezado);
    ponerEncabezado();

    function tableHeader() {
      const y = doc.y;
      doc.save();
      doc.rect(left, y, width, 18).fill('#1e6b45');
      doc.restore();
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#ffffff');
      const ty = y + 5;
      doc.text('CANTIDAD', left + 4, ty, { width: colCant - 8, lineBreak: false });
      doc.text('DESCRIPCIÓN', left + colCant + 4, ty, { width: colDesc - 8, lineBreak: false });
      doc.text('P. UNITARIO', left + colCant + colDesc, ty, { width: colUnit - 6, align: 'right', lineBreak: false });
      doc.text('PRECIO VENTA', left + colCant + colDesc + colUnit, ty, { width: colVenta - 6, align: 'right', lineBreak: false });
      doc.y = y + 18;
      doc.fillColor('#1c2421').font('Helvetica');
    }

    function splitToFit(text) {
      doc.font('Helvetica').fontSize(9);
      const source = text || '—';
      if (doc.heightOfString(source, { width: descWidth }) <= maxTextH) return [source];
      const parts = [];
      let rest = source;
      let guard = 0;
      while (rest && guard < 40) {
        guard += 1;
        if (doc.heightOfString(rest, { width: descWidth }) <= maxTextH) {
          parts.push(rest);
          break;
        }
        let lo = 1;
        let hi = rest.length;
        let best = 1;
        while (lo <= hi) {
          const mid = Math.floor((lo + hi) / 2);
          if (doc.heightOfString(rest.slice(0, mid), { width: descWidth }) <= maxTextH) {
            best = mid;
            lo = mid + 1;
          } else {
            hi = mid - 1;
          }
        }
        let cut = Math.max(best, 1);
        const window = rest.slice(0, cut);
        const br = Math.max(window.lastIndexOf(', '), window.lastIndexOf(' '));
        if (br > 40) cut = br + 1;
        parts.push(rest.slice(0, cut).trim());
        const next = rest.slice(cut).trim();
        if (!next || next === rest) break;
        rest = next;
      }
      return parts.length ? parts : [source.slice(0, 2000)];
    }

    doc.font('Helvetica-Bold').fontSize(18).fillColor('#16382b').text('Cotización', left, doc.y);
    doc.moveDown(0.35);
    doc.moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor('#c5d7bc').lineWidth(1).stroke();
    doc.moveDown(0.55);

    doc.font('Helvetica-Bold').fontSize(12).fillColor('#1c2421').text(data.titulo || 'Sin título', { width });
    doc.moveDown(0.3);
    doc.font('Helvetica').fontSize(10).fillColor('#1c2421');
    doc.text(`Número: ${data.numero || '—'}`);
    doc.text(`Cliente: ${data.cliente || '—'}`);
    doc.text(`Fecha: ${formatFecha(data.createdAt)}`);
    doc.text(`Usuario: ${data.usuario.email || '—'}`);
    if (data.nota && data.nota.trim()) {
      doc.moveDown(0.3);
      doc.font('Helvetica-Bold').fontSize(10).text('Aclaraciones');
      doc.font('Helvetica').text(data.nota.trim(), { width });
    }
    doc.moveDown(0.7);
    tableHeader();

    const items = data.items;
    if (!items.length) {
      doc.moveDown(0.5);
      doc.font('Helvetica').fontSize(10).fillColor('#5c6b62').text('Esta cotización no tiene ítems.');
    }

    items.forEach((item, index) => {
      const desc = String(item.descripcion || '').trim() || '—';
      const explicito = item.precioVenta != null && item.precioVenta !== '';
      const precioNum = explicito ? item.precioVenta : item.precioEst;
      const hayEstimado = !explicito && item.precioEst != null && item.precioEst !== '';
      const precioTxt = precioNum == null || precioNum === '' ? '—' : formatPrecio(precioNum);
      const cantNum = Number(item.cantidad);
      const importeNum = Number.isFinite(Number(precioNum)) && Number.isFinite(cantNum) ? cantNum * Number(precioNum) : null;
      const importeTxt = importeNum == null ? '—' : formatPrecio(importeNum);
      const parts = splitToFit(desc);
      const zebra = index % 2 === 0;

      parts.forEach((part, partIndex) => {
        doc.font('Helvetica').fontSize(9);
        const textH = doc.heightOfString(part, { width: descWidth });
        const rowH = Math.max(textH, 12) + 10;
        if (doc.y + rowH > bottom && doc.y > doc.page.margins.top + 24) {
          doc.addPage();
          tableHeader();
        }
        const y = doc.y;
        if (zebra) {
          doc.save();
          doc.rect(left, y, width, rowH).fill('#f3f8f0');
          doc.restore();
        }
        const ty = y + 5;
        doc.font('Helvetica').fontSize(9).fillColor('#1c2421');
        if (partIndex === 0) {
          doc.text(formatCantidad(item.cantidad), left + 4, ty, { width: colCant - 8 });
        }
        doc.text(part, left + colCant + 4, ty, { width: descWidth });
        if (partIndex === 0) {
          doc.fillColor(hayEstimado ? '#1554c0' : '#1c2421');
          doc.font(hayEstimado ? 'Helvetica-Bold' : 'Helvetica');
          doc.text(precioTxt, left + colCant + colDesc, ty, { width: colUnit - 6, align: 'right' });
          doc.text(importeTxt, left + colCant + colDesc + colUnit, ty, { width: colVenta - 6, align: 'right' });
        }
        doc.y = y + rowH;
        doc.save();
        doc.moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor('#e0eadc').lineWidth(0.5).stroke();
        doc.restore();
        doc.fillColor('#1c2421').font('Helvetica');
      });
    });

    let total = 0;
    items.forEach((item) => {
      const explicito = item.precioVenta != null && item.precioVenta !== '';
      const precio = Number(explicito ? item.precioVenta : item.precioEst);
      const cant = Number(item.cantidad);
      if (Number.isFinite(precio) && Number.isFinite(cant)) total += cant * precio;
    });
    const altoTotal = 22;
    if (doc.y + altoTotal > bottom) doc.addPage();
    const yTotal = doc.y + 6;
    const anchoTotal = 220;
    const xTotal = left + width - anchoTotal;
    doc.save();
    doc.rect(xTotal, yTotal, anchoTotal, altoTotal).fill('#16382b');
    doc.restore();
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#ffffff');
    doc.text('TOTAL COTIZADO', xTotal + 8, yTotal + 6, { width: 108, lineBreak: false });
    doc.text(formatPrecio(total), xTotal + 112, yTotal + 6, { width: 100, align: 'right', lineBreak: false });
    doc.y = yTotal + altoTotal;
    doc.fillColor('#1c2421').font('Helvetica');

    doc.moveDown(0.7);
    if (doc.y + 40 > bottom) {
      doc.addPage();
    }
    doc.font('Helvetica').fontSize(8).fillColor('#5c6b62').text(
      'Los precios en azul corresponden al precio estimado de catálogo, porque ese ítem no tiene un precio venta unitario cargado.',
      left,
      doc.y,
      { width }
    );

    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i += 1) {
      doc.switchToPage(range.start + i);
      const bottomMargin = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc.font('Helvetica').fontSize(8).fillColor('#7a887f').text(
        `Página ${i + 1} de ${range.count}`,
        left,
        doc.page.height - 36,
        { width, align: 'center', lineBreak: false }
      );
      doc.page.margins.bottom = bottomMargin;
    }

    doc.end();
  });
}

module.exports = { generarPdf, archivoPdf };
