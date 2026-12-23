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

function textoTermino(term) {
  if (term && typeof term === 'object') return String(term.texto || '');
  return String(term || '');
}

function esPrefijo(term) {
  return Boolean(term && typeof term === 'object' && term.prefijo);
}

function cuerpoRegex(term) {
  return fold(textoTermino(term))
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\\[.,]/g, '[.,]');
}

function termRegex(term) {
  const folded = cuerpoRegex(term);
  if (esPrefijo(term)) return new RegExp(`(^|[^a-z0-9])${folded}`, 'i');
  return new RegExp(folded, 'i');
}

function termRegexInicio(term) {
  return new RegExp(`^${cuerpoRegex(term)}`, 'i');
}

function terminosBusqueda(q) {
  const crudo = String(q || '').slice(0, 300);
  const terminos = [];
  let i = 0;
  while (i < crudo.length && terminos.length < 16) {
    while (i < crudo.length && (crudo[i] === '+' || /\s/.test(crudo[i])) && !crudo.startsWith('++', i)) i += 1;
    if (i >= crudo.length) break;
    let prefijo = false;
    if (crudo.startsWith('++', i)) {
      prefijo = true;
      i += 2;
      while (i < crudo.length && /\s/.test(crudo[i])) i += 1;
      if (crudo[i] === '(') {
        i += 1;
        let cierre = crudo.indexOf(')', i);
        if (cierre < 0) cierre = crudo.length;
        const texto = crudo.slice(i, cierre).trim().slice(0, 80);
        if (texto) terminos.push({ texto, prefijo });
        i = cierre < crudo.length ? cierre + 1 : cierre;
        continue;
      }
    }
    let fin = i;
    while (fin < crudo.length && crudo[fin] !== '+' && !/\s/.test(crudo[fin])) fin += 1;
    const texto = crudo.slice(i, fin).trim().slice(0, 80);
    if (texto) terminos.push({ texto, prefijo });
    i = fin;
  }
  return terminos;
}

function coincideTermino(haystack, termino) {
  const texto = fold(textoTermino(termino));
  if (!texto) return true;
  const base = fold(haystack);
  if (!esPrefijo(termino)) return base.includes(texto);
  if (base.startsWith(texto)) return true;
  return base.split(/[^a-z0-9]+/).some((parte) => parte.startsWith(texto));
}

function coincideBusqueda(haystack, terminos) {
  return (terminos || []).every((termino) => coincideTermino(haystack, termino));
}

function coincideProducto(codigo, nombre, terminos) {
  return (terminos || []).every((termino) => {
    const texto = fold(textoTermino(termino));
    if (!texto) return true;
    if (esPrefijo(termino)) {
      return fold(codigo).startsWith(texto) || fold(nombre).startsWith(texto);
    }
    return fold(`${codigo || ''} ${nombre || ''}`).includes(texto);
  });
}

function terminosSugerencia(q) {
  const crudo = String(q || '');
  const terminos = terminosBusqueda(crudo);
  if (crudo.includes('+') || terminos.length > 1) return terminos;
  return null;
}

function filtroProductos(q) {
  const terms = terminosBusqueda(q);
  if (!terms.length) return {};
  return {
    $and: terms.map((term) => {
      if (esPrefijo(term)) {
        const rx = termRegexInicio(term);
        return { $or: [{ codigo: rx }, { nombreFold: rx }, { familiaFold: rx }, { modeloFold: rx }] };
      }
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

module.exports = {
  fold,
  etiqueta,
  clave,
  termRegex,
  termRegexInicio,
  terminosBusqueda,
  terminosSugerencia,
  coincideBusqueda,
  coincideProducto,
  filtroProductos,
  filtroOrdenes,
};
