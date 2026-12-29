const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const Captura = require('../models/Captura');
const User = require('../models/User');
const OrdenCompra = require('../models/OrdenCompra');
const Expedicion = require('../models/Expedicion');
const OrdenEntrega = require('../models/OrdenEntrega');
const Remito = require('../models/Remito');
const OrdenVenta = require('../models/OrdenVenta');
const { subirFactura, olvidarCompras } = require('./compras');
const { publicarChatter } = require('./chatter');
const Contacto = require('../models/Contacto');
const { fold, termRegex } = require('./texto');
const { formatDia, formatPrecio, IVA_OPCIONES } = require('./format');
const { sumarUso } = require('./usoGrok');
const { enlazarGastosArca, claveDe } = require('./enlaceArca');

const RAIZ = path.resolve(__dirname, '../../data/documentos');
const ANCHO = 1240;
const ALTO = 1754;
const CALIDAD = 75;
const TIPOS = {
  remito: { carpeta: 'remitos', etiqueta: 'Remito' },
  factura: { carpeta: 'facturas', etiqueta: 'Factura' },
  cheque: { carpeta: 'cheques', etiqueta: 'Cheque' },
};
const CLASES = {
  servicios: 'Servicios',
  proveedores: 'Proveedores',
  gastos: 'Gastos',
  viaticos: 'Viáticos',
  recuperoiva: 'Recupero IVA',
  reciboadelanto: 'Recibo adelanto',
  proveedor: 'De proveedor',
  comun: 'Común',
};
const CLASES_POR_TIPO = {
  factura: ['servicios', 'proveedores', 'gastos', 'viaticos', 'recuperoiva', 'reciboadelanto'],
  remito: ['proveedor', 'comun'],
};
const BLANCO = { r: 255, g: 255, b: 255 };

function tipoDe(valor) {
  const tipo = String(valor || '').trim().toLowerCase();
  return TIPOS[tipo] ? tipo : '';
}

function etiquetaTipo(tipo) {
  return (TIPOS[tipo] && TIPOS[tipo].etiqueta) || 'Documento';
}

function claseDe(valor) {
  const clase = String(valor || '').trim().toLowerCase();
  return CLASES[clase] ? clase : '';
}

function claseDeTipo(tipo, valor) {
  const clase = claseDe(valor);
  const permitidas = CLASES_POR_TIPO[tipo] || [];
  return permitidas.includes(clase) ? clase : '';
}

function etiquetaClase(clase) {
  return CLASES[clase] || '';
}

function etiquetaCategoria(tipo, clase) {
  const tipoTxt = etiquetaTipo(tipo);
  let claseTxt = etiquetaClase(clase);
  if (clase === 'proveedor') claseTxt = 'Proveedor';
  if (clase === 'comun') claseTxt = 'Común';
  if (claseTxt && tipoTxt && tipoTxt !== 'Documento') return `${tipoTxt} - ${claseTxt}`;
  return claseTxt || tipoTxt;
}

const COLUMNAS_DOCUMENTO = ['fecha', 'tipo', 'tipoFactura', 'razonSocial', 'cuit', 'numero', 'total', 'usuario'];

function textoOGuion(valor) {
  const texto = String(valor || '').trim();
  return texto || '—';
}

function valorColumnaDocumento(doc, col) {
  if (col === 'fecha') return doc && doc.createdAt ? formatDia(doc.createdAt) || '—' : '—';
  if (col === 'tipo') return etiquetaCategoria(doc && doc.tipo, doc && doc.clase) || '—';
  if (col === 'tipoFactura') return doc && doc.tipo === 'factura' && doc.tipoFactura ? String(doc.tipoFactura).toUpperCase() : '—';
  if (col === 'razonSocial') return textoOGuion(doc && doc.razonSocial);
  if (col === 'cuit') return textoOGuion(doc && doc.cuit);
  if (col === 'numero') return textoOGuion(doc && doc.numero);
  if (col === 'total') {
    if (!doc || doc.precio == null) return '—';
    return formatPrecio(doc.precio) + (doc.moneda ? ' ' + doc.moneda : '');
  }
  if (col === 'usuario') return textoOGuion(doc && doc.usuario);
  return '—';
}

function leerFiltrosDocumento(query) {
  const filtros = {};
  COLUMNAS_DOCUMENTO.forEach((col) => {
    const valor = String((query && query[`f_${col}`]) || '').trim().slice(0, 400);
    if (valor) filtros[col] = valor;
  });
  return filtros;
}

function filtrarDocumentos(filas, filtros) {
  return (filas || []).filter((fila) => COLUMNAS_DOCUMENTO.every((col) => {
    if (!filtros[col]) return true;
    return fold(valorColumnaDocumento(fila, col)) === fold(filtros[col]);
  }));
}

function valoresFiltroDocumento(filas, filtros) {
  const valores = {};
  COLUMNAS_DOCUMENTO.forEach((col) => {
    const otros = { ...filtros };
    delete otros[col];
    const base = filtrarDocumentos(filas, otros);
    const vistos = new Map();
    base.forEach((fila) => {
      const texto = valorColumnaDocumento(fila, col);
      const clave = fold(texto);
      if (!vistos.has(clave)) vistos.set(clave, texto);
    });
    if (filtros[col] && !vistos.has(fold(filtros[col]))) vistos.set(fold(filtros[col]), filtros[col]);
    valores[col] = [...vistos.values()].sort((a, b) => {
      if (col === 'fecha') {
        const partes = (texto) => String(texto).split('/').reverse().join('');
        const cmp = partes(a).localeCompare(partes(b));
        if (cmp) return cmp;
      }
      if (col === 'total') {
        const numero = (texto) => Number(String(texto).replace(/[^\d,-]/g, '').replace(/\./g, '').replace(',', '.'));
        const na = numero(a);
        const nb = numero(b);
        if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
      }
      return String(a).localeCompare(String(b), 'es', { sensitivity: 'base', numeric: true });
    });
  });
  return valores;
}

function compararDocumentos(col, dir) {
  const signo = dir === 'asc' ? 1 : -1;
  return (a, b) => {
    if (col === 'fecha') {
      const va = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const vb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return (va - vb) * signo;
    }
    if (col === 'total') {
      const va = a.precio == null ? null : Number(a.precio);
      const vb = b.precio == null ? null : Number(b.precio);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      return (va - vb) * signo;
    }
    return valorColumnaDocumento(a, col).localeCompare(valorColumnaDocumento(b, col), 'es', { sensitivity: 'base', numeric: true }) * signo;
  };
}

function puedeVerCaptura(user, doc) {
  if (!user || !doc) return false;
  if (user.nivel === 'administrador') return true;
  const nav = require('./navVisibilidad').navDe(user);
  if (nav.administracion && doc.tipo === 'factura') return true;
  if (!user.id) return false;
  const id = String(user.id);
  return String(doc.usuarioId || '') === id || String(doc.subidoPorId || '') === id;
}

function puedeVerRemitoAsignado(user, doc) {
  if (!user || !doc || doc.tipo !== 'remito' || !doc.ordenCargadaId) return false;
  if (user.nivel === 'administrador' || user.nivel === 'supervisor') return true;
  const nav = require('./navVisibilidad').navDe(user);
  if (doc.clase === 'comun' || doc.ordenCargadaTipo === 'entrega') {
    return Boolean(nav.stock || nav.ventas || nav.ordenesVenta || nav.ingenieria);
  }
  if (doc.clase === 'proveedor' || doc.ordenCargadaTipo === 'compra') {
    return Boolean(nav.compras || nav.tercerizacion);
  }
  return false;
}

function puedeVerFacturaAsignada(user, doc) {
  if (!user || !doc || doc.tipo !== 'factura' || doc.clase !== 'proveedores' || !doc.ordenCargadaId) return false;
  if (user.nivel === 'administrador' || user.nivel === 'supervisor') return true;
  const nav = require('./navVisibilidad').navDe(user);
  return Boolean(nav.compras || nav.tercerizacion);
}

function puedeAbrirCaptura(user, doc) {
  return puedeVerCaptura(user, doc) || puedeVerRemitoAsignado(user, doc) || puedeVerFacturaAsignada(user, doc);
}

function puedeAsignarRemito(user, doc) {
  if (!user || !doc || doc.tipo !== 'remito') return false;
  if (user.nivel === 'administrador' || user.nivel === 'supervisor') return true;
  const nav = require('./navVisibilidad').navDe(user);
  if (doc.clase === 'proveedor') return Boolean(nav.compras);
  if (doc.clase === 'comun') return Boolean(nav.stock || nav.ventas || nav.ordenesVenta);
  return false;
}

function puedeAsignarFactura(user, doc) {
  if (!user || !doc || doc.tipo !== 'factura' || doc.clase !== 'proveedores') return false;
  if (user.nivel === 'administrador' || user.nivel === 'supervisor') return true;
  const nav = require('./navVisibilidad').navDe(user);
  return Boolean(nav.compras);
}

function juntarVisibles(filtro, user) {
  if (user && user.nivel === 'administrador') return filtro || {};
  const id = user && user.id ? String(user.id) : '';
  const propio = { $or: [{ usuarioId: id }, { subidoPorId: id }] };
  if (!filtro || !Object.keys(filtro).length) return propio;
  if (filtro.$and) return { $and: filtro.$and.concat([propio]) };
  return { $and: [filtro, propio] };
}

function rutaDe(relativo) {
  const limpio = path.normalize(String(relativo || '')).replace(/^([/\\])+/, '');
  if (!limpio || limpio.split(/[/\\]/).includes('..')) {
    const error = new Error('El archivo no existe.');
    error.status = 404;
    throw error;
  }
  const full = path.resolve(RAIZ, limpio);
  const raiz = RAIZ.endsWith(path.sep) ? RAIZ : RAIZ + path.sep;
  if (full !== RAIZ && !full.startsWith(raiz)) {
    const error = new Error('El archivo no existe.');
    error.status = 404;
    throw error;
  }
  return full;
}

function bordeBlanco(data, width, height, channels) {
  const filaClara = (y) => {
    let suma = 0;
    let oscuros = 0;
    for (let x = 0; x < width; x += 1) {
      const valor = data[(y * width + x) * channels];
      suma += valor;
      if (valor < 228) oscuros += 1;
    }
    return suma / width >= 246 && oscuros <= Math.max(6, Math.round(width * 0.003));
  };
  const columnaClara = (x) => {
    let suma = 0;
    let oscuros = 0;
    for (let y = 0; y < height; y += 1) {
      const valor = data[(y * width + x) * channels];
      suma += valor;
      if (valor < 228) oscuros += 1;
    }
    return suma / height >= 246 && oscuros <= Math.max(6, Math.round(height * 0.003));
  };
  let arriba = 0;
  let abajo = height - 1;
  let izquierda = 0;
  let derecha = width - 1;
  while (arriba < abajo && filaClara(arriba)) arriba += 1;
  while (abajo > arriba && filaClara(abajo)) abajo -= 1;
  while (izquierda < derecha && columnaClara(izquierda)) izquierda += 1;
  while (derecha > izquierda && columnaClara(derecha)) derecha -= 1;
  const margen = Math.max(18, Math.round(Math.min(width, height) * 0.02));
  arriba = Math.max(0, arriba - margen);
  abajo = Math.min(height - 1, abajo + margen);
  izquierda = Math.max(0, izquierda - margen);
  derecha = Math.min(width - 1, derecha + margen);
  if (arriba === 0 && abajo === height - 1 && izquierda === 0 && derecha === width - 1) return null;
  if (derecha - izquierda < 40 || abajo - arriba < 40) return null;
  return { left: izquierda, top: arriba, width: derecha - izquierda + 1, height: abajo - arriba + 1 };
}

async function normalizar(buffer) {
  let base = await sharp(buffer, { failOn: 'none' }).rotate().flatten({ background: BLANCO }).toBuffer();
  try {
    const leida = await sharp(base).raw().toBuffer({ resolveWithObject: true });
    const zona = bordeBlanco(leida.data, leida.info.width, leida.info.height, leida.info.channels);
    if (zona) base = await sharp(base).extract(zona).toBuffer();
  } catch (err) {
    // Si toda la foto es blanca, el recorte no aplica.
  }
  const salida = await sharp(base)
    .resize(ANCHO, ALTO, { fit: 'inside', withoutEnlargement: false })
    .jpeg({ quality: CALIDAD, mozjpeg: true, chromaSubsampling: '4:4:4' })
    .toBuffer();
  const meta = await sharp(salida).metadata();
  return {
    buffer: salida,
    ancho: meta.width || ANCHO,
    alto: meta.height || ALTO,
    peso: salida.length,
  };
}

function nombreArchivo(tipo) {
  const ahora = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const sello = [
    ahora.getFullYear(),
    pad(ahora.getMonth() + 1),
    pad(ahora.getDate()),
    '-',
    pad(ahora.getHours()),
    pad(ahora.getMinutes()),
    pad(ahora.getSeconds()),
  ].join('');
  const azar = crypto.randomBytes(3).toString('hex');
  return path.posix.join(TIPOS[tipo].carpeta, `${sello}-${azar}.jpg`);
}

async function guardarImagen(tipo, buffer) {
  if (!TIPOS[tipo]) {
    const error = new Error('Elegí remito, factura o cheque.');
    error.status = 400;
    throw error;
  }
  if (!buffer || !buffer.length) {
    const error = new Error('Falta la foto.');
    error.status = 400;
    throw error;
  }
  let imagen;
  try {
    imagen = await normalizar(buffer);
  } catch (err) {
    const error = new Error('La foto no se pudo leer.');
    error.status = 400;
    throw error;
  }
  const relativo = nombreArchivo(tipo);
  const destino = rutaDe(relativo);
  await fs.promises.mkdir(path.dirname(destino), { recursive: true });
  await fs.promises.writeFile(destino, imagen.buffer);
  return { ...imagen, archivo: relativo };
}

function cuitDe(valor) {
  const digitos = String(valor || '').replace(/\D/g, '');
  if (digitos.length === 11) return `${digitos.slice(0, 2)}-${digitos.slice(2, 10)}-${digitos.slice(10)}`;
  if (digitos.length >= 7 && digitos.length <= 8) return digitos;
  return '';
}

function fechaFacturaDe(valor) {
  const texto = String(valor || '').trim();
  const iso = texto.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  const ar = texto.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/);
  if (!ar) return '';
  const dia = Number(ar[1]);
  const mes = Number(ar[2]);
  let anio = Number(ar[3]);
  if (anio < 100) anio += 2000;
  if (dia < 1 || dia > 31 || mes < 1 || mes > 12 || anio < 2000) return '';
  return `${String(dia).padStart(2, '0')}/${String(mes).padStart(2, '0')}/${anio}`;
}

function textoCorto(valor, max) {
  return String(valor || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function alicuotaDe(valor) {
  if (valor == null || valor === '') return null;
  const n = Number(String(valor).replace('%', '').replace(',', '.').trim());
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return Math.round(n * 100) / 100;
}

function alicuotaRegistrada(valor) {
  const n = alicuotaDe(valor);
  if (n == null) return null;
  const hallada = IVA_OPCIONES.find((opcion) => Math.abs(opcion - n) < 0.05);
  return hallada == null ? n : hallada;
}

function ivasDe(leido, alicuota, iva) {
  const mapa = new Map();
  const lista = Array.isArray(leido && leido.ivas) ? leido.ivas : [];
  lista.forEach((item) => {
    const tasa = alicuotaRegistrada(item && (item.alicuota != null ? item.alicuota : (item.porcentaje != null ? item.porcentaje : item.alicuotaIva)));
    const importe = precioDe(item && (item.importe != null ? item.importe : (item.iva != null ? item.iva : item.monto)));
    if (tasa == null || importe == null) return;
    const previo = mapa.get(tasa) || { alicuota: tasa, neto: null, importe: 0 };
    previo.importe = Math.round((previo.importe + importe) * 100) / 100;
    const neto = precioDe(item && (item.neto != null ? item.neto : item.netoSinIva));
    if (neto != null) previo.neto = Math.round(((previo.neto || 0) + neto) * 100) / 100;
    mapa.set(tasa, previo);
  });
  if (!mapa.size) {
    const tasa = alicuotaRegistrada(alicuota);
    const importe = precioDe(iva);
    if (tasa != null && importe != null) mapa.set(tasa, { alicuota: tasa, neto: null, importe });
  }
  return [...mapa.values()].sort((a, b) => a.alicuota - b.alicuota);
}

function ivaDeLista(ivas) {
  if (!Array.isArray(ivas) || !ivas.length) return null;
  return Math.round(ivas.reduce((suma, item) => suma + (Number(item && item.importe) || 0), 0) * 100) / 100;
}

function alicuotaUnicaDe(neto, iva) {
  if (neto == null || iva == null || !Number(neto)) return null;
  const tasa = Math.round((Number(iva) / Number(neto)) * 10000) / 100;
  return IVA_OPCIONES.find((opcion) => Math.abs(opcion - tasa) < 0.15) ?? null;
}

function importeIvaAlicuota(doc, alicuota) {
  const lista = Array.isArray(doc && doc.ivas) ? doc.ivas : [];
  const hallado = lista.find((item) => Number(item && item.alicuota) === Number(alicuota));
  if (hallado && hallado.importe != null) return hallado.importe;
  if (lista.length) return null;
  if (doc && Number(doc.alicuotaIva) === Number(alicuota) && doc.iva != null) return doc.iva;
  const unica = alicuotaUnicaDe(doc && (doc.neto != null ? doc.neto : doc.precioNeto), doc && doc.iva);
  if (unica != null && Number(unica) === Number(alicuota) && doc.iva != null) return doc.iva;
  return null;
}

function condicionIvaDe(valor) {
  const texto = textoCorto(valor, 60);
  const plano = fold(texto);
  if (!plano) return '';
  if (plano.includes('monotrib')) return 'Monotributo';
  if (plano.includes('exento')) return 'Exento';
  if (plano.includes('consumidor final')) return 'Consumidor Final';
  if (plano.includes('responsable inscripto') || plano.includes('resp inscripto') || plano.includes('resp. inscripto')) return 'Responsable Inscripto';
  return texto;
}

function jurisdiccionDe(valor) {
  const texto = textoCorto(valor, 40);
  if (!texto) return '';
  const plano = fold(texto).replace(/[^a-z0-9]+/g, ' ').trim();
  if (/\b(bs as|bsas|buenos aires|902)\b/.test(plano)) return 'Buenos Aires';
  if (/\b(caba|capital federal|901)\b/.test(plano)) return 'CABA';
  if (/\b(santa fe|921)\b/.test(plano)) return 'Santa Fe';
  if (/\b(cordoba|904)\b/.test(plano)) return 'Córdoba';
  return texto;
}

const CUIT_EMPRESA = '20227156547';

function esEmpresaPropia(nombre) {
  const plano = fold(nombre);
  if (!plano) return false;
  if (plano.includes('ec-ingenieria') || plano.includes('ec ingenieria')) return true;
  const compacto = plano.replace(/[^a-z0-9]+/g, '');
  const coria = compacto.includes('coria');
  const eggel = compacto.includes('eggel') || compacto.includes('egel') || compacto.includes('eggei');
  return coria && eggel;
}

function corregirLecturaEmpresa(lectura, tipo) {
  if (!lectura || typeof lectura !== 'object') return lectura;
  const salida = { ...lectura };
  if (String(salida.cuit || '').replace(/\D/g, '') === CUIT_EMPRESA) salida.cuit = '';
  if (esEmpresaPropia(salida.razonSocial)) {
    if (tipo === 'remito' && salida.cliente && !esEmpresaPropia(salida.cliente)) salida.razonSocial = salida.cliente;
    else salida.razonSocial = '';
  }
  return salida;
}

function avisoDocumentoExiste(tipo) {
  if (tipo === 'remito') return 'Ese remito ya existe.';
  if (tipo === 'cheque') return 'Ese cheque ya existe.';
  return 'Esa factura ya existe.';
}

async function documentoYaCargado(tipo, lectura) {
  const clave = claveDe(lectura && lectura.cuit, lectura && lectura.numero);
  if (!tipo || !clave) return false;
  const docs = await Captura.find({ tipo }).select('cuit numero').lean();
  return docs.some((doc) => claveDe(doc.cuit, doc.numero) === clave);
}

async function asegurarDocumentoNuevo(tipo, lectura) {
  if (!(await documentoYaCargado(tipo, lectura))) return;
  const error = new Error(avisoDocumentoExiste(tipo));
  error.status = 400;
  throw error;
}

function itemsDe(valor) {
  if (!Array.isArray(valor)) return [];
  return valor.slice(0, 8).map((item) => ({
    descripcion: String((item && (item.descripcion || item.detalle)) || '').replace(/\s+/g, ' ').trim().slice(0, 120),
    cantidad: precioDe(item && item.cantidad),
    precio: precioDe(item && (item.precio != null ? item.precio : item.precioUnitario)),
  })).filter((item) => item.descripcion || item.precio != null);
}

function codigoOrden(valor) {
  const texto = String(valor || '').toUpperCase();
  const compacto = texto.replace(/\s+/g, '');
  const conP = compacto.match(/P\d{3,6}/);
  if (conP) return `P${conP[0].slice(1).padStart(5, '0')}`;
  const conOc = texto.match(/(?:ORDEN\s*DE\s*COMPRA|O\.?\s*C\.?)\s*[:#-]?\s*(\d{3,6})\b/);
  if (conOc) return `P${conOc[1].padStart(5, '0')}`;
  const solo = compacto.match(/^\d{3,6}$/);
  if (solo) return `P${solo[0].padStart(5, '0')}`;
  return '';
}

function codigoEntrega(valor) {
  const texto = String(valor || '').toUpperCase();
  const compacto = texto.replace(/\s+/g, '');
  const venta = compacto.match(/S\d{4,6}/);
  if (venta) return `S${venta[0].slice(1).padStart(5, '0')}`;
  const entrega = compacto.match(/\bE\d{4,6}\b/) || compacto.match(/E\d{5}/);
  if (entrega) return `E${String(entrega[0]).slice(1).padStart(5, '0')}`;
  const dicha = texto.match(/(?:ORDEN\s*DE\s*ENTREGA|ORDEN\s*DE\s*VENTA|O\.?\s*E\.?)\s*[:#-]?\s*([SE]?\d{4,6})\b/);
  if (dicha) return codigoEntrega(dicha[1]);
  return '';
}

function ordenVentaLeida(leido) {
  if (!leido || typeof leido !== 'object') return codigoEntrega(leido);
  return codigoEntrega(leido.ordenEntrega || leido.orden_entrega)
    || codigoEntrega(leido.ordenVenta || leido.orden_venta)
    || codigoEntrega(leido.orden)
    || codigoEntrega(leido.ordenCompra || leido.orden_compra)
    || codigoEntrega(JSON.stringify(leido));
}

function numerosOrden(codigo) {
  const digitos = String(codigo || '').replace(/\D/g, '');
  if (!digitos) return [];
  return [...new Set([`P${digitos.padStart(5, '0')}`, `P${digitos}`, String(codigo || '').toUpperCase()])];
}

function casiIgualImporte(a, b) {
  return a != null && b != null && Math.abs(a - b) < 0.021;
}

function unicosImportes(valores) {
  const salida = [];
  (valores || []).forEach((valor) => {
    if (valor == null) return;
    if (!salida.some((visto) => casiIgualImporte(visto, valor))) salida.push(valor);
  });
  return salida;
}

function subconjuntosImportes(lista) {
  const salida = [];
  const total = 1 << lista.length;
  for (let mascara = 1; mascara < total; mascara += 1) {
    const sub = [];
    for (let i = 0; i < lista.length; i += 1) {
      if (mascara & (1 << i)) sub.push(lista[i]);
    }
    salida.push(sub);
  }
  return salida;
}

function netoDe(leido) {
  return precioDe(leido && (
    leido.netoSinIva != null ? leido.netoSinIva
      : (leido.totalNetoSinIva != null ? leido.totalNetoSinIva : leido.neto)
  ));
}

function importesFactura(doc) {
  const iva = doc && doc.iva == null ? null : precioDe(doc && doc.iva);
  let otrosImpuestos = doc && doc.otrosImpuestos == null ? null : precioDe(doc && doc.otrosImpuestos);
  let neto = doc && doc.neto == null ? null : precioDe(doc && doc.neto);
  let total = doc && doc.precio == null ? null : precioDe(doc && doc.precio);
  if (neto == null && total != null && iva != null && otrosImpuestos != null) {
    const calculado = Math.round((total - iva - otrosImpuestos) * 100) / 100;
    if (calculado >= 0) neto = calculado;
  }
  if (neto != null && iva != null && total != null) {
    const resto = Math.round((total - neto - iva) * 100) / 100;
    if (resto >= 0) otrosImpuestos = resto;
  } else if (neto != null && iva != null && otrosImpuestos != null) {
    total = Math.round((neto + iva + otrosImpuestos) * 100) / 100;
  }
  return { neto, iva, otrosImpuestos, total };
}

function otrosImpuestosDe(leido) {
  const precio = precioDe(leido && (leido.precio != null ? leido.precio : leido.importe));
  const iva = precioDe(leido && leido.iva);
  const neto = netoDe(leido);
  if (precio != null && iva != null && neto != null) {
    const resto = Math.round((precio - iva - neto) * 100) / 100;
    if (resto >= 0 && resto <= precio) return resto;
  }
  const unicos = unicosImportes([
    precioDe(leido && (leido.impuestosInternos != null ? leido.impuestosInternos : leido.impuestos_internos)),
    precioDe(leido && (leido.otrosImpuestos != null ? leido.otrosImpuestos : leido.otros_impuestos)),
    precioDe(leido && leido.percepciones),
    precioDe(leido && (
      leido.otrosImpuestosNacionales != null ? leido.otrosImpuestosNacionales
        : (leido.otrosTributos != null ? leido.otrosTributos : leido.importeTotalOtrosTributos)
    )),
  ]);
  if (!unicos.length) return null;
  if (unicos.length === 1) return unicos[0];

  let totalDetectado = null;
  let cubiertos = [];
  unicos.forEach((candidato) => {
    const resto = unicos.filter((valor) => !casiIgualImporte(valor, candidato));
    subconjuntosImportes(resto).forEach((sub) => {
      if (sub.length < 2) return;
      const suma = Math.round(sub.reduce((acc, valor) => acc + valor, 0) * 100) / 100;
      if (!casiIgualImporte(candidato, suma)) return;
      if (totalDetectado == null || candidato > totalDetectado) {
        totalDetectado = candidato;
        cubiertos = sub;
      }
    });
  });
  if (totalDetectado != null) {
    const extras = unicos.filter((valor) => (
      !casiIgualImporte(valor, totalDetectado)
      && !cubiertos.some((parte) => casiIgualImporte(parte, valor))
    ));
    return Math.round((totalDetectado + extras.reduce((acc, valor) => acc + valor, 0)) * 100) / 100;
  }
  return Math.round(unicos.reduce((acc, valor) => acc + valor, 0) * 100) / 100;
}

function precioDe(valor) {
  if (valor == null || valor === '') return null;
  if (typeof valor === 'number' && Number.isFinite(valor) && valor >= 0 && valor <= 1e12) {
    return Math.round(valor * 100) / 100;
  }
  let limpio = String(valor).trim().replace(/\s/g, '').replace(/[^\d,.-]/g, '');
  if (!limpio) return null;
  if (limpio.includes(',') && limpio.includes('.')) limpio = limpio.replace(/\./g, '').replace(',', '.');
  else if (limpio.includes(',')) limpio = limpio.replace(',', '.');
  const n = Number(limpio);
  if (!Number.isFinite(n) || n < 0 || n > 1e12) return null;
  return Math.round(n * 100) / 100;
}

function jsonDe(texto) {
  const crudo = String(texto || '').trim();
  const inicio = crudo.indexOf('{');
  const fin = crudo.lastIndexOf('}');
  if (inicio < 0 || fin <= inicio) return null;
  try {
    return JSON.parse(crudo.slice(inicio, fin + 1));
  } catch (err) {
    return null;
  }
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

async function imagenParaLectura(buffer) {
  try {
    return await sharp(buffer, { failOn: 'none' })
      .rotate()
      .resize(1600, 2200, { fit: 'inside', withoutEnlargement: false })
      .jpeg({ quality: 85, mozjpeg: true })
      .toBuffer();
  } catch (err) {
    return buffer;
  }
}

async function leerReciboAdelanto(buffer) {
  const clave = String(process.env.XAI_API_KEY || '').trim();
  if (!clave) {
    return { persona: '', monto: null, error: 'Falta la clave de Grok. Se carga en API SPmovil.' };
  }
  const modelo = String(process.env.XAI_MODEL || 'grok-4.7').trim() || 'grok-4.7';
  const paraLeer = await imagenParaLectura(buffer);
  const pedido = {
    model: modelo,
    reasoning: { effort: /^grok-4\.3(?:-|$)/i.test(modelo) ? 'none' : 'low' },
    max_output_tokens: 300,
    input: [{
      role: 'user',
      content: [
        {
          type: 'input_image',
          image_url: `data:image/jpeg;base64,${paraLeer.toString('base64')}`,
          detail: 'high',
        },
        {
          type: 'input_text',
          text: [
            'Leé este recibo de adelanto.',
            'Respondé solo un JSON con las claves persona y monto.',
            'persona es el nombre de la persona a la que se le asignó o entregó el adelanto.',
            'monto es el importe, número con punto decimal y sin separador de miles.',
            'En tickets argentinos el punto separa miles y la coma los decimales: 189005,11 es 189005.11. No omitas dígitos.',
            'Si un dato no está, dejalo vacío o null. No inventes.',
          ].join(' '),
        },
      ],
    }],
  };
  const controlador = new AbortController();
  const timer = setTimeout(() => controlador.abort(), 90000);
  try {
    const res = await fetch('https://api.grok.com/v1/responses', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${clave}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(pedido),
      signal: controlador.signal,
    });
    const crudo = await res.text();
    let data = null;
    try { data = crudo ? JSON.parse(crudo) : null; } catch (err) { data = null; }
    await sumarUso(data);
    if (!res.ok) {
      return { persona: '', monto: null, error: 'No se pudo leer el recibo.' };
    }
    const leido = jsonDe(textoRespuesta(data)) || {};
    return {
      persona: String(leido.persona || leido.nombre || '').replace(/\s+/g, ' ').trim().slice(0, 80),
      monto: precioDe(leido.monto != null ? leido.monto : leido.precio),
      error: '',
    };
  } catch (err) {
    return { persona: '', monto: null, error: 'No se pudo leer el recibo.' };
  } finally {
    clearTimeout(timer);
  }
}

function promptLectura(tipo) {
  if (tipo === 'remito') {
    return [
      'Leé este remito argentino.',
      'Respondé solo un JSON con las claves razonSocial, cliente, cuit, numero, ordenCompra, ordenEntrega, items, precio y moneda.',
      'razonSocial es la otra empresa del remito, no Eggel & Coria Ingeniería ni EC-INGENIERIA. Esa es nuestra empresa. Si el remito lo emitimos nosotros, razonSocial es el cliente o destinatario. Si lo emite un proveedor, razonSocial es el proveedor. El nombre puede venir abreviado, por ejemplo Serv. por Servicios o S.R.L. Leelo como está impreso.',
      'cliente es el destinatario o cliente del remito, si figura. Si no está, vacío.',
      'cuit es el CUIT de esa otra empresa, con guiones. No uses el CUIT ni el CUIL 20-22715654-7 de Eggel & Coria o EC-INGENIERIA.',
      'numero es el número de remito completo, con punto de venta y ceros si figuran.',
      'ordenCompra es el número de orden de compra si está impreso, como P01234, OC 1401 u Orden de Compra: 1401. Si solo figura el número de compra, devolvé ese número. Si no está, vacío. No uses el número del remito.',
      'ordenEntrega es la orden anotada en el remito. El formato es siempre S y 5 dígitos, por ejemplo S00802. Buscala en todo el remito, aunque diga orden, pedido o referencia. Devolvé exactamente S00802. Si no está, vacío. No uses el número del remito.',
      'items es una lista de hasta 8 renglones de productos, cada uno con descripcion, cantidad y precio unitario si figura. Si no se leen, una lista vacía.',
      'precio es el total si está impreso, número con punto decimal y sin separador de miles. Si el remito no trae total, null.',
      'moneda es ARS, USD u otra que figure. Si no se lee, usá ARS.',
      'Si un dato no está en la imagen, dejalo vacío o null. No inventes.',
    ].join(' ');
  }
  if (tipo === 'cheque') {
    return [
      'Leé este cheque argentino.',
      'Respondé solo un JSON con las claves razonSocial, cuit, numero, precio y moneda.',
      'razonSocial es el banco o quien libra el cheque, el nombre que figure arriba.',
      'cuit es el CUIT del librador si está impreso, con guiones. Si no está, vacío.',
      'numero es el número del cheque.',
      'precio es el importe, número con punto decimal y sin separador de miles.',
      'En tickets argentinos el punto separa miles y la coma los decimales: 189005,11 es 189005.11. No omitas dígitos.',
      'moneda es ARS, USD u otra que figure. Si no se lee, usá ARS.',
      'Si un dato no está en la imagen, dejalo vacío o null. No inventes.',
    ].join(' ');
  }
  return [
    'Leé esta factura o tique argentino.',
    'Respondé solo un JSON con las claves fechaFactura, tipoComprobante, razonSocial, cuit, numero, tipoFactura, condicionIva, ordenCompra, items, precio, netoSinIva, alicuotaIva, iva, ivas, jurisdiccionIibb, percepcionIibb, percepcionIva, impuestosInternos, otrosImpuestos, otrosImpuestosNacionales, percepciones y moneda.',
    'fechaFactura es la fecha de la factura, día/mes/año, como 26/12/2026. Si no se lee, vacío.',
    'tipoComprobante es el tipo impreso, como Factura A, Nota de Crédito B o Tique Factura A. Si no se lee, vacío.',
    'tipoFactura es la letra grande del comprobante: A, B, C, E, M o T. En facturas y tiques argentinos esa letra está siempre en grande, arriba. Devolvé solo la letra. Si no se lee, vacío.',
    'condicionIva es la condición frente al IVA del emisor, como Responsable Inscripto, Monotributo, Exento o Consumidor Final. Si no figura, vacío.',
    'ivas es una lista con cada IVA que figure en la factura. Cada elemento tiene alicuota, neto e importe. alicuota es 0, 2.5, 10.5, 21 o 27. neto es la base de esa alícuota si figura, si no null. importe es el IVA de esa alícuota. Buscá todas: una misma factura puede tener 2 o más IVA, por ejemplo 21 y 10.5. No juntes alícuotas distintas en un solo renglón. Si hay una sola, igual devolvé la lista con ese único IVA. Si no figura ninguno, una lista vacía.',
    'alicuotaIva es el porcentaje de IVA si hay una sola alícuota. Si hay varias, null. Si no figura, null.',
    'jurisdiccionIibb es la jurisdicción de la percepción de ingresos brutos. Si dice IIBB BS. AS, IIBB Buenos Aires o 902, devolvé Buenos Aires. Si dice otra provincia junto a IIBB, devolvé esa provincia. Si no figura, vacío.',
    'percepcionIibb es solo la percepción de ingresos brutos. Número con punto decimal. Si no figura, null.',
    'percepcionIva es solo la percepción de IVA. Número con punto decimal. Si no figura, null.',
    'razonSocial es quien emite la factura, el nombre del comercio o empresa de arriba. El nombre puede venir abreviado, por ejemplo Serv. por Servicios o S.R.L. Leelo como está impreso. No uses Eggel & Coria Ingeniería ni EC-INGENIERIA: esa es nuestra empresa y suele figurar como cliente.',
    'cuit es el CUIT del emisor, con guiones. No uses el CUIT del cliente. No uses el CUIT ni el CUIL 20-22715654-7 de Eggel & Coria o EC-INGENIERIA.',
    'numero es el comprobante completo, con punto de venta y ceros, como 00004-00152202.',
    'ordenCompra es el número de orden de compra del cliente si está impreso, como P01234, OC 1401 u Orden de Compra: 1401. Si solo figura el número, devolvé ese número. Si no está, vacío. No uses el número de la factura ni el del remito.',
    'items es una lista de hasta 8 renglones de productos, cada uno con descripcion, cantidad y precio unitario. No pongas subtotales, IVA ni impuestos como renglones. Si no se leen, una lista vacía.',
    'precio es el TOTAL a pagar, número con punto decimal y sin separador de miles.',
    'netoSinIva es el TOTAL NETO SIN IVA o el neto gravado, sin IVA y sin conceptos no gravados. Si no figura, null.',
    'La suma de netoSinIva, iva y los otros impuestos o conceptos no gravados tiene que dar el precio total. Si no da, hay un importe duplicado: no sumes otra vez un total que ya incluye sus renglones.',
    'iva es el importe total de IVA del comprobante, número con punto decimal y sin separador de miles. Si hay varios IVA, sumalos. Esa suma tiene que coincidir con la suma de los importes de ivas. Si figura ALICUOTA con un importe, ese importe es el IVA de esa alícuota. Si el pie dice IVA contenido, usá ese importe. Si no figura, null.',
    'impuestosInternos es el renglón impuestos internos o impuesto interno a nivel item. Número con punto decimal y sin separador de miles. Si no figura, null.',
    'otrosImpuestos es solo el renglón otros impuestos. No pongas ahí el IVA, los impuestos internos, el pie ni el importe total de otros tributos. Si no figura, null.',
    'otrosImpuestosNacionales es el total impreso de otros impuestos nacionales indirectos o el importe total otros tributos. Si no figura, null.',
    'percepciones es solo percepciones. No copies ahí impuestos internos, otros impuestos ni el total de otros tributos. Si no figuran, null.',
    'No omitas dígitos en IVA ni en impuestos.',
    'En tickets argentinos el punto separa miles y la coma los decimales: 189005,11 es 189005.11. No omitas dígitos.',
    'moneda es ARS, USD u otra que figure. Si no se lee, usá ARS.',
    'Si un dato no está en la imagen, dejalo vacío o null. No inventes.',
  ].join(' ');
}

function lecturaErrorVacia(mensaje) {
  return {
    lectura: mensaje === 'sin-clave' ? 'sin-clave' : 'error',
    lecturaError: mensaje === 'sin-clave' ? 'Falta la clave de Grok. Se carga en API SPmovil.' : mensaje,
    razonSocial: '',
    cliente: '',
    cuit: '',
    numero: '',
    tipoFactura: '',
    tipoComprobante: '',
    fechaFactura: '',
    condicionIva: '',
    alicuotaIva: null,
    ivas: [],
    jurisdiccionIibb: '',
    percepcionIibb: null,
    percepcionIva: null,
    ordenCompra: '',
    ordenEntrega: '',
    items: [],
    precio: null,
    neto: null,
    iva: null,
    otrosImpuestos: null,
    moneda: '',
  };
}

async function leerFactura(buffer, tipo) {
  const clase = tipo === 'remito' || tipo === 'cheque' ? tipo : 'factura';
  const clave = String(process.env.XAI_API_KEY || '').trim();
  if (!clave) return lecturaErrorVacia('sin-clave');
  const modelo = String(process.env.XAI_MODEL || 'grok-4.7').trim() || 'grok-4.7';
  const paraLeer = await imagenParaLectura(buffer);
  const pedido = {
    model: modelo,
    reasoning: { effort: /^grok-4\.3(?:-|$)/i.test(modelo) ? 'none' : 'low' },
    max_output_tokens: 1400,
    input: [{
      role: 'user',
      content: [
        {
          type: 'input_image',
          image_url: `data:image/jpeg;base64,${paraLeer.toString('base64')}`,
          detail: 'high',
        },
        {
          type: 'input_text',
          text: promptLectura(clase),
        },
      ],
    }],
  };
  const controlador = new AbortController();
  const timer = setTimeout(() => controlador.abort(), 90000);
  try {
    const res = await fetch('https://api.grok.com/v1/responses', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${clave}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(pedido),
      signal: controlador.signal,
    });
    const crudo = await res.text();
    let data = null;
    try { data = crudo ? JSON.parse(crudo) : null; } catch (err) { data = null; }
    await sumarUso(data);
    if (!res.ok) {
      const error = data && data.error;
      const detalle = (error && typeof error === 'object' && (error.message || error.code))
        || (typeof error === 'string' && error)
        || (data && data.message)
        || crudo;
      return lecturaErrorVacia(String(detalle || `No se pudo leer el documento (${res.status}).`).replace(/\s+/g, ' ').trim().slice(0, 240));
    }
    const leido = jsonDe(textoRespuesta(data)) || {};
    const leida = corregirLecturaEmpresa({
      lectura: 'leida',
      lecturaError: '',
      razonSocial: String(leido.razonSocial || leido.razon_social || leido.banco || '').replace(/\s+/g, ' ').trim().slice(0, 160),
      cliente: clase === 'remito' ? String(leido.cliente || leido.destinatario || '').replace(/\s+/g, ' ').trim().slice(0, 160) : '',
      cuit: cuitDe(leido.cuit),
      numero: String(leido.numero || leido.numeroFactura || leido.numeroCheque || leido.numeroRemito || '').replace(/\s+/g, ' ').trim().slice(0, 40),
      tipoFactura: clase === 'factura' ? tipoFacturaDe(leido.tipoFactura || leido.tipo_factura || leido.letra) : '',
      tipoComprobante: clase === 'factura' ? textoCorto(leido.tipoComprobante || leido.tipo_comprobante, 40) : '',
      fechaFactura: clase === 'factura' ? fechaFacturaDe(leido.fechaFactura || leido.fecha || leido.fecha_factura) : '',
      condicionIva: clase === 'factura' ? condicionIvaDe(leido.condicionIva || leido.condicion_iva) : '',
      alicuotaIva: clase === 'factura' ? alicuotaRegistrada(leido.alicuotaIva != null ? leido.alicuotaIva : (leido.alicuota != null ? leido.alicuota : leido.porcentajeIva)) : null,
      ivas: clase === 'factura' ? ivasDe(leido, leido.alicuotaIva != null ? leido.alicuotaIva : (leido.alicuota != null ? leido.alicuota : leido.porcentajeIva), leido.iva) : [],
      jurisdiccionIibb: clase === 'factura' ? jurisdiccionDe(leido.jurisdiccionIibb || leido.jurisdiccion) : '',
      percepcionIibb: clase === 'factura' ? precioDe(leido.percepcionIibb != null ? leido.percepcionIibb : leido.percIibb) : null,
      percepcionIva: clase === 'factura' ? precioDe(leido.percepcionIva != null ? leido.percepcionIva : leido.percIva) : null,
      ordenCompra: clase === 'cheque' ? '' : codigoOrden(leido.ordenCompra || leido.orden_compra),
      ordenEntrega: clase === 'remito' ? ordenVentaLeida(leido) : '',
      items: clase === 'cheque' ? [] : itemsDe(leido.items),
      precio: precioDe(leido.precio != null ? leido.precio : leido.importe),
      neto: clase === 'factura' ? netoDe(leido) : null,
      iva: clase === 'factura' ? precioDe(leido.iva) : null,
      otrosImpuestos: clase === 'factura' ? otrosImpuestosDe(leido) : null,
      moneda: String(leido.moneda || '').replace(/\s+/g, '').trim().slice(0, 8).toUpperCase(),
    }, clase);
    if (clase !== 'factura') return leida;
    if (leida.ivas && leida.ivas.length) {
      if (leida.iva == null) leida.iva = ivaDeLista(leida.ivas);
      leida.alicuotaIva = leida.ivas.length === 1 ? leida.ivas[0].alicuota : null;
    }
    const importes = importesFactura(leida);
    return {
      ...leida,
      neto: importes.neto,
      iva: importes.iva,
      otrosImpuestos: importes.otrosImpuestos,
      precio: importes.total == null ? leida.precio : importes.total,
    };
  } catch (err) {
    return lecturaErrorVacia(err && err.name === 'AbortError'
      ? 'La lectura del documento tardó demasiado.'
      : String(`No se pudo conectar con Grok. ${err && err.message || ''}`).replace(/\s+/g, ' ').trim().slice(0, 240));
  } finally {
    clearTimeout(timer);
  }
}

function numeroCaja(valor) {
  const n = Number(valor);
  return Number.isFinite(n) ? n : null;
}

function cajaNormalizada(caja) {
  if (!caja || typeof caja !== 'object') return null;
  let x = numeroCaja(caja.x != null ? caja.x : caja.left);
  let y = numeroCaja(caja.y != null ? caja.y : caja.top);
  let ancho = numeroCaja(caja.ancho != null ? caja.ancho : (caja.w != null ? caja.w : caja.width));
  let alto = numeroCaja(caja.alto != null ? caja.alto : (caja.h != null ? caja.h : caja.height));
  if (x == null || y == null) return null;
  if (ancho == null && caja.x2 != null) ancho = numeroCaja(caja.x2) - x;
  if (alto == null && caja.y2 != null) alto = numeroCaja(caja.y2) - y;
  if (ancho == null || alto == null || ancho <= 0 || alto <= 0) return null;
  const escala = [x, y, ancho, alto, x + ancho, y + alto].some((n) => n > 1.5) ? 100 : 1;
  x /= escala;
  y /= escala;
  ancho /= escala;
  alto /= escala;
  if (x < 0) {
    ancho += x;
    x = 0;
  }
  if (y < 0) {
    alto += y;
    y = 0;
  }
  if (x + ancho > 1) ancho = 1 - x;
  if (y + alto > 1) alto = 1 - y;
  if (ancho < 0.08 || alto < 0.08 || (ancho * alto) < 0.035) return null;
  return { x, y, ancho, alto };
}

function solapeCajas(a, b) {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.ancho, b.x + b.ancho);
  const y2 = Math.min(a.y + a.alto, b.y + b.alto);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = (a.ancho * a.alto) + (b.ancho * b.alto) - inter;
  return union > 0 ? inter / union : 0;
}

function cajasUtiles(lista) {
  const cajas = (lista || []).map(cajaNormalizada).filter(Boolean)
    .sort((a, b) => (a.y - b.y) || (a.x - b.x));
  const salida = [];
  cajas.forEach((caja) => {
    const repetida = salida.findIndex((otra) => solapeCajas(caja, otra) > 0.45);
    if (repetida < 0) {
      salida.push(caja);
      return;
    }
    if ((caja.ancho * caja.alto) > (salida[repetida].ancho * salida[repetida].alto)) salida[repetida] = caja;
  });
  return salida.slice(0, 8);
}

async function cajasDeDocumentos(buffer) {
  const clave = String(process.env.XAI_API_KEY || '').trim();
  if (!clave || !buffer || !buffer.length) return [];
  const modelo = String(process.env.XAI_MODEL || 'grok-4.7').trim() || 'grok-4.7';
  const paraLeer = await imagenParaLectura(buffer);
  const pedido = {
    model: modelo,
    reasoning: { effort: /^grok-4\.3(?:-|$)/i.test(modelo) ? 'none' : 'low' },
    max_output_tokens: 500,
    input: [{
      role: 'user',
      content: [
        {
          type: 'input_image',
          image_url: `data:image/jpeg;base64,${paraLeer.toString('base64')}`,
          detail: 'high',
        },
        {
          type: 'input_text',
          text: [
            'Mirá esta foto. Puede haber uno o varios tickets, facturas, remitos o cheques juntos.',
            'Respondé solo un JSON con la clave documentos.',
            'documentos es una lista. Cada elemento tiene x, y, ancho y alto, números de 0 a 1 respecto del ancho y alto de la imagen.',
            'x e y son la esquina superior izquierda. Cada caja tiene que cubrir un comprobante entero, con un poco de margen.',
            'Si hay un solo comprobante, devolvé una lista con esa única caja o una lista vacía.',
            'No partas un mismo ticket en varias cajas. No juntes dos tickets en una sola caja.',
            'Ordená las cajas de arriba hacia abajo y de izquierda a derecha.',
          ].join(' '),
        },
      ],
    }],
  };
  const controlador = new AbortController();
  const timer = setTimeout(() => controlador.abort(), 90000);
  try {
    const res = await fetch('https://api.grok.com/v1/responses', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${clave}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(pedido),
      signal: controlador.signal,
    });
    const crudo = await res.text();
    let data = null;
    try { data = crudo ? JSON.parse(crudo) : null; } catch (err) { data = null; }
    await sumarUso(data);
    if (!res.ok) return [];
    const leido = jsonDe(textoRespuesta(data)) || {};
    return cajasUtiles(leido.documentos || leido.cajas || leido.tickets);
  } catch (err) {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function recortarDocumentos(buffer, cajas) {
  const lista = cajasUtiles(cajas);
  if (!buffer || !buffer.length || lista.length < 2) return [];
  const meta = await sharp(buffer).metadata();
  const ancho = meta.width || 0;
  const alto = meta.height || 0;
  if (ancho < 40 || alto < 40) return [];
  const partes = [];
  for (const caja of lista) {
    const margenX = Math.round(ancho * 0.012);
    const margenY = Math.round(alto * 0.012);
    const left = Math.max(0, Math.round(caja.x * ancho) - margenX);
    const top = Math.max(0, Math.round(caja.y * alto) - margenY);
    const right = Math.min(ancho, Math.round((caja.x + caja.ancho) * ancho) + margenX);
    const bottom = Math.min(alto, Math.round((caja.y + caja.alto) * alto) + margenY);
    const recorteAncho = right - left;
    const recorteAlto = bottom - top;
    if (recorteAncho < 30 || recorteAlto < 30) continue;
    const recorte = await sharp(buffer)
      .extract({ left, top, width: recorteAncho, height: recorteAlto })
      .jpeg({ quality: CALIDAD, mozjpeg: true })
      .toBuffer();
    partes.push({ buffer: recorte, caja });
  }
  return partes.length > 1 ? partes : [];
}

async function separarDocumentos(buffer) {
  const pagina = await normalizar(buffer);
  const cajas = await cajasDeDocumentos(pagina.buffer);
  const partes = await recortarDocumentos(pagina.buffer, cajas);
  if (partes.length > 1) return partes;
  return [{ buffer: pagina.buffer, caja: null }];
}

function textoBusqueda(doc) {
  return fold([
    etiquetaTipo(doc.tipo),
    etiquetaClase(doc.clase),
    etiquetaCategoria(doc.tipo, doc.clase),
    doc.usuario,
    doc.razonSocial,
    doc.cliente,
    doc.cuit,
    doc.numero,
    doc.tipoFactura,
    doc.tipoComprobante,
    doc.fechaFactura,
    doc.condicionIva,
    doc.jurisdiccionIibb,
    doc.patente,
    doc.ordenCompra,
    doc.ordenEntrega,
    doc.ordenCargadaNumero,
    ...(doc.items || []).map((item) => item.descripcion),
    doc.moneda,
  ].filter(Boolean).join(' '));
}

function lecturaVacia() {
  return { lectura: '', lecturaError: '', razonSocial: '', cliente: '', cuit: '', numero: '', tipoFactura: '', tipoComprobante: '', fechaFactura: '', condicionIva: '', alicuotaIva: null, ivas: [], jurisdiccionIibb: '', percepcionIibb: null, percepcionIva: null, ordenCompra: '', ordenEntrega: '', items: [], precio: null, neto: null, iva: null, otrosImpuestos: null, moneda: '' };
}

function juntarLecturas(lecturas) {
  const salida = lecturaVacia();
  const items = [];
  (lecturas || []).forEach((leida) => {
    if (!leida) return;
    if (leida.lectura === 'leida') {
      salida.lectura = 'leida';
      salida.lecturaError = '';
      if (!salida.razonSocial && leida.razonSocial) salida.razonSocial = leida.razonSocial;
      if (!salida.cliente && leida.cliente) salida.cliente = leida.cliente;
      if (!salida.cuit && leida.cuit) salida.cuit = leida.cuit;
      if (!salida.numero && leida.numero) salida.numero = leida.numero;
      if (!salida.tipoFactura && leida.tipoFactura) salida.tipoFactura = leida.tipoFactura;
      if (!salida.tipoComprobante && leida.tipoComprobante) salida.tipoComprobante = leida.tipoComprobante;
      if (!salida.fechaFactura && leida.fechaFactura) salida.fechaFactura = leida.fechaFactura;
      if (!salida.condicionIva && leida.condicionIva) salida.condicionIva = leida.condicionIva;
      if (salida.alicuotaIva == null && leida.alicuotaIva != null) salida.alicuotaIva = leida.alicuotaIva;
      if (leida.ivas && leida.ivas.length > ((salida.ivas && salida.ivas.length) || 0)) salida.ivas = leida.ivas;
      if (!salida.jurisdiccionIibb && leida.jurisdiccionIibb) salida.jurisdiccionIibb = leida.jurisdiccionIibb;
      if (leida.percepcionIibb != null) salida.percepcionIibb = leida.percepcionIibb;
      if (leida.percepcionIva != null) salida.percepcionIva = leida.percepcionIva;
      if (!salida.ordenCompra && leida.ordenCompra) salida.ordenCompra = leida.ordenCompra;
      if (!salida.ordenEntrega && leida.ordenEntrega) salida.ordenEntrega = leida.ordenEntrega;
      if (leida.precio != null) salida.precio = leida.precio;
      if (leida.neto != null) salida.neto = leida.neto;
      if (leida.iva != null) salida.iva = leida.iva;
      if (leida.otrosImpuestos != null) salida.otrosImpuestos = leida.otrosImpuestos;
      if (leida.moneda) salida.moneda = leida.moneda;
      (leida.items || []).forEach((item) => {
        if (items.length < 8) items.push(item);
      });
    } else if (!salida.lectura) {
      salida.lectura = leida.lectura || '';
      salida.lecturaError = leida.lecturaError || '';
    }
  });
  salida.items = items;
  if (salida.ivas && salida.ivas.length) {
    if (salida.iva == null) salida.iva = ivaDeLista(salida.ivas);
    salida.alicuotaIva = salida.ivas.length === 1 ? salida.ivas[0].alicuota : null;
  }
  if (salida.iva != null || salida.neto != null || salida.otrosImpuestos != null) {
    const importes = importesFactura(salida);
    salida.neto = importes.neto;
    salida.iva = importes.iva;
    salida.otrosImpuestos = importes.otrosImpuestos;
    if (importes.total != null) salida.precio = importes.total;
  }
  return salida;
}

async function huellaPagina(buffer) {
  return sharp(buffer).resize(48, 48, { fit: 'fill' }).grayscale().raw().toBuffer();
}

function paginasParecidas(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff += Math.abs(a[i] - b[i]);
  return (diff / a.length) < 10;
}

async function paginaSinCopiaDoble(pagina) {
  const meta = await sharp(pagina.buffer).metadata();
  const ancho = meta.width || 0;
  const alto = meta.height || 0;
  if (alto < Math.round(ancho * 1.7) || alto < 80) return pagina;
  const mitad = Math.round(alto / 2);
  if (Math.abs(alto - (mitad * 2)) > 8) return pagina;
  const arriba = await sharp(pagina.buffer).extract({ left: 0, top: 0, width: ancho, height: mitad }).jpeg({ quality: CALIDAD, mozjpeg: true }).toBuffer();
  const abajo = await sharp(pagina.buffer).extract({ left: 0, top: mitad, width: ancho, height: alto - mitad }).jpeg({ quality: CALIDAD, mozjpeg: true }).toBuffer();
  if (!paginasParecidas(await huellaPagina(arriba), await huellaPagina(abajo))) return pagina;
  const recorte = await sharp(arriba).metadata();
  return {
    buffer: arriba,
    ancho: recorte.width || ancho,
    alto: recorte.height || mitad,
    peso: arriba.length,
  };
}

async function paginasUnicas(paginas) {
  const salida = [];
  const huellas = [];
  for (const pagina of paginas || []) {
    const limpia = await paginaSinCopiaDoble(pagina);
    const huella = await huellaPagina(limpia.buffer);
    if (huellas.some((otra) => paginasParecidas(huella, otra))) continue;
    huellas.push(huella);
    salida.push(limpia);
  }
  return salida;
}

async function apilarPaginas(paginas) {
  const unicas = await paginasUnicas(paginas);
  if (unicas.length === 1) return unicas[0];
  paginas = unicas;
  const metas = [];
  for (const pagina of paginas) metas.push(await sharp(pagina.buffer).metadata());
  const ancho = Math.max(...metas.map((meta) => meta.width || 1));
  const alto = metas.reduce((suma, meta) => suma + (meta.height || 1), 0);
  let top = 0;
  const capas = paginas.map((pagina, indice) => {
    const capa = { input: pagina.buffer, left: 0, top };
    top += metas[indice].height || 1;
    return capa;
  });
  const buffer = await sharp({
    create: { width: ancho, height: alto, channels: 3, background: BLANCO },
  }).composite(capas).jpeg({ quality: CALIDAD, mozjpeg: true, chromaSubsampling: '4:4:4' }).toBuffer();
  return { buffer, ancho, alto, peso: buffer.length };
}

async function guardarImagenLista(tipo, imagen) {
  const relativo = nombreArchivo(tipo);
  const destino = rutaDe(relativo);
  await fs.promises.mkdir(path.dirname(destino), { recursive: true });
  await fs.promises.writeFile(destino, imagen.buffer);
  return { ...imagen, archivo: relativo };
}

async function crearCaptura(tipo, buffer, usuario, clase) {
  return crearCapturaPaginas(tipo, [buffer], usuario, clase);
}

async function leerPaginasCaptura(tipo, paginas) {
  const lista = (paginas || []).filter((pagina) => pagina && pagina.length);
  if (!lista.length) {
    const error = new Error('Falta la foto.');
    error.status = 400;
    throw error;
  }
  const normalizadas = [];
  try {
    for (const pagina of lista) normalizadas.push(await normalizar(pagina));
  } catch (err) {
    const error = new Error('La foto no se pudo leer.');
    error.status = 400;
    throw error;
  }
  const unicas = await paginasUnicas(normalizadas);
  let lectura = lecturaVacia();
  if (tipo === 'factura' || tipo === 'remito' || tipo === 'cheque') {
    const lecturas = [];
    for (const pagina of unicas) lecturas.push(await leerFactura(pagina.buffer, tipo));
    lectura = juntarLecturas(lecturas);
  }
  return lectura;
}

async function crearCapturaPaginas(tipo, paginas, usuario, clase, extra) {
  if (!TIPOS[tipo]) {
    const error = new Error('Elegí remito, factura o cheque.');
    error.status = 400;
    throw error;
  }
  const lista = (paginas || []).filter((pagina) => pagina && pagina.length);
  if (!lista.length) {
    const error = new Error('Falta la foto.');
    error.status = 400;
    throw error;
  }
  const normalizadas = [];
  try {
    for (const pagina of lista) normalizadas.push(await normalizar(pagina));
  } catch (err) {
    const error = new Error('La foto no se pudo leer.');
    error.status = 400;
    throw error;
  }
  const unicas = await paginasUnicas(normalizadas);
  let lectura = extra && extra.lectura ? extra.lectura : lecturaVacia();
  if (!(extra && extra.lectura) && (tipo === 'factura' || tipo === 'remito' || tipo === 'cheque')) {
    const lecturas = [];
    for (const pagina of unicas) lecturas.push(await leerFactura(pagina.buffer, tipo));
    lectura = juntarLecturas(lecturas);
  }
  lectura = corregirLecturaEmpresa(lectura, tipo);
  await asegurarDocumentoNuevo(tipo, lectura);
  const junta = await apilarPaginas(unicas);
  const imagen = await guardarImagenLista(tipo, junta);
  const subio = extra && extra.subio;
  const doc = {
    tipo,
    clase: claseDeTipo(tipo, clase),
    archivo: imagen.archivo,
    ancho: imagen.ancho,
    alto: imagen.alto,
    peso: imagen.peso,
    usuarioId: usuario && usuario.id ? String(usuario.id) : '',
    usuario: usuario && (usuario.nombre || usuario.email) || '',
    subidoPorId: subio && subio.id ? String(subio.id) : '',
    subidoPor: subio && (subio.nombre || subio.email) || '',
    ...lectura,
  };
  if (tipo === 'factura' && !doc.patente && esFacturaCombustible(doc)) doc.patente = await patenteDeUsuario(doc.usuarioId);
  doc.texto = textoBusqueda(doc);
  doc.imagen = imagen.buffer;
  const creado = await Captura.create(doc);
  if (creado.tipo === 'remito') await cargarRemitoDetectado(creado);
  if (creado.tipo === 'factura') await enlazarGastosArca();
  return creado;
}

async function crearReciboAdelanto(paginas, asignado, monto, subio) {
  const lista = (paginas || []).filter((pagina) => pagina && pagina.length);
  if (!lista.length) {
    const error = new Error('Falta la foto.');
    error.status = 400;
    throw error;
  }
  const normalizadas = [];
  for (const pagina of lista) normalizadas.push(await normalizar(pagina));
  const unicas = await paginasUnicas(normalizadas);
  const lecturas = [];
  for (const pagina of unicas) lecturas.push(await leerFactura(pagina.buffer));
  const lectura = corregirLecturaEmpresa(juntarLecturas(lecturas), 'factura');
  await asegurarDocumentoNuevo('factura', lectura);
  const junta = await apilarPaginas(unicas);
  const imagen = await guardarImagenLista('factura', junta);
  const nombre = asignado && (asignado.nombre || asignado.email) || '';
  const doc = {
    tipo: 'factura',
    clase: 'reciboadelanto',
    archivo: imagen.archivo,
    ancho: imagen.ancho,
    alto: imagen.alto,
    peso: imagen.peso,
    usuarioId: asignado && asignado.id ? String(asignado.id) : '',
    usuario: nombre,
    subidoPorId: subio && subio.id ? String(subio.id) : '',
    subidoPor: subio && (subio.nombre || subio.email) || '',
    lectura: lectura.lectura || 'leida',
    lecturaError: lectura.lecturaError || '',
    razonSocial: lectura.razonSocial || '',
    cuit: lectura.cuit || '',
    numero: lectura.numero || '',
    tipoFactura: lectura.tipoFactura || '',
    tipoComprobante: lectura.tipoComprobante || '',
    fechaFactura: lectura.fechaFactura || '',
    condicionIva: lectura.condicionIva || '',
    alicuotaIva: lectura.alicuotaIva == null ? null : lectura.alicuotaIva,
    ivas: lectura.ivas || [],
    jurisdiccionIibb: lectura.jurisdiccionIibb || '',
    percepcionIibb: lectura.percepcionIibb == null ? null : lectura.percepcionIibb,
    percepcionIva: lectura.percepcionIva == null ? null : lectura.percepcionIva,
    ordenCompra: lectura.ordenCompra || '',
    items: lectura.items || [],
    precio: monto,
    neto: lectura.neto == null ? null : lectura.neto,
    iva: lectura.iva == null ? null : lectura.iva,
    otrosImpuestos: lectura.otrosImpuestos == null ? null : lectura.otrosImpuestos,
    moneda: lectura.moneda || 'ARS',
    patente: await patenteDeUsuario(asignado && asignado.id),
  };
  doc.texto = textoBusqueda(doc);
  doc.imagen = imagen.buffer;
  return Captura.create(doc);
}

function tipoFacturaDe(valor) {
  const crudo = String(valor || '').toUpperCase().replace(/\s+/g, ' ').trim();
  if (!crudo) return '';
  const directo = crudo.match(/^(?:FACTURA|TIQUE(?: FACTURA)?|TICKET(?: FACTURA)?|COMPROBANTE)?\s*([ABCEMT])$/);
  if (directo) return directo[1];
  const enTexto = crudo.match(/\b(?:FACTURA|TIQUE|TICKET)\s*([ABCEMT])\b/);
  if (enTexto) return enTexto[1];
  return /^[ABCEMT]$/.test(crudo) ? crudo : '';
}

function patenteDe(valor) {
  return String(valor || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
}

function esFacturaCombustible(doc) {
  const partes = [
    doc && doc.razonSocial,
    doc && doc.texto,
    ...((doc && doc.items) || []).map((item) => item && item.descripcion),
  ];
  const plano = fold(partes.filter(Boolean).join(' '));
  return /\b(nafta|gasoil|diesel|gnc|combustible|combustibles|infinia|quantium|eurodiesel|vpower)\b/.test(plano)
    || /\bgas\s*oil\b/.test(plano)
    || /\beuro\s*diesel\b/.test(plano)
    || /\bv[\s-]*power\b/.test(plano);
}

async function patenteDeUsuario(usuarioId) {
  if (!/^[a-f0-9]{24}$/i.test(String(usuarioId || ''))) return '';
  const user = await User.findById(usuarioId).select('patente').lean();
  return patenteDe(user && user.patente);
}

async function completarPatente(doc) {
  if (!doc || doc.tipo !== 'factura' || doc.patente || !esFacturaCombustible(doc)) return doc;
  const patente = await patenteDeUsuario(doc.usuarioId);
  if (patente) doc.patente = patente;
  return doc;
}

async function patenteAlCambiarUsuario(doc, usuarioNuevo) {
  const actual = patenteDe(doc && doc.patente);
  const anterior = await patenteDeUsuario(doc && doc.usuarioId);
  if (actual && actual !== anterior) return actual;
  return patenteDeUsuario(usuarioNuevo);
}

async function cambiarPatente(id, patente) {
  const doc = await Captura.findById(id);
  if (!doc || doc.tipo !== 'factura') return false;
  doc.patente = patenteDe(patente);
  doc.texto = textoBusqueda(doc);
  await doc.save();
  return true;
}

function textoCampo(valor, max) {
  return String(valor || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function importeCampo(valor) {
  const crudo = String(valor == null ? '' : valor).trim();
  if (!crudo || crudo === '—') return { ok: true, valor: null };
  const numero = precioDe(crudo);
  if (numero == null) return { ok: false };
  return { ok: true, valor: numero };
}

async function guardarDatos(id, body, usuario) {
  const doc = await Captura.findById(id);
  if (!doc) return { ok: false, error: 'Ese documento no existe.' };
  const datos = body || {};
  const claseAntes = doc.clase;
  if (datos.razonSocial != null) doc.razonSocial = textoCampo(datos.razonSocial, 160);
  if (datos.cuit != null) {
    const crudo = String(datos.cuit || '').trim();
    if (!crudo || crudo === '—') doc.cuit = '';
    else {
      const cuit = cuitDe(crudo);
      if (!cuit) return { ok: false, error: 'El CUIT tiene que tener 11 números, o el DNI 7 u 8.' };
      doc.cuit = cuit;
    }
  }
  if (datos.numero != null) doc.numero = textoCampo(datos.numero, 40);
  if (datos.tipoFactura != null) doc.tipoFactura = tipoFacturaDe(datos.tipoFactura);
  if (datos.tipoComprobante != null) doc.tipoComprobante = textoCampo(datos.tipoComprobante, 40);
  if (datos.fechaFactura != null) {
    const fecha = String(datos.fechaFactura || '').trim();
    if (fecha && fecha !== '—' && !fechaFacturaDe(fecha)) return { ok: false, error: 'La fecha de la factura no es válida.' };
    doc.fechaFactura = fechaFacturaDe(fecha);
  }
  if (datos.condicionIva != null) doc.condicionIva = condicionIvaDe(datos.condicionIva);
  if (datos.jurisdiccionIibb != null) doc.jurisdiccionIibb = jurisdiccionDe(datos.jurisdiccionIibb);
  if (datos.cliente != null) doc.cliente = textoCampo(datos.cliente, 160);
  if (datos.ordenCompra != null) doc.ordenCompra = textoCampo(datos.ordenCompra, 40);
  if (datos.ordenEntrega != null) doc.ordenEntrega = textoCampo(datos.ordenEntrega, 40);
  if (doc.tipo === 'factura') {
    const neto = importeCampo(datos.neto);
    const iva = importeCampo(datos.iva);
    const otros = importeCampo(datos.otrosImpuestos);
    const total = importeCampo(datos.precio);
    const percIibb = importeCampo(datos.percepcionIibb);
    const percIva = importeCampo(datos.percepcionIva);
    if (!neto.ok || !iva.ok || !otros.ok || !total.ok || !percIibb.ok || !percIva.ok) return { ok: false, error: 'Hay un importe que no es válido.' };
    if (datos.alicuotaIva != null) {
      const alicuota = String(datos.alicuotaIva || '').trim();
      if (alicuota && alicuota !== '—' && alicuotaDe(alicuota) == null) return { ok: false, error: 'El porcentaje de IVA no es válido.' };
      doc.alicuotaIva = alicuotaDe(alicuota);
    }
    doc.neto = neto.valor;
    doc.iva = iva.valor;
    if (datos.percepcionIibb != null) doc.percepcionIibb = percIibb.valor;
    if (datos.percepcionIva != null) doc.percepcionIva = percIva.valor;
    doc.otrosImpuestos = otros.valor;
    if (datos.percepcionIibb != null || datos.percepcionIva != null) {
      doc.otrosImpuestos = Math.round(((doc.percepcionIibb || 0) + (doc.percepcionIva || 0)) * 100) / 100;
    }
    doc.precio = total.valor;
    if (doc.neto != null && doc.iva != null && doc.otrosImpuestos != null) {
      doc.precio = Math.round((doc.neto + doc.iva + doc.otrosImpuestos) * 100) / 100;
    } else {
      const importes = importesFactura(doc);
      doc.neto = importes.neto;
      doc.iva = importes.iva;
      doc.otrosImpuestos = importes.otrosImpuestos;
      if (importes.total != null) doc.precio = importes.total;
    }
    if (datos.patente != null) doc.patente = patenteDe(datos.patente);
    if (datos.clase) {
      const nueva = claseDeTipo('factura', datos.clase);
      if (!nueva) return { ok: false, error: 'Elegí una clasificación.' };
      doc.clase = nueva;
    }
  } else if (datos.precio != null) {
    const total = importeCampo(datos.precio);
    if (!total.ok) return { ok: false, error: 'Hay un importe que no es válido.' };
    doc.precio = total.valor;
  }
  if (doc.tipo === 'remito' && datos.clase) {
    const nueva = claseDeTipo('remito', datos.clase);
    if (!nueva) return { ok: false, error: 'Elegí una categoría.' };
    doc.clase = nueva;
  }
  if ((doc.clase === 'viaticos' || doc.clase === 'reciboadelanto') && datos.usuario) {
    const asignado = /^[a-f0-9]{24}$/i.test(String(datos.usuario))
      ? await User.findById(datos.usuario).select('nombre email').lean()
      : null;
    const monto = importeCampo(datos.monto != null ? datos.monto : datos.precio);
    if (!asignado || !monto.ok || monto.valor == null) return { ok: false, error: 'No se pudo modificar el recibo.' };
    if (String(asignado._id) !== String(doc.usuarioId || '')) doc.patente = await patenteAlCambiarUsuario(doc, asignado._id);
    doc.usuarioId = String(asignado._id);
    doc.usuario = asignado.nombre || asignado.email || '';
    doc.precio = monto.valor;
  }
  doc.texto = textoBusqueda(doc);
  await doc.save();
  if (doc.tipo === 'factura' && doc.clase === 'proveedores' && claseAntes !== 'proveedores') await cargarOrdenDetectada(doc, usuario);
  if (doc.tipo === 'factura') await enlazarGastosArca();
  return { ok: true };
}

async function cambiarAdelanto(id, asignado, monto) {
  const doc = await Captura.findById(id);
  if (!doc || (doc.clase !== 'viaticos' && doc.clase !== 'reciboadelanto')) return false;
  const nombre = asignado && (asignado.nombre || asignado.email) || '';
  if (!nombre || monto == null) return false;
  if (String(asignado.id) !== String(doc.usuarioId || '')) doc.patente = await patenteAlCambiarUsuario(doc, asignado.id);
  doc.usuarioId = String(asignado.id);
  doc.usuario = nombre;
  doc.precio = monto;
  doc.texto = textoBusqueda(doc);
  await doc.save();
  return true;
}

async function asegurarImagen(doc) {
  if (!doc) return null;
  const guardada = doc.imagen && (Buffer.isBuffer(doc.imagen) ? doc.imagen : Buffer.from(doc.imagen));
  if (guardada && guardada.length) return guardada;
  let bytes = null;
  try {
    bytes = await fs.promises.readFile(rutaDe(doc.archivo));
  } catch (err) {
    return null;
  }
  if (!bytes || !bytes.length) return null;
  await Captura.updateOne({ _id: doc._id }, { $set: { imagen: bytes } });
  return bytes;
}

const CAMPOS_ORDEN = 'odooId numero proveedor proveedorId titulo referencia facturas total moneda estado facturacionEtiqueta facturacionClase lineas';

function precioCerca(a, b) {
  const x = Number(a);
  const y = Number(b);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  const diff = Math.abs(x - y);
  const base = Math.max(Math.abs(x), Math.abs(y));
  if (diff <= 1 || diff <= base * 0.01) return true;
  return [10, 100, 1000].some((paso) => {
    if (paso > base * 0.05) return false;
    const rx = Math.round(x / paso) * paso;
    const ry = Math.round(y / paso) * paso;
    return Math.abs(rx - y) <= 0.5 || Math.abs(ry - x) <= 0.5;
  });
}

function mismoTotal(orden, precio, moneda) {
  if (precio == null || orden.total == null) return false;
  const monedaOrden = String(orden.moneda || '').toUpperCase();
  const monedaFactura = String(moneda || '').toUpperCase();
  if (monedaFactura && monedaOrden && monedaFactura !== monedaOrden) return false;
  return precioCerca(orden.total, precio);
}

const PALABRAS_VACIAS = /^(srl|sas|sa|del|los|las|cia|the)$/;
const ABREVIATURAS = {
  serv: 'servicios',
  servicio: 'servicios',
  servicios: 'servicios',
  ind: 'industriales',
  industrial: 'industriales',
  industriales: 'industriales',
  hnos: 'hermanos',
  hermanos: 'hermanos',
  dist: 'distribuidora',
  distribuidora: 'distribuidora',
  com: 'comercial',
  comercial: 'comercial',
  rep: 'repuestos',
  cia: 'compania',
  compania: 'compania',
};

function palabrasProveedor(valor) {
  return fold(valor)
    .replace(/\./g, ' ')
    .split(/[^a-z0-9]+/)
    .map((parte) => ABREVIATURAS[parte] || parte)
    .filter((parte) => parte.length >= 3 && !PALABRAS_VACIAS.test(parte));
}

function palabraParecida(a, b) {
  if (a === b) return true;
  const corta = a.length <= b.length ? a : b;
  const larga = a.length <= b.length ? b : a;
  if (corta.length < 4) return false;
  return larga.startsWith(corta);
}

function nombresParecidos(a, b) {
  const na = fold(a).replace(/[^a-z0-9]+/g, '');
  const nb = fold(b).replace(/[^a-z0-9]+/g, '');
  if (na.length >= 4 && nb.length >= 4 && (na.includes(nb) || nb.includes(na))) return true;
  const pa = palabrasProveedor(a);
  const pb = palabrasProveedor(b);
  if (!pa.length || !pb.length) return false;
  const comunes = pa.filter((parte) => pb.some((otra) => palabraParecida(parte, otra)));
  return comunes.length >= 2 || (comunes.length === 1 && (pa.length === 1 || pb.length === 1));
}

function mismoProveedor(orden, contacto, razonSocial) {
  if (!contacto && !razonSocial) return true;
  if (orden.proveedorId && contacto && contacto.odooId && Number(orden.proveedorId) === Number(contacto.odooId)) return true;
  if (contacto && nombresParecidos(contacto.nombre, orden.proveedor)) return true;
  if (razonSocial && nombresParecidos(razonSocial, orden.proveedor)) return true;
  return false;
}

async function idsProveedor(contacto, razonSocial) {
  const ids = new Set();
  if (contacto && contacto.odooId) ids.add(Number(contacto.odooId));
  const nombres = [contacto && contacto.nombre, razonSocial].filter((nombre) => fold(nombre).length >= 3);
  if (!nombres.length) return [...ids];
  const contactos = await Contacto.find({ proveedor: true }).select('odooId nombre').lean();
  contactos.forEach((item) => {
    if (!item.odooId) return;
    if (nombres.some((nombre) => nombresParecidos(nombre, item.nombre) || fold(item.nombre) === fold(nombre))) {
      ids.add(Number(item.odooId));
    }
  });
  return [...ids];
}

async function contactoDe(captura) {
  const digitos = String(captura.cuit || '').replace(/\D/g, '');
  if (digitos.length !== 11) return null;
  const patron = digitos.split('').join('\\D*');
  return Contacto.findOne({ fiscal: new RegExp(patron) })
    .select('odooId nombre fiscal proveedor cliente')
    .lean();
}

async function ubicarOrden(captura, contacto) {
  const codigo = codigoOrden(captura.ordenCompra);
  const razonSocial = captura && captura.razonSocial;
  if (codigo) {
    const exactas = await OrdenCompra.find({
      numero: { $in: numerosOrden(codigo) },
      estado: { $ne: 'cancel' },
    }).select(CAMPOS_ORDEN).limit(5).lean();
    if (exactas.length === 1 && mismoProveedor(exactas[0], contacto, razonSocial)) {
      return {
        elegida: exactas[0],
        candidatas: exactas,
        motivo: `La factura trae el número ${exactas[0].numero}.`,
      };
    }
    if (exactas.length === 1) {
      return {
        elegida: null,
        candidatas: [],
        motivo: `La factura dice ${codigo}, pero esa orden no es de este proveedor.`,
      };
    }
  }

  const ids = await idsProveedor(contacto, razonSocial);
  if (!ids.length && fold(razonSocial).length < 4 && !(contacto && fold(contacto.nombre).length >= 4)) {
    return { elegida: null, candidatas: [], motivo: '' };
  }
  const filtro = { estado: 'purchase' };
  const alternativas = [];
  if (ids.length) alternativas.push({ proveedorId: { $in: ids } });
  const claveNombre = palabrasProveedor(razonSocial || (contacto && contacto.nombre) || '')[0];
  if (claveNombre) alternativas.push({ proveedor: termRegex(claveNombre) });
  if (!alternativas.length) return { elegida: null, candidatas: [], motivo: '' };
  filtro.$or = alternativas;

  let candidatas = await OrdenCompra.find(filtro)
    .sort({ confirmacion: -1, numero: -1 })
    .limit(40)
    .select(CAMPOS_ORDEN)
    .lean();
  candidatas = candidatas.filter((orden) => mismoProveedor(orden, contacto, razonSocial));
  candidatas = candidatas
    .map((orden) => ({ ...orden, ...puntajeOrden(orden, captura) }))
    .sort((a, b) => b.puntos - a.puntos || String(b.numero).localeCompare(String(a.numero)));

  const mejor = candidatas[0];
  const segunda = candidatas[1];
  if (mejor && mejor.puntos >= 5 && (!segunda || mejor.puntos - segunda.puntos >= 3)) {
    return {
      elegida: mejor,
      candidatas,
      motivo: mejor.razones,
    };
  }
  if (candidatas.length === 1) {
    return {
      elegida: candidatas[0],
      candidatas,
      motivo: `Es la única orden confirmada de ${contacto.nombre || 'este proveedor'}.`,
    };
  }
  return { elegida: null, candidatas, motivo: '' };
}

function cerca(a, b) {
  if (a == null || b == null) return false;
  return precioCerca(a, b);
}

function tokens(valor) {
  return fold(valor).split(/[^a-z0-9]+/).filter((parte) => parte.length >= 4);
}

function lineaParecida(linea, item) {
  if (item.precio != null && cerca(linea.precio, item.precio)) return true;
  if (item.precio != null && item.cantidad != null && cerca(linea.subtotal, item.precio * item.cantidad)) return true;
  const deOrden = new Set(tokens(`${linea.detalle || ''} ${linea.producto || ''}`));
  return tokens(item.descripcion).some((parte) => deOrden.has(parte));
}

function puntajeOrden(orden, captura) {
  let puntos = 0;
  const partes = [];
  const lineas = Array.isArray(orden.lineas) ? orden.lineas : [];
  if (mismoTotal(orden, captura.precio, captura.moneda)) {
    puntos += 6;
    partes.push('el total coincide');
  } else if (captura.precio != null && lineas.some((linea) => cerca(linea.subtotal, captura.precio) || cerca(linea.precio, captura.precio))) {
    puntos += 5;
    partes.push('el importe coincide con un ítem');
  }
  const items = Array.isArray(captura.items) ? captura.items : [];
  const coincidencias = items.filter((item) => lineas.some((linea) => lineaParecida(linea, item))).length;
  if (coincidencias) {
    puntos += Math.min(4, coincidencias * 2);
    partes.push(coincidencias === 1 ? 'un ítem coincide' : `${coincidencias} ítems coinciden`);
  }
  const numero = fold(captura.numero).replace(/[^a-z0-9]/g, '');
  const referencia = fold([orden.referencia, orden.titulo, orden.facturas].filter(Boolean).join(' ')).replace(/[^a-z0-9]/g, '');
  if (numero.length >= 4 && referencia.includes(numero)) {
    puntos += 4;
    partes.push('la referencia trae el número de factura');
  }
  const texto = partes.join(' y ');
  return {
    puntos,
    razones: texto ? `${texto.charAt(0).toUpperCase()}${texto.slice(1)}.` : '',
  };
}

async function sugerencias(captura) {
  if (!captura || captura.tipo !== 'factura') return { ordenes: [], contacto: null, elegida: null, motivo: '' };
  const contacto = await contactoDe(captura);
  if (captura.clase === 'proveedores') {
    const ubicacion = await ubicarOrden(captura, contacto);
    return {
      contacto,
      ordenes: ubicacion.candidatas,
      elegida: ubicacion.elegida,
      motivo: ubicacion.motivo,
    };
  }
  const ordenes = [];
  const razon = fold(captura.razonSocial);
  if (razon.length >= 4) {
    const encontradas = await OrdenCompra.find({ texto: termRegex(razon), estado: { $ne: 'cancel' } })
      .sort({ confirmacion: -1, numero: -1 })
      .limit(3)
      .select(CAMPOS_ORDEN)
      .lean();
    ordenes.push(...encontradas);
  }
  return { ordenes, contacto, elegida: null, motivo: '' };
}

async function anotarFactura(ordenId, texto, usuario) {
  try {
    await publicarChatter('purchase.order', ordenId, {
      tipo: 'nota',
      texto,
      email: usuario && usuario.email,
      nombre: (usuario && (usuario.nombre || usuario.email)) || 'Sputnik',
    });
  } catch (err) {
    // La factura ya quedó en la orden. La nota no tiene que frenar eso.
  }
}

function mismoCliente(nombre, cliente) {
  if (!nombre || !cliente) return false;
  return nombresParecidos(nombre, cliente) || fold(nombre) === fold(cliente);
}

function puntajeEntrega(expedicion, captura) {
  let puntos = 0;
  const items = Array.isArray(captura.items) ? captura.items : [];
  const productos = Array.isArray(expedicion.productos) ? expedicion.productos : [];
  const coincidencias = items.filter((item) => productos.some((linea) => lineaParecida(linea, item))).length;
  if (coincidencias) puntos += Math.min(4, coincidencias * 2);
  return puntos;
}

async function expedicionPorNumero(codigo) {
  const clave = codigoEntrega(codigo);
  if (!clave) return null;
  if (clave.startsWith('S')) {
    const filas = await Expedicion.find({ numero: clave }).select('ventaId numero cliente productos').limit(3).lean();
    if (filas.length === 1) return filas[0];
    const venta = await OrdenVenta.findOne({ numero: clave, estado: 'sale' }).select('odooId numero cliente').lean();
    if (!venta) return null;
    return { ventaId: venta.odooId, numero: venta.numero, cliente: venta.cliente || '', productos: [] };
  }
  if (clave.startsWith('E')) {
    const entrega = await OrdenEntrega.findOne({ numero: clave }).select('ventaId ventaNumero').lean();
    if (!entrega) return null;
    return Expedicion.findOne({ ventaId: entrega.ventaId }).select('ventaId numero cliente productos').lean();
  }
  return null;
}

async function ubicarEntrega(captura) {
  const porNumero = await expedicionPorNumero(captura.ordenEntrega)
    || await expedicionPorNumero(captura.ordenCompra)
    || await expedicionPorNumero(captura.numero);
  if (porNumero) {
    return {
      elegida: { odooId: porNumero.ventaId, numero: porNumero.numero, cliente: porNumero.cliente || '' },
      motivo: `El remito trae ${porNumero.numero}.`,
    };
  }
  const numeroRemito = String(captura.numero || '').replace(/\D/g, '');
  if (numeroRemito.length >= 4) {
    const remitos = await Remito.find({
      numero: { $in: [numeroRemito, numeroRemito.padStart(5, '0'), String(captura.numero || '').trim()] },
    }).select('ventaId ventaNumero numero').limit(3).lean();
    if (remitos.length === 1 && remitos[0].ventaId) {
      const fila = await Expedicion.findOne({ ventaId: remitos[0].ventaId }).select('ventaId numero cliente').lean();
      if (fila) {
        return {
          elegida: { odooId: fila.ventaId, numero: fila.numero, cliente: fila.cliente || '' },
          motivo: `El remito ${remitos[0].numero} es de ${fila.numero}.`,
        };
      }
    }
  }
  const cliente = captura.cliente || '';
  if (fold(cliente).length < 4) return { elegida: null, motivo: '' };
  let candidatas = await Expedicion.find({}).select('ventaId numero cliente productos').sort({ fecha: -1 }).limit(80).lean();
  candidatas = candidatas.filter((fila) => mismoCliente(fila.cliente, cliente));
  if (candidatas.length === 1) {
    return {
      elegida: { odooId: candidatas[0].ventaId, numero: candidatas[0].numero, cliente: candidatas[0].cliente || '' },
      motivo: `Es la única orden de entrega de ${candidatas[0].cliente}.`,
    };
  }
  const puntuadas = candidatas
    .map((fila) => ({ fila, puntos: puntajeEntrega(fila, captura) }))
    .sort((a, b) => b.puntos - a.puntos);
  const mejor = puntuadas[0];
  const segunda = puntuadas[1];
  if (mejor && mejor.puntos >= 2 && (!segunda || mejor.puntos - segunda.puntos >= 2)) {
    return {
      elegida: { odooId: mejor.fila.ventaId, numero: mejor.fila.numero, cliente: mejor.fila.cliente || '' },
      motivo: 'Los productos coinciden con esa orden de entrega.',
    };
  }
  return { elegida: null, motivo: '' };
}

async function ubicarRemito(doc) {
  if (!doc || doc.tipo !== 'remito') return { elegida: null, tipo: '', motivo: '' };
  const plano = typeof doc.toObject === 'function' ? doc.toObject() : doc;
  const numeroS = codigoEntrega(plano.ordenEntrega) || codigoEntrega(plano.ordenCompra) || codigoEntrega(plano.numero);
  if (numeroS) {
    const porNumero = await expedicionPorNumero(numeroS);
    if (porNumero) {
      return {
        elegida: { odooId: porNumero.ventaId, numero: porNumero.numero, cliente: porNumero.cliente || '' },
        tipo: 'entrega',
        motivo: `El remito trae ${porNumero.numero}.`,
      };
    }
    return {
      elegida: { odooId: null, numero: numeroS, cliente: '' },
      tipo: 'entrega',
      motivo: `El remito queda asignado a ${numeroS}.`,
    };
  }
  if (doc.clase === 'proveedor') {
    const plano = typeof doc.toObject === 'function' ? doc.toObject() : doc;
    const extra = await sugerencias({ ...plano, tipo: 'factura', clase: 'proveedores' });
    return {
      elegida: extra.elegida ? { odooId: extra.elegida.odooId, numero: extra.elegida.numero, proveedor: extra.elegida.proveedor || '' } : null,
      tipo: 'compra',
      motivo: extra.motivo || '',
    };
  }
  if (doc.clase === 'comun') {
    const extra = await ubicarEntrega(doc);
    return { elegida: extra.elegida, tipo: 'entrega', motivo: extra.motivo || '' };
  }
  return { elegida: null, tipo: '', motivo: '' };
}

async function ordenParaRemito(doc, numero) {
  const texto = String(numero || '').trim();
  if (!doc || doc.tipo !== 'remito' || !texto) return null;
  const numeroS = codigoEntrega(texto);
  if (numeroS) {
    const fila = await expedicionPorNumero(numeroS);
    return { id: fila ? fila.ventaId : null, numero: (fila && fila.numero) || numeroS, tipo: 'entrega' };
  }
  if (doc.clase === 'proveedor') {
    const codigo = codigoOrden(texto);
    const clave = codigo || texto.toUpperCase();
    const nombres = codigo ? numerosOrden(codigo) : [clave];
    const orden = await OrdenCompra.findOne({
      numero: { $in: nombres },
      estado: { $ne: 'cancel' },
    }).select('odooId numero').lean();
    return { id: orden ? orden.odooId : null, numero: (orden && orden.numero) || clave, tipo: 'compra' };
  }
  if (doc.clase === 'comun') {
    const clave = codigoEntrega(texto) || texto.toUpperCase();
    const fila = await Expedicion.findOne({ numero: clave }).select('ventaId numero').lean();
    return { id: fila ? fila.ventaId : null, numero: (fila && fila.numero) || clave, tipo: 'entrega' };
  }
  return null;
}

async function asignarRemitoAOrden(doc, orden) {
  if (!doc || !orden || !orden.numero) return false;
  await Captura.updateOne({ _id: doc._id }, {
    $set: {
      ordenCargadaId: orden.id || null,
      ordenCargadaNumero: orden.numero || '',
      ordenCargadaTipo: orden.tipo || '',
      ordenCargaError: '',
    },
  });
  return true;
}

async function quitarRemitoDeOrden(doc) {
  if (!doc) return false;
  await Captura.updateOne({ _id: doc._id }, {
    $set: {
      ordenCargadaId: null,
      ordenCargadaNumero: '',
      ordenCargadaTipo: '',
      ordenCargaError: '',
    },
  });
  return true;
}

async function remitosDeOrden({ id, numero, tipo }) {
  const nro = String(numero || '').trim().toUpperCase();
  const ordenId = Number(id) || null;
  if (nro && ordenId) {
    await Captura.updateMany(
      {
        tipo: 'remito',
        ordenCargadaNumero: nro,
        $or: [{ ordenCargadaId: null }, { ordenCargadaId: 0 }],
      },
      { $set: { ordenCargadaId: ordenId, ordenCargadaTipo: tipo || '' } }
    );
  }
  const filtro = { tipo: 'remito', $or: [] };
  if (ordenId) filtro.$or.push({ ordenCargadaId: ordenId });
  if (nro) filtro.$or.push({ ordenCargadaNumero: nro });
  if (!filtro.$or.length) return [];
  return Captura.find(filtro)
    .select('razonSocial cliente numero createdAt usuarioId subidoPorId clase tipo ordenCargadaId ordenCargadaTipo ordenCargadaNumero')
    .sort({ updatedAt: -1 })
    .lean();
}

async function listarRemitosParaAsignar(clase) {
  if (clase !== 'proveedor' && clase !== 'comun') return [];
  return Captura.find({ tipo: 'remito', clase })
    .select('razonSocial cliente numero ordenCargadaNumero createdAt')
    .sort({ createdAt: -1 })
    .limit(60)
    .lean();
}

async function cargarRemitoDetectado(doc) {
  if (!doc || doc.tipo !== 'remito') return { cargada: false, elegida: null, tipo: '', motivo: '' };
  if (doc.ordenCargadaId || doc.ordenCargadaNumero) {
    return {
      cargada: true,
      elegida: { odooId: doc.ordenCargadaId, numero: doc.ordenCargadaNumero },
      tipo: doc.ordenCargadaTipo || (doc.clase === 'comun' ? 'entrega' : 'compra'),
      motivo: '',
    };
  }
  const extra = await ubicarRemito(doc);
  if (!extra.elegida) return { cargada: false, elegida: null, tipo: extra.tipo, motivo: extra.motivo };
  await Captura.updateOne({ _id: doc._id }, {
    $set: {
      ordenCargadaId: extra.elegida.odooId || null,
      ordenCargadaNumero: extra.elegida.numero || '',
      ordenCargadaTipo: extra.tipo,
      ordenCargaError: '',
    },
  });
  doc.ordenCargadaId = extra.elegida.odooId || null;
  doc.ordenCargadaNumero = extra.elegida.numero || '';
  doc.ordenCargadaTipo = extra.tipo;
  return { cargada: true, elegida: extra.elegida, tipo: extra.tipo, motivo: extra.motivo };
}

async function ordenParaFactura(numero) {
  const codigo = codigoOrden(numero);
  if (!codigo) return null;
  return OrdenCompra.findOne({
    numero: { $in: numerosOrden(codigo) },
    estado: 'purchase',
  }).select('odooId numero proveedor estado').lean();
}

async function guardarAsignacionFactura(doc, orden) {
  if (!doc) return false;
  const numero = orden ? (orden.numero || '') : '';
  const id = orden ? (orden.odooId || null) : null;
  await Captura.updateOne({ _id: doc._id }, {
    $set: {
      ordenCargadaId: id,
      ordenCargadaNumero: numero,
      ordenCargadaTipo: id ? 'compra' : '',
      ordenCargaError: '',
      ordenCargaManual: true,
      texto: textoBusqueda({
        tipo: doc.tipo,
        clase: doc.clase,
        usuario: doc.usuario,
        razonSocial: doc.razonSocial,
        cliente: doc.cliente,
        cuit: doc.cuit,
        numero: doc.numero,
        patente: doc.patente,
        ordenCompra: doc.ordenCompra,
        ordenEntrega: doc.ordenEntrega,
        ordenCargadaNumero: numero,
        items: doc.items,
        moneda: doc.moneda,
      }),
    },
  });
  doc.ordenCargadaId = id;
  doc.ordenCargadaNumero = numero;
  doc.ordenCargadaTipo = id ? 'compra' : '';
  doc.ordenCargaManual = true;
  return true;
}

async function cargarOrdenDetectada(doc, usuario) {
  if (!doc || doc.clase !== 'proveedores') return { cargada: false, elegida: null, motivo: '', ordenes: [] };
  if (doc.ordenCargaManual && !doc.ordenCargadaId) {
    return { cargada: false, elegida: null, motivo: '', ordenes: [] };
  }
  if (doc.ordenCargadaId) {
    return {
      cargada: true,
      elegida: { odooId: doc.ordenCargadaId, numero: doc.ordenCargadaNumero, proveedor: '' },
      motivo: '',
      ordenes: [],
    };
  }
  const extra = await sugerencias(doc);
  if (!extra.elegida) return { cargada: false, elegida: null, motivo: extra.motivo, ordenes: extra.ordenes };
  try {
    const guardada = doc.imagen && (Buffer.isBuffer(doc.imagen) ? doc.imagen : Buffer.from(doc.imagen));
    const bytes = guardada && guardada.length ? guardada : await asegurarImagen(doc);
    if (!bytes) {
      const error = new Error('No está la foto de la factura.');
      error.status = 400;
      throw error;
    }
    await subirFactura(extra.elegida.odooId, {
      buffer: bytes,
      originalname: `factura-${doc.numero || 'foto'}.jpg`,
      mimetype: 'image/jpeg',
    });
    olvidarCompras();
    await anotarFactura(extra.elegida.odooId, 'Factura cargada automaticamente', usuario);
    await Captura.updateOne({ _id: doc._id }, {
      $set: {
        ordenCargadaId: extra.elegida.odooId,
        ordenCargadaNumero: extra.elegida.numero || '',
        ordenCargadaTipo: 'compra',
        ordenCargaError: '',
      },
    });
    return { cargada: true, elegida: extra.elegida, motivo: extra.motivo, ordenes: extra.ordenes };
  } catch (err) {
    const mensaje = String((err && err.status && err.message) || 'No se pudo cargar la factura en la orden.').replace(/\s+/g, ' ').trim().slice(0, 240);
    await Captura.updateOne({ _id: doc._id }, { $set: { ordenCargaError: mensaje } });
    return { cargada: false, error: mensaje, elegida: extra.elegida, motivo: extra.motivo, ordenes: extra.ordenes };
  }
}

async function cambiarClase(id, clase, usuario) {
  const nueva = claseDeTipo('factura', clase);
  if (!nueva) return false;
  const doc = await Captura.findById(id).select('-imagen');
  if (!doc || doc.tipo !== 'factura') return false;
  doc.clase = nueva;
  doc.texto = textoBusqueda(doc);
  await doc.save();
  if (nueva === 'proveedores') await cargarOrdenDetectada(doc, usuario);
  return true;
}

async function borrarCaptura(id) {
  const doc = await Captura.findById(id);
  if (!doc) return false;
  try {
    const archivo = rutaDe(doc.archivo);
    if (fs.existsSync(archivo)) fs.unlinkSync(archivo);
  } catch (err) {
    // El registro se borra igual si el archivo ya no está.
  }
  await doc.deleteOne();
  return true;
}

module.exports = {
  RAIZ,
  ANCHO,
  ALTO,
  CALIDAD,
  TIPOS,
  tipoDe,
  claseDe,
  claseDeTipo,
  etiquetaTipo,
  etiquetaClase,
  etiquetaCategoria,
  COLUMNAS_DOCUMENTO,
  leerFiltrosDocumento,
  filtrarDocumentos,
  valoresFiltroDocumento,
  compararDocumentos,
  puedeVerCaptura,
  puedeVerRemitoAsignado,
  puedeVerFacturaAsignada,
  puedeAbrirCaptura,
  puedeAsignarRemito,
  puedeAsignarFactura,
  ordenParaRemito,
  ordenParaFactura,
  guardarAsignacionFactura,
  asignarRemitoAOrden,
  quitarRemitoDeOrden,
  listarRemitosParaAsignar,
  remitosDeOrden,
  juntarVisibles,
  rutaDe,
  normalizar,
  crearCaptura,
  crearCapturaPaginas,
  leerPaginasCaptura,
  corregirLecturaEmpresa,
  documentoYaCargado,
  avisoDocumentoExiste,
  separarDocumentos,
  recortarDocumentos,
  crearReciboAdelanto,
  cambiarAdelanto,
  cambiarPatente,
  guardarDatos,
  patenteDe,
  esFacturaCombustible,
  importeIvaAlicuota,
  alicuotaUnicaDe,
  tipoFacturaDe,
  patenteDeUsuario,
  completarPatente,
  leerFactura,
  leerReciboAdelanto,
  precioDe,
  importesFactura,
  asegurarImagen,
  sugerencias,
  cargarOrdenDetectada,
  cargarRemitoDetectado,
  ubicarRemito,
  cambiarClase,
  borrarCaptura,
};
