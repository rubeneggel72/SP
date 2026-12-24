const { sumarUso, usoDe } = require('./usoGrok');
const { leerConfig, zonasDe, textoEducacion, vePrecios } = require('./botWhatsapp');
const { definiciones, ejecutarHerramienta } = require('./botWhatsappHerramientas');
const BotWhatsappCharla = require('../models/BotWhatsappCharla');

const MODELOS_RESPALDO = [
  'grok-4.7',
  'grok-4.6',
  'grok-4.5',
  'grok-4.3',
  'grok-4.20-0309-reasoning',
  'grok-4.20-0309-non-reasoning',
  'grok-4.20-multi-agent-0309',
];

const ETIQUETAS_MODELO = {
  'grok-4.7': 'Grok 4.7 · más potente',
  'grok-4.6': 'Grok 4.6',
  'grok-4.5': 'Grok 4.5',
  'grok-4.3': 'Grok 4.3',
  'grok-4.20-0309-reasoning': 'Grok 4.20 · razonamiento',
  'grok-4.20-0309-non-reasoning': 'Grok 4.20 · sin razonamiento',
  'grok-4.20-multi-agent-0309': 'Grok 4.20 · multiagente',
};

let cacheModelos = { en: 0, ids: [] };

function claveGrok() {
  return String(process.env.XAI_API_KEY || '').trim();
}

function esfuerzoDe(modelo) {
  return /^grok-4\.3(?:-|$)/i.test(modelo) || /non-reasoning/i.test(modelo) ? 'none' : 'low';
}

function etiquetaModelo(id) {
  return ETIQUETAS_MODELO[id] || id;
}

function ordenModelo(a, b) {
  const ia = MODELOS_RESPALDO.indexOf(a);
  const ib = MODELOS_RESPALDO.indexOf(b);
  if (ia >= 0 && ib >= 0) return ia - ib;
  if (ia >= 0) return -1;
  if (ib >= 0) return 1;
  return String(a).localeCompare(String(b));
}

function esModeloChat(id) {
  return /^grok-[a-z0-9._-]+$/i.test(id) && !/imagine|voice|image|video/i.test(id);
}

async function idsModelosGrok() {
  if (cacheModelos.ids.length && Date.now() - cacheModelos.en < 10 * 60 * 1000) return cacheModelos.ids;
  const clave = claveGrok();
  if (!clave) return MODELOS_RESPALDO.slice();
  try {
    const res = await fetch('https://api.grok.com/v1/models', {
      headers: { Authorization: `Bearer ${clave}` },
    });
    const data = await res.json().catch(() => null);
    const ids = ((data && data.data) || [])
      .map((item) => String(item.id || item.name || '').trim())
      .filter(esModeloChat);
    if (res.ok && ids.length) {
      cacheModelos = { en: Date.now(), ids: ids.sort(ordenModelo) };
      return cacheModelos.ids;
    }
  } catch (err) { /* si la lista no llega, se usan los motores conocidos */ }
  return MODELOS_RESPALDO.slice();
}

async function modelosParaElegir(actuales) {
  const ids = (await idsModelosGrok()).slice();
  const vistos = new Set(ids);
  [].concat(actuales || []).forEach((id) => {
    const modelo = String(id || '').trim();
    if (modelo && !vistos.has(modelo)) {
      ids.push(modelo);
      vistos.add(modelo);
    }
  });
  return ids.sort(ordenModelo).map((id) => ({ id, etiqueta: etiquetaModelo(id) }));
}

function textoSalida(data) {
  if (!data) return '';
  if (typeof data.output_text === 'string' && data.output_text.trim()) return data.output_text.trim();
  const partes = [];
  (data.output || []).forEach((item) => {
    if (item.type === 'message') {
      (item.content || []).forEach((bloque) => {
        if (bloque.type === 'output_text' && bloque.text) partes.push(bloque.text);
      });
    }
  });
  return partes.join('\n').trim();
}

function llamadas(data) {
  return (data && data.output ? data.output : []).filter((item) => item.type === 'function_call');
}

async function pedirGrok(cuerpo) {
  const clave = claveGrok();
  if (!clave) {
    const error = new Error('Falta la clave de Grok. Se carga en API SPmovil.');
    error.status = 400;
    throw error;
  }
  const controlador = new AbortController();
  const timer = setTimeout(() => controlador.abort(), 90000);
  try {
    const res = await fetch('https://api.grok.com/v1/responses', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${clave}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(cuerpo),
      signal: controlador.signal,
    });
    const crudo = await res.text();
    let data = null;
    try { data = crudo ? JSON.parse(crudo) : null; } catch (err) { data = null; }
    await sumarUso(data);
    if (!res.ok) {
      const detalle = (data && data.error && (data.error.message || data.error)) || crudo || `Grok respondió ${res.status}`;
      const error = new Error(String(detalle).replace(/\s+/g, ' ').trim().slice(0, 240));
      error.status = 502;
      throw error;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function transcribir(buffer, mime) {
  const clave = claveGrok();
  if (!clave) throw new Error('Falta la clave de Grok.');
  const form = new FormData();
  form.append('language', 'es');
  form.append('format', 'true');
  form.append('file', new Blob([buffer], { type: mime || 'audio/ogg' }), 'nota.ogg');
  const res = await fetch('https://api.grok.com/v1/stt', {
    method: 'POST',
    headers: { Authorization: `Bearer ${clave}` },
    body: form,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error('No se pudo escuchar el audio.');
  return String((data && data.text) || '').trim();
}

async function hablar(texto, voz) {
  const clave = claveGrok();
  if (!clave) throw new Error('Falta la clave de Grok.');
  const res = await fetch('https://api.grok.com/v1/tts', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${clave}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      text: String(texto || '').slice(0, 1500),
      voice_id: voz || 'rex',
      language: 'es-MX',
    }),
  });
  if (!res.ok) throw new Error('No se pudo armar el audio.');
  return Buffer.from(await res.arrayBuffer());
}

function pideAudio(texto) {
  return /\b(audio|voz|hablame|habláme|nota de voz|mandame audio|mandáme audio)\b/i.test(texto);
}

async function responder({ usuario, telefonoCanon, texto, vinoAudio, modelo }) {
  const config = await leerConfig();
  const modeloUsado = modelo || config.modelo;
  const charla = await BotWhatsappCharla.findOneAndUpdate(
    { telefonoCanon },
    { $setOnInsert: { telefonoCanon, mensajes: [], vistos: [] } },
    { upsert: true, new: true }
  );
  const historial = (charla.mensajes || []).slice(-12);
  const educacion = await textoEducacion();
  const zonas = zonasDe(usuario);
  const instrucciones = [
    'Sos el secretario de Sputnik. Hablás en español rioplatense, corto y claro.',
    `El usuario es ${usuario.nombre || usuario.email}. Su rol es ${usuario.nivel}.`,
    `Solo puede consultar o tramitar estas zonas: ${zonas.join(', ') || 'ninguna'}.`,
    vePrecios(usuario)
      ? 'Este usuario puede ver precios. Si pide precios, incluilos. No digas que no tiene permiso para ver precios.'
      : 'Este usuario no puede ver precios. No muestres precios.',
    'Si pide algo de una zona que no tiene, decile que no tiene permiso. No inventes datos.',
    'Usá las herramientas para consultar clientes, stock, entregas pendientes, cotizaciones y para armar una cotización.',
    'Si preguntan cuántas unidades hay que entregar, qué le debemos a los clientes o qué falta entregar de un producto, usá entregas_pendientes. Si no nombran un cliente, sumá todos. GH2 Super es la matriz GH2 S. No digas que no podés consultar entregas pendientes si el usuario tiene Stock, Órdenes de entrega, Ventas o Cotizaciones y órdenes.',
    'Si el usuario tiene Pre-Editor, podés entrar al Pre-Editor. Para un silo, un equipo del catálogo o una precotización, usá buscar_preeditor, buscar_precotizaciones o ver_precotizacion. Buscá los equipos en Producto-Venta con las palabras del pedido, por ejemplo silo 30 tn cono 60, y mostrá código, modelo, nombre y familia. No digas que no tenés permiso para el Pre-Editor si esa zona está en su lista.',
    'Si piden una pre-edición de cotización, buscá cada equipo en Producto-Venta y armala con preparar_precotizacion. No uses preparar_cotizacion para el Pre-Editor: esa herramienta es solo para cotizaciones de venta. No pidas CONFIRMAR si preparar_precotizacion no dejó la pre-edición pendiente. Si falta un equipo o un precio, igual llamá a preparar_precotizacion con los que sí encontraste, avisale al usuario y después pedí CONFIRMAR.',
    'Si dicen crear la cotización, pasar esto a cotización o transformarla en cotización, y están hablando de una precotización, usá preparar_pasar_precotizacion. Preguntá de a dos: si usa el mismo título, si el vendedor es el usuario, si es cotización de equipos, si incluye VIA 2 y, si incluye, en qué porcentaje de UNO. No crees la cotización hasta que responda CONFIRMAR.',
    'Si preguntan qué vino comprando un cliente, usá compras_cliente. Para matrices, filtrá producto matriz. Resumí producto, cantidad, última fecha y, si puede ver precios, el precio pagado. No abras las órdenes una por una.',
    'Una cotización o una pre-edición se crea solo después de que el usuario confirma. Antes mostrale el resumen y pedile que responda CONFIRMAR. Si confirma, llamá a confirmar_cotizacion. No digas que la creaste o generaste si esa herramienta no devolvió creada.',
    'Si pide el PDF de una cotización, o dice enviarme pdf, mandale el PDF con enviar_pdf_cotizacion. Si no dice el número, usá la última cotización de la charla. No digas que no tenés permiso para el PDF.',
    'No apruebes, canceles, borres ni despaches nada.',
    'Si no encontrás un dato, decilo.',
    'Si piden escanear, scanear o subir una factura, un remito, un cheque o un documento, no digas que no tenés herramienta. Pediles la foto o el PDF. El menú de escaneo lo abre el sistema.',
    'No digas que aprendiste algo. Solo se guarda una enseñanza cuando el mensaje empieza con aprende esto.',
    'El conocimiento aprendido vale para todos los usuarios. Usalo aunque lo haya enseñado otra persona.',
    educacion,
  ].filter(Boolean).join('\n');

  const input = [
    { role: 'system', content: instrucciones },
    ...historial.map((mensaje) => ({ role: mensaje.rol, content: mensaje.texto })),
    { role: 'user', content: texto },
  ];
  const tools = definiciones(usuario);
  let tokens = 0;
  let contexto = input.slice();
  let data = await pedirGrok({
    model: modeloUsado,
    reasoning: { effort: esfuerzoDe(modeloUsado) },
    input: contexto,
    tools,
  });
  tokens += (usoDe(data) || {}).total || 0;

  async function correrLlamadas(pendientes) {
    const salidas = [];
    for (const llamada of pendientes) {
      let args = {};
      try { args = llamada.arguments ? JSON.parse(llamada.arguments) : {}; } catch (err) { args = {}; }
      let resultado;
      try {
        resultado = await ejecutarHerramienta(llamada.name, args, usuario, telefonoCanon);
      } catch (err) {
        resultado = { error: err.message || 'No se pudo completar la consulta.' };
      }
      salidas.push({
        type: 'function_call_output',
        call_id: llamada.call_id,
        output: JSON.stringify(resultado),
      });
    }
    return salidas;
  }

  for (let vuelta = 0; vuelta < 6; vuelta += 1) {
    const pendientes = llamadas(data);
    if (!pendientes.length) break;
    const salidas = await correrLlamadas(pendientes);
    contexto = contexto.concat(data.output || [], salidas);
    data = await pedirGrok({
      model: modeloUsado,
      reasoning: { effort: esfuerzoDe(modeloUsado) },
      input: contexto,
      tools,
    });
    tokens += (usoDe(data) || {}).total || 0;
  }

  let respuesta = textoSalida(data);
  if (!respuesta) {
    const pendientes = llamadas(data);
    if (pendientes.length) {
      const salidas = await correrLlamadas(pendientes);
      contexto = contexto.concat(data.output || [], salidas);
    }
    data = await pedirGrok({
      model: modeloUsado,
      reasoning: { effort: esfuerzoDe(modeloUsado) },
      input: contexto.concat([{
        role: 'user',
        content: 'Respondé ahora en texto, corto y claro, con lo que ya averiguaste. No uses herramientas.',
      }]),
    });
    tokens += (usoDe(data) || {}).total || 0;
    respuesta = textoSalida(data);
  }
  if (!respuesta) respuesta = 'No pude completar esa consulta. Probá de nuevo con el nombre más completo.';
  const mensajes = historial.concat([
    { rol: 'user', texto, en: new Date() },
    { rol: 'assistant', texto: respuesta, en: new Date() },
  ]).slice(-16);
  await BotWhatsappCharla.updateOne({ telefonoCanon }, { $set: { mensajes } });

  const modo = config.respuesta;
  const audio = modo === 'audio' || (modo === 'auto' && (vinoAudio || pideAudio(texto)));
  return { texto: respuesta, audio, voz: config.voz, tokens };
}

function lineasInterpretadas(texto) {
  return String(texto || '')
    .split(/\n+/)
    .map((linea) => linea.replace(/^\s*(?:[-*]|\d+[.)])\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 20);
}

async function interpretarEnsenanza(texto, modelo) {
  const original = String(texto || '').trim();
  if (!original) {
    const error = new Error('No hay nada para aprender.');
    error.status = 400;
    throw error;
  }
  const config = await leerConfig();
  const modeloUsado = modelo || config.modelo;
  const data = await pedirGrok({
    model: modeloUsado,
    reasoning: { effort: esfuerzoDe(modeloUsado) },
    input: [
      {
        role: 'system',
        content: [
          'Interpretá una enseñanza para el secretario de Sputnik.',
          'Devolvé solo las instrucciones que el bot tiene que recordar, una por renglón.',
          'Cada renglón tiene que ser claro, durable y en español.',
          'Si hay varios hechos o reglas, separalos en renglones distintos.',
          'No saludes, no expliques y no agregues viñetas ni números.',
        ].join(' '),
      },
      { role: 'user', content: original.slice(0, 4000) },
    ],
  });
  const lineas = lineasInterpretadas(textoSalida(data));
  if (!lineas.length) {
    const error = new Error('No pude interpretar esa enseñanza.');
    error.status = 502;
    throw error;
  }
  return { lineas, tokens: (usoDe(data) || {}).total || 0 };
}

module.exports = { responder, transcribir, hablar, pideAudio, interpretarEnsenanza, modelosParaElegir };
