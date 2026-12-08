const { fold } = require('./texto');

function aNumero(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const s = String(value ?? '').trim();
  if (!s) return null;
  let n;
  if (s.includes(',') && s.includes('.')) n = Number(s.replace(/\./g, '').replace(',', '.'));
  else if (s.includes(',')) n = Number(s.replace(',', '.'));
  else n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function clavePotencia(value) {
  const n = aNumero(value);
  if (n == null) return null;
  return Math.round(n * 1000);
}

function potenciasEn(descripcion) {
  const texto = String(descripcion || '');
  const lista = [];
  const re = /(\d+(?:[.,]\d+)?)\s*CV-/gi;
  let encontrado;
  while ((encontrado = re.exec(texto))) lista.push(encontrado[1]);
  return lista;
}

function campoDe(tablero, nombre) {
  const buscado = fold(nombre);
  return (tablero && tablero.campos || []).find((item) => fold(item.nombre) === buscado) || null;
}

function valorCampo(tablero, nombre) {
  const campo = campoDe(tablero, nombre);
  return campo ? aNumero(campo.valor) : null;
}

function textoCampo(tablero, nombre) {
  const campo = campoDe(tablero, nombre);
  const texto = String(campo && campo.valor || '').trim();
  return texto;
}

function indiceTableros(tableros) {
  const mapa = new Map();
  (tableros || []).forEach((tablero) => {
    const clave = clavePotencia(valorCampo(tablero, 'potencia'));
    if (clave == null || mapa.has(clave)) return;
    mapa.set(clave, tablero);
  });
  return mapa;
}

function redondear(n) {
  return Math.round(n * 100) / 100;
}

function costosDe(tablero, linea) {
  if (!tablero) return { costoArrancador: null, costoCable: null };
  let arrancador = valorCampo(tablero, 'Costo mat');
  if (arrancador != null && linea.variador) {
    const factor = valorCampo(tablero, 'Costo+V');
    if (factor != null) arrancador = redondear(arrancador * factor);
  }
  if (arrancador != null && linea.arranqueSuave) {
    const factor = valorCampo(tablero, 'Costo+AS');
    if (factor != null) arrancador = redondear(arrancador * factor);
  }
  const metro = valorCampo(tablero, 'costo cable');
  const cables = linea.cantCables != null ? aNumero(linea.cantCables) : valorCampo(tablero, 'cant cables');
  const largo = aNumero(linea.largoCable);
  const cable = metro == null || cables == null || largo == null
    ? null
    : redondear(metro * cables * largo);
  const cant = aNumero(linea.cantidad);
  const factorCant = cant == null ? 1 : cant;
  return {
    costoArrancador: arrancador == null ? null : redondear(arrancador * factorCant),
    costoCable: cable == null ? null : redondear(cable * factorCant),
  };
}

function tarifaPublica(tablero) {
  return {
    potencia: valorCampo(tablero, 'potencia'),
    costoMat: valorCampo(tablero, 'Costo mat'),
    factorV: valorCampo(tablero, 'Costo+V'),
    factorAS: valorCampo(tablero, 'Costo+AS'),
    costoCable: valorCampo(tablero, 'costo cable'),
    cantCables: valorCampo(tablero, 'cant cables'),
    tipoCable: textoCampo(tablero, 'tipo cable'),
    mo: valorCampo(tablero, 'MO'),
    moTendido: valorCampo(tablero, 'mo tendido'),
    espacio: valorCampo(tablero, 'Espacio'),
    espacioV: valorCampo(tablero, 'Espacio V'),
    espacioAS: valorCampo(tablero, 'Espacio AS'),
  };
}

function firma(linea) {
  return JSON.stringify({
    item: String(linea.item || ''),
    orden: linea.orden || 0,
    cantidad: linea.cantidad,
    nombre: linea.nombre || '',
    potencia: linea.potencia || '',
    variador: !!linea.variador,
    arranqueSuave: !!linea.arranqueSuave,
    largoCable: linea.largoCable,
    cantCables: linea.cantCables == null ? null : linea.cantCables,
    manual: !!linea.manual,
    costoArrancador: linea.costoArrancador == null ? null : linea.costoArrancador,
    costoCable: linea.costoCable == null ? null : linea.costoCable,
  });
}

function cerrarLinea(linea, mapa) {
  const tablero = mapa.get(clavePotencia(linea.potencia));
  if (linea.variador) linea.arranqueSuave = false;
  if (valorCampo(tablero, 'Costo+AS') == null) linea.arranqueSuave = false;
  return { ...linea, ...costosDe(tablero, linea) };
}

function sincronizarElectricos(quote, tableros, ediciones) {
  const mapa = indiceTableros(tableros);
  const previas = new Map();
  (quote.electricos || []).forEach((linea) => {
    previas.set(`${String(linea.item || '')}:${linea.orden || 0}`, linea);
  });
  const cambios = new Map();
  (ediciones || []).forEach((linea) => {
    if (!linea) return;
    cambios.set(`${String(linea.item || '')}:${Number(linea.orden) || 0}`, linea);
  });
  const nuevas = [];
  (quote.items || []).forEach((item) => {
    potenciasEn(item.descripcion).forEach((potencia, orden) => {
      const clave = `${String(item._id)}:${orden}`;
      const previa = previas.get(clave);
      const edicion = cambios.get(clave);
      const linea = {
        item: item._id,
        orden,
        cantidad: edicion && edicion.cantidad != null
          ? edicion.cantidad
          : (previa ? previa.cantidad : item.cantidad),
        nombre: item.nombre || '',
        potencia,
        variador: edicion ? !!edicion.variador : !!(previa && previa.variador),
        arranqueSuave: edicion ? !!edicion.arranqueSuave : !!(previa && previa.arranqueSuave),
        largoCable: edicion && edicion.largoCable != null
          ? edicion.largoCable
          : (previa && previa.largoCable != null ? previa.largoCable : 40),
        cantCables: edicion ? edicion.cantCables : (previa ? previa.cantCables : null),
        manual: false,
      };
      nuevas.push(cerrarLinea(linea, mapa));
    });
  });
  const manuales = Array.isArray(ediciones)
    ? ediciones.filter((linea) => linea.manual)
    : (quote.electricos || []).filter((linea) => linea.manual);
  manuales.forEach((origen, orden) => {
    nuevas.push(cerrarLinea({
      item: null,
      orden,
      manual: true,
      cantidad: origen.cantidad == null ? 1 : origen.cantidad,
      nombre: origen.nombre || '',
      potencia: origen.potencia || '',
      variador: !!origen.variador,
      arranqueSuave: !!origen.arranqueSuave,
      largoCable: origen.largoCable == null ? 40 : origen.largoCable,
      cantCables: origen.cantCables == null ? null : origen.cantCables,
    }, mapa));
  });
  const cambio = (quote.electricos || []).map(firma).join('\n') !== nuevas.map(firma).join('\n');
  quote.electricos = nuevas;
  quote.markModified('electricos');
  return cambio;
}

function lineaJson(linea) {
  return {
    id: linea._id ? String(linea._id) : '',
    item: String(linea.item || ''),
    orden: linea.orden || 0,
    cantidad: linea.cantidad,
    nombre: linea.nombre || '',
    potencia: linea.potencia || '',
    variador: !!linea.variador,
    arranqueSuave: !!linea.arranqueSuave,
    largoCable: linea.largoCable == null ? 40 : linea.largoCable,
    cantCables: linea.cantCables == null ? null : linea.cantCables,
    manual: !!linea.manual,
    costoArrancador: linea.costoArrancador == null ? null : linea.costoArrancador,
    costoCable: linea.costoCable == null ? null : linea.costoCable,
  };
}

function sumaCampo(lineas, tableros, nombre) {
  const mapa = indiceTableros(tableros);
  let hay = false;
  let total = 0;
  (lineas || []).forEach((linea) => {
    const valor = valorCampo(mapa.get(clavePotencia(linea.potencia)), nombre);
    if (valor == null) return;
    hay = true;
    total += valor;
  });
  return hay ? Math.round(total * 10000) / 10000 : null;
}

function sumaMoTendido(lineas, tableros) {
  return sumaCampo(lineas, tableros, 'mo tendido');
}

module.exports = {
  potenciasEn,
  tarifaPublica,
  sincronizarElectricos,
  lineaJson,
  sumaMoTendido,
  sumaCampo,
};
