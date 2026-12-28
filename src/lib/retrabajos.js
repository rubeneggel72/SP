const { ajustarExistenciaOdoo } = require('./stock');

function redondear(valor) {
  return Math.round((Number(valor) || 0) * 1000) / 1000;
}

function enConfeccion(estado) {
  return estado !== 'aprobada';
}

function manufacturasDe(orden) {
  const lista = Array.isArray(orden && orden.manufacturas) ? orden.manufacturas.filter((item) => item && item.odooId) : [];
  if (lista.length) return lista;
  if (orden && orden.manufacturaOdooId) {
    return [{
      productoId: null,
      nombre: '',
      cantidad: 0,
      odooId: orden.manufacturaOdooId,
      referencia: orden.manufacturaRef || '',
      descontado: false,
      cantidadDevuelta: 0,
    }];
  }
  return [];
}

async function restaurarStockRetrabajo(orden) {
  const restaurados = [];
  try {
    for (const item of manufacturasDe(orden)) {
      if (!item.descontado || !item.productoId) continue;
      const falta = redondear((Number(item.cantidad) || 0) - (Number(item.cantidadDevuelta) || 0));
      if (falta <= 0.0001) continue;
      await ajustarExistenciaOdoo(item.productoId, falta);
      restaurados.push({ productoId: item.productoId, cantidad: falta });
    }
  } catch (err) {
    for (const item of restaurados) {
      await ajustarExistenciaOdoo(item.productoId, -item.cantidad).catch(() => {});
    }
    throw err;
  }
}

module.exports = {
  enConfeccion,
  manufacturasDe,
  restaurarStockRetrabajo,
};
