const zlib = require('zlib');

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function png(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1);
    raw[row] = 0;
    rgba.copy(raw, row + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function inflar(raw) {
  try { return zlib.inflateSync(raw); } catch (err) { return null; }
}

function extraerLogo(pdf) {
  if (!Buffer.isBuffer(pdf) || pdf.length < 100) return null;
  const texto = pdf.toString('latin1');
  const imagenes = [];
  let desde = 0;
  while (desde < texto.length) {
    const marca = texto.indexOf('/Subtype /Image', desde);
    if (marca < 0) break;
    const cabeza = texto.slice(marca, marca + 500);
    const ancho = Number((cabeza.match(/\/Width\s+(\d+)/) || [])[1]);
    const alto = Number((cabeza.match(/\/Height\s+(\d+)/) || [])[1]);
    const rgb = /\/ColorSpace\s*\/DeviceRGB/.test(cabeza);
    const gris = /\/ColorSpace\s*\/DeviceGray/.test(cabeza);
    const flujo = texto.indexOf('stream', marca);
    const fin = flujo >= 0 ? texto.indexOf('endstream', flujo) : -1;
    if (ancho > 24 && alto > 24 && ancho <= 600 && alto <= 600 && fin > flujo) {
      let inicio = flujo + 6;
      if (pdf[inicio] === 13) inicio += 1;
      if (pdf[inicio] === 10) inicio += 1;
      const datos = inflar(pdf.subarray(inicio, fin - (pdf[fin - 1] === 10 ? 1 : 0)));
      if (datos && (rgb || gris)) imagenes.push({ ancho, alto, rgb, datos });
    }
    desde = marca + 16;
  }
  const color = imagenes
    .filter((img) => img.rgb && img.datos.length >= img.ancho * img.alto * 3)
    .sort((a, b) => (b.ancho * b.alto) - (a.ancho * a.alto));
  const elegida = color.find((img) => {
    const n = Math.min(img.datos.length, 300);
    for (let i = 0; i < n; i += 3) {
      if (img.datos[i] > 8 || img.datos[i + 1] > 8 || img.datos[i + 2] > 8) return true;
    }
    return false;
  });
  if (!elegida) return null;
  const mascara = imagenes.find((img) => !img.rgb && img.ancho === elegida.ancho && img.alto === elegida.alto);
  const pixeles = elegida.ancho * elegida.alto;
  const rgba = Buffer.alloc(pixeles * 4);
  for (let i = 0; i < pixeles; i += 1) {
    rgba[i * 4] = elegida.datos[i * 3];
    rgba[i * 4 + 1] = elegida.datos[i * 3 + 1];
    rgba[i * 4 + 2] = elegida.datos[i * 3 + 2];
    rgba[i * 4 + 3] = mascara && mascara.datos.length > i ? mascara.datos[i] : 255;
  }
  return png(elegida.ancho, elegida.alto, rgba);
}

module.exports = { extraerLogo };
