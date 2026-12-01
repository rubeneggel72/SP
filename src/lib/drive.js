function enlaceDrive(valor) {
  let url;
  try {
    url = new URL(String(valor || '').trim());
  } catch {
    return '';
  }
  if (url.protocol !== 'https:') return '';
  const host = url.hostname.toLowerCase();
  if (host !== 'drive.google.com' && host !== 'docs.google.com') return '';
  return url.toString();
}

function idArchivo(enlace) {
  const url = new URL(enlace);
  const porRuta = url.pathname.match(/\/(?:file\/)?d\/([a-zA-Z0-9_-]+)/) || url.pathname.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  if (porRuta) return porRuta[1];
  return url.searchParams.get('id') || '';
}

function nombreDisposition(header) {
  const estrella = String(header || '').match(/filename\*=(?:UTF-8'')?([^;]+)/i);
  if (estrella) {
    const crudo = estrella[1].trim().replace(/^"|"$/g, '');
    try {
      return decodeURIComponent(crudo);
    } catch {
      return crudo;
    }
  }
  const simple = String(header || '').match(/filename="?([^";]+)"?/i);
  return simple ? simple[1].trim() : '';
}

function textoHtml(valor) {
  return String(valor || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function nombreTitulo(html) {
  const coincidencia = String(html || '').match(/<title>([^<]*)<\/title>/i);
  if (!coincidencia) return '';
  const titulo = textoHtml(coincidencia[1]).replace(/\s+/g, ' ').trim();
  const limpio = titulo
    .replace(/\s+-\s+Google (Drive|Docs|Sheets|Slides|Forms|Drawings)\s*$/i, '')
    .trim();
  if (!limpio || /^(google drive|sign in|iniciar sesi[oó]n|acceder)$/i.test(limpio)) return '';
  return limpio;
}

async function leerTitulo(url) {
  const res = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(8000),
    headers: { 'User-Agent': 'EC-Sputnik' },
  });
  if (!res.body) return '';
  const lector = res.body.getReader();
  let html = '';
  while (html.length < 80000) {
    const paso = await lector.read();
    if (paso.done) break;
    html += Buffer.from(paso.value).toString('utf8');
    if (html.includes('</title>')) break;
  }
  await lector.cancel().catch(() => {});
  return nombreTitulo(html);
}

async function nombreDesdeDrive(enlace) {
  const id = idArchivo(enlace);
  if (!id) return '';
  try {
    const res = await fetch(`https://drive.google.com/uc?export=download&id=${encodeURIComponent(id)}`, {
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
      headers: { Range: 'bytes=0-0', 'User-Agent': 'EC-Sputnik' },
    });
    const nombre = nombreDisposition(res.headers.get('content-disposition'));
    await res.body?.cancel().catch(() => {});
    if (nombre && !/^view$/i.test(nombre)) return nombre.slice(0, 300);
  } catch {
    // Drive no expuso el archivo. El nombre se completa a mano.
  }
  try {
    const nombre = await leerTitulo(`https://drive.google.com/file/d/${encodeURIComponent(id)}/view`);
    if (nombre) return nombre.slice(0, 300);
  } catch {
    // El archivo no es público.
  }
  try {
    const nombre = await leerTitulo(enlace);
    return nombre.slice(0, 300);
  } catch {
    return '';
  }
}

module.exports = { enlaceDrive, nombreDesdeDrive };
