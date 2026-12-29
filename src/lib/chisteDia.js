const Ajuste = require('../models/Ajuste');
const { sumarUso } = require('./usoGrok');

const CLAVE = 'chisteDia';
const CHISTES = [
  '¿Por qué los silos nunca llegan tarde a las reuniones? Porque siempre están a tiempo… y a presión.',
  '¿Qué le dice una matriz a otra en el bar? “Hoy me siento perforada, pero aliviada”.',
  '¿Por qué el tornillo fue al médico? Porque estaba pasado de rosca.',
  '¿Por qué el silo fue al psicólogo? Porque tenía mucha presión interna.',
  '¿Cuál es el colmo de un silo? Tener miedo a las alturas y trabajar de silo.',
  '¿Por qué el tornillo no aprueba el examen? Porque se quedó enroscado en una pregunta.',
  '¿Por qué el tornillo llegó cansado a casa? Porque se pasó el día dando vueltas.',
  '¿Cuál es el colmo de un tornillo? Que lo dejen plantado… y encima sin tuerca.',
  '¿Por qué la tuerca no se marea? Porque da vueltas, pero siempre sobre el mismo tornillo.',
  '¿Por qué el silo no juega a las escondidas? Porque se le nota el nivel de lejos.',
  '¿Qué le dice el nivel del silo al encargado? No me mires así, que ya estoy hasta el tope.',
  '¿Por qué la prensa nunca pierde una pulseada? Porque siempre aprieta más.',
  '¿Qué le dice un electrodo a otro antes de arrancar? No te consumas, que todavía falta el cordón.',
  '¿Por qué la chapa no discute con nadie? Porque si la aprietan, se dobla.',
  '¿Qué le dice el punzón a la matriz? Dejame pasar, que hoy hay que perforar.',
  '¿Por qué el silo es buen confidente? Porque lo que le cuentan, lo guarda hasta que haga falta sacarlo.',
  '¿Por qué el remito es de fiar? Porque lo que anuncia, lo entrega.',
  '¿Por qué el tornillo es buen alumno? Porque entra, da las vueltas justas y queda firme.',
  '¿Por qué el stock mínimo vive nervioso? Porque está siempre al borde de faltar.',
  '¿Por qué la prensa es justa? Porque a todos los aprieta por igual.',
  '¿Por qué la matriz y el punzón se llevan tan bien? Porque uno empuja, el otro aguanta, y juntos perforan.',
  '¿Por qué el silo no se toma vacaciones? Porque si se vacía, se para la planta.',
  '¿Qué le dice una chapa a otra antes del plegado? No te pongas dura, que esto se dobla sí o sí.',
  '¿Por qué el pañolero duerme tranquilo? Porque tiene todo contado y en su lugar.',
  '¿Cuál es el colmo de una matriz? Que la manden a perforar y se quede sin punzón.',
  '¿Por qué la tuerca siempre llega a un acuerdo? Porque sabe aflojar a tiempo, sin pasarse de rosca.',
  '¿Qué le dice un cordón de soldadura a la chapa? Quedate quieta, que te estoy uniendo.',
  '¿Por qué el tornillo no juega al truco? Porque siempre quiere dar una vuelta más.',
  '¿Por qué el silo lleno no se queja del vacío? Porque sabe que a él también le tocó empezar de cero.',
  '¿Por qué la orden de trabajo nunca llega liviana? Porque viene con todo lo que hay que hacer.',
];

function partesArgentina(ahora) {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(ahora || new Date());
  const mapa = {};
  partes.forEach((parte) => { mapa[parte.type] = parte.value; });
  return mapa;
}

function diaAnterior(dia) {
  const [anio, mes, fecha] = String(dia || '').split('-').map(Number);
  const anterior = new Date(Date.UTC(anio, mes - 1, fecha - 1));
  const y = anterior.getUTCFullYear();
  const m = String(anterior.getUTCMonth() + 1).padStart(2, '0');
  const d = String(anterior.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function diaDelChiste(ahora) {
  const partes = partesArgentina(ahora);
  const dia = `${partes.year}-${partes.month}-${partes.day}`;
  return Number(partes.hour) < 6 ? diaAnterior(dia) : dia;
}

function diaDelAnio(dia) {
  const [anio, mes, fecha] = String(dia || '').split('-').map(Number);
  const inicio = Date.UTC(anio, 0, 0);
  const actual = Date.UTC(anio, mes - 1, fecha);
  return Math.floor((actual - inicio) / 86400000);
}

function chisteDelListado(dia) {
  const indice = diaDelAnio(dia) % CHISTES.length;
  return CHISTES[indice];
}

function textoRespuesta(data) {
  const partes = [];
  (data && data.output || []).forEach((item) => {
    (item.content || []).forEach((bloque) => {
      if (bloque && (bloque.type === 'output_text' || bloque.text)) partes.push(bloque.text || '');
    });
  });
  if (!partes.length && data && data.output_text) partes.push(data.output_text);
  return partes.join('\n');
}

function limpiarChiste(texto) {
  return String(texto || '')
    .replace(/\s+/g, ' ')
    .replace(/^["“]|["”]$/g, '')
    .trim()
    .slice(0, 280);
}

async function pedirGrok(contenido, maxTokens) {
  const clave = String(process.env.XAI_API_KEY || '').trim();
  if (!clave) return '';
  const modelo = String(process.env.XAI_MODEL || 'grok-4.7').trim() || 'grok-4.7';
  const controlador = new AbortController();
  const timer = setTimeout(() => controlador.abort(), 20000);
  try {
    const res = await fetch('https://api.grok.com/v1/responses', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${clave}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: modelo,
        reasoning: { effort: /^grok-4\.3(?:-|$)/i.test(modelo) ? 'none' : 'low' },
        max_output_tokens: maxTokens,
        input: [{ role: 'user', content: contenido }],
      }),
      signal: controlador.signal,
    });
    const crudo = await res.text();
    let data = null;
    try { data = crudo ? JSON.parse(crudo) : null; } catch (err) { data = null; }
    await sumarUso(data);
    if (!res.ok) return '';
    return limpiarChiste(textoRespuesta(data));
  } catch (err) {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

async function pedirChiste(dia) {
  return pedirGrok([
    'Inventá un chiste corto en español rioplatense, del estilo de un taller metalúrgico argentino.',
    'Parámetro obligatorio de coherencia: la respuesta tiene que contestar la pregunta o cerrar la situación.',
    'Tiene que haber un doble sentido real del taller, y las dos ideas tienen que encontrarse.',
    'No juntes cosas sueltas. Si la respuesta no explica la pregunta, el chiste no sirve.',
    'Puede hablar de silos, matrices, tornillos, soldadura, stock, órdenes, remitos o chapas.',
    'Sano, de una o dos frases, sin groserías. No expliques el chiste. Respondé solo el texto del chiste.',
    `La fecha es ${dia}.`,
  ].join(' '), 180);
}

async function chisteCoherente(texto) {
  const chiste = limpiarChiste(texto);
  if (!chiste) return false;
  const respuesta = await pedirGrok([
    'Decidí si el chiste tiene coherencia.',
    'Tiene coherencia si se entiende por qué esa respuesta sigue a esa pregunta, y el remate cierra con un sentido del taller.',
    'No pidas que sea brillante. Si la pregunta y la respuesta se corresponden, es SI.',
    'Ejemplo con coherencia: ¿Por qué el silo fue al psicólogo? Porque tenía mucha presión interna.',
    'Ejemplo sin coherencia: ¿Por qué el soldador nunca se enoja? Porque siempre está al punto de fusión.',
    'Respondé solo SI o NO, y después una frase corta con el motivo.',
    `Chiste: ${chiste}`,
  ].join(' '), 80);
  return /^s[ií]\b/i.test(respuesta);
}

async function armarChisteCoherente(dia) {
  for (let intento = 0; intento < 3; intento += 1) {
    const texto = await pedirChiste(dia);
    if (texto && await chisteCoherente(texto)) return texto;
  }
  const respaldo = chisteDelListado(dia);
  if (await chisteCoherente(respaldo)) return respaldo;
  return respaldo;
}

async function guardarChiste(dia, texto) {
  await Ajuste.updateOne(
    { clave: CLAVE },
    { $set: { valor: JSON.stringify({ dia, texto, coherente: true }) } },
    { upsert: true }
  );
}

async function chisteDelDia() {
  const dia = diaDelChiste();
  const guardado = await Ajuste.findOne({ clave: CLAVE }).select('valor').lean();
  if (guardado && guardado.valor) {
    try {
      const dato = JSON.parse(guardado.valor);
      if (dato && dato.dia === dia && dato.texto) return dato.texto;
    } catch (err) { /* se arma de nuevo */ }
  }
  const texto = await armarChisteCoherente(dia);
  await guardarChiste(dia, texto);
  return texto;
}

function vigilarChisteDia() {
  const correr = () => {
    chisteDelDia().catch(() => {
      console.error('No se pudo actualizar el chiste del día.');
    });
  };
  correr();
  const timer = setInterval(correr, 60 * 1000);
  if (typeof timer.unref === 'function') timer.unref();
}

module.exports = { chisteDelDia, vigilarChisteDia, diaDelChiste, chisteCoherente };
