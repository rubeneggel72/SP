const { fold } = require('./texto');

const OMITIDOS = new Set([
  'cod. calipso',
  'familia de equipos',
  'or',
  'nombre',
  'precios est',
  'precio est',
  'sector',
]);

function etiquetaCampo(campo) {
  return fold(campo && campo.nombre).replace(/\s+/g, ' ').trim();
}

function armarDescripcion(campos, nombre) {
  const lista = campos || [];
  const codigo = lista.find((campo) => etiquetaCampo(campo) === 'cod. calipso');
  const codigoValor = String(codigo && codigo.valor || '').trim();
  const resto = lista.filter((campo) => {
    const valor = String(campo && campo.valor || '').trim();
    return valor && !OMITIDOS.has(etiquetaCampo(campo));
  });
  const partes = resto.map((campo) => `${campo.nombre}: ${campo.valor}`);
  const inicio = String(nombre || '').trim();
  let texto = '';
  if (inicio && partes.length) texto = `${inicio}, ${partes.join(', ')}`;
  else texto = inicio || partes.join(', ');
  if (codigoValor) texto = texto ? `${texto} (${codigoValor})` : `(${codigoValor})`;
  return texto;
}

module.exports = { armarDescripcion };
