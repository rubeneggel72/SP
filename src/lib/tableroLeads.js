const Oportunidad = require('../models/Oportunidad');
const Contacto = require('../models/Contacto');
const EtapaCrm = require('../models/EtapaCrm');
const { fallo } = require('./odoo');

const PERIODOS = [
  ['last_7_days', 'Últimos 7 días'],
  ['last_30_days', 'Últimos 30 días'],
  ['last_90_days', 'Últimos 90 días'],
  ['last_365_days', 'Últimos 12 meses'],
  ['this_month', 'Este mes'],
  ['this_year', 'Este año'],
  ['todo', 'Todo'],
];
const DIAS = {
  last_7_days: 7,
  last_30_days: 30,
  last_90_days: 90,
  last_365_days: 365,
};
const TAM = 40;
const cache = new Map();

function periodoValido(valor) {
  const codigo = String(valor || '');
  return PERIODOS.some(([id]) => id === codigo) ? codigo : 'last_90_days';
}

function finDia(fecha) {
  const salida = new Date(fecha);
  salida.setHours(23, 59, 59, 999);
  return salida;
}

function rango(codigo, offset) {
  if (codigo === 'todo') return { inicio: new Date(2000, 0, 1), fin: finDia(new Date()) };
  const hoy = new Date();
  hoy.setHours(0, 0, 0, 0);
  const dias = DIAS[codigo];
  let inicio;
  let fin = new Date(hoy);
  if (dias) {
    inicio = new Date(hoy);
    inicio.setDate(inicio.getDate() - (dias - 1));
    if (offset) {
      inicio.setDate(inicio.getDate() + offset * dias);
      fin.setDate(fin.getDate() + offset * dias);
    }
  } else if (codigo === 'this_month') {
    inicio = new Date(hoy.getFullYear(), hoy.getMonth() + (offset || 0), 1);
    fin = offset ? new Date(inicio.getFullYear(), inicio.getMonth() + 1, 0) : new Date(hoy);
  } else if (codigo === 'this_year') {
    inicio = new Date(hoy.getFullYear() + (offset || 0), 0, 1);
    fin = offset ? new Date(inicio.getFullYear(), 11, 31) : new Date(hoy);
  } else {
    inicio = new Date(hoy);
    inicio.setDate(inicio.getDate() - 89);
  }
  return { inicio, fin: finDia(fin) };
}

function texto(valor) {
  return String(valor || '').replace(/\s+/g, ' ').trim();
}

function numero(valor) {
  const n = Number(valor);
  return Number.isFinite(n) ? n : 0;
}

function dinero(valor) {
  return numero(valor).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function entero(valor) {
  return numero(valor).toLocaleString('es-AR');
}

function porcentaje(valor) {
  return `${(numero(valor) * 100).toLocaleString('es-AR', { maximumFractionDigits: 1 })}%`;
}

function diaClave(fecha) {
  const d = new Date(fecha);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dia = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${dia}`;
}

function etiquetaDia(clave) {
  const partes = clave.split('-');
  return `${Number(partes[2])}/${Number(partes[1])}`;
}

function xml(valor) {
  return String(valor ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function filtrosDe(raw) {
  const valor = (clave) => texto(raw && raw[clave]);
  const vendedor = Number(valor('vendedor'));
  const etapa = Number(valor('etapa'));
  return {
    pais: valor('pais'),
    etiqueta: valor('etiqueta'),
    vendedorId: Number.isInteger(vendedor) && vendedor > 0 ? vendedor : 0,
    etapaId: Number.isInteger(etapa) && etapa > 0 ? etapa : 0,
  };
}

function relacionesDe(filtros) {
  const salida = {};
  if (filtros.pais) salida.pais = filtros.pais;
  if (filtros.etiqueta) salida.etiqueta = filtros.etiqueta;
  if (filtros.vendedorId) salida.vendedor = String(filtros.vendedorId);
  if (filtros.etapaId) salida.etapa = String(filtros.etapaId);
  return salida;
}

function claveCache(id, periodo, filtros) {
  return `${id}|${periodo}|${filtros.pais}|${filtros.etiqueta}|${filtros.vendedorId}|${filtros.etapaId}`;
}

const ID_LEADS_SPUTNIK = 8;
const ID_LEADS_ODOO = 10008;

async function esTableroLeads(id) {
  return Number(id) === ID_LEADS_SPUTNIK;
}

async function mapaPaises(docs) {
  const ids = [...new Set(docs.map((doc) => doc.clienteId).filter((id) => id > 0))];
  const mapa = new Map();
  if (!ids.length) return mapa;
  const contactos = await Contacto.find({ odooId: { $in: ids } }).select('odooId pais').lean();
  contactos.forEach((contacto) => mapa.set(contacto.odooId, texto(contacto.pais) || 'Sin país'));
  return mapa;
}

function paisDe(doc, paises) {
  return paises.get(doc.clienteId) || 'Sin país';
}

function etiquetasDe(doc) {
  return (doc.etiquetas || []).map((tag) => texto(tag && tag.nombre)).filter(Boolean);
}

async function base(inicio, fin) {
  return Oportunidad.find({ createdAt: { $gte: inicio, $lte: fin } }).sort({ createdAt: -1, nombre: 1 }).lean();
}

function aplicar(docs, paises, filtros, extra) {
  return docs.filter((doc) => {
    if (filtros.vendedorId && doc.vendedorId !== filtros.vendedorId) return false;
    if (filtros.etapaId && doc.etapaId !== filtros.etapaId) return false;
    if (filtros.etiqueta && !etiquetasDe(doc).includes(filtros.etiqueta)) return false;
    if (filtros.pais && paisDe(doc, paises) !== filtros.pais) return false;
    if (!extra) return true;
    if (extra.ganada && !doc.ganada) return false;
    if (extra.vendedorId && doc.vendedorId !== extra.vendedorId) return false;
    if (extra.etapaId && doc.etapaId !== extra.etapaId) return false;
    if (extra.etiqueta && !etiquetasDe(doc).includes(extra.etiqueta)) return false;
    if (extra.pais && paisDe(doc, paises) !== extra.pais) return false;
    if (extra.dia && diaClave(doc.createdAt) !== extra.dia) return false;
    return true;
  });
}

function resumen(docs) {
  const ganadas = docs.filter((doc) => doc.ganada);
  const ingreso = ganadas.reduce((suma, doc) => suma + numero(doc.ingreso), 0);
  return {
    total: docs.length,
    ganadas: ganadas.length,
    ingreso,
    promedio: ganadas.length ? ingreso / ganadas.length : 0,
    tasa: docs.length ? ganadas.length / docs.length : 0,
  };
}

function cambio(actual, anterior, modo) {
  if (modo === 'porcentaje' && anterior) {
    const delta = ((actual - anterior) / Math.abs(anterior)) * 100;
    return {
      detalle: `${delta > 0 ? '+' : ''}${delta.toLocaleString('es-AR', { maximumFractionDigits: 1 })}% desde el último periodo`,
      tono: delta >= 0 ? 'sube' : 'baja',
    };
  }
  const textoAnterior = modo === 'tasa' ? porcentaje(anterior) : (modo === 'dinero' ? dinero(anterior) : entero(anterior));
  return { detalle: `${textoAnterior} último periodo`, tono: '' };
}

function agrupar(docs, paises, clave) {
  const mapa = new Map();
  docs.forEach((doc) => {
    let grupos = [];
    if (clave === 'pais') grupos = [paisDe(doc, paises)];
    else if (clave === 'etiqueta') grupos = etiquetasDe(doc);
    else if (clave === 'vendedor') grupos = [texto(doc.vendedor) || 'Sin vendedor'];
    else grupos = [texto(doc.etapa) || 'Sin etapa'];
    if (!grupos.length) grupos = ['Sin etiqueta'];
    grupos.forEach((nombre) => {
      if (!mapa.has(nombre)) mapa.set(nombre, []);
      mapa.get(nombre).push(doc);
    });
  });
  return [...mapa.entries()]
    .map(([nombre, filas]) => ({
      nombre,
      cantidad: filas.length,
      ingreso: filas.reduce((suma, doc) => suma + numero(doc.ingreso), 0),
      extra: extraDe(clave, filas[0], nombre),
    }))
    .sort((a, b) => b.cantidad - a.cantidad || b.ingreso - a.ingreso)
    .slice(0, 10);
}

function extraDe(clave, doc, nombre) {
  if (clave === 'pais') return { pais: nombre };
  if (clave === 'etiqueta') return { etiqueta: nombre === 'Sin etiqueta' ? '' : nombre };
  if (clave === 'vendedor') return { vendedorId: doc && doc.vendedorId ? doc.vendedorId : 0 };
  return { etapaId: doc && doc.etapaId ? doc.etapaId : 0 };
}

function tabla(titulo, filas, columna) {
  return {
    clase: 'tabla',
    titulo,
    ancho: 478,
    columnas: [columna, 'Iniciativas', 'Ingreso esperado'],
    filas: filas.map((fila) => [fila.nombre, entero(fila.cantidad), dinero(fila.ingreso)]),
    vacio: !filas.length,
    puntos: filas.map((fila) => ({ etiqueta: fila.nombre, extra: fila.extra })),
  };
}

function grafico(docs) {
  const mapa = new Map();
  docs.forEach((doc) => {
    const clave = diaClave(doc.createdAt);
    mapa.set(clave, (mapa.get(clave) || 0) + 1);
  });
  const claves = [...mapa.keys()].sort();
  const valores = claves.map((clave) => mapa.get(clave));
  if (!claves.length) return { clase: 'grafico', titulo: 'Iniciativas', svg: '', vacio: true, puntos: [] };
  const ancho = 640;
  const alto = 220;
  const izq = 36;
  const arriba = 16;
  const abajo = 32;
  const max = Math.max(...valores, 1);
  const paso = (ancho - izq - 12) / claves.length;
  const base = alto - abajo;
  let dibujo = '';
  claves.forEach((clave, i) => {
    const altoBarra = ((valores[i] / max) * (base - arriba));
    const x = izq + paso * i + paso * 0.15;
    const y = base - altoBarra;
    dibujo += `<rect x="${x}" y="${y}" width="${Math.max(4, paso * 0.7)}" height="${altoBarra}" rx="2" fill="#3B6DA8"></rect>`;
    dibujo += `<text x="${x + paso * 0.35}" y="${alto - 12}" text-anchor="middle" font-size="11">${xml(etiquetaDia(clave))}</text>`;
    dibujo += `<rect class="tablero-punto" data-punto="${i}" x="${izq + paso * i}" y="${arriba}" width="${paso}" height="${base - arriba}" fill="transparent"><title>${xml(`${etiquetaDia(clave)}: ${valores[i]}`)}</title></rect>`;
  });
  return {
    clase: 'grafico',
    titulo: 'Iniciativas',
    svg: `<svg viewBox="0 0 ${ancho} ${alto}" role="img">${dibujo}</svg>`,
    vacio: false,
    puntos: claves.map((clave) => ({ etiqueta: etiquetaDia(clave), extra: { dia: clave } })),
  };
}

function opciones(docs, paises, etapas) {
  const paisesLista = [...new Set(docs.map((doc) => paisDe(doc, paises)))].filter((nombre) => nombre && nombre !== 'Sin país').sort((a, b) => a.localeCompare(b, 'es'));
  const etiquetas = [...new Set(docs.flatMap(etiquetasDe))].sort((a, b) => a.localeCompare(b, 'es'));
  const vendedores = [];
  const vistos = new Set();
  docs.forEach((doc) => {
    if (!doc.vendedorId || vistos.has(doc.vendedorId)) return;
    vistos.add(doc.vendedorId);
    vendedores.push({ id: doc.vendedorId, nombre: texto(doc.vendedor) || String(doc.vendedorId) });
  });
  vendedores.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  return [
    { id: 'pais', nombre: 'País', opciones: paisesLista.map((nombre) => ({ id: nombre, nombre })) },
    { id: 'etiqueta', nombre: 'Etiqueta', opciones: etiquetas.map((nombre) => ({ id: nombre, nombre })) },
    { id: 'vendedor', nombre: 'Vendedor', opciones: vendedores },
    { id: 'etapa', nombre: 'Etapa', opciones: etapas.map((etapa) => ({ id: etapa.odooId, nombre: etapa.nombre || 'Sin etapa' })) },
  ];
}

async function armarTableroLeads(id, periodoPedido, raw) {
  const periodo = periodoValido(periodoPedido);
  const filtros = filtrosDe(raw);
  const actualRango = rango(periodo, 0);
  const anteriorRango = rango(periodo, -1);
  const [docs, anteriores, etapas] = await Promise.all([
    base(actualRango.inicio, actualRango.fin),
    periodo === 'todo' ? [] : base(anteriorRango.inicio, anteriorRango.fin),
    EtapaCrm.find({}).sort({ secuencia: 1, odooId: 1 }).select('odooId nombre').lean(),
  ]);
  const paises = await mapaPaises(docs.concat(anteriores));
  const lista = aplicar(docs, paises, filtros);
  const previa = aplicar(anteriores, paises, filtros);
  const ahora = resumen(lista);
  const antes = resumen(previa);
  const specs = [];
  const marcar = (pieza, extra) => {
    pieza.indice = specs.length;
    specs.push({ local: true, titulo: pieza.titulo, extra: extra || null });
    pieza.puntos = (pieza.puntos || []).map((punto) => ({ etiqueta: punto.etiqueta, extra: punto.extra || null }));
    return pieza;
  };
  const kpis = [
    marcar({
      clase: 'kpi', titulo: 'Tasa de cierre', valor: porcentaje(ahora.tasa), fondo: '#EFF6FF', ...cambio(ahora.tasa, antes.tasa, 'tasa'),
    }),
    marcar({
      clase: 'kpi', titulo: 'Tamaño promedio', valor: dinero(ahora.promedio), fondo: '#FFF7E8', ...cambio(ahora.promedio, antes.promedio, 'porcentaje'),
    }, { ganada: true }),
    marcar({
      clase: 'kpi', titulo: 'Ingreso ganado', valor: dinero(ahora.ingreso), fondo: '#FFF7E8', ...cambio(ahora.ingreso, antes.ingreso, 'porcentaje'),
    }, { ganada: true }),
    marcar({
      clase: 'kpi', titulo: 'Oportunidades', valor: entero(ahora.total), fondo: '#F4F7FB', ...cambio(ahora.total, antes.total, 'entero'),
    }),
    marcar({
      clase: 'kpi', titulo: 'Ganadas', valor: entero(ahora.ganadas), fondo: '#EAF8EF', ...cambio(ahora.ganadas, antes.ganadas, 'entero'),
    }, { ganada: true }),
  ];
  const graf = marcar(grafico(lista));
  const paisesTabla = marcar(tabla('Países', agrupar(lista, paises, 'pais'), 'País'));
  const etiquetasTabla = marcar(tabla('Etiquetas', agrupar(lista, paises, 'etiqueta'), 'Etiqueta'));
  const etapasTabla = marcar(tabla('Etapas', agrupar(lista, paises, 'etapa'), 'Etapa'));
  const vendedoresTabla = marcar(tabla('Vendedores', agrupar(lista, paises, 'vendedor'), 'Vendedor'));
  specs.forEach((spec, indice) => {
    const pieza = [kpis, graf, paisesTabla, etiquetasTabla, etapasTabla, vendedoresTabla].flat().find((item) => item.indice === indice);
    spec.puntos = pieza && pieza.puntos ? pieza.puntos : null;
  });
  cache.set(claveCache(id, periodo, filtros), { specs, filtros, periodo });
  const filtrosVista = opciones(docs, paises, etapas).map((filtro) => ({
    ...filtro,
    valor: relacionesDe(filtros)[filtro.id] || '',
  }));
  return {
    id: Number(id),
    nombre: 'Leads Sputnik',
    grupo: 'CRM',
    periodo,
    periodos: PERIODOS,
    tienePeriodo: true,
    filtros: filtrosVista,
    relaciones: relacionesDe(filtros),
    local: true,
    filas: [
      { tipo: 'kpis', items: kpis },
      { tipo: 'uno', item: graf },
      { tipo: 'tablas', items: [paisesTabla, etiquetasTabla] },
      { tipo: 'tablas', items: [etapasTabla, vendedoresTabla] },
    ],
  };
}

function presentarFecha(valor) {
  const fecha = new Date(valor);
  if (Number.isNaN(fecha.getTime())) return '';
  return fecha.toLocaleDateString('es-AR');
}

async function detalleLeads(id, periodoPedido, figura, punto, pagina, raw) {
  const periodo = periodoValido(periodoPedido);
  const filtros = filtrosDe(raw);
  const clave = claveCache(id, periodo, filtros);
  if (!cache.has(clave)) await armarTableroLeads(id, periodo, raw);
  const guardado = cache.get(clave);
  const spec = guardado && guardado.specs[figura];
  if (!spec) throw fallo('No hay registros para este dato.', 404);
  let extra = spec.extra;
  let titulo = spec.titulo || 'Detalle';
  if (punto != null && spec.puntos) {
    const item = spec.puntos[punto];
    if (!item) throw fallo('Este punto no abre registros.', 404);
    extra = Object.assign({}, spec.extra || {}, item.extra || {});
    if (item.etiqueta) titulo = `${titulo} · ${item.etiqueta}`;
  }
  const actual = rango(periodo, 0);
  const docs = await base(actual.inicio, actual.fin);
  const paises = await mapaPaises(docs);
  const lista = aplicar(docs, paises, filtros, extra);
  const n = Math.max(1, Number(pagina) || 1);
  const filas = lista.slice((n - 1) * TAM, n * TAM);
  return {
    titulo,
    total: lista.length,
    pagina: n,
    paginas: Math.max(1, Math.ceil(lista.length / TAM)),
    columnas: [
      { clave: 'nombre', etiqueta: 'Oportunidad' },
      { clave: 'cliente', etiqueta: 'Cliente' },
      { clave: 'etapa', etiqueta: 'Etapa' },
      { clave: 'vendedor', etiqueta: 'Vendedor' },
      { clave: 'ingreso', etiqueta: 'Ingreso' },
      { clave: 'fecha', etiqueta: 'Alta' },
    ],
    filas: filas.map((doc) => ({
      nombre: texto(doc.nombre),
      cliente: texto(doc.cliente || doc.empresa),
      etapa: texto(doc.etapa),
      vendedor: texto(doc.vendedor),
      ingreso: dinero(doc.ingreso),
      fecha: presentarFecha(doc.createdAt),
    })),
  };
}

module.exports = { esTableroLeads, armarTableroLeads, detalleLeads, ID_LEADS_SPUTNIK, ID_LEADS_ODOO };
