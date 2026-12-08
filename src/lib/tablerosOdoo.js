const { sesion, ejecutar, texto, fallo } = require('./odoo');
const TableroOdoo = require('../models/TableroOdoo');

const IDIOMA = { lang: 'es_419' };
const PERIODOS = [
  ['last_7_days', 'Últimos 7 días'],
  ['last_30_days', 'Últimos 30 días'],
  ['last_90_days', 'Últimos 90 días'],
  ['last_365_days', 'Últimos 12 meses'],
  ['this_month', 'Este mes'],
  ['this_year', 'Este año'],
];
const PERIODO_DIAS = {
  last_7_days: 7,
  last_30_days: 30,
  last_90_days: 90,
  last_180_days: 180,
  last_365_days: 365,
  last_3_years: 365 * 3,
};

function periodoValido(valor, respaldo) {
  const codigo = String(valor || '');
  if (PERIODOS.some(([id]) => id === codigo) || PERIODO_DIAS[codigo]) return codigo;
  return respaldo || 'last_90_days';
}

function diaClave(fecha, fin) {
  const y = fecha.getFullYear();
  const m = String(fecha.getMonth() + 1).padStart(2, '0');
  const d = String(fecha.getDate()).padStart(2, '0');
  return `${y}-${m}-${d} ${fin ? '23:59:59' : '00:00:00'}`;
}

function rangoPeriodo(codigo, offset) {
  const hoy = new Date();
  hoy.setHours(0, 0, 0, 0);
  const dias = PERIODO_DIAS[codigo];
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
  return { inicio, fin };
}

function dominioFecha(definicion, filtro, periodo) {
  if (!filtro || !definicion || !definicion.fieldMatching) return [];
  const enlace = definicion.fieldMatching[filtro.id];
  if (!enlace || !enlace.chain) return [];
  const { inicio, fin } = rangoPeriodo(periodo, Number(enlace.offset) || 0);
  return [
    [enlace.chain, '>=', diaClave(inicio, false)],
    [enlace.chain, '<=', diaClave(fin, true)],
  ];
}

function esOperador(item) {
  return item === '&' || item === '|' || item === '!';
}

function aPrefijo(dominio) {
  if (!dominio.length || dominio.some(esOperador)) return dominio.slice();
  if (dominio.length === 1) return dominio.slice();
  return Array(dominio.length - 1).fill('&').concat(dominio);
}

function unirDominios(partes) {
  const limpios = partes.filter((parte) => Array.isArray(parte) && parte.length);
  if (!limpios.length) return [];
  return limpios.reduce((acum, parte, indice) => {
    const prefijo = aPrefijo(parte);
    if (indice === 0) return prefijo;
    return ['&'].concat(aPrefijo(acum), prefijo);
  }, []);
}

function oDominios(partes) {
  const limpios = partes.filter((parte) => Array.isArray(parte) && parte.length);
  if (!limpios.length) return [];
  if (limpios.length === 1) return aPrefijo(limpios[0]);
  return Array(limpios.length - 1).fill('|').concat(...limpios.map((parte) => aPrefijo(parte)));
}

function consultaDe(pistas, titulo) {
  if (!pistas || !pistas.length) return null;
  const modelo = pistas[0].modelo;
  if (!modelo || pistas.some((pista) => pista.modelo !== modelo)) return null;
  const vistos = new Set();
  const dominios = [];
  pistas.forEach((pista) => {
    const clave = JSON.stringify(pista.dominio || []);
    if (vistos.has(clave)) return;
    vistos.add(clave);
    dominios.push(pista.dominio || []);
  });
  return armarConsulta(titulo, modelo, oDominios(dominios), null);
}

function armarConsulta(titulo, modelo, dominio, puntos) {
  const lista = (puntos || []).map((punto) => ({
    etiqueta: punto.etiqueta === '—' ? 'Sin dato' : String(punto.etiqueta || ''),
    dominio: punto.dominio || null,
  }));
  const base = Array.isArray(dominio) && dominio.length
    ? dominio
    : oDominios(lista.map((punto) => punto.dominio).filter(Boolean));
  if (!modelo || !base.length) return null;
  return {
    titulo: titulo || '',
    modelo,
    dominio: base,
    puntos: lista.length ? lista : null,
  };
}

function dominioDe(valor) {
  if (Array.isArray(valor)) return valor;
  if (typeof valor !== 'string' || !valor.trim()) return [];
  const intentos = [
    valor,
    valor.replace(/\(/g, '[').replace(/\)/g, ']').replace(/'/g, '"'),
  ];
  for (const texto of intentos) {
    try {
      const json = JSON.parse(texto);
      if (Array.isArray(json)) return json;
    } catch (err) {
      /* el siguiente formato */
    }
  }
  return [];
}

function contenidoCelda(valor) {
  if (valor == null || valor === false) return null;
  if (typeof valor === 'object') {
    if (valor.content != null) return valor.content;
    if (valor.value != null) return valor.value;
    return null;
  }
  return valor;
}

function colorFondo(valor) {
  return /^#[0-9A-Fa-f]{3,8}$/.test(String(valor || '')) ? String(valor) : '#EFF6FF';
}

function etiquetasEje(lista) {
  const partes = lista.map((item) => String(item).trim().match(/^([A-Za-zÁÉÍÓÚáéíóúñÑ]+)\s+(\d{4})$/));
  if (partes.length && partes.every(Boolean)) {
    return partes.map((parte, i) => {
      const corto = parte[1].slice(0, 3).toLowerCase();
      const previo = partes[i - 1];
      return !previo || previo[2] !== parte[2] ? `${corto} ${parte[2]}` : corto;
    });
  }
  return lista.map((item) => {
    const texto = String(item);
    return texto.length > 18 ? `${texto.slice(0, 17)}…` : texto;
  });
}

function xml(valor) {
  return String(valor ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const TEXTOS = {
  '% of On Time Deliveries': '% de entregas a tiempo',
  'Abandoned Carts': 'Carritos abandonados',
  'Available & Reserved Stock Quantity': 'Cantidad de existencias disponibles y reservadas',
  'Available & Reserved Stock Value': 'Valor de existencias disponibles y reservadas',
  'Average Cost / Unit': 'Costo promedio / unidad',
  'Average Deal Size': 'Tamaño promedio de la oportunidad',
  'Average Invoice': 'Factura promedio',
  'Average Order': 'Orden promedio',
  'Average debtor days': 'Días promedio de cobro',
  'Average order value': 'Valor promedio de la orden',
  'Average payable days': 'Días promedio de pago',
  'Avg  Delay': 'Demora promedio',
  'Avg Lead Time': 'Plazo promedio',
  Bar: 'Barra',
  'Best Category': 'Mejor categoría',
  'Best Seller': 'Mejor vendedor',
  'Best Selling Categories': 'Categorías con más ventas',
  'Billable Hours': 'Horas facturables',
  'Billable Rate': 'Tasa facturable',
  Carts: 'Carritos',
  'Cash flow ratio': 'Razón de flujo de efectivo',
  Chart: 'Gráfico',
  'Close Rate': 'Tasa de cierre',
  Closed: 'Cerrado',
  'Current expense': 'Gasto actual',
  'Current income': 'Ingreso actual',
  'Current ratio': 'Razón corriente',
  DSO: 'Periodo medio de cobro',
  'Days to Assign': 'Días para asignar',
  'Days to Confirm': 'Días para confirmar',
  'Days to Receive': 'Días para recibir',
  'Days to Win': 'Días para ganar',
  'Debt-to-equity': 'Deuda sobre patrimonio',
  Expected: 'Esperado',
  Expenses: 'Gastos',
  'Fill Rate by Demand': 'Tasa de surtido por demanda',
  'Fill rate': 'Tasa de surtido',
  Graph: 'Gráfico',
  'Gross profit margin': 'Margen de ganancia bruta',
  'Hours Logged': 'Horas registradas',
  Invoiced: 'Facturado',
  'Late deliveries': 'Entregas atrasadas',
  'Late internal transfer': 'Traslado interno atrasado',
  'Late receptions': 'Recepciones atrasadas',
  'Lead Time': 'Plazo de entrega',
  'Lines with negative stock': 'Líneas con existencias negativas',
  Map: 'Mapa',
  'Manufacturing Orders': 'Órdenes de fabricación',
  'Net profit margin': 'Margen de ganancia neta',
  'Non-billable Hours': 'Horas no facturables',
  'Number of orders': 'Número de órdenes',
  'On Time Operations': 'Operaciones a tiempo',
  'On time deliveries': 'Entregas a tiempo',
  'Open opportunities': 'Oportunidades abiertas',
  'Operating margin': 'Margen operativo',
  Orders: 'Órdenes',
  Payables: 'Por pagar',
  'Products Purchased cost': 'Costo de productos comprados',
  'Purchase Value': 'Valor de compra',
  'Purchased value': 'Valor comprado',
  'Quantity Produced': 'Cantidad producida',
  'Quantity ordered': 'Cantidad ordenada',
  Quotations: 'Cotizaciones',
  'Quick ratio': 'Razón rápida',
  Receivables: 'Por cobrar',
  Revenue: 'Ingreso',
  'Revenues by source': 'Ingresos por origen',
  'Share reserved stock Qty': 'Parte de existencias reservadas (cant.)',
  'Share reserved stock Value': 'Parte de existencias reservadas (valor)',
  'Stock Quantity': 'Cantidad en existencias',
  'Stock Value': 'Valor en existencias',
  'Supplier service level': 'Nivel de servicio del proveedor',
  Tasks: 'Tareas',
  'Time to Assign': 'Tiempo por asignar',
  'Time to Close': 'Tiempo hasta cierre',
  'To reimburse': 'Por reembolsar',
  'To report': 'Por reportar',
  'To validate': 'Por validar',
  'Top 10': 'Los 10 mejores',
  'Top 10 products with negative stock': 'Los 10 productos con existencias negativas',
  'Top Categories': 'Mejores categorías',
  'Top Countries': 'Países principales',
  'Top Customers': 'Mejores clientes',
  'Top Departments': 'Mejores departamentos',
  'Top Locations': 'Mejores ubicaciones',
  'Top Opportunities': 'Mejores oportunidades',
  'Top Products': 'Mejores productos',
  'Total Revenue': 'Ingreso total',
  'Unit sold': 'Unidad vendida',
  Value: 'Valor',
  'Working capital': 'Capital de trabajo',
  'last period': 'último periodo',
  'since last period': 'desde el último periodo',
};

function traducir(valor) {
  const texto = String(valor || '').trim();
  return TEXTOS[texto] || texto;
}

function frase(valor) {
  return traducir(valor);
}

function mostrar(valor, humanizar) {
  if (valor == null || valor === '') return '—';
  const n = Number(valor);
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  if (humanizar && abs >= 1000000) {
    return `${(n / 1000000).toLocaleString('es-AR', { maximumFractionDigits: 1 })} M`;
  }
  if (humanizar && abs >= 1000) {
    return `${(n / 1000).toLocaleString('es-AR', { maximumFractionDigits: 1 })} k`;
  }
  return n.toLocaleString('es-AR', { maximumFractionDigits: Number.isInteger(n) ? 0 : 2 });
}

function numeroDe(fila, medida) {
  if (!fila) return null;
  if (medida === '__count' || medida === '__count__') {
    const n = Number(fila.__count);
    return Number.isFinite(n) ? n : null;
  }
  if (fila[medida] != null && fila[medida] !== false) {
    const n = Number(fila[medida]);
    return Number.isFinite(n) ? n : null;
  }
  const clave = Object.keys(fila).find((nombre) => nombre === medida || nombre.startsWith(`${medida}:`));
  if (!clave) return null;
  const n = Number(fila[clave]);
  return Number.isFinite(n) ? n : null;
}

function etiquetaGrupo(fila, grupo) {
  const campo = String(grupo || '').split(':')[0];
  const valor = fila[grupo] != null && fila[grupo] !== false ? fila[grupo] : fila[campo];
  return texto(valor) || '—';
}

function tokensDe(fuente) {
  const tokens = [];
  let i = 0;
  while (i < fuente.length) {
    const c = fuente[i];
    if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    if ('+-*/(),'.includes(c)) {
      tokens.push({ t: c });
      i += 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let s = '';
      while (j < fuente.length && fuente[j] !== '"') {
        s += fuente[j];
        j += 1;
      }
      tokens.push({ t: 'str', v: s });
      i = j + 1;
      continue;
    }
    if (c === "'") {
      const fin = fuente.indexOf("'", i + 1);
      const hoja = fin === -1 ? fuente.slice(i + 1) : fuente.slice(i + 1, fin);
      i = fin === -1 ? fuente.length : fin + 1;
      if (fuente[i] === '!') i += 1;
      const ref = leerCelda(fuente, i);
      tokens.push({ t: 'ref', hoja, v: ref.v });
      i = ref.i;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < fuente.length && /[0-9.]/.test(fuente[j])) j += 1;
      tokens.push({ t: 'num', v: Number(fuente.slice(i, j)) });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < fuente.length && /[A-Za-z0-9_.]/.test(fuente[j])) j += 1;
      const nombre = fuente.slice(i, j);
      if (fuente[j] === '!') {
        const ref = leerCelda(fuente, j + 1);
        tokens.push({ t: 'ref', hoja: nombre, v: ref.v });
        i = ref.i;
        continue;
      }
      if (/^\$?[A-Z]+\$?\d+$/.test(nombre)) tokens.push({ t: 'ref', v: nombre.replace(/\$/g, '') });
      else tokens.push({ t: 'id', v: nombre });
      i = j;
      continue;
    }
    i += 1;
  }
  return tokens;
}

function leerCelda(fuente, i) {
  let j = i;
  while (j < fuente.length && fuente[j] === '$') j += 1;
  const col = j;
  while (j < fuente.length && /[A-Za-z]/.test(fuente[j])) j += 1;
  while (j < fuente.length && fuente[j] === '$') j += 1;
  const num = j;
  while (j < fuente.length && /[0-9]/.test(fuente[j])) j += 1;
  return { v: `${fuente.slice(col, num)}${fuente.slice(num, j)}`.replace(/\$/g, '').toUpperCase(), i: j };
}

function crearContexto(uid, json, periodo) {
  const celdas = new Map();
  (json.sheets || []).forEach((hoja) => {
    Object.entries(hoja.cells || {}).forEach(([ref, valor]) => {
      celdas.set(`${hoja.name}!${String(ref).toUpperCase()}`, contenidoCelda(valor));
    });
  });
  return {
    uid,
    json,
    celdas,
    periodo,
    filtroFecha: (json.globalFilters || []).find((filtro) => filtro.type === 'date') || null,
    cache: new Map(),
    grupos: new Map(),
    visitando: new Set(),
    pistas: [],
    origen: new Map(),
    rastreando: false,
  };
}

async function celda(hoja, ref, ctx) {
  const clave = `${hoja}!${String(ref).toUpperCase()}`;
  if (ctx.cache.has(clave)) {
    if (ctx.rastreando && ctx.origen.has(clave)) ctx.pistas.push(...ctx.origen.get(clave));
    return ctx.cache.get(clave);
  }
  if (ctx.visitando.has(clave)) return null;
  ctx.visitando.add(clave);
  const antes = ctx.pistas.length;
  const cruda = ctx.celdas.get(clave);
  let valor = null;
  if (cruda != null && cruda !== '') {
    valor = String(cruda).startsWith('=')
      ? await evaluar(String(cruda).slice(1), ctx, hoja)
      : cruda;
  }
  ctx.visitando.delete(clave);
  ctx.cache.set(clave, valor);
  ctx.origen.set(clave, ctx.pistas.slice(antes));
  return valor;
}

async function evaluar(fuente, ctx, hoja) {
  const p = { tokens: tokensDe(fuente), i: 0 };
  const valor = await expresion(p, ctx, hoja);
  return valor;
}

async function expresion(p, ctx, hoja) {
  let izq = await termino(p, ctx, hoja);
  while (p.tokens[p.i] && (p.tokens[p.i].t === '+' || p.tokens[p.i].t === '-')) {
    const op = p.tokens[p.i].t;
    p.i += 1;
    const der = await termino(p, ctx, hoja);
    const a = Number(izq);
    const b = Number(der);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    izq = op === '+' ? a + b : a - b;
  }
  return izq;
}

async function termino(p, ctx, hoja) {
  let izq = await factor(p, ctx, hoja);
  while (p.tokens[p.i] && (p.tokens[p.i].t === '*' || p.tokens[p.i].t === '/')) {
    const op = p.tokens[p.i].t;
    p.i += 1;
    const der = await factor(p, ctx, hoja);
    const a = Number(izq);
    const b = Number(der);
    if (!Number.isFinite(a) || !Number.isFinite(b) || (op === '/' && b === 0)) return null;
    izq = op === '*' ? a * b : a / b;
  }
  return izq;
}

async function factor(p, ctx, hoja) {
  const token = p.tokens[p.i];
  if (!token) return null;
  if (token.t === '-') {
    p.i += 1;
    const valor = await factor(p, ctx, hoja);
    const n = Number(valor);
    return Number.isFinite(n) ? -n : null;
  }
  if (token.t === '(') {
    p.i += 1;
    const valor = await expresion(p, ctx, hoja);
    if (p.tokens[p.i] && p.tokens[p.i].t === ')') p.i += 1;
    return valor;
  }
  if (token.t === 'num' || token.t === 'str') {
    p.i += 1;
    return token.v;
  }
  if (token.t === 'ref') {
    p.i += 1;
    return celda(token.hoja || hoja, token.v, ctx);
  }
  if (token.t === 'id') {
    p.i += 1;
    if (p.tokens[p.i] && p.tokens[p.i].t === '(') return funcion(token.v, p, ctx, hoja);
    if (token.v === 'false') return false;
    if (token.v === 'true') return true;
    return null;
  }
  p.i += 1;
  return null;
}

async function argumentos(p, ctx, hoja) {
  const lista = [];
  if (!p.tokens[p.i] || p.tokens[p.i].t !== '(') return lista;
  p.i += 1;
  if (p.tokens[p.i] && p.tokens[p.i].t === ')') {
    p.i += 1;
    return lista;
  }
  while (p.tokens[p.i]) {
    lista.push(await expresion(p, ctx, hoja));
    if (p.tokens[p.i] && p.tokens[p.i].t === ',') {
      p.i += 1;
      continue;
    }
    break;
  }
  if (p.tokens[p.i] && p.tokens[p.i].t === ')') p.i += 1;
  return lista;
}

async function funcion(nombre, p, ctx, hoja) {
  const args = await argumentos(p, ctx, hoja);
  if (nombre === '_t') return traducir(args[0] == null ? '' : String(args[0]));
  if (nombre === 'IFERROR') return args[0] == null || args[0] === '' ? (args.length > 1 ? args[1] : 0) : args[0];
  if (nombre === 'FORMAT.LARGE.NUMBER') return args[0];
  if (nombre === 'PIVOT.VALUE') return valorPivote(ctx, args);
  return args.length === 1 ? args[0] : null;
}

async function valorPivote(ctx, args) {
  const id = String(args[0]);
  const medida = String(args[1] || '__count');
  const pivote = ctx.json.pivots && ctx.json.pivots[id];
  if (!pivote || !pivote.model) return null;
  const pares = [];
  for (let i = 2; i + 1 < args.length; i += 2) {
    let valor = args[i + 1];
    if (valor === 'false') valor = false;
    pares.push([args[i], '=', valor]);
  }
  const dominio = unirDominios([
    dominioDe(pivote.domain),
    dominioFecha(pivote, ctx.filtroFecha, ctx.periodo),
    pares,
  ]);
  const clave = JSON.stringify([pivote.model, medida, dominio]);
  if (!ctx.grupos.has(clave)) {
    ctx.grupos.set(clave, consultar(ctx.uid, pivote.model, dominio, [medida], []));
  }
  if (ctx.rastreando) ctx.pistas.push({ modelo: pivote.model, dominio });
  const filas = await ctx.grupos.get(clave);
  return numeroDe(filas[0], medida);
}

async function consultar(uid, modelo, dominio, medidas, grupos) {
  const campos = medidas.map((medida) => (medida === '__count__' ? '__count' : medida));
  try {
    const filas = await ejecutar(uid, modelo, 'read_group', [dominio, campos, grupos], {
      lazy: false,
      context: IDIOMA,
    });
    return Array.isArray(filas) ? filas : [];
  } catch (err) {
    return [];
  }
}

async function serie(ctx, definicion, opciones) {
  const params = definicion.searchParams || {};
  const meta = definicion.metaData || {};
  const modelo = meta.resModel;
  const grupos = (params.groupBy && params.groupBy.length ? params.groupBy : meta.groupBy) || [];
  const medida = meta.measure || '__count';
  if (!modelo) return { modelo: '', dominio: [], etiquetas: [], puntos: [], series: [] };
  const dominio = unirDominios([
    dominioDe(params.domain),
    dominioFecha(definicion, ctx.filtroFecha, ctx.periodo),
  ]);
  const filas = await consultar(ctx.uid, modelo, dominio, [medida], grupos.slice(0, 2));
  if (grupos.length >= 2) {
    const eje = new Map();
    filas.forEach((fila) => {
      const x = etiquetaGrupo(fila, grupos[0]);
      const serieNombre = etiquetaGrupo(fila, grupos[1]);
      if (!eje.has(x)) eje.set(x, { series: new Map(), dominios: [] });
      const item = eje.get(x);
      item.series.set(serieNombre, numeroDe(fila, medida) || 0);
      if (Array.isArray(fila.__domain)) item.dominios.push(fila.__domain);
    });
    let claves = [...eje.keys()];
    if (!grupos[0] || !/:/.test(grupos[0])) claves = claves.slice(0, 12);
    else claves = claves.slice(-18);
    const nombres = [];
    claves.forEach((clave) => {
      eje.get(clave).series.forEach((_, nombre) => {
        if (!nombres.includes(nombre)) nombres.push(nombre);
      });
    });
    const top = nombres.slice(0, 6);
    return {
      modelo,
      dominio,
      etiquetas: claves,
      puntos: claves.map((clave) => ({
        etiqueta: clave,
        dominio: oDominios(eje.get(clave).dominios),
      })),
      series: top.map((nombre) => ({
        nombre,
        valores: claves.map((clave) => eje.get(clave).series.get(nombre) || 0),
      })),
    };
  }
  let puntos = filas.map((fila) => ({
    etiqueta: grupos[0] ? etiquetaGrupo(fila, grupos[0]) : 'Total',
    valor: numeroDe(fila, medida) || 0,
    dominio: Array.isArray(fila.__domain) ? fila.__domain : null,
  }));
  if ((!opciones || opciones.ordenar !== false) && (!grupos[0] || !/:/.test(grupos[0]))) {
    puntos = puntos.sort((a, b) => b.valor - a.valor).slice(0, 12);
  } else {
    puntos = puntos.slice(-18);
  }
  return {
    modelo,
    dominio,
    etiquetas: puntos.map((punto) => punto.etiqueta),
    puntos,
    series: [{ nombre: medida, valores: puntos.map((punto) => punto.valor) }],
  };
}

function grafico(tipo, titulo, datos, humanizar) {
  const etiquetas = (datos.etiquetas || []).slice(-18);
  const series = (datos.series || []).map((serieItem) => ({
    nombre: serieItem.nombre,
    valores: (serieItem.valores || []).slice(-18),
  })).filter((serieItem) => serieItem.valores.length);
  if (!etiquetas.length || !series.length) {
    return { clase: 'grafico', titulo, svg: '', vacio: true };
  }
  const puntos = (datos.puntos || []).slice(-18);
  if (tipo === 'odoo_pie' || tipo === 'pie') return torta(titulo, etiquetas, series[0].valores, puntos);
  const pieza = lineasOBarras(tipo === 'odoo_line' || tipo === 'line' ? 'linea' : 'barra', titulo, etiquetas, series, humanizar, true);
  pieza.puntos = puntos;
  return pieza;
}

function lineasOBarras(modo, titulo, etiquetas, series, humanizar, conPuntos) {
  const ancho = 640;
  const alto = 220;
  const izq = 48;
  const der = 12;
  const arriba = 16;
  const abajo = 36;
  const valores = series.flatMap((serieItem) => serieItem.valores);
  const max = Math.max(...valores, 0);
  const tope = max <= 0 ? 1 : max * 1.1;
  const n = etiquetas.length;
  const paso = (ancho - izq - der) / Math.max(n, 1);
  const yDe = (valor) => arriba + (alto - arriba - abajo) * (1 - (Number(valor) || 0) / tope);
  const base = alto - abajo;
  const colores = ['#3B6DA8', '#00A04A', '#E39A2D', '#DC6965', '#7A6BB5', '#2A9D8F'];
  let marcas = '';
  const cortas = etiquetasEje(etiquetas);
  const partes = Math.min(n, 6);
  for (let i = 0; i < partes; i += 1) {
    const idx = Math.round((i * (n - 1)) / Math.max(partes - 1, 1));
    const x = izq + paso * idx + paso / 2;
    marcas += `<text x="${x}" y="${alto - 14}" text-anchor="middle" font-size="11">${xml(cortas[idx])}</text>`;
  }
  marcas += `<text x="${izq - 6}" y="${arriba + 8}" text-anchor="end" font-size="11">${xml(mostrar(tope, true))}</text>`;
  let dibujo = '';
  if (modo === 'linea') {
    series.forEach((serieItem, s) => {
      const color = colores[s % colores.length];
      const pts = serieItem.valores.map((valor, i) => `${izq + paso * i + paso / 2},${yDe(valor)}`).join(' ');
      const piso = serieItem.valores.map((valor, i) => `${izq + paso * i + paso / 2},${yDe(valor)}`).join(' ');
      const primero = `${izq + paso / 2},${base}`;
      const ultimo = `${izq + paso * (serieItem.valores.length - 1) + paso / 2},${base}`;
      dibujo += `<polygon points="${primero} ${piso} ${ultimo}" fill="${color}" opacity="0.16"></polygon>`;
      dibujo += `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"></polyline>`;
    });
  } else {
    const anchoBarra = Math.max(4, (paso * 0.7) / series.length);
    series.forEach((serieItem, s) => {
      const color = colores[s % colores.length];
      serieItem.valores.forEach((valor, i) => {
        const x = izq + paso * i + (paso - anchoBarra * series.length) / 2 + s * anchoBarra;
        const y = yDe(valor);
        dibujo += `<rect x="${x}" y="${y}" width="${anchoBarra - 1}" height="${Math.max(0, base - y)}" fill="${color}" rx="2"></rect>`;
      });
    });
  }
  if (conPuntos !== false) {
    etiquetas.forEach((etiqueta, i) => {
      const valores = series.map((serieItem) => mostrar(serieItem.valores[i], humanizar)).join(' · ');
      dibujo += `<rect class="tablero-punto" data-punto="${i}" x="${izq + paso * i}" y="${arriba}" width="${paso}" height="${Math.max(0, base - arriba)}" fill="transparent"><title>${xml(`${etiqueta}: ${valores}`)}</title></rect>`;
    });
  }
  const svg = `<svg viewBox="0 0 ${ancho} ${alto}" role="img">${dibujo}${marcas}</svg>`;
  return { clase: 'grafico', titulo, svg, vacio: false, humanizar };
}

function torta(titulo, etiquetas, valores, puntos) {
  const total = valores.reduce((suma, valor) => suma + (Number(valor) || 0), 0) || 1;
  const colores = ['#3B6DA8', '#00A04A', '#E39A2D', '#DC6965', '#7A6BB5', '#2A9D8F', '#8D6E63', '#5C6B62'];
  let angulo = -Math.PI / 2;
  const cx = 90;
  const cy = 100;
  const r = 68;
  let sectores = '';
  const leyenda = [];
  valores.slice(0, 8).forEach((valor, i) => {
    const porcion = (Number(valor) || 0) / total;
    const siguiente = angulo + porcion * Math.PI * 2;
    const x1 = cx + r * Math.cos(angulo);
    const y1 = cy + r * Math.sin(angulo);
    const x2 = cx + r * Math.cos(siguiente);
    const y2 = cy + r * Math.sin(siguiente);
    const grande = porcion > 0.5 ? 1 : 0;
    if (porcion > 0) {
      sectores += `<path class="tablero-punto" data-punto="${i}" d="M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${grande} 1 ${x2} ${y2} Z" fill="${colores[i % colores.length]}"><title>${xml(`${etiquetas[i]}: ${mostrar(valor, true)}`)}</title></path>`;
    }
    leyenda.push(`<text x="190" y="${28 + i * 20}" font-size="12">${xml(String(etiquetas[i]).slice(0, 22))} · ${xml(mostrar(valor, true))}</text>`);
    angulo = siguiente;
  });
  const svg = `<svg viewBox="0 0 420 210" role="img">${sectores}${leyenda.join('')}</svg>`;
  return { clase: 'grafico', titulo, svg, vacio: false, puntos: (puntos || []).slice(0, 8) };
}

async function filasRango(textoRango, ctx) {
  const m = String(textoRango || '').match(/^(?:'([^']+)'|([^!]+))!(\$?[A-Z]+)\$?(\d+)(?::(\$?[A-Z]+))?/i);
  if (!m) return [];
  const hoja = m[1] || m[2];
  const col = m[3].replace(/\$/g, '').toUpperCase();
  const desde = Number(m[4]);
  const filas = [];
  for (let fila = desde; fila < desde + 36; fila += 1) {
    const antes = ctx.pistas.length;
    ctx.rastreando = true;
    const valor = await celda(hoja, `${col}${fila}`, ctx);
    ctx.rastreando = false;
    const pistas = ctx.pistas.splice(antes);
    if (valor == null || valor === '') break;
    filas.push({ valor, pistas });
  }
  return filas;
}

async function figuraCombo(figura, ctx) {
  const datos = figura.data || {};
  const etiquetas = await filasRango(datos.labelRange, ctx);
  const series = [];
  const pistasPorFila = etiquetas.map(() => []);
  for (const conjunto of datos.dataSets || []) {
    const valores = await filasRango(conjunto.dataRange, ctx);
    series.push({
      nombre: conjunto.label || '',
      tipo: conjunto.type === 'line' ? 'linea' : 'barra',
      valores: valores.map((item) => Number(item.valor) || 0),
    });
    valores.forEach((item, i) => {
      if (pistasPorFila[i]) pistasPorFila[i].push(...item.pistas);
    });
  }
  const titulo = traducir((datos.title && datos.title.text) || '');
  if (!etiquetas.length) return { clase: 'grafico', titulo, svg: '', vacio: true };
  const nombres = etiquetas.map((item) => item.valor);
  const barras = series.filter((serieItem) => serieItem.tipo !== 'linea');
  const lineas = series.filter((serieItem) => serieItem.tipo === 'linea');
  const base = lineasOBarras('barra', titulo, nombres, barras.length ? barras : series, datos.humanize, true);
  if (lineas.length && barras.length) {
    const extra = lineasOBarras('linea', '', nombres, lineas, datos.humanize, false);
    base.svg = base.svg.replace('</svg>', `${extra.svg.replace(/<\/?svg[^>]*>/g, '')}</svg>`);
  }
  const modelo = (pistasPorFila.flat().find((pista) => pista.modelo) || {}).modelo;
  const puntos = nombres.map((etiqueta, i) => {
    const consulta = consultaDe(pistasPorFila[i], titulo);
    return { etiqueta: String(etiqueta), dominio: consulta ? consulta.dominio : null };
  });
  base.consulta = armarConsulta(titulo, modelo, null, puntos);
  return base;
}

function tituloDe(datos) {
  const propio = datos.title && datos.title.text;
  const eje = datos.axesDesign && datos.axesDesign.y && datos.axesDesign.y.title && datos.axesDesign.y.title.text;
  return traducir(propio || eje || '');
}

async function figuraDe(figura, ctx) {
  const datos = figura.data || {};
  const tipo = datos.type || figura.type || figura.tag || (datos.chartDefinitions ? 'carousel' : '');
  const titulo = tituloDe(datos);
  if (tipo === 'scorecard') {
    ctx.pistas = [];
    ctx.rastreando = true;
    const actual = Number(await resolverReferencia(datos.keyValue, ctx));
    const pistas = ctx.pistas.slice();
    ctx.rastreando = false;
    ctx.pistas = [];
    const anterior = Number(await resolverReferencia(datos.baseline, ctx));
    let detalle = '';
    let tono = '';
    if (datos.baselineMode === 'percentage' && Number.isFinite(actual) && Number.isFinite(anterior) && anterior !== 0) {
      const cambio = ((actual - anterior) / Math.abs(anterior)) * 100;
      detalle = `${cambio > 0 ? '+' : ''}${cambio.toLocaleString('es-AR', { maximumFractionDigits: 1 })}%`;
      tono = cambio >= 0 ? 'sube' : 'baja';
      if (datos.baselineDescr && datos.baselineDescr.text) detalle += ` ${frase(datos.baselineDescr.text)}`;
    } else if (Number.isFinite(anterior)) {
      detalle = mostrar(anterior, true);
      if (datos.baselineDescr && datos.baselineDescr.text) detalle += ` ${frase(datos.baselineDescr.text)}`;
    }
    return {
      clase: 'kpi',
      titulo,
      valor: mostrar(actual, datos.humanize),
      detalle,
      tono,
      fondo: colorFondo(datos.background),
      consulta: consultaDe(pistas, titulo),
    };
  }
  if (tipo === 'gauge') {
    ctx.pistas = [];
    ctx.rastreando = true;
    const valor = Number(await resolverReferencia(datos.dataRange, ctx));
    const pistas = ctx.pistas.slice();
    ctx.rastreando = false;
    ctx.pistas = [];
    const max = Number(datos.sectionRule && datos.sectionRule.rangeMax) || 1;
    const porcion = Math.max(0, Math.min(1, (Number.isFinite(valor) ? valor : 0) / (max || 1)));
    const svg = `<svg viewBox="0 0 220 120" role="img"><path d="M20 100 A 90 90 0 0 1 200 100" fill="none" stroke="currentColor" stroke-opacity="0.15" stroke-width="16" stroke-linecap="round"></path><path d="M20 100 A 90 90 0 0 1 200 100" fill="none" stroke="#3B6DA8" stroke-width="16" stroke-linecap="round" stroke-dasharray="${porcion * 283} 283"></path><text x="110" y="96" text-anchor="middle" font-size="22">${xml(mostrar(valor, true))}</text></svg>`;
    return { clase: 'medidor', titulo, svg, consulta: consultaDe(pistas, titulo) };
  }
  if (tipo === 'combo' || tipo === 'bar' || tipo === 'treemap' || tipo === 'sunburst') return figuraCombo(figura, ctx);
  if (tipo === 'carousel') {
    const items = [];
    const defs = datos.chartDefinitions || {};
    const enlaces = datos.fieldMatching || {};
    for (const item of datos.items || []) {
      if (item.type !== 'chart' || !defs[item.chartId]) continue;
      const data = Object.assign({}, defs[item.chartId]);
      if (!data.fieldMatching && enlaces[item.chartId]) data.fieldMatching = enlaces[item.chartId];
      if (item.title && (!data.title || !data.title.text)) data.title = { text: item.title };
      const interna = await figuraDe({ data }, ctx);
      items.push(interna);
    }
    return { clase: 'carrusel', titulo, items };
  }
  if (tipo === 'odoo_funnel' || tipo === 'odoo_geo' || tipo === 'odoo_treemap') {
    const serieDatos = await serie(ctx, datos, { ordenar: tipo !== 'odoo_funnel' });
    const puntos = (serieDatos.puntos || []).map((punto, i) => ({
      etiqueta: punto.etiqueta,
      dominio: punto.dominio,
      valor: (serieDatos.series && serieDatos.series[0] && serieDatos.series[0].valores[i]) || 0,
    }));
    const pieza = barrasHorizontales(titulo, puntos, tipo !== 'odoo_funnel');
    pieza.consulta = armarConsulta(titulo, serieDatos.modelo, serieDatos.dominio, pieza.puntos);
    delete pieza.puntos;
    return pieza;
  }
  if (tipo === 'odoo_line' || tipo === 'odoo_bar' || tipo === 'odoo_pie') {
    const serieDatos = await serie(ctx, datos);
    const pieza = grafico(tipo, titulo, serieDatos, datos.humanize);
    pieza.consulta = armarConsulta(titulo, serieDatos.modelo, serieDatos.dominio, pieza.puntos);
    delete pieza.puntos;
    return pieza;
  }
  return null;
}

async function resolverReferencia(textoRef, ctx) {
  const m = String(textoRef || '').match(/^(?:'([^']+)'|([^!]+))!(\$?[A-Z]+\$?\d+)$/i);
  if (!m) return null;
  return celda(m[1] || m[2], m[3].replace(/\$/g, ''), ctx);
}

function posicion(figura, eje) {
  if (figura[eje] != null) return Number(figura[eje]) || 0;
  const base = eje === 'y' ? figura.row : figura.col;
  const extra = figura.offset && figura.offset[eje];
  return (Number(base) || 0) * 1000 + (Number(extra) || 0);
}

function ordenFigura(figura) {
  return posicion(figura, 'y') * 100000 + posicion(figura, 'x');
}

function barrasHorizontales(titulo, puntos, ordenar) {
  let filas = (puntos || []).map((punto) => ({
    etiqueta: punto.etiqueta,
    valor: Number(punto.valor) || 0,
    dominio: punto.dominio || null,
  }));
  if (ordenar !== false) filas = filas.sort((a, b) => b.valor - a.valor);
  filas = filas.slice(0, 10);
  if (!filas.length) return { clase: 'grafico', titulo, svg: '', vacio: true, puntos: [] };
  const max = Math.max(...filas.map((fila) => fila.valor), 1);
  const alto = 28 * filas.length + 16;
  let dibujo = '';
  filas.forEach((fila, i) => {
    const y = 12 + i * 28;
    const ancho = Math.max(2, (fila.valor / max) * 250);
    const nombre = fila.etiqueta === '—' ? 'Sin dato' : fila.etiqueta;
    dibujo += `<text x="188" y="${y + 13}" text-anchor="end" font-size="12">${xml(String(nombre).slice(0, 26))}</text>`;
    dibujo += `<rect x="198" y="${y}" width="${ancho}" height="16" rx="3" fill="#3B6DA8"></rect>`;
    dibujo += `<text x="${206 + ancho}" y="${y + 13}" font-size="11">${xml(mostrar(fila.valor, true))}</text>`;
    dibujo += `<rect class="tablero-punto" data-punto="${i}" x="0" y="${y - 4}" width="560" height="26" fill="transparent"><title>${xml(`${nombre}: ${mostrar(fila.valor, true)}`)}</title></rect>`;
  });
  return { clase: 'grafico', titulo, svg: `<svg viewBox="0 0 560 ${alto}" role="img">${dibujo}</svg>`, vacio: false, puntos: filas };
}

function enFilas(piezas) {
  const filas = [];
  piezas.forEach((pieza) => {
    const ultima = filas[filas.length - 1];
    const cerca = ultima && Math.abs((ultima.y || 0) - (pieza.y || 0)) < 50;
    if (pieza.clase === 'kpi' && ultima && ultima.tipo === 'kpis' && cerca) {
      ultima.items.push(pieza);
    } else if (pieza.clase === 'kpi') {
      filas.push({ tipo: 'kpis', y: pieza.y, items: [pieza] });
    } else if (pieza.clase === 'grafico' && ultima && ultima.tipo === 'graficos' && cerca && (pieza.ancho || 800) < 760) {
      ultima.items.push(pieza);
    } else if ((pieza.clase === 'grafico' || pieza.clase === 'medidor') && (pieza.ancho || 800) < 760) {
      filas.push({ tipo: 'graficos', y: pieza.y, items: [pieza] });
    } else {
      filas.push({ tipo: 'uno', y: pieza.y, item: pieza });
    }
  });
  return filas;
}

function figurasDel(json) {
  const lista = [];
  (json.sheets || []).forEach((hoja) => {
    (hoja.figures || []).forEach((figura) => lista.push(figura));
  });
  if (!lista.length) (json.figures || []).forEach((figura) => lista.push(figura));
  return lista;
}

async function guardarDefiniciones(filas) {
  if (!filas.length) return;
  const ops = filas.map((fila) => ({
    updateOne: {
      filter: { odooId: fila.id },
      update: {
        $set: {
          odooId: fila.id,
          nombre: texto(fila.name),
          grupo: texto(fila.dashboard_group_id),
          grupoId: Array.isArray(fila.dashboard_group_id) ? fila.dashboard_group_id[0] : null,
          secuencia: fila.sequence || 0,
        },
      },
      upsert: true,
    },
  }));
  await TableroOdoo.bulkWrite(ops, { ordered: false });
}

function agrupar(filas) {
  const grupos = [];
  const porNombre = new Map();
  filas.forEach((fila) => {
    const nombre = texto(fila.grupo || fila.dashboard_group_id || fila.grupoNombre) || 'General';
    if (!porNombre.has(nombre)) {
      const grupo = { nombre, tableros: [] };
      porNombre.set(nombre, grupo);
      grupos.push(grupo);
    }
    porNombre.get(nombre).tableros.push({
      id: fila.id || fila.odooId,
      nombre: fila.nombre || texto(fila.name),
    });
  });
  return grupos;
}

async function listarTableros() {
  try {
    const uid = await sesion();
    const filas = await ejecutar(uid, 'spreadsheet.dashboard', 'search_read', [[['is_published', '=', true]]], {
      fields: ['name', 'dashboard_group_id', 'sequence'],
      order: 'dashboard_group_id, sequence, id',
      limit: 100,
      context: IDIOMA,
    });
    await guardarDefiniciones(filas);
    return agrupar(filas.map((fila) => ({
      id: fila.id,
      nombre: texto(fila.name),
      grupo: texto(fila.dashboard_group_id),
    })));
  } catch (err) {
    const locales = await TableroOdoo.find({}).sort({ grupo: 1, secuencia: 1, odooId: 1 }).lean();
    if (!locales.length) throw (err.status ? err : fallo('No se pudieron leer los tableros de Odoo.', 502));
    return agrupar(locales.map((fila) => ({
      id: fila.odooId,
      nombre: fila.nombre,
      grupo: fila.grupo,
    })));
  }
}

const cacheClic = new Map();
const infoCampos = new Map();
const TAM_DETALLE = 40;
const GRUPOS_CAMPOS = [
  ['name', 'display_name', 'order_reference', 'reference'],
  ['date', 'date_order', 'invoice_date', 'date_deadline', 'create_date'],
  ['partner_id', 'commercial_partner_id'],
  ['product_id', 'product_tmpl_id'],
  ['user_id', 'employee_id'],
  ['state', 'stage_id'],
  ['price_subtotal', 'amount_untaxed', 'amount_total', 'price_total', 'balance', 'product_uom_qty'],
];

function marcar(pieza, specs) {
  if (!pieza || !pieza.consulta) return;
  pieza.indice = specs.length;
  specs.push(pieza.consulta);
  delete pieza.consulta;
  delete pieza.puntos;
}

function presentar(valor, meta) {
  if (valor == null || valor === false || valor === '') return '';
  if (!meta) return texto(valor);
  if (meta.type === 'many2one') return texto(valor);
  if (meta.type === 'selection') {
    const par = (meta.selection || []).find((opcion) => opcion[0] === valor);
    return par ? String(par[1]) : String(valor);
  }
  if (meta.type === 'date' || meta.type === 'datetime') {
    const fecha = new Date(String(valor).replace(' ', 'T'));
    if (Number.isNaN(fecha.getTime())) return String(valor);
    return fecha.toLocaleDateString('es-AR');
  }
  if (meta.type === 'monetary' || meta.type === 'float') {
    const n = Number(valor);
    return Number.isFinite(n) ? n.toLocaleString('es-AR', { maximumFractionDigits: 2 }) : '';
  }
  if (meta.type === 'integer') {
    const n = Number(valor);
    return Number.isFinite(n) ? n.toLocaleString('es-AR') : '';
  }
  if (meta.type === 'boolean') return valor ? 'Sí' : 'No';
  return texto(valor);
}

function elegirCampos(info) {
  const elegidos = [];
  GRUPOS_CAMPOS.forEach((grupo) => {
    const campo = grupo.find((nombre) => info[nombre]);
    if (campo) elegidos.push(campo);
  });
  return elegidos.slice(0, 6);
}

async function infoDe(uid, modelo) {
  if (infoCampos.has(modelo)) return infoCampos.get(modelo);
  const info = await ejecutar(uid, modelo, 'fields_get', [], {
    attributes: ['string', 'type', 'selection'],
    context: IDIOMA,
  });
  infoCampos.set(modelo, info || {});
  return info || {};
}

async function listarRegistros(uid, modelo, dominio, titulo, pagina) {
  const info = await infoDe(uid, modelo);
  const campos = elegirCampos(info);
  if (!campos.length) throw fallo('Este dato no tiene columnas para mostrar.', 404);
  const fecha = campos.find((campo) => info[campo] && (info[campo].type === 'date' || info[campo].type === 'datetime'));
  const n = Math.max(1, Number(pagina) || 1);
  const offset = (n - 1) * TAM_DETALLE;
  const total = await ejecutar(uid, modelo, 'search_count', [dominio], { context: IDIOMA });
  let filas;
  try {
    filas = await ejecutar(uid, modelo, 'search_read', [dominio], {
      fields: campos,
      limit: TAM_DETALLE,
      offset,
      order: fecha ? `${fecha} desc, id desc` : 'id desc',
      context: IDIOMA,
    });
  } catch (err) {
    filas = await ejecutar(uid, modelo, 'search_read', [dominio], {
      fields: campos,
      limit: TAM_DETALLE,
      offset,
      context: IDIOMA,
    });
  }
  return {
    titulo,
    total: Number(total) || 0,
    pagina: n,
    paginas: Math.max(1, Math.ceil((Number(total) || 0) / TAM_DETALLE)),
    columnas: campos.map((campo) => ({
      clave: campo,
      etiqueta: (info[campo] && info[campo].string) || campo,
    })),
    filas: (filas || []).map((fila) => {
      const celdas = {};
      campos.forEach((campo) => {
        celdas[campo] = presentar(fila[campo], info[campo]);
      });
      return celdas;
    }),
  };
}

async function detalleTablero(id, periodoPedido, figura, punto, pagina) {
  const periodo = periodoValido(periodoPedido);
  const clave = `${Number(id)}|${periodo}`;
  if (!cacheClic.has(clave)) await abrirTablero(id, periodo);
  const specs = cacheClic.get(clave) || [];
  const spec = specs[figura];
  if (!spec) throw fallo('No hay registros para este dato.', 404);
  let dominio = spec.dominio;
  let titulo = spec.titulo || 'Detalle';
  if (punto != null && spec.puntos) {
    const item = spec.puntos[punto];
    if (!item || !item.dominio) throw fallo('Este punto no abre registros.', 404);
    dominio = item.dominio;
    if (item.etiqueta) titulo = `${titulo} · ${item.etiqueta}`;
  }
  const uid = await sesion();
  return listarRegistros(uid, spec.modelo, dominio, titulo, pagina);
}

async function abrirTablero(id, periodoPedido) {
  const uid = await sesion();
  const filas = await ejecutar(uid, 'spreadsheet.dashboard', 'read', [[id], [
    'name', 'dashboard_group_id', 'sequence', 'spreadsheet_data', 'is_published',
  ]], { context: IDIOMA });
  const fila = filas[0];
  if (!fila) throw fallo('No se encontró el tablero.', 404);
  try {
    await TableroOdoo.updateOne({ odooId: fila.id }, {
      $set: {
        odooId: fila.id,
        nombre: texto(fila.name),
        grupo: texto(fila.dashboard_group_id),
        grupoId: Array.isArray(fila.dashboard_group_id) ? fila.dashboard_group_id[0] : null,
        secuencia: fila.sequence || 0,
        datos: fila.spreadsheet_data || '',
      },
    }, { upsert: true });
  } catch (err) {
    /* la copia local no frena la lectura */
  }
  const json = JSON.parse(fila.spreadsheet_data || '{}');
  const filtro = (json.globalFilters || []).find((item) => item.type === 'date');
  const periodo = periodoValido(periodoPedido, filtro && filtro.defaultValue);
  const ctx = crearContexto(uid, json, periodo);
  const figuras = figurasDel(json).sort((a, b) => ordenFigura(a) - ordenFigura(b));
  const piezas = [];
  const specs = [];
  for (const figura of figuras) {
    try {
      const pieza = await figuraDe(figura, ctx);
      if (!pieza) continue;
      const y = posicion(figura, 'y');
      const ancho = Number(figura.w) || 800;
      if (pieza.clase === 'carrusel') {
        if (pieza.titulo) piezas.push({ clase: 'titulo', titulo: pieza.titulo, y, ancho });
        pieza.items.forEach((item) => {
          item.y = y;
          item.ancho = ancho;
          marcar(item, specs);
          piezas.push(item);
        });
      } else {
        pieza.y = y;
        pieza.ancho = ancho;
        marcar(pieza, specs);
        piezas.push(pieza);
      }
    } catch (err) {
      /* una figura no frena el tablero */
    }
  }
  cacheClic.set(`${fila.id}|${periodo}`, specs);
  return {
    id: fila.id,
    nombre: texto(fila.name),
    grupo: texto(fila.dashboard_group_id),
    periodo,
    periodos: PERIODOS,
    tienePeriodo: !!filtro,
    filas: enFilas(piezas),
  };
}

module.exports = { listarTableros, abrirTablero, detalleTablero, PERIODOS };
