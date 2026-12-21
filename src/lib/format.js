const ZONA = 'America/Argentina/Buenos_Aires';

function formatPrecio(n) {
  if (n == null || n === '') return '';
  const num = Number(n);
  if (!Number.isFinite(num)) return '';
  return num.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatCantidad(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '';
  const redondo = Math.round(num * 1000) / 1000;
  const entero = Math.round(redondo);
  if (Math.abs(redondo - entero) < 0.0005) {
    return entero.toLocaleString('es-AR', { maximumFractionDigits: 0 });
  }
  return redondo.toLocaleString('es-AR', { maximumFractionDigits: 3 });
}

function formatDia(d) {
  if (!d) return '';
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('es-AR', {
    timeZone: ZONA,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function formatFecha(d) {
  if (!d) return '';
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('es-AR', {
    timeZone: ZONA,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function clip(value, max) {
  return String(value ?? '').trim().slice(0, max);
}

function parsePrecio(value) {
  if (value == null) return null;
  const s = String(value).trim();
  if (!s) return null;
  let limpio = s.replace(/\s/g, '');
  if (limpio.includes(',') && limpio.includes('.')) limpio = limpio.replace(/\./g, '').replace(',', '.');
  else if (limpio.includes(',')) limpio = limpio.replace(',', '.');
  const n = Number(limpio);
  if (!Number.isFinite(n) || n < 0 || n > 1e9) return null;
  return Math.round(n * 100) / 100;
}

function codigoMoneda(valor) {
  const crudo = String(valor || '').trim();
  if (!crudo) return '';
  const clave = crudo.toUpperCase().replace(/\s+/g, '');
  if (clave === '$' || clave === 'USD' || clave === 'US$' || clave === 'U$S') return 'USD';
  if (clave === 'ARS' || clave === 'AR$' || clave === '$AR') return 'ARS';
  return crudo;
}

const IVA_OPCIONES = [0, 2.5, 10.5, 21, 27];

function ivaDe(valor) {
  const n = Number(String(valor ?? '').trim().replace(',', '.'));
  return IVA_OPCIONES.includes(n) ? n : 21;
}

function formatIva(valor) {
  return ivaDe(valor).toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function parseCantidad(value) {
  const n = Number(String(value ?? '').trim().replace(',', '.'));
  if (!Number.isFinite(n) || n < 0) return 1;
  return Math.min(1e6, Math.round(n * 1000) / 1000);
}

module.exports = {
  formatPrecio,
  formatIva,
  ivaDe,
  IVA_OPCIONES,
  codigoMoneda,
  formatCantidad,
  formatDia,
  formatFecha,
  clip,
  parsePrecio,
  parseCantidad,
};
