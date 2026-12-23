function numero(valor) {
  if (valor == null) return null;
  const s = String(valor).trim();
  if (!s) return null;
  let limpio = s.replace(/\s/g, '');
  if (limpio.includes(',') && limpio.includes('.')) limpio = limpio.replace(/\./g, '').replace(',', '.');
  else if (limpio.includes(',')) limpio = limpio.replace(',', '.');
  const n = Number(limpio);
  return Number.isFinite(n) ? n : null;
}

function lista(valor) {
  if (valor == null || valor === '') return [];
  return Array.isArray(valor) ? valor : [valor];
}

function porcentajePlan(valor) {
  const n = numero(valor);
  if (n == null || n < 0) return 0;
  return Math.round(Math.min(n, 100) * 100) / 100;
}

function fechaPlan(valor) {
  const s = String(valor || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

function planPagosDe(body) {
  const conceptos = lista(body && body.planConcepto);
  const pagos1 = lista(body && body.planPago1);
  const pagos2 = lista(body && body.planPago2);
  const fechas = lista(body && body.planFecha);
  const cantidad = Math.max(conceptos.length, pagos1.length, pagos2.length, fechas.length);
  const filas = [];
  for (let i = 0; i < cantidad; i += 1) {
    const concepto = String(conceptos[i] || '').trim().slice(0, 120);
    const pago1 = porcentajePlan(pagos1[i]);
    const pago2 = porcentajePlan(pagos2[i]);
    const fecha = fechaPlan(fechas[i]);
    if (!concepto && !pago1 && !pago2 && !fecha) continue;
    filas.push({ concepto, pago1, pago2, fecha });
  }
  return filas;
}

module.exports = { planPagosDe };
