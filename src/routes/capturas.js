const express = require('express');
const { requireUser, requireSeccion } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { avisar } = require('../lib/flash');
const { pageNum, paginar } = require('../lib/paginacion');
const { fold, terminosBusqueda, termRegex } = require('../lib/texto');
const Captura = require('../models/Captura');
const { etiquetaTipo, etiquetaClase, etiquetaCategoria, sugerencias, cargarOrdenDetectada, borrarCaptura, asegurarImagen, cambiarClase, cambiarAdelanto, cambiarPatente, guardarDatos, precioDe, importesFactura, puedeVerCaptura, puedeAbrirCaptura, puedeAsignarRemito, puedeAsignarFactura, ordenParaRemito, ordenParaFactura, guardarAsignacionFactura, asignarRemitoAOrden, quitarRemitoDeOrden, juntarVisibles, completarPatente, esFacturaCombustible, importeIvaAlicuota, COLUMNAS_DOCUMENTO, leerFiltrosDocumento, filtrarDocumentos, valoresFiltroDocumento, compararDocumentos } = require('../lib/capturas');
const User = require('../models/User');
const { subirFactura, olvidarCompras } = require('../lib/compras');
const { urlsArcaDe } = require('../lib/enlaceArca');

const router = express.Router();
const PAGE = 20;

function idDe(valor) {
  return /^[a-f0-9]{24}$/i.test(String(valor || '')) ? String(valor) : '';
}

function mongooseId(valor) {
  return Boolean(idDe(valor));
}

function filtroDe(q, tipo, clase) {
  const partes = [];
  if (clase === 'servicios' || clase === 'proveedores' || clase === 'gastos' || clase === 'viaticos' || clase === 'recuperoiva' || clase === 'reciboadelanto') {
    partes.push({ tipo: 'factura', clase });
  } else if (tipo === 'remito' || tipo === 'factura' || tipo === 'cheque') {
    partes.push({ tipo });
  }
  const terminos = terminosBusqueda(q);
  terminos.forEach((termino) => partes.push({ texto: termRegex(termino) }));
  if (!partes.length) return {};
  return { $and: partes };
}

router.get('/capturas', requireUser, asyncRoute(async (req, res) => {
  const q = String(req.query.q || '');
  const tipo = String(req.query.tipo || '');
  const clase = String(req.query.clase || '');
  const col = COLUMNAS_DOCUMENTO.includes(req.query.col) ? req.query.col : 'fecha';
  const dir = req.query.dir === 'asc' ? 'asc' : 'desc';
  const filtros = leerFiltrosDocumento(req.query);
  const filtro = juntarVisibles(filtroDe(q, tipo, clase), req.session.user);
  const todas = await Captura.find(filtro).select('-imagen').lean();
  const valores = valoresFiltroDocumento(todas, filtros);
  const filtradas = filtrarDocumentos(todas, filtros).sort(compararDocumentos(col, dir));
  const total = filtradas.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const filas = filtradas.slice((pagina - 1) * PAGE, pagina * PAGE);
  const paramsLista = (cambios) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (clase) params.set('clase', clase);
    else if (tipo) params.set('tipo', tipo);
    Object.entries(filtros).forEach(([clave, valor]) => params.set(`f_${clave}`, valor));
    const colFinal = cambios.col || col;
    const dirFinal = cambios.dir || dir;
    if (colFinal !== 'fecha' || dirFinal !== 'desc' || cambios.col) {
      params.set('col', colFinal);
      params.set('dir', dirFinal);
    }
    return params;
  };
  const hrefOrden = (clave, sentido) => {
    const params = paramsLista({ col: clave, dir: sentido });
    return `/capturas?${params}`;
  };
  const hrefFiltro = (clave, valor) => {
    const params = paramsLista({});
    if (valor) params.set(`f_${clave}`, valor);
    else params.delete(`f_${clave}`);
    params.delete('page');
    const texto = params.toString();
    return texto ? `/capturas?${texto}` : '/capturas';
  };
  const menuOrden = {};
  const menuFiltro = {};
  COLUMNAS_DOCUMENTO.forEach((clave) => {
    menuOrden[clave] = { asc: hrefOrden(clave, 'asc'), desc: hrefOrden(clave, 'desc') };
    const mapa = { todos: hrefFiltro(clave, ''), valores: {} };
    (valores[clave] || []).forEach((valor) => { mapa.valores[valor] = hrefFiltro(clave, valor); });
    menuFiltro[clave] = mapa;
  });
  const extra = { tipo: clase ? '' : (tipo || ''), clase: clase || '' };
  Object.entries(filtros).forEach(([clave, valor]) => { extra[`f_${clave}`] = valor; });
  if (col !== 'fecha' || dir !== 'desc') {
    extra.col = col;
    extra.dir = dir;
  }
  res.render('capturas', {
    title: 'Documentos',
    seccion: 'capturas',
    filas,
    q,
    tipo,
    clase,
    col,
    dir,
    filtros,
    valores,
    menuOrden,
    menuFiltro,
    hayFiltro: Boolean(q || tipo || clase) || Object.keys(filtros).length > 0,
    total,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q, extra),
    etiquetaTipo,
    etiquetaClase,
    etiquetaCategoria,
  });
}));

router.get('/capturas/:id/archivo', requireUser, asyncRoute(async (req, res) => {
  const doc = idDe(req.params.id) ? await Captura.findById(req.params.id).select('archivo imagen usuarioId clase subidoPorId tipo ordenCargadaId ordenCargadaTipo') : null;
  if (!puedeAbrirCaptura(req.session.user, doc)) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'Ese documento no existe.' });
  const bytes = await asegurarImagen(doc);
  if (!bytes) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'Ese documento no existe.' });
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.send(bytes);
}));

router.post('/capturas/:id/clase', requireUser, asyncRoute(async (req, res) => {
  const id = idDe(req.params.id);
  const actual = id ? await Captura.findById(id).select('usuarioId clase subidoPorId') : null;
  if (!puedeVerCaptura(req.session.user, actual) || !await cambiarClase(id, req.body && req.body.clase, req.session.user)) {
    avisar(req, 'error', 'No se pudo cambiar la categoría.');
    return res.redirect(id ? `/capturas/${id}` : '/capturas');
  }
  avisar(req, 'ok', 'Se cambió la categoría.');
  return res.redirect(`/capturas/${id}`);
}));

router.post('/capturas/:id/datos', requireUser, asyncRoute(async (req, res) => {
  const id = idDe(req.params.id);
  const actual = id ? await Captura.findById(id).select('usuarioId clase subidoPorId') : null;
  if (!puedeVerCaptura(req.session.user, actual)) {
    avisar(req, 'error', 'No se pudieron guardar los datos.');
    return res.redirect(id ? `/capturas/${id}` : '/capturas');
  }
  const resultado = await guardarDatos(id, req.body, req.session.user);
  if (!resultado.ok) {
    avisar(req, 'error', resultado.error || 'No se pudieron guardar los datos.');
    return res.redirect(`/capturas/${id}`);
  }
  avisar(req, 'ok', 'Se guardaron los datos.');
  return res.redirect(`/capturas/${id}`);
}));

router.post('/capturas/:id/patente', requireUser, asyncRoute(async (req, res) => {
  const id = idDe(req.params.id);
  const actual = id ? await Captura.findById(id).select('usuarioId clase subidoPorId tipo') : null;
  if (!actual || actual.tipo !== 'factura' || !puedeVerCaptura(req.session.user, actual) || !await cambiarPatente(id, req.body && req.body.patente)) {
    avisar(req, 'error', 'No se pudo guardar la patente.');
    return res.redirect(id ? `/capturas/${id}` : '/capturas');
  }
  avisar(req, 'ok', 'Se guardó la patente.');
  return res.redirect(`/capturas/${id}`);
}));

router.post('/capturas/:id/borrar', requireUser, asyncRoute(async (req, res) => {
  const id = idDe(req.params.id);
  const actual = id ? await Captura.findById(id).select('usuarioId clase subidoPorId') : null;
  if (!puedeVerCaptura(req.session.user, actual) || !await borrarCaptura(id)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'Ese documento no existe.' });
  }
  avisar(req, 'ok', 'Se borró el documento.');
  return res.redirect('/capturas');
}));

router.get('/capturas/:id', requireUser, asyncRoute(async (req, res) => {
  let doc = idDe(req.params.id) ? await Captura.findById(req.params.id).select('-imagen').lean() : null;
  if (!puedeAbrirCaptura(req.session.user, doc)) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'Ese documento no existe.' });
  if (doc.clase === 'proveedores' && !doc.ordenCargadaId && !doc.ordenCargaManual) {
    const carga = await cargarOrdenDetectada(doc, req.session.user);
    if (carga.cargada) doc = await Captura.findById(doc._id).select('-imagen').lean();
  }
  const extra = await sugerencias(doc);
  await completarPatente(doc);
  doc.muestraPatente = Boolean(doc.patente) || esFacturaCombustible(doc);
  const usuarios = (doc.clase === 'viaticos' || doc.clase === 'reciboadelanto')
    ? await User.find().select('nombre email').sort({ nombre: 1, email: 1 }).lean()
    : [];
  const arcaUrl = doc.arcaId ? ((await urlsArcaDe([doc.arcaId])).get(String(doc.arcaId)) || '') : '';
  return res.render('captura', {
    arcaUrl,
    title: etiquetaCategoria(doc.tipo, doc.clase),
    seccion: 'capturas',
    doc,
    importes: importesFactura(doc),
    importeIvaAlicuota,
    puedeEditar: puedeVerCaptura(req.session.user, doc),
    puedeAsignarRemito: puedeAsignarRemito(req.session.user, doc),
    puedeAsignarFactura: puedeAsignarFactura(req.session.user, doc),
    usuarios,
    ordenes: extra.ordenes,
    contacto: extra.contacto,
    elegida: extra.elegida,
    motivo: extra.motivo,
    etiquetaTipo,
    etiquetaClase,
    etiquetaCategoria,
  });
}));

router.post('/capturas/:id/adelanto', requireUser, asyncRoute(async (req, res) => {
  const id = idDe(req.params.id);
  const actual = id ? await Captura.findById(id).select('usuarioId clase subidoPorId') : null;
  const usuarioId = String(req.body && req.body.usuario || '');
  const asignado = mongooseId(usuarioId) ? await User.findById(usuarioId).select('nombre email').lean() : null;
  const monto = precioDe(req.body && req.body.monto);
  if (!puedeVerCaptura(req.session.user, actual) || !asignado || !await cambiarAdelanto(id, {
    id: String(asignado._id),
    nombre: asignado.nombre || '',
    email: asignado.email || '',
  }, monto)) {
    avisar(req, 'error', 'No se pudo modificar el recibo.');
    return res.redirect(id ? `/capturas/${id}` : '/capturas');
  }
  avisar(req, 'ok', 'Se modificó el recibo.');
  return res.redirect(`/capturas/${id}`);
}));

router.post('/capturas/:id/asignar-orden', requireUser, asyncRoute(async (req, res) => {
  const id = idDe(req.params.id);
  const doc = id ? await Captura.findById(id).select('-imagen') : null;
  if (!puedeAbrirCaptura(req.session.user, doc) || !puedeAsignarRemito(req.session.user, doc)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'Ese documento no existe.' });
  }
  const numero = String(req.body && req.body.orden || '').trim();
  if (!numero) {
    await quitarRemitoDeOrden(doc);
    avisar(req, 'ok', 'Se quitó el remito de la orden.');
    return res.redirect(`/capturas/${id}`);
  }
  const orden = await ordenParaRemito(doc, numero);
  if (!orden) {
    avisar(req, 'error', 'Escribí la orden, por ejemplo S00802.');
    return res.redirect(`/capturas/${id}`);
  }
  await asignarRemitoAOrden(doc, orden);
  avisar(req, 'ok', orden.id ? `Se asignó el remito a ${orden.numero}.` : `Se asignó el remito a ${orden.numero}. Cuando exista la orden, va a aparecer ahí.`);
  return res.redirect(`/capturas/${id}`);
}));

router.post('/capturas/:id/asignar-factura', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const id = idDe(req.params.id);
  const doc = id ? await Captura.findById(id) : null;
  if (!puedeAbrirCaptura(req.session.user, doc) || !puedeAsignarFactura(req.session.user, doc)) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'Ese documento no existe.' });
  }
  const numero = String(req.body && req.body.orden || '').trim();
  if (!numero) {
    await guardarAsignacionFactura(doc, null);
    avisar(req, 'ok', 'Se quitó la factura de la orden. La foto sigue en Documentos.');
    return res.redirect(`/capturas/${id}`);
  }
  const orden = await ordenParaFactura(numero);
  if (!orden) {
    avisar(req, 'error', 'No encontré esa orden de compra confirmada. Escribila como P01401.');
    return res.redirect(`/capturas/${id}`);
  }
  if (Number(doc.ordenCargadaId) === Number(orden.odooId)) {
    avisar(req, 'ok', `Esta factura ya está en ${orden.numero}.`);
    return res.redirect(`/capturas/${id}`);
  }
  const yaEstaba = Boolean(doc.ordenCargadaId);
  if (!yaEstaba) {
    try {
      const bytes = await asegurarImagen(doc);
      if (!bytes) {
        const error = new Error('No está la foto de la factura.');
        error.status = 400;
        throw error;
      }
      await subirFactura(orden.odooId, {
        buffer: bytes,
        originalname: `factura-${doc.numero || 'foto'}.jpg`,
        mimetype: 'image/jpeg',
      });
      olvidarCompras();
    } catch (err) {
      avisar(req, 'error', err && err.status ? String(err.message).slice(0, 400) : 'No se pudo cargar la factura en la orden.');
      return res.redirect(`/capturas/${id}`);
    }
  }
  const anterior = doc.ordenCargadaNumero || '';
  await guardarAsignacionFactura(doc, orden);
  olvidarCompras();
  avisar(req, 'ok', yaEstaba
    ? `Se pasó la factura de ${anterior || 'la orden anterior'} a ${orden.numero}.`
    : `Se cargó la factura en ${orden.numero}.`);
  return res.redirect(`/capturas/${id}`);
}));

router.post('/capturas/:id/orden', requireSeccion('compras'), asyncRoute(async (req, res) => {
  const id = idDe(req.params.id);
  const doc = id ? await Captura.findById(id).select('-imagen') : null;
  if (!puedeVerCaptura(req.session.user, doc)) return res.status(404).render('error', { title: 'No encontrado', mensaje: 'Ese documento no existe.' });
  if (doc.ordenCargadaId) {
    avisar(req, 'ok', `Esta factura ya está cargada en ${doc.ordenCargadaNumero || 'la orden'}.`);
    return res.redirect(`/capturas/${id}`);
  }
  const extra = await sugerencias(doc);
  const pedido = Number(req.body && req.body.orden);
  const permitida = [extra.elegida, ...extra.ordenes].filter(Boolean).find((orden) => Number(orden.odooId) === pedido);
  if (!permitida) {
    avisar(req, 'error', 'Esa orden no corresponde a esta factura.');
    return res.redirect(`/capturas/${id}`);
  }
  try {
    const bytes = await asegurarImagen(await Captura.findById(id).select('archivo imagen'));
    if (!bytes) {
      const error = new Error('No está la foto de la factura.');
      error.status = 400;
      throw error;
    }
    await subirFactura(permitida.odooId, {
      buffer: bytes,
      originalname: `factura-${doc.numero || 'foto'}.jpg`,
      mimetype: 'image/jpeg',
    });
    olvidarCompras();
    await Captura.updateOne({ _id: doc._id }, {
      $set: {
        ordenCargadaId: permitida.odooId,
        ordenCargadaNumero: permitida.numero || '',
        ordenCargaError: '',
      },
    });
    avisar(req, 'ok', `Se cargó la factura en ${permitida.numero}.`);
  } catch (err) {
    avisar(req, 'error', err && err.status ? String(err.message).slice(0, 400) : 'No se pudo cargar la factura en la orden.');
  }
  return res.redirect(`/capturas/${id}`);
}));

module.exports = router;
