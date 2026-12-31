const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const { formatCantidad, formatDia } = require('./format');
const PlantillaPdf = require('../models/PlantillaPdf');

const LOGO = path.join(__dirname, '../../assets/logo-cotizacion.png');
const AZUL = '#1e3a8a';
const TINTA = '#1f2937';
const SUAVE = '#64748b';
const LINEA = '#cbd5e1';
const TOTAL = '#1e293b';
const MARGEN = 36;
const PAD = 6;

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

function notaLinea(grupo, item) {
  if (grupo.generico) return '';
  const detalle = String(item.detalle || '').replace(/\s+/g, ' ').trim();
  const nombres = [grupo.producto, item.nombreLinea]
    .map((nombre) => String(nombre || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (!detalle || nombres.includes(detalle)) return '';
  const prefijo = nombres.find((nombre) => detalle.startsWith(nombre));
  if (prefijo) return detalle.slice(prefijo.length).replace(/^[\s\-–:]+/, '').trim();
  return detalle;
}

function textoCompra(etiqueta, dato) {
  const cantidad = formatCantidad(dato && dato.cantidad);
  const ordenes = (dato && dato.ordenes || []).map((orden) => {
    const fecha = orden.fecha ? formatDia(orden.fecha) : '';
    return fecha ? `${orden.numero || '—'} ${fecha}` : (orden.numero || '—');
  }).filter(Boolean);
  return `${etiqueta}: ${cantidad || '0'}${ordenes.length ? ` · ${ordenes.join(', ')}` : ''}`;
}

function textoEpc(grupo) {
  const cantidad = formatCantidad(grupo.epc) || '0';
  const ordenes = (grupo.epcOrdenes || []).map((orden) => orden.numero).filter(Boolean);
  return `Listo en el proveedor (EPC): ${cantidad}${ordenes.length ? ` · ${ordenes.join(', ')}` : ''}`;
}

function textosCompra(grupo) {
  return [
    textoEpc(grupo),
    textoCompra('Comprado sin recibir', grupo.compradoSinRecibir),
    textoCompra('En trámite de compras', grupo.tramiteCompras),
  ];
}

function textoDetalle(grupo, item) {
  const partes = [item.numero || '—', item.cliente || '—'];
  if (item.titulo) partes.push(item.titulo);
  const nota = notaLinea(grupo, item);
  if (nota) partes.push(nota);
  return partes.join(' · ');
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
      info: { Title: 'Resumen pendiente a entrega', Author: EMPRESA.nombre },
    });
    const partes = [];
    doc.on('data', (parte) => partes.push(parte));
    doc.on('end', () => resolve(Buffer.concat(partes)));
    doc.on('error', reject);

    const derecha = doc.page.width - MARGEN;
    const ancho = derecha - MARGEN;
    const pie = doc.page.height - 52;
    const columnas = [
      { id: 'desc', titulo: 'DESCRIPCIÓN', flexible: true, align: 'left' },
      { id: 'venta', titulo: 'F. VENTA', ancho: 58, align: 'center' },
      { id: 'entrega', titulo: 'F. ENTREGA', ancho: 64, align: 'center' },
      { id: 'cant', titulo: 'PEDIDO', ancho: 52, align: 'right' },
      { id: 'desp', titulo: 'DESPACHADO', ancho: 68, align: 'right' },
      { id: 'pend', titulo: 'PENDIENTE', ancho: 62, align: 'right' },
    ];
    const fijo = columnas.reduce((suma, col) => suma + (col.ancho || 0), 0);
    const descAncho = Math.max(180, ancho - fijo);
    let x = MARGEN;
    columnas.forEach((col) => {
      col.x = x;
      col.w = col.flexible ? descAncho : col.ancho;
      x += col.w;
    });
    const col = (id) => columnas.find((item) => item.id === id);

    let y = MARGEN;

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
    const finEmpresa = bloqueDerecha([EMPRESA.nombre].concat(EMPRESA.lineas), y);
    y = Math.max(y + 78, finEmpresa + 14);
    doc.font(FUENTE_NEGRITA).fontSize(15).fillColor(AZUL);
    doc.text('Resumen pendiente a entrega', MARGEN, y, { width: ancho });
    y += 24;

    const metas = [
      ['Fecha', datos.fecha || '—'],
      ['Órdenes', String(datos.ordenes || 0)],
      ['Productos', String(datos.grupos.length)],
      ['Renglones', String(datos.renglones || 0)],
    ];
    const metaAncho = ancho / metas.length;
    metas.forEach((meta, indice) => {
      const mx = MARGEN + metaAncho * indice;
      doc.font(FUENTE).fontSize(8).fillColor(SUAVE).text(meta[0], mx, y, { width: metaAncho - 8 });
      doc.font(FUENTE).fontSize(10).fillColor(TINTA).text(meta[1], mx, y + 12, { width: metaAncho - 8 });
    });
    y += 36;

    let tablaTope = null;
    let primeraLinea = true;
    const pieTabla = doc.page.height - 52;

    function cerrarTabla() {
      if (tablaTope == null) return;
      doc.save();
      doc.rect(MARGEN, tablaTope, ancho, Math.max(18, y - tablaTope)).strokeColor(LINEA).lineWidth(0.6).stroke();
      doc.restore();
      tablaTope = null;
      y += 10;
    }

    function encabezadoTabla() {
      if (y + 28 > pieTabla) {
        doc.addPage();
        y = MARGEN;
      }
      tablaTope = y;
      y += PAD;
      doc.font(FUENTE_NEGRITA).fontSize(7.5).fillColor(SUAVE);
      columnas.forEach((item) => {
        doc.text(item.titulo, item.x + PAD, y, { width: item.w - PAD * 2, align: item.align });
      });
      y += 16;
      doc.moveTo(MARGEN, y).lineTo(derecha, y).strokeColor(LINEA).lineWidth(0.5).stroke();
      y += 6;
      primeraLinea = true;
    }

    function asegurarLinea(alto) {
      if (y + alto + PAD <= pieTabla) return;
      y += PAD;
      cerrarTabla();
      doc.addPage();
      y = MARGEN;
      encabezadoTabla();
    }

    function pintarCantidades(fila, inicio, negrita) {
      doc.font(negrita ? FUENTE_NEGRITA : FUENTE).fontSize(negrita ? 9 : 8).fillColor(negrita ? TINTA : SUAVE);
      ['cant', 'desp', 'pend'].forEach((id) => {
        const item = col(id);
        const valor = id === 'cant' ? fila.cantidad : id === 'desp' ? fila.despachado : fila.pendiente;
        doc.text(formatCantidad(valor), item.x + PAD, inicio, { width: item.w - PAD * 2, align: 'right' });
      });
    }

    function pintarFechas(fila, inicio) {
      doc.font(FUENTE).fontSize(8).fillColor(SUAVE);
      [['venta', fila.fecha], ['entrega', fila.entrega]].forEach(([id, valor]) => {
        const item = col(id);
        doc.text(valor ? formatDia(valor) : '—', item.x + PAD, inicio, { width: item.w - PAD * 2, align: 'center' });
      });
    }

    encabezadoTabla();

    datos.grupos.forEach((grupo) => {
      const desc = col('desc');
      const nombre = grupo.producto || '—';
      doc.font(FUENTE_NEGRITA).fontSize(9);
      const nombreAlto = doc.heightOfString(nombre, { width: desc.w - PAD * 2 });
      const compras = textosCompra(grupo);
      doc.font(FUENTE).fontSize(8);
      const altosCompra = compras.map((texto) => Math.max(12, doc.heightOfString(texto, { width: desc.w - PAD * 2 }) + 2));
      const detalles = grupo.detalles || [];
      const textos = detalles.map((item) => textoDetalle(grupo, item));
      const altosDetalle = textos.map((texto) => Math.max(12, doc.heightOfString(texto, { width: desc.w - PAD * 2 - 10 }) + 4));
      const altoGrupo = nombreAlto + 8 + altosCompra.reduce((suma, alto) => suma + alto, 0) + altosDetalle.reduce((suma, alto) => suma + alto, 0);
      asegurarLinea(Math.min(Math.max(altoGrupo, 18) + 8, pieTabla - MARGEN - 36));
      if (!primeraLinea) {
        doc.moveTo(MARGEN, y).lineTo(derecha, y).strokeColor(LINEA).lineWidth(0.35).stroke();
        y += 5;
      }
      primeraLinea = false;
      const inicio = y;
      doc.font(FUENTE_NEGRITA).fontSize(9).fillColor(TINTA);
      doc.text(nombre, desc.x + PAD, y, { width: desc.w - PAD * 2 });
      pintarCantidades(grupo, inicio, true);
      y = inicio + nombreAlto + 4;
      compras.forEach((texto, indice) => {
        doc.font(FUENTE).fontSize(8).fillColor(TINTA);
        doc.text(texto, desc.x + PAD, y, { width: desc.w - PAD * 2 });
        y += altosCompra[indice];
      });
      y += 2;
      textos.forEach((texto, indice) => {
        const item = detalles[indice];
        const altoFila = altosDetalle[indice];
        if (y + altoFila + PAD > pieTabla) {
          y += PAD;
          cerrarTabla();
          doc.addPage();
          y = MARGEN;
          encabezadoTabla();
          primeraLinea = false;
          doc.font(FUENTE_NEGRITA).fontSize(9).fillColor(TINTA);
          doc.text(nombre, desc.x + PAD, y, { width: desc.w - PAD * 2 });
          y += nombreAlto + 4;
          compras.forEach((textoCompraFila, indiceCompra) => {
            doc.font(FUENTE).fontSize(8).fillColor(TINTA);
            doc.text(textoCompraFila, desc.x + PAD, y, { width: desc.w - PAD * 2 });
            y += altosCompra[indiceCompra];
          });
          y += 2;
        }
        doc.font(FUENTE).fontSize(8).fillColor(SUAVE);
        doc.text(texto, desc.x + PAD + 10, y, { width: desc.w - PAD * 2 - 10 });
        pintarFechas(item, y);
        pintarCantidades(item, y, false);
        y += altoFila;
      });
      y += 2;
    });

    y += PAD;
    cerrarTabla();

    const cajaAncho = 250;
    const cajaX = derecha - cajaAncho;
    if (y + 28 > pie) {
      doc.addPage();
      y = MARGEN;
    }
    y += 6;
    doc.rect(cajaX, y - 3, cajaAncho, 20).fill(TOTAL);
    doc.font(FUENTE_NEGRITA).fontSize(9).fillColor('#ffffff');
    doc.text('Pendiente total', cajaX + 8, y, { width: 120 });
    doc.text(formatCantidad(datos.pendiente), cajaX + 120, y, { width: cajaAncho - 130, align: 'right' });
    y += 28;

    const rango = doc.bufferedPageRange();
    for (let i = 0; i < rango.count; i += 1) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0;
      const base = doc.page.height - 36;
      doc.moveTo(MARGEN, base - 8).lineTo(derecha, base - 8).strokeColor(LINEA).lineWidth(0.4).stroke();
      const contacto = [`email: ${EMPRESA.email}`, EMPRESA.web].filter(Boolean).join(' - ');
      doc.font(FUENTE).fontSize(8).fillColor(SUAVE);
      doc.text(contacto, MARGEN, base, { width: ancho - 70, lineBreak: false });
      doc.text(`Página ${i + 1} / ${rango.count}`, MARGEN, base, { width: ancho, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}

async function generarPdfResumenPendiente(filas) {
  const grupos = filas.grupos || [];
  const ordenes = new Set();
  let pendiente = 0;
  let renglones = 0;
  grupos.forEach((grupo) => {
    pendiente += Number(grupo.pendiente) || 0;
    (grupo.detalles || []).forEach((item) => {
      renglones += 1;
      if (item.numero) ordenes.add(item.numero);
    });
  });
  const datos = {
    fecha: diaHoy(),
    grupos,
    ordenes: ordenes.size,
    renglones,
    pendiente: Math.round(pendiente * 1000) / 1000,
  };
  const logo = await logoActual();
  const buffer = await generar(datos, logo);
  return { buffer, nombre: 'resumen-pendiente-entrega.pdf' };
}

module.exports = { generarPdfResumenPendiente };
