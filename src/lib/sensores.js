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

function textoDe(campos, nombre) {
  const buscado = fold(nombre);
  const campo = (campos || []).find((item) => fold(item.nombre) === buscado);
  return String(campo && campo.valor || '').replace(/\s+/g, ' ').trim();
}

function claveSensor(grupo, id) {
  return `${fold(grupo)}|${fold(id)}`;
}

function referenciasDe(campos) {
  const lista = [];
  for (let n = 1; n <= 4; n += 1) {
    const grupo = textoDe(campos, `sensor-id-grupo ${n}`);
    const id = textoDe(campos, `sensor-id-${n}`);
    if (!grupo || !id) continue;
    lista.push({ orden: n, grupo, id, clave: claveSensor(grupo, id) });
  }
  return lista;
}

function indiceSensores(sensores) {
  const mapa = new Map();
  (sensores || []).forEach((sensor) => {
    const grupo = textoDe(sensor.campos, 'id-grupo');
    const id = textoDe(sensor.campos, 'id');
    if (!grupo || !id || mapa.has(claveSensor(grupo, id))) return;
    mapa.set(claveSensor(grupo, id), sensor);
  });
  return mapa;
}

function redondear(n) {
  return Math.round(n * 100) / 100;
}

function costosDe(sensor, linea) {
  if (!sensor) return { costoMat: null, costoCable: null };
  const mat = aNumero(textoDe(sensor.campos, 'Costo mat'));
  const metro = aNumero(textoDe(sensor.campos, 'costo cable'));
  const cables = linea.cantCables != null ? aNumero(linea.cantCables) : aNumero(textoDe(sensor.campos, 'cant1'));
  const largo = aNumero(linea.largoCable);
  const cant = aNumero(linea.cantidad);
  const factor = cant == null ? 1 : cant;
  const cable = metro == null || cables == null || largo == null
    ? null
    : redondear(metro * cables * largo);
  return {
    costoMat: mat == null ? null : redondear(mat * factor),
    costoCable: cable == null ? null : redondear(cable * factor),
  };
}

function tarifaSensor(sensor) {
  const grupo = textoDe(sensor && sensor.campos, 'id-grupo');
  const id = textoDe(sensor && sensor.campos, 'id');
  if (!grupo || !id) return null;
  return {
    clave: claveSensor(grupo, id),
    grupo,
    id,
    sap: textoDe(sensor.campos, 'S-A-P'),
    descripcion: textoDe(sensor.campos, 'Descripción'),
    tipoCable: textoDe(sensor.campos, 'cable'),
    mo: aNumero(textoDe(sensor.campos, 'MO')),
    moTendido: aNumero(textoDe(sensor.campos, 'MO tendido')),
    espacio: aNumero(textoDe(sensor.campos, 'Espacio')),
    costoMat: aNumero(textoDe(sensor.campos, 'Costo mat')),
    costoCable: aNumero(textoDe(sensor.campos, 'costo cable')),
    cantCables: aNumero(textoDe(sensor.campos, 'cant1')),
  };
}

function firma(linea) {
  return JSON.stringify({
    item: String(linea.item || ''),
    orden: linea.orden || 0,
    grupo: linea.grupo || '',
    sensorId: linea.sensorId || '',
    cantidad: linea.cantidad,
    nombre: linea.nombre || '',
    sap: linea.sap || '',
    largoCable: linea.largoCable,
    cantCables: linea.cantCables == null ? null : linea.cantCables,
    costoMat: linea.costoMat == null ? null : linea.costoMat,
    costoCable: linea.costoCable == null ? null : linea.costoCable,
  });
}

function sincronizarSensores(quote, productos, catalogo, ediciones) {
  const productosMap = new Map((productos || []).map((producto) => [String(producto._id), producto]));
  const mapa = indiceSensores(catalogo);
  const previas = new Map();
  (quote.sensores || []).forEach((linea) => {
    previas.set(`${String(linea.item || '')}:${linea.orden || 0}`, linea);
  });
  const cambios = new Map();
  (ediciones || []).forEach((linea) => {
    if (!linea || !linea.item) return;
    cambios.set(`${String(linea.item)}:${Number(linea.orden) || 0}`, linea);
  });
  const nuevas = [];
  (quote.items || []).forEach((item) => {
    const product = productosMap.get(String(item.producto || ''));
    referenciasDe(product && product.campos).forEach((ref) => {
      const clave = `${String(item._id)}:${ref.orden}`;
      const previa = previas.get(clave);
      const edicion = cambios.get(clave);
      const sensor = mapa.get(ref.clave);
      const linea = {
        item: item._id,
        orden: ref.orden,
        grupo: ref.grupo,
        sensorId: ref.id,
        cantidad: edicion && edicion.cantidad != null
          ? edicion.cantidad
          : (previa ? previa.cantidad : item.cantidad),
        nombre: item.nombre || '',
        sap: textoDe(sensor && sensor.campos, 'S-A-P'),
        largoCable: edicion && edicion.largoCable != null
          ? edicion.largoCable
          : (previa && previa.largoCable != null ? previa.largoCable : 40),
        cantCables: edicion ? edicion.cantCables : (previa ? previa.cantCables : null),
      };
      nuevas.push({ ...linea, ...costosDe(sensor, linea) });
    });
  });
  const cambio = (quote.sensores || []).map(firma).join('\n') !== nuevas.map(firma).join('\n');
  quote.sensores = nuevas;
  if (typeof quote.markModified === 'function') quote.markModified('sensores');
  return cambio;
}

function lineaJson(linea) {
  return {
    item: String(linea.item || ''),
    orden: linea.orden || 0,
    grupo: linea.grupo || '',
    sensorId: linea.sensorId || '',
    clave: claveSensor(linea.grupo, linea.sensorId),
    cantidad: linea.cantidad,
    nombre: linea.nombre || '',
    sap: linea.sap || '',
    largoCable: linea.largoCable == null ? 40 : linea.largoCable,
    cantCables: linea.cantCables == null ? null : linea.cantCables,
    costoMat: linea.costoMat == null ? null : linea.costoMat,
    costoCable: linea.costoCable == null ? null : linea.costoCable,
  };
}

function sumaCampo(lineas, catalogo, nombre) {
  const mapa = indiceSensores(catalogo);
  let hay = false;
  let total = 0;
  (lineas || []).forEach((linea) => {
    const sensor = mapa.get(claveSensor(linea.grupo, linea.sensorId));
    const valor = aNumero(textoDe(sensor && sensor.campos, nombre));
    if (valor == null) return;
    hay = true;
    total += valor;
  });
  return hay ? Math.round(total * 10000) / 10000 : null;
}

function sumaMoTendido(lineas, catalogo) {
  return sumaCampo(lineas, catalogo, 'MO tendido');
}

function sensorSi1(catalogo) {
  return indiceSensores(catalogo).get(claveSensor('SI', '1')) || null;
}

function aportesFijos(catalogo, cantidad, ceroVelocidad) {
  const mo = [0.25];
  const moTendido = [0];
  const espacio = [0.01];
  let costoCable = null;
  let costoMat = null;
  if (ceroVelocidad) {
    const sensor = sensorSi1(catalogo);
    if (sensor) {
      const propio = aNumero(textoDe(sensor.campos, 'MO'));
      const tendido = aNumero(textoDe(sensor.campos, 'MO tendido'));
      const lugar = aNumero(textoDe(sensor.campos, 'Espacio'));
      if (propio != null) mo.push(propio);
      if (tendido != null) moTendido.push(tendido);
      if (lugar != null) espacio.push(lugar);
      const costos = costosDe(sensor, { cantidad, cantCables: null, largoCable: 40 });
      costoCable = costos.costoCable;
      costoMat = costos.costoMat;
    }
  }
  const sumar = (lista) => Math.round(lista.reduce((acc, valor) => acc + valor, 0) * 10000) / 10000;
  return {
    mo: sumar(mo),
    moTendido: sumar(moTendido),
    espacio: sumar(espacio),
    costoCable,
    costoMat,
  };
}

module.exports = {
  claveSensor,
  referenciasDe,
  tarifaSensor,
  sincronizarSensores,
  lineaJson,
  sumaMoTendido,
  sumaCampo,
  aportesFijos,
};
