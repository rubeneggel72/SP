const UsoGrok = require('../models/UsoGrok');

const CLAVE = 'grok';
const TICKS_POR_DOLAR = 10000000000;
const CARGADO_INICIAL = 5;
const TICKS_POR_TOKEN = (2 / 1000000) * TICKS_POR_DOLAR;

function ticksDe(uso, entrada, salida) {
  const directo = Number(uso && uso.cost_in_usd_ticks);
  if (Number.isFinite(directo) && directo > 0) return Math.round(directo);
  const cached = Number(uso && uso.input_tokens_details && uso.input_tokens_details.cached_tokens) || 0;
  const frescos = Math.max(0, entrada - cached);
  const dolares = (frescos * 2 + cached * 0.5 + salida * 6) / 1000000;
  return Math.round(dolares * TICKS_POR_DOLAR);
}

function usoDe(data) {
  const uso = data && data.usage;
  if (!uso || typeof uso !== 'object') return null;
  const entrada = Math.max(0, Math.round(Number(uso.input_tokens) || 0));
  const salida = Math.max(0, Math.round(Number(uso.output_tokens) || 0));
  const total = Math.max(0, Math.round(Number(uso.total_tokens) || (entrada + salida)));
  const ticks = ticksDe(uso, entrada, salida);
  if (!total && !ticks) return null;
  return { entrada, salida, total, ticks };
}

function textoDolares(ticks) {
  const dolares = Number(ticks || 0) / TICKS_POR_DOLAR;
  const decimales = dolares > 0 && dolares < 0.01 ? 4 : 2;
  const texto = dolares.toLocaleString('es-AR', {
    minimumFractionDigits: decimales,
    maximumFractionDigits: decimales,
  });
  return `US$ ${texto}`;
}

function textoTokens(valor) {
  const num = Number(valor) || 0;
  if (num >= 1000000) {
    return `${(num / 1000000).toLocaleString('es-AR', { maximumFractionDigits: 1 })} M`;
  }
  if (num >= 1000) {
    return `${(num / 1000).toLocaleString('es-AR', { maximumFractionDigits: 1 })} K`;
  }
  return num.toLocaleString('es-AR');
}

function dolaresDeTexto(valor) {
  let limpio = String(valor ?? '').trim().replace(/\s/g, '').replace(/[^\d,.-]/g, '');
  if (!limpio) return null;
  if (limpio.includes(',') && limpio.includes('.')) limpio = limpio.replace(/\./g, '').replace(',', '.');
  else if (limpio.includes(',')) limpio = limpio.replace(',', '.');
  const n = Number(limpio);
  if (!Number.isFinite(n) || n < 0 || n > 1000000) return null;
  return Math.round(n * 100) / 100;
}

function textoNumero(dolares) {
  return dolares.toLocaleString('es-AR', { maximumFractionDigits: 2 });
}

function resumen(doc) {
  const usadosTicks = Math.max(0, Number(doc && doc.ticks) || 0);
  const tokens = Math.max(0, Number(doc && doc.tokens) || 0);
  const cargadoTicks = doc && doc.cargadoTicks != null
    ? Math.max(0, Number(doc.cargadoTicks) || 0)
    : Math.round(CARGADO_INICIAL * TICKS_POR_DOLAR);
  const quedanTicks = cargadoTicks - usadosTicks;
  const porToken = tokens > 0 && usadosTicks > 0 ? usadosTicks / tokens : TICKS_POR_TOKEN;
  const quedanTokens = porToken > 0 ? Math.max(0, Math.floor(quedanTicks / porToken)) : 0;
  return {
    dolares: textoDolares(usadosTicks),
    tokens: textoTokens(tokens),
    llamadas: Math.max(0, Math.round(Number(doc && doc.llamadas) || 0)),
    quedaDolares: textoDolares(quedanTicks),
    quedaTokens: textoTokens(quedanTokens),
    cargado: textoNumero(cargadoTicks / TICKS_POR_DOLAR),
  };
}

function vacio() {
  return resumen(null);
}

async function sumarUso(data) {
  const uso = usoDe(data);
  if (!uso) return;
  try {
    await UsoGrok.updateOne(
      { clave: CLAVE },
      {
        $inc: {
          llamadas: 1,
          tokensEntrada: uso.entrada,
          tokensSalida: uso.salida,
          tokens: uso.total,
          ticks: uso.ticks,
        },
      },
      { upsert: true }
    );
  } catch (err) {
    // El contador no puede frenar la lectura.
  }
}

async function guardarCargado(valor) {
  const dolares = dolaresDeTexto(valor);
  if (dolares == null) {
    const error = new Error('El monto cargado tiene que ser un número.');
    error.status = 400;
    throw error;
  }
  await UsoGrok.updateOne(
    { clave: CLAVE },
    { $set: { cargadoTicks: Math.round(dolares * TICKS_POR_DOLAR) } },
    { upsert: true }
  );
}

async function leerUso() {
  const doc = await UsoGrok.findOne({ clave: CLAVE }).select('llamadas tokens ticks cargadoTicks').lean();
  return resumen(doc);
}

module.exports = { sumarUso, leerUso, guardarCargado, vacio, usoDe };
