const CACHE_MS = 5 * 60 * 1000;
const PAGINA = 'https://www.bna.com.ar/Personas';
const ZONA = 'America/Argentina/Buenos_Aires';
let cache = { hasta: 0, dia: '', valor: null };

function hoyAR() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONA,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function numeroAR(texto) {
  const limpio = String(texto || '').trim().replace(/\./g, '').replace(',', '.');
  const n = Number(limpio);
  return Number.isFinite(n) ? n : null;
}

function fechaVisible(texto) {
  const partes = String(texto || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!partes) return String(texto || '').trim();
  return `${partes[1].padStart(2, '0')}/${partes[2].padStart(2, '0')}/${partes[3]}`;
}

function leerVenta(html) {
  const billetes = String(html || '').split('id="billetes"')[1] || '';
  const tabla = billetes.split('id="divisas"')[0];
  const fecha = (tabla.match(/class="fechaCot"[^>]*>([^<]+)/) || [])[1];
  const fila = tabla.match(/Dolar U\.S\.A<\/td>\s*<td>([^<]*)<\/td>\s*<td>([^<]*)<\/td>/i);
  const venta = fila ? numeroAR(fila[2]) : null;
  if (venta == null) return null;
  return { venta, fecha: fechaVisible(fecha) };
}

async function cotizacionOficial() {
  const hoy = hoyAR();
  if (cache.valor && cache.dia === hoy && Date.now() < cache.hasta) return cache.valor;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(PAGINA, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'EC-Sputnik' },
    });
    if (!res.ok) throw new Error('sin cotizacion');
    const valor = leerVenta(await res.text());
    if (!valor) throw new Error('cotizacion invalida');
    cache = { hasta: Date.now() + CACHE_MS, dia: hoy, valor };
    return valor;
  } catch (err) {
    return cache.valor;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { cotizacionOficial, leerVenta };
