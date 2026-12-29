const https = require('https');
const http = require('http');
const tls = require('tls');
const { URL } = require('url');
const Ajuste = require('../models/Ajuste');
const ComprobanteArca = require('../models/ComprobanteArca');
const { enlazarGastosArca } = require('./enlaceArca');

const EMPRESAS = {
  ec: {
    id: 'ec',
    nombre: 'EC',
    claveCuit: 'arca_ec_cuit',
    claveIngreso: 'arca_ec_cuit_ingreso',
    clavePass: 'arca_ec_clave',
  },
  ecu: {
    id: 'ecu',
    nombre: 'ECU',
    claveCuit: 'arca_ecu_cuit',
    claveIngreso: 'arca_ecu_cuit_ingreso',
    clavePass: 'arca_ecu_clave',
  },
};

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const LOGIN = 'https://auth.afip.gob.ar/contribuyente_/login.xhtml';
const PORTAL = 'https://portalcf.cloud.afip.gob.ar';
const MCMP = 'https://fes.afip.gob.ar/mcmp/jsp/';
const cacheConsultas = new Map();
const sesiones = new Map();
const candados = new Map();

const TIPOS = {
  1: 'Factura A',
  2: 'Nota de Débito A',
  3: 'Nota de Crédito A',
  4: 'Recibo A',
  6: 'Factura B',
  7: 'Nota de Débito B',
  8: 'Nota de Crédito B',
  9: 'Recibo B',
  11: 'Factura C',
  12: 'Nota de Débito C',
  13: 'Nota de Crédito C',
  15: 'Recibo C',
  19: 'Factura E',
  20: 'Nota de Débito E',
  21: 'Nota de Crédito E',
  51: 'Factura M',
  52: 'Nota de Débito M',
  53: 'Nota de Crédito M',
  54: 'Recibo M',
  201: 'Factura de Crédito MiPyME A',
  202: 'Nota de Débito MiPyME A',
  203: 'Nota de Crédito MiPyME A',
  206: 'Factura de Crédito MiPyME B',
  207: 'Nota de Débito MiPyME B',
  208: 'Nota de Crédito MiPyME B',
  211: 'Factura de Crédito MiPyME C',
  212: 'Nota de Débito MiPyME C',
  213: 'Nota de Crédito MiPyME C',
};

const COL_RECIBIDAS = {
  fecha: 0,
  tipo: 1,
  puntoVenta: 3,
  numero: 4,
  cuit: 11,
  razonSocial: 12,
  total: 50,
};

const COL_EMITIDAS = {
  fecha: 0,
  tipo: 1,
  puntoVenta: 3,
  numero: 4,
  cuit: 11,
  razonSocial: 12,
  total: 47,
};

let agenteHttps = null;
let agenteCuando = 0;

function empresaDe(id) {
  return EMPRESAS[String(id || '').toLowerCase()] || null;
}

function soloDigitos(valor) {
  return String(valor || '').replace(/\D/g, '');
}

function cuitValido(cuit) {
  const n = soloDigitos(cuit);
  if (!/^\d{11}$/.test(n)) return false;
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const suma = pesos.reduce((acc, peso, i) => acc + Number(n[i]) * peso, 0);
  const resto = 11 - (suma % 11);
  const digito = resto === 11 ? 0 : resto === 10 ? 9 : resto;
  return digito === Number(n[10]);
}

function ocultar(texto, secretos) {
  let limpio = String(texto || '');
  for (const secreto of secretos || []) {
    if (secreto && String(secreto).length >= 4) limpio = limpio.split(String(secreto)).join(' ');
  }
  return limpio.replace(/((?:token|password|clave|authorization|jwt|sign)\s*[=:]\s*)([^\s&;"']+)/gi, '$1 ');
}

async function leerAjuste(clave) {
  const doc = await Ajuste.findOne({ clave }).lean();
  return doc && doc.valor ? String(doc.valor) : '';
}

async function guardarAjuste(clave, valor) {
  await Ajuste.findOneAndUpdate(
    { clave },
    { $set: { valor: String(valor || '') } },
    { upsert: true },
  );
}

function limpiarCache(empresaId) {
  for (const key of [...cacheConsultas.keys()]) {
    if (!empresaId || key.startsWith(`${empresaId}|`)) cacheConsultas.delete(key);
  }
  if (!empresaId) sesiones.clear();
  else sesiones.delete(empresaId);
}

async function estadoEmpresas() {
  const filas = [];
  for (const empresa of Object.values(EMPRESAS)) {
    const cuit = soloDigitos(await leerAjuste(empresa.claveCuit));
    const cuitIngreso = soloDigitos(await leerAjuste(empresa.claveIngreso));
    const clave = await leerAjuste(empresa.clavePass);
    filas.push({
      id: empresa.id,
      nombre: empresa.nombre,
      cuit,
      cuitIngreso,
      claveGuardada: Boolean(clave),
    });
  }
  return filas;
}

async function credencialesDe(id) {
  const empresa = empresaDe(id);
  if (!empresa) return null;
  const cuit = soloDigitos(await leerAjuste(empresa.claveCuit));
  const cuitIngreso = soloDigitos(await leerAjuste(empresa.claveIngreso)) || cuit;
  const clave = await leerAjuste(empresa.clavePass);
  return {
    empresa,
    cuit,
    cuitIngreso,
    clave,
    listas: Boolean(cuit && clave),
  };
}

async function guardarCredenciales(id, { cuit, cuitIngreso, clave }) {
  const empresa = empresaDe(id);
  if (!empresa) throw new Error('Empresa inválida.');
  const cuitLimpio = soloDigitos(cuit);
  if (cuitLimpio && !cuitValido(cuitLimpio)) throw new Error(`El CUIT de ${empresa.nombre} no es válido.`);
  const ingreso = soloDigitos(cuitIngreso);
  if (ingreso && !cuitValido(ingreso)) throw new Error(`El CUIT para entrar de ${empresa.nombre} no es válido.`);
  await guardarAjuste(empresa.claveCuit, cuitLimpio);
  await guardarAjuste(empresa.claveIngreso, ingreso);
  const claveNueva = String(clave || '');
  if (claveNueva) {
    if (claveNueva.length > 80 || /[\u0000-\u001f]/.test(claveNueva)) {
      throw new Error(`La clave de ${empresa.nombre} no es válida.`);
    }
    await guardarAjuste(empresa.clavePass, claveNueva);
  }
  limpiarCache(empresa.id);
}

function fechaAr(valor) {
  const texto = String(valor || '').trim();
  const iso = texto.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  const ar = texto.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!ar) return '';
  return `${ar[1].padStart(2, '0')}/${ar[2].padStart(2, '0')}/${ar[3]}`;
}

function parseFechaAr(valor) {
  const f = fechaAr(valor);
  if (!f) return null;
  const [d, m, y] = f.split('/').map(Number);
  const fecha = new Date(y, m - 1, d);
  if (fecha.getFullYear() !== y || fecha.getMonth() !== m - 1 || fecha.getDate() !== d) return null;
  return fecha;
}

function formatFechaAr(fecha) {
  const d = String(fecha.getDate()).padStart(2, '0');
  const m = String(fecha.getMonth() + 1).padStart(2, '0');
  return `${d}/${m}/${fecha.getFullYear()}`;
}

function ayerLocal() {
  const hoy = new Date();
  return new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() - 1);
}

function rangoPorDefecto() {
  const hasta = ayerLocal();
  const desde = new Date(hasta.getFullYear(), hasta.getMonth(), 1);
  return { desde: formatFechaAr(desde), hasta: formatFechaAr(hasta) };
}

function aniosConsulta() {
  const hasta = ayerLocal().getFullYear();
  const anios = [];
  for (let anio = 2024; anio <= hasta; anio += 1) anios.push(anio);
  return anios;
}

function partirRango(desde, hasta, maxDias = 365) {
  const tramos = [];
  let inicio = new Date(desde.getFullYear(), desde.getMonth(), desde.getDate());
  const finTotal = new Date(hasta.getFullYear(), hasta.getMonth(), hasta.getDate());
  while (inicio <= finTotal) {
    const fin = new Date(inicio);
    fin.setDate(fin.getDate() + maxDias);
    if (fin > finTotal) fin.setTime(finTotal.getTime());
    tramos.push({
      desde: new Date(inicio),
      hasta: new Date(fin),
    });
    inicio = new Date(fin);
    inicio.setDate(inicio.getDate() + 1);
  }
  return tramos;
}

function parseMonto(valor) {
  if (valor == null || valor === '') return null;
  if (typeof valor === 'number' && Number.isFinite(valor)) return Math.round(valor * 100) / 100;
  let s = String(valor).trim().replace(/\s/g, '');
  if (!s) return null;
  if (s.includes(',') && s.includes('.')) s = s.replace(/\./g, '').replace(',', '.');
  else if (s.includes(',')) s = s.replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

function padNumero(valor, largo) {
  const digitos = String(valor || '').replace(/\D/g, '');
  if (!digitos) return String(valor || '').trim();
  return digitos.padStart(largo, '0');
}

function nombreTipo(valor) {
  const texto = String(valor ?? '').trim();
  const codigo = Number((texto.match(/^(\d+)/) || [])[1]);
  if (TIPOS[codigo]) return TIPOS[codigo];
  return texto;
}

function dormir(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pemDe(raw) {
  const b64 = raw.toString('base64').match(/.{1,64}/g).join('\n');
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;
}

function leerIntermedioAfip() {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host: 'auth.afip.gob.ar', port: 443, servername: 'auth.afip.gob.ar' }, () => {
      const cert = socket.getPeerCertificate(true);
      const issuer = cert && cert.issuerCertificate;
      socket.end();
      if (!issuer || !issuer.raw) {
        reject(new Error('No se pudo completar la conexión segura con ARCA.'));
        return;
      }
      resolve(pemDe(issuer.raw));
    });
    socket.setTimeout(15000, () => {
      socket.destroy();
      reject(new Error('ARCA no respondió a tiempo.'));
    });
    socket.on('error', () => reject(new Error('No se pudo conectar con ARCA.')));
  });
}

async function agenteArca() {
  if (agenteHttps && Date.now() - agenteCuando < 6 * 60 * 60 * 1000) return agenteHttps;
  const intermedio = await leerIntermedioAfip();
  agenteHttps = new https.Agent({
    ca: [...tls.rootCertificates, intermedio],
    keepAlive: true,
  });
  agenteCuando = Date.now();
  return agenteHttps;
}

function guardarCookies(jar, url, setCookie) {
  const host = new URL(url).hostname.toLowerCase();
  for (const linea of setCookie || []) {
    const partes = String(linea).split(';').map((p) => p.trim());
    const nv = partes[0] || '';
    const i = nv.indexOf('=');
    if (i < 1) continue;
    const name = nv.slice(0, i);
    const value = nv.slice(i + 1);
    let domain = host;
    let path = '/';
    let borrar = false;
    for (const attr of partes.slice(1)) {
      const corte = attr.indexOf('=');
      const key = (corte === -1 ? attr : attr.slice(0, corte)).trim().toLowerCase();
      const val = corte === -1 ? '' : attr.slice(corte + 1).trim();
      if (key === 'domain' && val) domain = val.replace(/^\./, '').toLowerCase();
      if (key === 'path' && val) path = val;
      if (key === 'max-age' && Number(val) <= 0) borrar = true;
    }
    const id = `${domain}|${path}|${name}`;
    if (borrar || value === '') jar.delete(id);
    else jar.set(id, { domain, path, name, value });
  }
}

function cookieHeader(jar, url) {
  const u = new URL(url);
  const host = u.hostname.toLowerCase();
  const path = u.pathname || '/';
  const pares = [];
  for (const c of jar.values()) {
    if (host !== c.domain && !host.endsWith(`.${c.domain}`)) continue;
    if (c.path !== '/' && !path.startsWith(c.path)) continue;
    pares.push(`${c.name}=${c.value}`);
  }
  return pares.join('; ');
}

function pedir(url, jar, agent, opciones = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'http:' ? http : https;
    const cookie = cookieHeader(jar, url);
    const headers = {
      'User-Agent': UA,
      Accept: opciones.accept || 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
      'Accept-Language': 'es-AR,es;q=0.9',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(opciones.headers || {}),
    };
    if (opciones.body) {
      headers['Content-Type'] = opciones.contentType || 'application/x-www-form-urlencoded';
      headers['Content-Length'] = Buffer.byteLength(opciones.body);
    }
    const req = lib.request({
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (u.protocol === 'http:' ? 80 : 443),
      path: `${u.pathname}${u.search}`,
      method: opciones.method || 'GET',
      headers,
      agent: u.protocol === 'https:' ? agent : undefined,
      timeout: opciones.timeout || 30000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        guardarCookies(jar, url, res.headers['set-cookie']);
        const buf = Buffer.concat(chunks);
        const tipo = String(res.headers['content-type'] || '');
        const latin = /iso-8859-1|latin1/i.test(tipo) || /fes\.afip\.gob\.ar$/i.test(u.hostname);
        resolve({
          status: res.statusCode,
          location: res.headers.location || '',
          url,
          tipo,
          html: buf.toString(latin ? 'latin1' : 'utf8'),
        });
      });
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('ARCA tardó demasiado en responder.'));
    });
    req.on('error', () => reject(new Error('No se pudo conectar con ARCA.')));
    if (opciones.body) req.write(opciones.body);
    req.end();
  });
}

async function seguir(url, jar, agent, opciones = {}, max = 12) {
  let actual = url;
  let ultimo = null;
  let metodo = opciones.method || 'GET';
  let body = opciones.body;
  for (let i = 0; i < max; i += 1) {
    ultimo = await pedir(actual, jar, agent, { ...opciones, method: metodo, body });
    if (ultimo.status >= 300 && ultimo.status < 400 && ultimo.location) {
      actual = new URL(ultimo.location, actual).href;
      if (ultimo.status !== 307 && ultimo.status !== 308) {
        metodo = 'GET';
        body = undefined;
      }
      continue;
    }
    ultimo.urlFinal = actual;
    return ultimo;
  }
  ultimo.urlFinal = actual;
  return ultimo;
}

function viewState(html) {
  const m = String(html || '').match(/name="javax.faces.ViewState"[^>]*value="([^"]*)"/)
    || String(html || '').match(/value="([^"]*)"[^>]*name="javax.faces.ViewState"/);
  return m ? m[1] : '';
}

function formAction(html, base) {
  const m = String(html || '').match(/<form[^>]*action="([^"]*)"/i);
  return new URL((m && m[1]) || base, base).href;
}

function jwtDe(html) {
  const m = String(html || '').match(/name="jwt"[^>]*value="([^"]+)"/i)
    || String(html || '').match(/value="([^"]+)"[^>]*name="jwt"/i);
  return m ? m[1] : '';
}

function textoVisible(html) {
  return String(html || '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function jsonDe(html) {
  try {
    return JSON.parse(html);
  } catch {
    return null;
  }
}

async function abrirMisComprobantes(cred) {
  const agent = await agenteArca();
  const jar = new Map();
  const inicio = await seguir(LOGIN, jar, agent);
  if (!viewState(inicio.html) || !inicio.html.includes('F1:username')) {
    throw new Error('ARCA no mostró el ingreso con clave fiscal.');
  }
  const pasoCuit = await seguir(formAction(inicio.html, inicio.urlFinal), jar, agent, {
    method: 'POST',
    headers: { Origin: 'https://auth.afip.gob.ar', Referer: LOGIN },
    body: new URLSearchParams({
      F1: 'F1',
      'F1:username': cred.cuitIngreso,
      'F1:btnSiguiente': 'Siguiente',
      'javax.faces.ViewState': viewState(inicio.html),
    }).toString(),
  });
  if (/captcha/i.test(textoVisible(pasoCuit.html)) && !pasoCuit.html.includes('F1:password')) {
    throw new Error('ARCA pidió un captcha. Entrá una vez a mano y volvé a consultar.');
  }
  if (!pasoCuit.html.includes('F1:password')) {
    throw new Error('ARCA no aceptó el CUIT para entrar.');
  }
  const pasoClave = await seguir(formAction(pasoCuit.html, pasoCuit.urlFinal), jar, agent, {
    method: 'POST',
    headers: { Origin: 'https://auth.afip.gob.ar', Referer: pasoCuit.urlFinal || LOGIN },
    body: new URLSearchParams({
      F1: 'F1',
      'F1:username': cred.cuitIngreso,
      'F1:password': cred.clave,
      'F1:btnIngresar': 'Ingresar',
      'javax.faces.ViewState': viewState(pasoCuit.html),
    }).toString(),
  });
  const jwt = jwtDe(pasoClave.html);
  if (!jwt) {
    const texto = textoVisible(pasoClave.html);
    if (/captcha/i.test(texto)) throw new Error('ARCA pidió un captcha. Entrá una vez a mano y volvé a consultar.');
    if (/clave|incorrect|inválid|invalid/i.test(texto)) throw new Error('ARCA rechazó la clave fiscal.');
    throw new Error('ARCA no completó el ingreso.');
  }
  const portal = await seguir(formAction(pasoClave.html, pasoClave.urlFinal || pasoClave.url), jar, agent, {
    method: 'POST',
    headers: { Origin: 'https://auth.afip.gob.ar', Referer: 'https://auth.afip.gob.ar/' },
    body: new URLSearchParams({ jwt }).toString(),
  });
  if (!/portal\/app/i.test(portal.urlFinal || '') && !/Portal de Clave Fiscal/i.test(portal.html)) {
    throw new Error('ARCA no abrió el portal de clave fiscal.');
  }
  const auth = await pedir(`${PORTAL}/portal/api/servicios/${cred.cuit}/servicio/mcmp/autorizacion`, jar, agent, {
    accept: 'application/json, text/javascript, */*; q=0.01',
    headers: {
      Referer: portal.urlFinal || `${PORTAL}/portal/app/`,
      'X-Requested-With': 'XMLHttpRequest',
    },
  });
  const authJson = jsonDe(auth.html);
  const token = authJson && (authJson.token || (authJson.datos && authJson.datos.token));
  const sign = authJson && (authJson.sign || (authJson.datos && authJson.datos.sign));
  if (!token || !sign) {
    throw new Error('ARCA no autorizó Mis Comprobantes para este CUIT.');
  }
  const index = await seguir(`${MCMP}index.do`, jar, agent, {
    method: 'POST',
    headers: { Origin: PORTAL, Referer: `${PORTAL}/` },
    body: new URLSearchParams({ token, sign }).toString(),
  });
  if (!/Mis Comprobantes/i.test(index.html)) {
    throw new Error('ARCA no abrió Mis Comprobantes.');
  }
  const seteo = await seguir(`${MCMP}setearContribuyente.do?idContribuyente=0`, jar, agent, {
    headers: { Referer: index.urlFinal || `${MCMP}index.do` },
  });
  if (!/Mis Comprobantes/i.test(seteo.html) || /no se encuentra logueado/i.test(seteo.html)) {
    throw new Error('ARCA no dejó consultar los comprobantes de EC.');
  }
  return { jar, agent, cuando: Date.now() };
}

async function sesionDe(cred) {
  const previa = sesiones.get(cred.empresa.id);
  if (previa && Date.now() - previa.cuando < 8 * 60 * 1000) return previa;
  const sesion = await abrirMisComprobantes(cred);
  sesiones.set(cred.empresa.id, sesion);
  return sesion;
}

async function ajaxMcmp(sesion, params, referer) {
  const url = new URL(`${MCMP}ajax.do`);
  for (const [clave, valor] of Object.entries(params)) url.searchParams.set(clave, valor);
  const res = await pedir(url.href, sesion.jar, sesion.agent, {
    accept: 'application/json, text/javascript, */*; q=0.01',
    headers: {
      'X-Requested-With': 'XMLHttpRequest',
      Referer: referer,
    },
  });
  const datos = jsonDe(res.html);
  if (!datos) {
    const err = new Error('La sesión de ARCA venció.');
    err.sesionVencida = true;
    throw err;
  }
  if (datos.estado && datos.estado !== 'ok') {
    throw new Error(ocultar(datos.mensajeError || datos.error || 'ARCA no pudo completar la consulta.', []));
  }
  return datos;
}

function filaDeLista(raw, tipoLista) {
  if (Array.isArray(raw)) {
    const col = tipoLista === 'E' ? COL_EMITIDAS : COL_RECIBIDAS;
    const fecha = fechaAr(raw[col.fecha]) || String(raw[col.fecha] || '');
    const punto = padNumero(raw[col.puntoVenta], 4);
    const nro = padNumero(raw[col.numero], 8);
    if (!fecha && !nro) return null;
    const fila = {
      fecha,
      tipo: nombreTipo(raw[col.tipo]),
      puntoVenta: punto,
      numero: nro,
      comprobante: [punto, nro].filter(Boolean).join('-'),
      cuit: soloDigitos(raw[col.cuit]),
      razonSocial: String(raw[col.razonSocial] || '').trim(),
      total: parseMonto(raw[col.total]),
    };
    if (tipoLista !== 'E') {
      fila.tipoCodigo = String(raw[col.tipo] ?? '').trim();
      fila.codigoAutorizacion = String(raw[8] || '').trim();
      fila.netoGravado = parseMonto(raw[40]);
      fila.netoNoGravado = parseMonto(raw[42]);
      fila.opExentas = parseMonto(raw[44]);
      fila.otrosTributos = parseMonto(raw[46]);
      fila.totalIva = parseMonto(raw[48]);
    }
    return fila;
  }
  return null;
}

async function consultarRango(sesion, cred, tipoLista, desde, hasta) {
  const todas = [];
  let sesionActual = sesion;
  for (const tramo of partirRango(desde, hasta)) {
    try {
      const data = await consultarMcmp(sesionActual, cred, tipoLista, tramo.desde, tramo.hasta);
      todas.push(...data);
    } catch (err) {
      if (!err.sesionVencida) throw err;
      sesiones.delete(cred.empresa.id);
      sesionActual = await abrirMisComprobantes(cred);
      sesiones.set(cred.empresa.id, sesionActual);
      const data = await consultarMcmp(sesionActual, cred, tipoLista, tramo.desde, tramo.hasta);
      todas.push(...data);
    }
  }
  return todas;
}

async function consultarMcmp(sesion, cred, tipoLista, desde, hasta) {
  const referer = `${MCMP}${tipoLista === 'E' ? 'comprobantesEmitidos.do' : 'comprobantesRecibidos.do'}`;
  const gen = await ajaxMcmp(sesion, {
    f: 'generarConsulta',
    t: tipoLista,
    fechaEmision: `${formatFechaAr(desde)} - ${formatFechaAr(hasta)}`,
    cuitConsultada: cred.cuit,
  }, referer);
  const idConsulta = gen && gen.datos && gen.datos.idConsulta;
  if (!idConsulta) throw new Error('ARCA no inició la consulta de comprobantes.');
  await ajaxMcmp(sesion, { f: 'estimarResultados', id: String(idConsulta) }, referer);
  const limite = Date.now() + 180000;
  while (Date.now() < limite) {
    const lista = await ajaxMcmp(sesion, { f: 'listaResultados', id: String(idConsulta) }, referer);
    const consulta = lista && lista.datos && lista.datos.consulta;
    const estado = consulta && consulta.estado;
    if (estado === 'ER') {
      throw new Error(ocultar((consulta && consulta.error) || 'ARCA no pudo armar el listado.', [cred.clave]));
    }
    const data = lista && lista.datos && Array.isArray(lista.datos.data) ? lista.datos.data : [];
    const total = Number(lista && lista.recordsTotal);
    if (estado && estado !== 'PE' && (!Number.isFinite(total) || data.length === total)) return data;
    if (estado === 'TE') return data;
    await dormir(2000);
  }
  throw new Error('ARCA tardó demasiado en traer los comprobantes.');
}

async function conCandado(empresaId, fn) {
  const previo = candados.get(empresaId) || Promise.resolve();
  let liberar;
  const actual = new Promise((resolve) => {
    liberar = resolve;
  });
  const cola = previo.then(() => actual);
  candados.set(empresaId, cola);
  await previo;
  try {
    return await fn();
  } finally {
    liberar();
    if (candados.get(empresaId) === cola) candados.delete(empresaId);
  }
}

function claveSync(empresaId, tipo) {
  return `arca_sync_${empresaId}_${tipo}`;
}

function filasDeCrudas(crudas, tipoLista) {
  const vistos = new Set();
  const filas = [];
  for (const raw of crudas) {
    const fila = filaDeLista(raw, tipoLista);
    if (!fila) continue;
    const clave = `${fila.fecha}|${fila.tipo}|${fila.comprobante}|${fila.cuit}`;
    if (vistos.has(clave)) continue;
    vistos.add(clave);
    filas.push(fila);
  }
  return filas;
}

async function guardarComprobantes(empresaId, tipo, filas) {
  const ops = [];
  for (const fila of filas) {
    const fechaOrden = parseFechaAr(fila.fecha);
    if (!fechaOrden) continue;
    const clave = [empresaId, tipo, fila.fecha, fila.tipo, fila.puntoVenta, fila.numero, fila.cuit].join('|');
    ops.push({
      updateOne: {
        filter: { clave },
        update: {
          $set: {
            empresa: empresaId,
            tipo,
            fecha: fila.fecha,
            fechaOrden,
            tipoComprobante: fila.tipo,
            puntoVenta: fila.puntoVenta,
            numero: fila.numero,
            comprobante: fila.comprobante,
            cuit: fila.cuit,
            razonSocial: fila.razonSocial,
            tipoCodigo: fila.tipoCodigo || '',
            codigoAutorizacion: fila.codigoAutorizacion || '',
            netoGravado: fila.netoGravado == null ? null : fila.netoGravado,
            netoNoGravado: fila.netoNoGravado == null ? null : fila.netoNoGravado,
            opExentas: fila.opExentas == null ? null : fila.opExentas,
            otrosTributos: fila.otrosTributos == null ? null : fila.otrosTributos,
            totalIva: fila.totalIva == null ? null : fila.totalIva,
            total: fila.total,
            clave,
          },
        },
        upsert: true,
      },
    });
  }
  for (let i = 0; i < ops.length; i += 400) {
    await ComprobanteArca.bulkWrite(ops.slice(i, i + 400), { ordered: false });
  }
  return ops.length;
}

async function leerComprobantes(empresaId, tipo, desde, hasta) {
  const fin = new Date(hasta.getFullYear(), hasta.getMonth(), hasta.getDate(), 23, 59, 59, 999);
  const docs = await ComprobanteArca.find({
    empresa: empresaId,
    tipo,
    fechaOrden: { $gte: desde, $lte: fin },
  }).sort({ fechaOrden: -1, numero: -1 }).lean();
  return docs.map((doc) => ({
    id: String(doc._id),
    fecha: doc.fecha,
    tipo: doc.tipoComprobante,
    puntoVenta: doc.puntoVenta,
    numero: doc.numero,
    comprobante: doc.comprobante,
    cuit: doc.cuit,
    razonSocial: doc.razonSocial,
    total: doc.total,
  }));
}

async function hayQueTraerNovedades(empresaId, tipo) {
  const hay = await ComprobanteArca.exists({ empresa: empresaId, tipo });
  if (!hay) return true;
  const marca = await leerAjuste(claveSync(empresaId, tipo));
  const hace = marca ? Date.now() - Date.parse(marca) : Infinity;
  return !Number.isFinite(hace) || hace >= 30 * 60 * 1000;
}

async function inicioNovedades(empresaId, tipo) {
  const piso = parseFechaAr('01/01/2024');
  const ultimo = await ComprobanteArca.findOne({ empresa: empresaId, tipo }).sort({ fechaOrden: -1 }).select('fechaOrden').lean();
  if (!ultimo || !ultimo.fechaOrden) return piso;
  const desde = new Date(ultimo.fechaOrden);
  desde.setDate(desde.getDate() - 7);
  return desde < piso ? piso : desde;
}

async function filasCrudasDelDia(empresaId, tipo, fechaTexto) {
  const cred = await credencialesDe(empresaId);
  if (!cred || !cred.cuit || !cred.clave) {
    throw new Error(`Falta el CUIT o la clave de ${cred && cred.empresa ? cred.empresa.nombre : 'EC'}.`);
  }
  const fecha = parseFechaAr(fechaTexto);
  if (!fecha) throw new Error('La fecha de ARCA no es válida.');
  const tipoLista = tipo === 'emitidas' ? 'E' : 'R';
  return conCandado(empresaId, async () => {
    try {
      return await consultarRango(await sesionDe(cred), cred, tipoLista, fecha, fecha);
    } catch (err) {
      if (!err.sesionVencida) throw err;
      sesiones.delete(cred.empresa.id);
      return consultarRango(await sesionDe(cred), cred, tipoLista, fecha, fecha);
    }
  });
}

function codigoDeTipo(doc) {
  if (doc && doc.tipoCodigo) return String(doc.tipoCodigo);
  const hallado = Object.entries(TIPOS).find(([, nombre]) => nombre === (doc && doc.tipoComprobante));
  return hallado ? hallado[0] : '';
}

async function vistaArca(id) {
  let doc = await ComprobanteArca.findById(id).lean();
  if (!doc) {
    const error = new Error('No está ese comprobante de ARCA.');
    error.status = 404;
    throw error;
  }
  if (doc.tipo === 'recibidas' && !doc.codigoAutorizacion) {
    try {
      const crudas = await filasCrudasDelDia(doc.empresa, doc.tipo, doc.fecha);
      await guardarComprobantes(doc.empresa, doc.tipo, filasDeCrudas(crudas, 'R'));
      doc = await ComprobanteArca.findById(id).lean() || doc;
    } catch (err) {
      if (!doc.total && doc.netoGravado == null) throw err;
    }
  }
  const cred = await credencialesDe(doc.empresa);
  const codigo = codigoDeTipo(doc);
  const punto = padNumero(doc.puntoVenta, 5);
  const numero = padNumero(doc.numero, 8);
  return {
    cuitEmpresa: cred && cred.cuit ? cred.cuit : '',
    fecha: doc.fecha || '',
    tipo: [codigo, doc.tipoComprobante].filter(Boolean).join(' - '),
    numero: [punto, numero].filter(Boolean).join('-'),
    codigoAutorizacion: doc.codigoAutorizacion || '',
    cuit: doc.cuit || '',
    razonSocial: doc.razonSocial || '',
    netoGravado: doc.netoGravado == null ? null : doc.netoGravado,
    netoNoGravado: doc.netoNoGravado == null ? null : doc.netoNoGravado,
    opExentas: doc.opExentas == null ? null : doc.opExentas,
    otrosTributos: doc.otrosTributos == null ? null : doc.otrosTributos,
    totalIva: doc.totalIva == null ? null : doc.totalIva,
    total: doc.total == null ? null : doc.total,
  };
}

async function traerYGuardar(cred, tipo, desde, hasta) {
  const tipoLista = tipo === 'emitidas' ? 'E' : 'R';
  let crudas;
  try {
    crudas = await consultarRango(await sesionDe(cred), cred, tipoLista, desde, hasta);
  } catch (err) {
    if (!err.sesionVencida) throw err;
    sesiones.delete(cred.empresa.id);
    crudas = await consultarRango(await sesionDe(cred), cred, tipoLista, desde, hasta);
  }
  const filas = filasDeCrudas(crudas, tipoLista);
  await guardarComprobantes(cred.empresa.id, tipo, filas);
  await guardarAjuste(claveSync(cred.empresa.id, tipo), new Date().toISOString());
  return filas.length;
}

async function listarComprobantes(empresaId, tipo, desdeTexto, hastaTexto, opciones = {}) {
  const porDefecto = rangoPorDefecto();
  let desde = parseFechaAr(desdeTexto) || parseFechaAr(porDefecto.desde);
  let hasta = parseFechaAr(hastaTexto) || parseFechaAr(porDefecto.hasta);
  const ayer = ayerLocal();
  if (hasta > ayer) hasta = ayer;
  if (desde > hasta) desde = hasta;
  const cred = await credencialesDe(empresaId);
  if (!cred || !cred.cuit || !cred.clave) {
    throw new Error(`Falta el CUIT o la clave de ${cred && cred.empresa ? cred.empresa.nombre : 'EC'}. Cargalos en Administrador, ARCA.`);
  }

  const forzar = Boolean(opciones && opciones.forzar);
  return conCandado(empresaId, async () => {
    let aviso = '';
    const traer = async (desdeSync, hastaSync) => {
      try {
        await traerYGuardar(cred, tipo, desdeSync, hastaSync);
      } catch (err) {
        const hay = await ComprobanteArca.exists({ empresa: empresaId, tipo });
        if (!hay) throw err;
        aviso = err.message || 'No se pudieron actualizar los comprobantes.';
      }
    };
    if (forzar) {
      await traer(desde, hasta);
    } else if (await hayQueTraerNovedades(empresaId, tipo)) {
      const desdeSync = await inicioNovedades(empresaId, tipo);
      if (desdeSync <= ayer) await traer(desdeSync, ayer);
    }
    return {
      desde: formatFechaAr(desde),
      hasta: formatFechaAr(hasta),
      filas: await leerComprobantes(empresaId, tipo, desde, hasta),
      aviso,
    };
  });
}

const ZONA_ARCA = 'America/Argentina/Buenos_Aires';
const HORAS_ARCA = [7, 10, 13, 16, 19];
const CLAVE_SLOT_ARCA = 'arca_sync_slot';
let vigilandoArca = false;
let actualizandoArca = false;

function ahoraArgentina(fecha = new Date()) {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONA_ARCA,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(fecha);
  const dato = Object.fromEntries(partes.filter((parte) => parte.type !== 'literal').map((parte) => [parte.type, parte.value]));
  return {
    fecha: `${dato.year}-${dato.month}-${dato.day}`,
    hora: Number(dato.hour),
  };
}

function slotArca(fecha = new Date()) {
  const ahora = ahoraArgentina(fecha);
  if (ahora.hora < 7 || ahora.hora > 19) return '';
  const hora = [...HORAS_ARCA].reverse().find((item) => item <= ahora.hora);
  if (hora == null) return '';
  return `${ahora.fecha}T${String(hora).padStart(2, '0')}`;
}

async function actualizarRecibidas() {
  const ayer = ayerLocal();
  for (const empresa of Object.values(EMPRESAS)) {
    const cred = await credencialesDe(empresa.id);
    if (!cred || !cred.listas) continue;
    await conCandado(empresa.id, async () => {
      const desdeSync = await inicioNovedades(empresa.id, 'recibidas');
      if (desdeSync <= ayer) await traerYGuardar(cred, 'recibidas', desdeSync, ayer);
    });
  }
}

async function actualizarRegistrosArca() {
  const ayer = ayerLocal();
  for (const empresa of Object.values(EMPRESAS)) {
    const cred = await credencialesDe(empresa.id);
    if (!cred || !cred.listas) continue;
    for (const tipo of ['recibidas', 'emitidas']) {
      try {
        await conCandado(empresa.id, async () => {
          const desdeSync = await inicioNovedades(empresa.id, tipo);
          if (desdeSync <= ayer) await traerYGuardar(cred, tipo, desdeSync, ayer);
        });
      } catch (err) {
        console.error(`ARCA: no se pudieron actualizar los comprobantes ${tipo} de ${empresa.nombre}.`);
      }
    }
  }
}

async function tickArca() {
  if (actualizandoArca) return;
  const slot = slotArca();
  if (!slot) return;
  const hecho = await leerAjuste(CLAVE_SLOT_ARCA);
  if (hecho === slot) return;
  actualizandoArca = true;
  try {
    await actualizarRegistrosArca();
    await enlazarGastosArca();
    await guardarAjuste(CLAVE_SLOT_ARCA, slot);
    console.log(`ARCA: comprobantes actualizados (${slot}).`);
  } catch (err) {
    console.error('ARCA: no se pudo completar la actualización automática.');
  } finally {
    actualizandoArca = false;
  }
}

function vigilarArca() {
  if (vigilandoArca) return;
  vigilandoArca = true;
  tickArca().catch(() => {
    console.error('ARCA: no se pudo completar la actualización automática.');
  });
  const timer = setInterval(() => {
    tickArca().catch(() => {
      console.error('ARCA: no se pudo completar la actualización automática.');
    });
  }, 60 * 1000);
  if (typeof timer.unref === 'function') timer.unref();
}

module.exports = {
  EMPRESAS,
  empresaDe,
  estadoEmpresas,
  guardarCredenciales,
  credencialesDe,
  listarComprobantes,
  filasCrudasDelDia,
  vistaArca,
  actualizarRecibidas,
  rangoPorDefecto,
  aniosConsulta,
  parseFechaAr,
  formatFechaAr,
  ayerLocal,
  cuitValido,
  vigilarArca,
  slotArca,
};
