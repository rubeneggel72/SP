const express = require('express');
const { requireAdmin } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { avisar } = require('../lib/flash');
const { pageNum, paginar } = require('../lib/paginacion');
const {
  leerConfig,
  guardarConfig,
  vocesParaElegir,
  listarNotas,
  agregarNota,
  borrarNota,
  listarInstrucciones,
  listarInstruccionesPagina,
  listarMensajesPagina,
  guardarInstrucciones,
  reemplazarInstruccionesAdmin,
  PAGINA_BOT,
} = require('../lib/botWhatsapp');
const { interpretarEnsenanza, modelosParaElegir } = require('../lib/botWhatsappGrok');
const { generarPdfInstrucciones } = require('../lib/pdfInstruccionesBot');
const { firmaValida, atenderWebhook } = require('../lib/botWhatsappEntrada');
const { estadoSesion, pedirQr, desconectarSesion } = require('../lib/botWhatsappSesion');

const router = express.Router();

router.get('/administrador/bot-whatsapp', requireAdmin, asyncRoute(async (req, res) => {
  const [config, notas] = await Promise.all([
    leerConfig(),
    listarNotas(),
  ]);
  const modelos = await modelosParaElegir([config.modelo, config.modeloNika]);
  pedirQr().catch(() => {});
  res.render('bot-whatsapp', {
    title: 'BOT Whatsapp',
    seccion: 'administrador',
    config,
    modelos,
    voces: vocesParaElegir(config.voz),
    notas,
    sesion: estadoSesion(),
  });
}));

router.get('/administrador/bot-whatsapp/instrucciones', requireAdmin, asyncRoute(async (req, res) => {
  const lista = await listarInstruccionesPagina(pageNum(req.query.page), PAGINA_BOT);
  res.render('bot-whatsapp-instrucciones', {
    title: 'Instrucciones aprendidas',
    seccion: 'administrador',
    instrucciones: lista.filas,
    total: lista.total,
    pagina: lista.pagina,
    paginas: lista.paginas,
    paginacion: paginar(lista.pagina, lista.paginas, ''),
  });
}));

router.get('/administrador/bot-whatsapp/mensajes', requireAdmin, asyncRoute(async (req, res) => {
  const [config, lista] = await Promise.all([
    leerConfig(),
    listarMensajesPagina(pageNum(req.query.page), PAGINA_BOT),
  ]);
  res.render('bot-whatsapp-mensajes', {
    title: 'Mensajes del bot',
    seccion: 'administrador',
    config,
    mensajes: lista.filas,
    total: lista.total,
    pagina: lista.pagina,
    paginas: lista.paginas,
    paginacion: paginar(lista.pagina, lista.paginas, ''),
  });
}));

router.get('/administrador/bot-whatsapp/instrucciones.pdf', requireAdmin, asyncRoute(async (req, res) => {
  const instrucciones = await listarInstrucciones();
  const config = await leerConfig();
  const filas = instrucciones.slice();
  if (config.instrucciones && !filas.some((fila) => fila.origen === 'instrucciones')) {
    String(config.instrucciones).split(/\n+/).map((linea) => linea.trim()).filter(Boolean).forEach((texto) => {
      filas.push({
        usuarioNombre: 'Administrador',
        texto,
        createdAt: null,
      });
    });
  }
  const pdf = await generarPdfInstrucciones(filas);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'attachment; filename="instrucciones-bot.pdf"');
  res.send(pdf.buffer);
}));

router.get('/administrador/bot-whatsapp/estado', requireAdmin, asyncRoute(async (req, res) => {
  res.json(estadoSesion());
}));

router.post('/administrador/bot-whatsapp/desconectar', requireAdmin, asyncRoute(async (req, res) => {
  await desconectarSesion();
  avisar(req, 'ok', 'Se desconectó WhatsApp. Para volver a usarlo hay que escanear el QR.');
  res.redirect('/administrador/bot-whatsapp');
}));

router.post('/administrador/bot-whatsapp', requireAdmin, asyncRoute(async (req, res) => {
  try {
    const anterior = await leerConfig();
    const config = await guardarConfig(req.body || {});
    if (config.instrucciones !== anterior.instrucciones) {
      if (config.instrucciones) {
        const interpretada = await interpretarEnsenanza(config.instrucciones);
        await reemplazarInstruccionesAdmin(req.session.user, config.instrucciones, interpretada.lineas);
      } else {
        await reemplazarInstruccionesAdmin(req.session.user, '', []);
      }
    }
    avisar(req, 'ok', 'Se guardó la configuración del bot.');
  } catch (err) {
    avisar(req, 'error', err.status ? err.message : 'No se pudo guardar el bot.');
  }
  res.redirect('/administrador/bot-whatsapp');
}));

router.post('/administrador/bot-whatsapp/nota', requireAdmin, asyncRoute(async (req, res) => {
  try {
    const tipo = req.body && req.body.tipo === 'ejemplo' ? 'ejemplo' : 'nota';
    const original = tipo === 'ejemplo'
      ? `Si el usuario dice: ${String(req.body.texto || '').trim()}. El bot responde: ${String(req.body.respuesta || '').trim()}`
      : `${String(req.body.titulo || '').trim() ? `${String(req.body.titulo).trim()}: ` : ''}${String(req.body.texto || '').trim()}`;
    const interpretada = await interpretarEnsenanza(original);
    const nota = await agregarNota(req.body || {});
    await guardarInstrucciones({
      usuario: req.session.user,
      origen: tipo,
      original,
      lineas: interpretada.lineas,
      notaId: nota._id,
    });
    avisar(req, 'ok', 'Se guardó para educar al bot.');
  } catch (err) {
    avisar(req, 'error', err.status ? err.message : 'No se pudo guardar.');
  }
  res.redirect('/administrador/bot-whatsapp');
}));

router.post('/administrador/bot-whatsapp/nota/:id/borrar', requireAdmin, asyncRoute(async (req, res) => {
  await borrarNota(req.params.id);
  avisar(req, 'ok', 'Se quitó.');
  res.redirect('/administrador/bot-whatsapp');
}));

router.get('/whatsapp/webhook', asyncRoute(async (req, res) => {
  const config = await leerConfig();
  const modo = String(req.query['hub.mode'] || '');
  const token = String(req.query['hub.verify_token'] || '');
  const desafio = String(req.query['hub.challenge'] || '');
  if (modo === 'subscribe' && config.verify && token === config.verify) return res.status(200).send(desafio);
  return res.sendStatus(403);
}));

router.post('/whatsapp/webhook', asyncRoute(async (req, res) => {
  const config = await leerConfig();
  if (!firmaValida(req.rawBody, req.get('x-hub-signature-256'), config.secret)) return res.sendStatus(403);
  res.sendStatus(200);
  atenderWebhook(req.body).catch(() => {
    console.error('No se pudo procesar el webhook de WhatsApp.');
  });
}));

module.exports = router;
