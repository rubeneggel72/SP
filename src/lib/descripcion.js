const { fold } = require('./texto');

const OMITIDOS = new Set([
  'cod. calipso',
  'familia de equipos',
  'or',
  'nombre',
  'precios est',
  'precio est',
  'sector',
  'd. montaje',
  'op. montaje',
]);

function esCampoMontaje(nombre) {
  return /^d\.?\s*montaje$/.test(nombre) || /^op\.?\s*montaje$/.test(nombre);
}

function numeroCampo(valor) {
  const s = String(valor ?? '').trim();
  if (!s) return null;
  let n;
  if (s.includes(',') && s.includes('.')) n = Number(s.replace(/\./g, '').replace(',', '.'));
  else if (s.includes(',')) n = Number(s.replace(',', '.'));
  else n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function factoresMontaje(campos) {
  let d = null;
  let op = null;
  (campos || []).forEach((campo) => {
    const nombre = etiquetaCampo(campo);
    if (/^d\.?\s*montaje$/.test(nombre)) d = numeroCampo(campo.valor);
    if (/^op\.?\s*montaje$/.test(nombre)) op = numeroCampo(campo.valor);
  });
  return { d, op };
}

function unidadesMontaje(d, op, cantidad) {
  if (d == null || op == null) return null;
  const cant = Number(cantidad);
  if (!Number.isFinite(cant)) return null;
  return Math.round(d * op * cant * 1000) / 1000;
}

function etiquetaCampo(campo) {
  return fold(campo && campo.nombre).replace(/\s+/g, ' ').trim();
}

function piezaMotor(nombre) {
  const pot = nombre.match(/^pot\.?\s*([1-4])(?:\s*\(cv\))?$/);
  if (pot) return { tipo: 'pot', n: pot[1] };
  const polos = nombre.match(/^n[°º]\s*polos\s*([1-4])$/);
  if (polos) return { tipo: 'polos', n: polos[1] };
  const desc = nombre.match(/^desc\s*([1-4])$/);
  if (desc) return { tipo: 'desc', n: desc[1] };
  return null;
}

function esAccesorioElectrico(nombre) {
  return nombre === 'accionamientos' || /^acc-elec(?:-op)?\s*\d+$/.test(nombre);
}

function esReferenciaSensor(nombre) {
  return /^sensor-id(?:-grupo)?[\s-]*\d+$/.test(nombre);
}

function textoMotores(lista) {
  const pot = {};
  const polos = {};
  const desc = {};
  lista.forEach((campo) => {
    const valor = String(campo && campo.valor || '').trim();
    const motor = piezaMotor(etiquetaCampo(campo));
    if (!valor || !motor) return;
    if (motor.tipo === 'pot') pot[motor.n] = valor;
    else if (motor.tipo === 'polos') polos[motor.n] = valor;
    else desc[motor.n] = valor;
  });
  return ['1', '2', '3', '4'].filter((n) => pot[n]).map((n) => {
    const prefijo = desc[n] ? `${desc[n].replace(/\s+$/, '')} ` : '';
    return polos[n] ? `${prefijo}${pot[n]} CV-${polos[n]} rpm` : `${prefijo}${pot[n]} CV`;
  }).join(', ');
}

function armarDescripcion(campos, nombre) {
  const lista = campos || [];
  const codigo = lista.find((campo) => etiquetaCampo(campo) === 'cod. calipso');
  const codigoValor = String(codigo && codigo.valor || '').trim();
  const motores = textoMotores(lista);
  let motoresPuesto = false;
  const partes = [];
  lista.forEach((campo) => {
    const valor = String(campo && campo.valor || '').trim();
    const etiqueta = etiquetaCampo(campo);
    if (!valor || OMITIDOS.has(etiqueta) || esCampoMontaje(etiqueta) || esAccesorioElectrico(etiqueta) || esReferenciaSensor(etiqueta)) return;
    if (piezaMotor(etiqueta)) {
      if (!motoresPuesto && motores) {
        partes.push(motores);
        motoresPuesto = true;
      }
      return;
    }
    partes.push(`${campo.nombre}: ${campo.valor}`);
  });
  const inicio = String(nombre || '').trim();
  let texto = '';
  if (inicio && partes.length) texto = `${inicio}, ${partes.join(', ')}`;
  else texto = inicio || partes.join(', ');
  if (codigoValor) texto = texto ? `${texto} (${codigoValor})` : `(${codigoValor})`;
  return texto;
}

module.exports = { armarDescripcion, factoresMontaje, unidadesMontaje };
