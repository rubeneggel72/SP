function fold(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function etiqueta(header) {
  const clean = String(header || '').trim().replace(/:+\s*$/, '').replace(/\s+/g, ' ');
  if (!clean) return '';
  const letters = clean.replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/g, '');
  const shouting = letters.length > 0 && letters === letters.toLocaleUpperCase('es-AR');
  if (!shouting) return clean;
  const lower = clean.toLocaleLowerCase('es-AR');
  return lower.charAt(0).toLocaleUpperCase('es-AR') + lower.slice(1);
}

function clave(header) {
  return String(header || '')
    .trim()
    .replace(/:+\s*$/, '')
    .replace(/\s+/g, ' ')
    .toLocaleUpperCase('es-AR');
}

function termRegex(term) {
  const folded = fold(term)
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\\[.,]/g, '[.,]');
  return new RegExp(folded, 'i');
}

function terminosBusqueda(q) {
  return String(q || '')
    .slice(0, 300)
    .split('+')
    .map((t) => t.trim())
    .filter((t) => t && t.length <= 80)
    .slice(0, 12);
}

function filtroProductos(q) {
  const terms = terminosBusqueda(q);
  if (!terms.length) return {};
  return {
    $and: terms.map((term) => {
      const rx = termRegex(term);
      return { $or: [{ nombreFold: rx }, { familiaFold: rx }, { modeloFold: rx }] };
    }),
  };
}

function filtroOrdenes(q) {
  const terms = terminosBusqueda(q);
  if (!terms.length) return {};
  return { $and: terms.map((term) => ({ textoFold: termRegex(term) })) };
}

module.exports = { fold, etiqueta, clave, termRegex, terminosBusqueda, filtroProductos, filtroOrdenes };
