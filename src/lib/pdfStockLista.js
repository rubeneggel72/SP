const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const { formatCantidad } = require('./format');
const PlantillaPdf = require('../models/PlantillaPdf');

const LOGO = path.join(__dirname, '../../assets/logo-cotizacion.png');
const AZUL = '#1e3a8a';
const TINTA = '#1f2937';
const SUAVE = '#64748b';
const LINEA = '#cbd5e1';
const MARGEN = 36;

const EMPRESA = {
  nombre: 'EC-INGENIERIA',
  lineas: ['Av. Camilo Aldao 58', 'Bella Italia Santa Fe 2301', 'Argentina'],
  email: 'ventas@ec-ingenieria.com',
  web: 'www.ec-ingenieria.com',
};

function fuente(archivo, respaldo) {
  const ruta = path.join('C:/Windows/Fonts', archivo);
  return fs.existsSync(ruta) ? ruta : respaldo;
}

const FUENTE = fuente('arial.ttf', 'Helvetica');
const FUENTE_NEGRITA = fuente('arialbd.ttf', 'Helvetica-Bold');

function diaHoy() {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date()).split('-');
  return `${partes[2]}/${partes[1]}/${partes[0]}`;
}

async function logoActual() {
  const plantilla = await PlantillaPdf.findOne({ clave: 'cotizacion' }).select('logo').lean();
  if (plantilla && plantilla.logo && plantilla.logo.length) return Buffer.from(plantilla.logo.buffer || plantilla.logo);
  if (fs.existsSync(LOGO)) return fs.readFileSync(LOGO);
  return null;
}

function generar(datos, logo) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: MARGEN,
      bufferPages: true,
      info: { Title: datos.titulo, Author: EMPRESA.nombre },
    });
    const partes = [];
    doc.on('data', (parte) => partes.push(parte));
    doc.on('end', () => resolve(Buffer.concat(partes)));
    doc.on('error', reject);

    const derecha = doc.page.width - MARGEN;
    const ancho = derecha - MARGEN;
    const pie = doc.page.height - 36;
    const columnas = [
      { id: 'codigo', titulo: 'CÓDIGO', ancho: 78, align: 'left' },
      { id: 'nombre', titulo: 'NOMBRE', flexible: true, align: 'left' },
      { id: 'stock', titulo: 'STOCK', ancho: 62, align: 'right' },
      { id: 'unidad', titulo: 'UNIDAD', ancho: 62, align: 'left' },
    ];
    const fijo = columnas.reduce((suma, col) => suma + (col.ancho || 0), 0);
    const nombreAncho = Math.max(180, ancho - fijo);
    let x = MARGEN;
    columnas.forEach((col) => {
      col.x = x;
      col.w = col.flexible ? nombreAncho : col.ancho;
      x += col.w;
    });

    let y = MARGEN;

    function asegurar(alto) {
      if (y + alto <= pie) return;
      doc.addPage();
      y = MARGEN;
      encabezadoTabla();
    }

    function encabezadoTabla() {
      doc.font(FUENTE_NEGRITA).fontSize(7.5).fillColor(SUAVE);
      columnas.forEach((col) => {
        doc.text(col.titulo, col.x + 3, y, { width: col.w - 6, align: col.align });
      });
      y += 12;
      doc.moveTo(MARGEN, y).lineTo(derecha, y).strokeColor(LINEA).lineWidth(0.6).stroke();
      y += 6;
    }

    if (logo) {
      try { doc.image(logo, MARGEN, y, { fit: [62, 62] }); } catch (err) { /* el logo no se pudo dibujar */ }
    }
    doc.font(FUENTE_NEGRITA).fontSize(11).fillColor(TINTA);
    doc.text(EMPRESA.nombre, MARGEN, y, { width: ancho, align: 'right' });
    doc.font(FUENTE).fontSize(8).fillColor(SUAVE);
    EMPRESA.lineas.forEach((linea, i) => {
      doc.text(linea, MARGEN, y + 16 + i * 11, { width: ancho, align: 'right' });
    });
    y += 74;
    doc.font(FUENTE_NEGRITA).fontSize(15).fillColor(AZUL);
    doc.text(datos.titulo, MARGEN, y, { width: ancho });
    y += 22;
    doc.font(FUENTE).fontSize(9).fillColor(TINTA);
    doc.text(datos.detalle, MARGEN, y, { width: ancho });
    y += 16;
    doc.font(FUENTE).fontSize(8).fillColor(SUAVE);
    doc.text(`${datos.fecha} · ${datos.productos.length} ${datos.productos.length === 1 ? 'producto' : 'productos'}`, MARGEN, y, { width: ancho });
    y += 18;
    encabezadoTabla();

    if (!datos.productos.length) {
      doc.font(FUENTE).fontSize(10).fillColor(SUAVE);
      doc.text('No hay productos para listar.', MARGEN, y, { width: ancho });
    }

    datos.productos.forEach((producto, indice) => {
      doc.font(FUENTE).fontSize(8.5);
      const altoNombre = doc.heightOfString(producto.nombre || '—', { width: columnas[1].w - 6 });
      const alto = Math.max(16, altoNombre + 6);
      asegurar(alto);
      if (indice % 2) {
        doc.save();
        doc.rect(MARGEN, y - 2, ancho, alto).fill('#f8fafc');
        doc.restore();
      }
      const valores = {
        codigo: producto.codigo || '—',
        nombre: String(producto.nombre || '—').replace(/\s+/g, ' ').trim() || '—',
        stock: formatCantidad(producto.stock),
        unidad: producto.unidad || '—',
      };
      columnas.forEach((col) => {
        doc.font(FUENTE).fontSize(8.5).fillColor(TINTA);
        doc.text(valores[col.id], col.x + 3, y, { width: col.w - 6, align: col.align });
      });
      y += alto;
    });

    const rango = doc.bufferedPageRange();
    for (let i = 0; i < rango.count; i += 1) {
      doc.switchToPage(rango.start + i);
      const margenAbajo = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      const base = doc.page.height - 24;
      doc.font(FUENTE).fontSize(8).fillColor(SUAVE);
      doc.text(`${EMPRESA.email} - ${EMPRESA.web}`, MARGEN, base, { width: ancho - 70, lineBreak: false });
      doc.text(`Página ${i + 1} / ${rango.count}`, MARGEN, base, { width: ancho, align: 'right', lineBreak: false });
      doc.page.margins.bottom = margenAbajo;
    }
    doc.end();
  });
}

function nombreArchivo(q) {
  const base = String(q || 'stock')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'stock';
  return `stock-${base}.pdf`;
}

async function generarPdfStockLista({ productos, q, almacen }) {
  const filtro = String(q || '').trim();
  const datos = {
    titulo: 'Listado de stock',
    detalle: [
      filtro ? `Búsqueda: ${filtro}` : 'Todos los productos',
      almacen ? `Almacén: ${almacen}` : '',
    ].filter(Boolean).join(' · '),
    fecha: diaHoy(),
    productos: productos || [],
  };
  const logo = await logoActual();
  const buffer = await generar(datos, logo);
  return { buffer, nombre: nombreArchivo(filtro) };
}

module.exports = { generarPdfStockLista };
