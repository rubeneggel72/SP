const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const { formatFecha } = require('./format');

function fuente(archivo, respaldo) {
  const ruta = path.join('C:/Windows/Fonts', archivo);
  return fs.existsSync(ruta) ? ruta : respaldo;
}

const FUENTE = fuente('arial.ttf', 'Helvetica');
const FUENTE_NEGRITA = fuente('arialbd.ttf', 'Helvetica-Bold');

function agruparPorUsuario(filas) {
  const grupos = [];
  const porNombre = new Map();
  (filas || []).forEach((fila) => {
    const nombre = String(fila.usuarioNombre || '').trim() || 'Usuario';
    if (!porNombre.has(nombre)) {
      const grupo = { usuario: nombre, lineas: [] };
      porNombre.set(nombre, grupo);
      grupos.push(grupo);
    }
    porNombre.get(nombre).lineas.push(fila);
  });
  grupos.sort((a, b) => a.usuario.localeCompare(b.usuario, 'es', { sensitivity: 'base' }));
  grupos.forEach((grupo) => {
    grupo.lineas.sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
  });
  return grupos;
}

function generarPdfInstrucciones(filas) {
  const grupos = agruparPorUsuario(filas);
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 48, bottom: 48, left: 48, right: 48 },
      info: { Title: 'Instrucciones del bot' },
    });
    const partes = [];
    doc.on('data', (parte) => partes.push(parte));
    doc.on('end', () => resolve({ buffer: Buffer.concat(partes), nombre: 'instrucciones-bot.pdf' }));
    doc.on('error', reject);

    doc.font(FUENTE_NEGRITA).fontSize(16).fillColor('#1e3a8a').text('Instrucciones del bot');
    doc.moveDown(0.3);
    doc.font(FUENTE).fontSize(10).fillColor('#64748b')
      .text('Versión interpretada por la IA, ordenada por el usuario que enseñó cada renglón.');
    doc.moveDown(1);

    if (!grupos.length) {
      doc.font(FUENTE).fontSize(11).fillColor('#1f2937').text('Todavía no hay instrucciones guardadas.');
    }

    grupos.forEach((grupo) => {
      doc.font(FUENTE_NEGRITA).fontSize(13).fillColor('#1e3a8a').text(grupo.usuario);
      doc.moveDown(0.3);
      grupo.lineas.forEach((linea, indice) => {
        const fecha = linea.createdAt ? formatFecha(linea.createdAt) : '';
        doc.font(FUENTE).fontSize(11).fillColor('#1f2937')
          .text(`${indice + 1}. ${linea.texto || ''}`, { width: 500 });
        if (fecha) {
          doc.font(FUENTE).fontSize(9).fillColor('#64748b').text(fecha);
        }
        doc.moveDown(0.35);
      });
      doc.moveDown(0.6);
    });

    doc.end();
  });
}

module.exports = { generarPdfInstrucciones, agruparPorUsuario };
