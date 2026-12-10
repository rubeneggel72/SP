const express = require('express');
const { requireAdmin, requireUser } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { avisar } = require('../lib/flash');
const { guardarClaveOdoo } = require('../lib/claveOdoo');
const { parsePrecio, formatPrecio } = require('../lib/format');
const { INDICES, leerIndices, guardarValores } = require('../lib/manoObra');
const { cotizacionOficial } = require('../lib/dolar');
const Ajuste = require('../models/Ajuste');
const { tickComprasKm, ordenesActuales } = require('../lib/comprasKm');

const CLAVE_DIA_KM = 'comprasKmDia';

function diaDelMes(valor) {
  const n = Number(String(valor ?? '').trim());
  if (!Number.isInteger(n) || n < 1 || n > 31) return null;
  return n;
}

const router = express.Router();

router.get('/administrador', requireAdmin, (req, res) => {
  res.render('administrador', { title: 'Sistemas', seccion: 'administrador' });
});

router.get('/administrador/indice', requireAdmin, (req, res) => {
  res.render('indice', { title: 'Índice', seccion: 'administrador' });
});

router.get('/administrador/automatizacion/compras-km', requireAdmin, asyncRoute(async (req, res) => {
  const ajuste = await Ajuste.findOne({ clave: CLAVE_DIA_KM }).select('valor').lean();
  const dia = diaDelMes(ajuste && ajuste.valor);
  const ordenes = await ordenesActuales();
  res.render('compras-km', {
    title: 'Compras KM',
    seccion: 'administrador',
    dia: dia || '',
    ordenes,
  });
}));

router.post('/administrador/automatizacion/compras-km', requireAdmin, asyncRoute(async (req, res) => {
  const dia = diaDelMes(req.body.dia);
  if (dia == null) {
    avisar(req, 'error', 'El día tiene que ser un número del 1 al 31.');
    return res.redirect('/administrador/automatizacion/compras-km');
  }
  await Ajuste.updateOne({ clave: CLAVE_DIA_KM }, { $set: { valor: String(dia) } }, { upsert: true });
  await tickComprasKm();
  avisar(req, 'ok', `Se fijó correctamente el día ${dia} de cada mes.`);
  return res.redirect('/administrador/automatizacion/compras-km');
}));

router.get('/administrador/indice/mano-de-obra', requireAdmin, asyncRoute(async (req, res) => {
  res.render('mano-de-obra', {
    title: 'Mano de obra',
    seccion: 'administrador',
    roles: INDICES,
    valores: await leerIndices(),
    dolar: await cotizacionOficial(),
  });
}));

router.get('/dolar', requireUser, asyncRoute(async (req, res) => {
  const dolar = await cotizacionOficial();
  if (!dolar) return res.status(503).json({ error: 'Sin cotización.' });
  return res.json({ venta: formatPrecio(dolar.venta), fecha: dolar.fecha || '' });
}));

router.get('/administrador/indice/mano-de-obra/dolar', requireAdmin, asyncRoute(async (req, res) => {
  const dolar = await cotizacionOficial();
  if (!dolar) return res.status(503).json({ error: 'Sin cotización.' });
  return res.json({ venta: formatPrecio(dolar.venta), fecha: dolar.fecha || '' });
}));

router.post('/administrador/indice/mano-de-obra', requireAdmin, asyncRoute(async (req, res) => {
  const valores = {};
  for (let i = 0; i < INDICES.length; i += 1) {
    const rol = INDICES[i];
    const crudo = String(req.body[rol.id] ?? '').trim();
    if (!crudo) continue;
    const valor = parsePrecio(crudo);
    if (valor == null) {
      avisar(req, 'error', `El precio de ${rol.etiqueta} no es válido.`);
      return res.redirect('/administrador/indice/mano-de-obra');
    }
    valores[rol.id] = valor;
  }
  if (!Object.keys(valores).length) {
    avisar(req, 'error', 'Escribí al menos un precio.');
    return res.redirect('/administrador/indice/mano-de-obra');
  }
  await guardarValores('indice', valores);
  avisar(req, 'ok', 'Se guardaron los precios de mano de obra.');
  return res.redirect('/administrador/indice/mano-de-obra');
}));

router.get('/administrador/indice/mano-de-obra/:rol', requireAdmin, asyncRoute(async (req, res) => {
  const rubro = INDICES.find((rol) => rol.id === req.params.rol);
  if (!rubro) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'El rubro no existe.' });
  }
  const valores = await leerIndices();
  return res.render('indice-rubro', {
    title: rubro.etiqueta,
    seccion: 'administrador',
    rubro: rubro.etiqueta,
    rol: rubro.id,
    valor: valores[rubro.id],
  });
}));

router.post('/administrador/indice/mano-de-obra/:rol', requireAdmin, asyncRoute(async (req, res) => {
  const rubro = INDICES.find((rol) => rol.id === req.params.rol);
  if (!rubro) {
    return res.status(404).render('error', { title: 'No encontrado', mensaje: 'El rubro no existe.' });
  }
  const valor = parsePrecio(req.body.valor);
  if (valor == null) {
    avisar(req, 'error', 'Escribí el valor hora.');
    return res.redirect(`/administrador/indice/mano-de-obra/${rubro.id}`);
  }
  await guardarValores('indice', { [rubro.id]: valor });
  avisar(req, 'ok', `Se guardó el valor hora de ${rubro.etiqueta}.`);
  return res.redirect(`/administrador/indice/mano-de-obra/${rubro.id}`);
}));

router.get('/administrador/odoo', requireAdmin, (req, res) => {
  res.render('api-odoo', { title: 'Api Odoo', seccion: 'administrador' });
});

router.post('/administrador/odoo', requireAdmin, asyncRoute(async (req, res) => {
  try {
    await guardarClaveOdoo(req.body.clave);
  } catch (err) {
    avisar(req, 'error', err.status ? err.message : 'No se pudo guardar la clave de API.');
    return res.redirect('/administrador/odoo');
  }
  avisar(req, 'ok', 'Se guardó la clave de API de Odoo.');
  return res.redirect('/administrador/odoo');
}));

module.exports = router;
