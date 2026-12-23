const sharp = require('sharp');

const MAX_PAGINAS = 8;
const ESCALA = 2;

async function pdfAPaginas(buffer) {
  if (!buffer || !buffer.length) {
    const error = new Error('El PDF llegó vacío.');
    error.status = 400;
    throw error;
  }
  const mupdf = await import('mupdf');
  const doc = mupdf.Document.openDocument(buffer, 'application/pdf');
  try {
    const total = doc.countPages();
    if (!total) {
      const error = new Error('El PDF no tiene páginas.');
      error.status = 400;
      throw error;
    }
    const paginas = [];
    const limite = Math.min(total, MAX_PAGINAS);
    for (let i = 0; i < limite; i += 1) {
      const page = doc.loadPage(i);
      try {
        const pixmap = page.toPixmap(mupdf.Matrix.scale(ESCALA, ESCALA), mupdf.ColorSpace.DeviceRGB, false, true);
        try {
          paginas.push(Buffer.from(pixmap.asJPEG(80)));
        } finally {
          pixmap.destroy();
        }
      } finally {
        page.destroy();
      }
    }
    return { paginas, total, usadas: paginas.length };
  } finally {
    doc.destroy();
  }
}

async function pdfAJpeg(buffer) {
  const leido = await pdfAPaginas(buffer);
  if (leido.paginas.length === 1) {
    return { buffer: leido.paginas[0], paginas: leido.total, usadas: 1 };
  }
  const metas = [];
  for (const pagina of leido.paginas) metas.push(await sharp(pagina).metadata());
  const ancho = Math.max(...metas.map((meta) => meta.width || 1));
  const alto = metas.reduce((suma, meta) => suma + (meta.height || 1), 0);
  let top = 0;
  const capas = leido.paginas.map((pagina, indice) => {
    const capa = { input: pagina, left: 0, top };
    top += metas[indice].height || 1;
    return capa;
  });
  const jpeg = await sharp({
    create: { width: ancho, height: alto, channels: 3, background: '#ffffff' },
  }).composite(capas).jpeg({ quality: 80, mozjpeg: true }).toBuffer();
  return { buffer: jpeg, paginas: leido.total, usadas: leido.usadas };
}

module.exports = { pdfAJpeg, pdfAPaginas, MAX_PAGINAS };
