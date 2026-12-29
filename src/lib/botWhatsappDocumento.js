const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const BotWhatsappCharla = require('../models/BotWhatsappCharla');
const User = require('../models/User');
const { fold } = require('./texto');
const { formatPrecio } = require('./format');
const { pdfAPaginas, MAX_PAGINAS } = require('./pdfImagen');
const {
  tipoDe,
  claseDeTipo,
  crearCapturaPaginas,
  leerPaginasCaptura,
  corregirLecturaEmpresa,
  documentoYaCargado,
  avisoDocumentoExiste,
  separarDocumentos,
  recortarDocumentos,
  normalizar,
  cargarOrdenDetectada,
  cargarRemitoDetectado,
  etiquetaTipo,
  etiquetaClase,
  etiquetaCategoria,
  patenteDeUsuario,
  esFacturaCombustible,
} = require('./capturas');

const CARPETA = path.resolve(__dirname, '../../data/whatsapp-docs');
const MAX_BYTES = 20 * 1024 * 1024;

function usuarioCaptura(usuario) {
  if (!usuario) return { id: '', nombre: '', email: '' };
  return {
    id: String(usuario.id || usuario._id || ''),
    nombre: usuario.nombre || '',
    email: usuario.email || '',
  };
}

function esPdf(mime, nombre, buffer) {
  const tipo = String(mime || '').toLowerCase();
  const archivo = String(nombre || '').toLowerCase();
  if (tipo.includes('pdf') || archivo.endsWith('.pdf')) return true;
  return Boolean(buffer && buffer.length >= 4 && buffer.slice(0, 4).toString() === '%PDF');
}

function esImagenArchivo(mime, nombre, buffer) {
  const tipo = String(mime || '').toLowerCase();
  const archivo = String(nombre || '').toLowerCase();
  if (tipo.startsWith('image/') || /\.(jpe?g|png|webp)$/.test(archivo)) return true;
  if (!buffer || buffer.length < 3) return false;
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return true;
  return buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e;
}

function nombrePregunta(usuario) {
  if (!usuario) return 'Usuario';
  return String(usuario.nombre || usuario.email || 'Usuario').trim() || 'Usuario';
}

function preguntaTipo(usuario) {
  return [
    `Hola ${nombrePregunta(usuario)},`,
    '1 - Factura',
    '2 - Remito',
    '3 - Cheque',
    '4 - Viáticos',
    '5 - Recupero IVA',
    '6 - Recibo de adelanto',
    'Respondé con el número o el nombre. Si no, escribí cancelar. Si te confundiste, escribí volver.',
  ].join('\n');
}

function preguntaCantidad() {
  return [
    'Cuanto vas a escanear?',
    'Individual',
    'Varios',
    'Respondé Individual o Varios. Si te confundiste, escribí volver.',
  ].join('\n');
}

function leerCantidad(texto) {
  const limpio = limpioDe(texto);
  if (limpio === '1' || limpio === 'individual' || /\bindividual\b/.test(limpio) || limpio === 'uno' || limpio === 'sola' || limpio === 'solo') return 'individual';
  if (limpio === '2' || limpio === 'varios' || limpio === 'varias' || /\bvarios\b/.test(limpio) || /\bvarias\b/.test(limpio)) return 'varios';
  return '';
}

function preguntaClase(tipo) {
  if (tipo === 'factura') {
    return [
      '¿En qué categoría lo guardo?',
      '1 - Servicios',
      '2 - Proveedores',
      '3 - Gastos',
      'Respondé con el número o el nombre. Si te confundiste, escribí volver.',
    ].join('\n');
  }
  return [
    '¿En qué categoría lo guardo?',
    '1 - De proveedor',
    '2 - Común',
    'Respondé con el número o el nombre. Si te confundiste, escribí volver.',
  ].join('\n');
}

function limpioDe(texto) {
  return fold(texto).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function leerTipo(texto) {
  const limpio = limpioDe(texto);
  if (limpio === '1' || limpio === 'factura' || /\bfactura\b/.test(limpio)) return 'factura';
  if (limpio === '2' || limpio === 'remito' || /\bremito\b/.test(limpio)) return 'remito';
  if (limpio === '3' || limpio === 'cheque' || /\bcheque\b/.test(limpio)) return 'cheque';
  if (limpio === '4' || /\bviaticos?\b/.test(limpio)) return 'viaticos';
  if (limpio === '5' || /\brecupero\b/.test(limpio)) return 'recuperoiva';
  if (limpio === '6' || /\badelanto\b/.test(limpio) || limpio === 'recibo de adelanto') return 'adelanto';
  return '';
}

function eligeAdelanto(pendiente, texto) {
  if (!pendiente) return false;
  if (pendiente.paso === 'confirmar' || pendiente.paso === 'clase' || pendiente.paso === 'cantidad' || pendiente.paso === 'listo') return false;
  if (pendiente.paso === 'tipo' || !pendiente.tipoDoc) return leerTipo(texto) === 'adelanto';
  return false;
}

function tieneOpcion(limpio, numero) {
  return limpio === String(numero) || new RegExp(`(?:^|\\s)${numero}(?:\\s|$)`).test(limpio);
}

function claseNombrada(tipo, texto) {
  const limpio = limpioDe(texto);
  if (tipo === 'factura') {
    if (/\bservicios?\b/.test(limpio)) return 'servicios';
    if (/\bproveedores\b/.test(limpio)) return 'proveedores';
    if (/\bgastos?\b/.test(limpio)) return 'gastos';
    return '';
  }
  if (tipo === 'remito') {
    if (/\bproveedor\b/.test(limpio)) return 'proveedor';
    if (/\bcomun\b/.test(limpio)) return 'comun';
    return '';
  }
  return '';
}

function leerClase(tipo, texto) {
  const limpio = limpioDe(texto);
  if (tipo === 'factura') {
    if (tieneOpcion(limpio, 1) || /\bservicios?\b/.test(limpio)) return 'servicios';
    if (tieneOpcion(limpio, 2) || /\bproveedores\b/.test(limpio)) return 'proveedores';
    if (tieneOpcion(limpio, 3) || /\bgastos?\b/.test(limpio)) return 'gastos';
    return '';
  }
  if (tipo === 'remito') {
    if (tieneOpcion(limpio, 1) || /\bproveedor\b/.test(limpio)) return 'proveedor';
    if (tieneOpcion(limpio, 2) || /\bcomun\b/.test(limpio)) return 'comun';
    return '';
  }
  return '';
}

function esCancelar(texto) {
  const limpio = limpioDe(texto);
  return limpio === 'cancelar' || limpio === 'cancela' || limpio === 'no';
}

function esVolver(texto) {
  const limpio = limpioDe(texto);
  return limpio === 'volver' || limpio === 'volve' || limpio === 'atras';
}

function pareceConsulta(texto) {
  const limpio = limpioDe(texto);
  if (!limpio) return false;
  if (limpio.split(' ').length >= 5) return true;
  return /\b(hola|orden|ordenes|corte|cortes|stock|dato|datos|consulta|consultar|busca|buscar|pasame|pasa|podes|quiero|necesito|cual|como|donde)\b/.test(limpio);
}

function sigueEscaneo(pendiente, texto) {
  if (!pendiente || pendiente.tipo !== 'documento') return false;
  if (esCancelar(texto) || esVolver(texto)) return true;
  if (pareceConsulta(texto)) return false;
  const limpio = limpioDe(texto);
  if (!limpio) return false;
  if (pendiente.paso === 'confirmar') {
    if (esSi(texto)) return true;
    return limpio.split(' ').length <= 4;
  }
  if (pendiente.paso === 'cantidad') return limpio.split(' ').length <= 3;
  if (pendiente.paso === 'listo') return Boolean(pendiente.archivo) && limpio.split(' ').length <= 3;
  if (pendiente.paso === 'clase') {
    if (pendiente.tipoDoc === 'factura') {
      return /^(1|2|3|servicios?|proveedores?|gastos?)$/.test(limpio);
    }
    return /^(1|2|de proveedor|proveedor|comun)$/.test(limpio);
  }
  return /^(1|2|3|4|5|6|factura|remito|cheque|viaticos?|recupero( iva)?|recibo( de adelanto)?|adelanto)$/.test(limpio);
}

function esSi(texto) {
  const limpio = String(texto || '').trim().replace(/\s+/g, ' ');
  return /^(s[ií]|confirmo|confirmar|dale|ok|de acuerdo)[.!]?$/i.test(limpio);
}

async function buscarUsuario(nombre) {
  const buscado = fold(nombre).replace(/\s+/g, ' ').trim();
  if (buscado.length < 2) return null;
  const usuarios = await User.find().select('nombre email').lean();
  const exactos = usuarios.filter((usuario) => fold(usuario.nombre) === buscado || fold(usuario.email) === buscado);
  if (exactos.length === 1) return exactos[0];
  const parciales = usuarios.filter((usuario) => {
    const actual = fold(usuario.nombre);
    return actual.length >= 3 && (actual.includes(buscado) || buscado.includes(actual));
  });
  if (parciales.length === 1) return parciales[0];
  return null;
}

async function lineasLectura(pendiente, lectura) {
  const lineas = [];
  lineas.push(`${pendiente.tipoDoc === 'cheque' ? 'Banco' : 'Razón social'}: ${lectura.razonSocial || '—'}`);
  if (pendiente.tipoDoc !== 'cheque' || lectura.cuit) lineas.push(`CUIT: ${lectura.cuit || '—'}`);
  lineas.push(`Número: ${lectura.numero || '—'}`);
  if (pendiente.tipoDoc === 'factura') {
    lineas.push(`Fecha Factura: ${lectura.fechaFactura || '—'}`);
    lineas.push(`Tipo: ${lectura.tipoComprobante || lectura.tipoFactura || '—'}`);
    lineas.push(`Condición IVA: ${lectura.condicionIva || '—'}`);
  }
  if (pendiente.clase === 'proveedores' || pendiente.clase === 'proveedor') lineas.push(`Orden de compra: ${lectura.ordenCompra || '—'}`);
  if (pendiente.tipoDoc === 'remito') lineas.push(`Orden: ${lectura.ordenEntrega || '—'}`);
  if (pendiente.tipoDoc === 'remito' && lectura.cliente) lineas.push(`Cliente: ${lectura.cliente}`);
  if (pendiente.tipoDoc === 'factura') {
    lineas.push(`Neto: ${lectura.neto == null ? '—' : formatPrecio(lectura.neto)}${lectura.moneda ? ' ' + lectura.moneda : ''}`);
    if (lectura.ivas && lectura.ivas.length) {
      lectura.ivas.forEach((item) => {
        lineas.push(`IVA ${String(item.alicuota).replace('.', ',')}%: ${item.importe == null ? '—' : formatPrecio(item.importe)}${lectura.moneda ? ' ' + lectura.moneda : ''}`);
      });
    } else {
      lineas.push(`%IVA: ${lectura.alicuotaIva == null ? '—' : String(lectura.alicuotaIva).replace('.', ',')}`);
    }
    lineas.push(`IVA: ${lectura.iva == null ? '—' : formatPrecio(lectura.iva)}${lectura.moneda ? ' ' + lectura.moneda : ''}`);
    lineas.push(`Jurisd. IIBB: ${lectura.jurisdiccionIibb || '—'}`);
    lineas.push(`Perc. IIBB: ${lectura.percepcionIibb == null ? '—' : formatPrecio(lectura.percepcionIibb)}${lectura.moneda ? ' ' + lectura.moneda : ''}`);
    lineas.push(`Perc. IVA: ${lectura.percepcionIva == null ? '—' : formatPrecio(lectura.percepcionIva)}${lectura.moneda ? ' ' + lectura.moneda : ''}`);
    if (esFacturaCombustible(lectura)) {
      const patente = lectura.patente || await patenteDeUsuario(pendiente.asignadoId);
      lineas.push(`Patente: ${patente || '—'}`);
    }
  }
  if (pendiente.tipoDoc !== 'remito' || lectura.precio != null) {
    lineas.push(`${pendiente.tipoDoc === 'cheque' ? 'Importe' : 'Total'}: ${lectura.precio == null ? '—' : formatPrecio(lectura.precio)}${lectura.moneda ? ' ' + lectura.moneda : ''}`);
  }
  if (lectura.lectura === 'error' || lectura.lectura === 'sin-clave') {
    lineas.push(lectura.lecturaError || 'No se pudieron leer los datos.');
  }
  return lineas;
}

async function preguntaConfirmarDoc(pendiente) {
  const lecturas = pendiente && pendiente.lecturas && pendiente.lecturas.length
    ? pendiente.lecturas
    : [pendiente && pendiente.lectura || {}];
  const varios = lecturas.length > 1;
  const lineas = [varios ? `Encontré ${lecturas.length} comprobantes. Antes de subirlos, confirmame esto.` : 'Antes de subirlo, confirmame esto.'];
  lineas.push(`Categoría: ${etiquetaCategoria(pendiente && pendiente.tipoDoc, pendiente && pendiente.clase)}`);
  if (pendiente && (pendiente.tipoDoc === 'factura' || pendiente.tipoDoc === 'remito' || pendiente.tipoDoc === 'cheque')) {
    for (let i = 0; i < lecturas.length; i += 1) {
      const lectura = lecturas[i] || {};
      if (varios) {
        lineas.push('');
        lineas.push(`${i + 1}. ${lectura.razonSocial || '—'} · ${lectura.numero || 'sin número'} · ${lectura.precio == null ? '—' : formatPrecio(lectura.precio)}${lectura.moneda ? ' ' + lectura.moneda : ''}`);
        if (lectura.cuit) lineas.push(`CUIT: ${lectura.cuit}`);
        if (lectura.yaExiste) lineas.push('Ese ya existe. No lo subo.');
        else if (lectura.lectura === 'error' || lectura.lectura === 'sin-clave') lineas.push(lectura.lecturaError || 'No se pudieron leer los datos.');
      } else {
        lineas.push(...await lineasLectura(pendiente, lectura));
      }
    }
  }
  lineas.push(`${varios ? 'Los' : 'Lo'} vinculo a ${pendiente && pendiente.asignadoNombre || 'esa persona'}.`);
  lineas.push(varios
    ? 'Respondé sí para subirlos. Si son de otra persona, escribí el nombre. Si te confundiste, escribí volver.'
    : 'Respondé sí para subirlo. Si es de otra persona, escribí el nombre. Si te confundiste, escribí volver.');
  return lineas.join('\n');
}

function listoParaGuardar(pendiente, texto) {
  if (!pendiente || esCancelar(texto) || esVolver(texto)) return false;
  if (pendiente.paso === 'confirmar') return false;
  if (pendiente.paso === 'cantidad') return Boolean(leerCantidad(texto));
  return false;
}

function rutaPendiente(nombre) {
  const limpio = path.basename(String(nombre || ''));
  if (!limpio || limpio.includes('..')) return '';
  return path.join(CARPETA, limpio);
}

async function borrarArchivo(nombre) {
  const ruta = rutaPendiente(nombre);
  if (!ruta) return;
  try { await fs.promises.unlink(ruta); } catch (err) { /* ya no estaba */ }
}

async function guardarPendiente(telefonoCanon, pendiente) {
  await BotWhatsappCharla.updateOne(
    { telefonoCanon },
    { $set: { pendiente }, $setOnInsert: { telefonoCanon } },
    { upsert: true }
  );
}

async function limpiarPendiente(telefonoCanon, pendiente) {
  if (pendiente && pendiente.archivo) await borrarArchivo(pendiente.archivo);
  const anterior = pendiente && pendiente.anterior ? pendiente.anterior : null;
  await BotWhatsappCharla.updateOne({ telefonoCanon }, { $set: { pendiente: anterior } });
}

async function recibirArchivo(telefonoCanon, media) {
  if (!media || !media.buffer || !media.buffer.length) {
    return { error: 'No pude bajar el archivo. Mandalo de nuevo.' };
  }
  const pdf = esPdf(media.mime, media.nombre, media.buffer);
  const imagen = !pdf && esImagenArchivo(media.mime, media.nombre, media.buffer);
  if (!pdf && !imagen) {
    return { error: 'Mandame una foto o un PDF.' };
  }
  if (media.buffer.length > MAX_BYTES) {
    return { error: 'El archivo es demasiado grande. Mandá uno de hasta 20 MB.' };
  }
  const charla = await BotWhatsappCharla.findOne({ telefonoCanon }).select('pendiente').lean();
  const previo = charla && charla.pendiente;
  const esperaArchivo = previo && previo.tipo === 'documento' && !previo.archivo;
  if (previo && previo.tipo === 'documento' && previo.archivo) await limpiarPendiente(telefonoCanon, previo);
  const anterior = previo && previo.tipo === 'documento'
    ? (previo.anterior || null)
    : (previo || null);
  await fs.promises.mkdir(CARPETA, { recursive: true });
  const extension = pdf ? '.pdf' : '.jpg';
  const archivo = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${extension}`;
  await fs.promises.writeFile(path.join(CARPETA, archivo), media.buffer);
  const pendiente = {
    tipo: 'documento',
    paso: esperaArchivo ? (previo.paso || 'tipo') : 'tipo',
    archivo,
    nombre: String(media.nombre || (pdf ? 'documento.pdf' : 'imagen.jpg')).slice(0, 120),
    tipoDoc: esperaArchivo ? (previo.tipoDoc || '') : '',
    clase: esperaArchivo ? (previo.clase || '') : '',
    anterior,
  };
  await guardarPendiente(telefonoCanon, pendiente);
  return { pendiente };
}

async function empezarEscaneo(telefonoCanon) {
  const charla = await BotWhatsappCharla.findOne({ telefonoCanon }).select('pendiente').lean();
  const previo = charla && charla.pendiente;
  if (previo && previo.tipo === 'documento') return previo;
  const pendiente = {
    tipo: 'documento',
    paso: 'tipo',
    archivo: '',
    nombre: '',
    tipoDoc: '',
    clase: '',
    anterior: previo || null,
  };
  await guardarPendiente(telefonoCanon, pendiente);
  return pendiente;
}

async function paginasDeArchivo(buffer, nombre) {
  if (esPdf('', nombre, buffer)) return pdfAPaginas(buffer);
  return { paginas: [buffer], total: 1, usadas: 1 };
}

async function leerDocumento(pendiente) {
  const ruta = rutaPendiente(pendiente && pendiente.archivo);
  if (!ruta) return { error: 'Se me perdió el archivo. Mandalo de nuevo.' };
  let pdf;
  try {
    pdf = await fs.promises.readFile(ruta);
  } catch (err) {
    return { error: 'Se me perdió el archivo. Mandalo de nuevo.' };
  }
  let imagen;
  try {
    imagen = await paginasDeArchivo(pdf, pendiente.archivo);
  } catch (err) {
    return { error: 'No pude leer ese archivo. Probá con otra foto o PDF.' };
  }
  const tipo = tipoDe(pendiente.tipoDoc);
  try {
    if (pendiente.cantidad === 'varios' && imagen.paginas.length === 1 && (tipo === 'factura' || tipo === 'remito' || tipo === 'cheque')) {
      const partes = await separarDocumentos(imagen.paginas[0]);
      if (partes.length > 1) {
        const lecturas = [];
        for (const parte of partes) lecturas.push(await leerPaginasCaptura(tipo, [parte.buffer]));
        return { imagen, lecturas, cajas: partes.map((parte) => parte.caja) };
      }
    }
    const lectura = await leerPaginasCaptura(tipo, imagen.paginas);
    return { imagen, lectura };
  } catch (err) {
    return { error: 'No pude leer ese archivo. Probá con otra foto o PDF.' };
  }
}

async function guardarDocumento(pendiente, usuario) {
  const ruta = rutaPendiente(pendiente && pendiente.archivo);
  if (!ruta) return { error: 'Se me perdió el archivo. Mandalo de nuevo.' };
  let pdf;
  try {
    pdf = await fs.promises.readFile(ruta);
  } catch (err) {
    return { error: 'Se me perdió el archivo. Mandalo de nuevo.' };
  }
  let imagen;
  try {
    imagen = await paginasDeArchivo(pdf, pendiente.archivo);
  } catch (err) {
    return { error: 'No pude leer ese archivo. Probá con otra foto o PDF.' };
  }
  const tipo = tipoDe(pendiente.tipoDoc);
  const clase = claseDeTipo(tipo, pendiente.clase);
  if (!tipo) return { error: preguntaTipo(usuario) };
  if ((tipo === 'factura' || tipo === 'remito') && !clase) return { error: preguntaClase(tipo) };
  const asignado = pendiente.asignadoId
    ? { id: pendiente.asignadoId, nombre: pendiente.asignadoNombre || '', email: '' }
    : usuarioCaptura(usuario);
  const subio = usuarioCaptura(usuario);
  const varios = pendiente.cajas && pendiente.cajas.length > 1 && pendiente.lecturas && pendiente.lecturas.length > 1;
  const paginas = [];
  const lecturas = [];
  if (varios) {
    const pagina = await normalizar(imagen.paginas[0]);
    const partes = await recortarDocumentos(pagina.buffer, pendiente.cajas);
    if (partes.length !== pendiente.lecturas.length) return { error: 'No pude separar esos comprobantes. Mandá la foto de nuevo.' };
    partes.forEach((parte, indice) => {
      paginas.push(parte.buffer);
      lecturas.push(pendiente.lecturas[indice]);
    });
  } else {
    paginas.push(...imagen.paginas);
    lecturas.push(pendiente.lectura || null);
  }
  const subidos = [];
  const repetidos = [];
  for (let i = 0; i < paginas.length; i += 1) {
    const lectura = lecturas[i];
    if (lectura && lectura.yaExiste) {
      repetidos.push(lectura);
      continue;
    }
    try {
      const doc = await crearCapturaPaginas(tipo, varios ? [paginas[i]] : paginas, asignado, clase, {
        lectura: lectura || null,
        subio,
      });
      subidos.push(doc);
    } catch (err) {
      if (err && err.status === 400 && /ya existe/.test(err.message || '')) {
        repetidos.push(lectura || {});
        continue;
      }
      if (err && err.status === 400) return { error: err.message };
      throw err;
    }
    if (!varios) break;
  }
  if (!subidos.length) {
    return { error: repetidos.length > 1 ? 'Esos comprobantes ya existen.' : avisoDocumentoExiste(tipo) };
  }
  const lineas = [];
  if (subidos.length === 1) {
    lineas.push(`Subido correctamente. Quedó vinculado a ${asignado.nombre || asignado.email || 'esa persona'}.`);
  } else {
    lineas.push(`Subí ${subidos.length} comprobantes por separado. Quedaron vinculados a ${asignado.nombre || asignado.email || 'esa persona'}.`);
  }
  for (const doc of subidos) {
    let carga = null;
    if (doc.clase === 'proveedores') {
      carga = await cargarOrdenDetectada(doc, usuarioCaptura(usuario));
    } else if (doc.tipo === 'remito') {
      carga = doc.ordenCargadaId
        ? { cargada: true, elegida: { numero: doc.ordenCargadaNumero } }
        : await cargarRemitoDetectado(doc);
    }
    if (doc.clase === 'proveedores' || doc.tipo === 'remito') {
      const nombre = doc.numero || doc.razonSocial || 'un comprobante';
      if (carga && carga.cargada && carga.elegida && carga.elegida.numero) {
        lineas.push(`${nombre}: lo asocié a ${carga.elegida.numero}.`);
      } else if (subidos.length === 1) {
        lineas.push('No se pudo asignarle nada.');
      } else {
        lineas.push(`${nombre}: no se pudo asignarle nada.`);
      }
    }
  }
  if (repetidos.length) {
    lineas.push(repetidos.length === 1 ? 'Uno ya existía y no lo subí.' : `${repetidos.length} ya existían y no los subí.`);
  }
  if (imagen.total > imagen.usadas) {
    lineas.push(`El PDF tenía ${imagen.total} páginas. Leí las primeras ${MAX_PAGINAS}.`);
  }
  if (pendiente.anterior) {
    lineas.push('Sigue pendiente lo anterior. Si era una cotización, respondé CONFIRMAR o no.');
  }
  return { texto: lineas.join('\n'), doc: subidos[0], docs: subidos };
}

async function seguirDocumento(telefonoCanon, pendiente, texto, usuario) {
  if (esCancelar(texto)) {
    await limpiarPendiente(telefonoCanon, pendiente);
    const aviso = pendiente && pendiente.anterior
      ? 'Listo, no guardé el archivo. Sigue pendiente lo anterior.'
      : 'Listo, no guardé el archivo.';
    return { texto: aviso };
  }
  if (esVolver(texto)) {
    const actual = { ...pendiente, paso: 'tipo', tipoDoc: '', clase: '', cantidad: '', lectura: null, lecturas: null, cajas: null };
    await guardarPendiente(telefonoCanon, actual);
    return { texto: preguntaTipo(usuario) };
  }
  const actual = { ...pendiente };
  if (actual.paso === 'confirmar') {
    if (esSi(texto)) {
      const guardado = await guardarDocumento(actual, usuario);
      if (guardado.error && (guardado.error === preguntaTipo(usuario) || guardado.error === preguntaClase(actual.tipoDoc))) {
        await guardarPendiente(telefonoCanon, actual);
        return { texto: guardado.error };
      }
      await limpiarPendiente(telefonoCanon, actual);
      if (guardado.error) return { texto: guardado.error };
      return { texto: guardado.texto };
    }
    const encontrado = await buscarUsuario(texto);
    if (!encontrado) {
      return { texto: `No encontré a esa persona. Escribí el nombre como figura en Usuarios, o sí para dejarlo vinculado a ${actual.asignadoNombre || 'esa persona'}.` };
    }
    actual.asignadoId = String(encontrado._id);
    actual.asignadoNombre = encontrado.nombre || encontrado.email || '';
    await guardarPendiente(telefonoCanon, actual);
    return { texto: await preguntaConfirmarDoc(actual) };
  }
  if (actual.paso === 'cantidad') {
    const cantidad = leerCantidad(texto);
    if (!cantidad) return { texto: preguntaCantidad() };
    actual.cantidad = cantidad;
    actual.paso = 'listo';
  } else if (actual.paso === 'tipo' || actual.paso === 'otra' || !actual.tipoDoc) {
    const tipo = leerTipo(texto);
    if (!tipo) return { texto: preguntaTipo(usuario) };
    if (tipo === 'adelanto') return { texto: preguntaTipo(usuario) };
    if (tipo === 'viaticos' || tipo === 'recuperoiva') {
      actual.tipoDoc = 'factura';
      actual.clase = tipo;
      actual.paso = 'listo';
    } else {
      actual.tipoDoc = tipo;
      actual.clase = claseNombrada(tipo, texto);
      if (tipo === 'cheque' || actual.clase) actual.paso = 'listo';
      else {
        actual.paso = 'clase';
        await guardarPendiente(telefonoCanon, actual);
        return { texto: preguntaClase(tipo) };
      }
    }
  } else if (actual.paso === 'clase') {
    const clase = leerClase(actual.tipoDoc, texto);
    if (!clase) return { texto: preguntaClase(actual.tipoDoc) };
    actual.clase = clase;
    actual.paso = 'listo';
  }
  if (!actual.archivo) {
    await guardarPendiente(telefonoCanon, actual);
    return { texto: 'Mandame la foto o el PDF.' };
  }
  if (!actual.cantidad) {
    actual.paso = 'cantidad';
    await guardarPendiente(telefonoCanon, actual);
    return { texto: preguntaCantidad() };
  }
  const leido = await leerDocumento(actual);
  if (leido.error) return { texto: leido.error };
  const tipoLeido = tipoDe(actual.tipoDoc);
  const corto = usuarioCaptura(usuario);
  if (leido.lecturas && leido.lecturas.length > 1) {
    const lecturas = [];
    for (const item of leido.lecturas) {
      const lectura = corregirLecturaEmpresa(item, tipoLeido);
      lectura.yaExiste = await documentoYaCargado(tipoLeido, lectura);
      lecturas.push(lectura);
    }
    if (lecturas.every((lectura) => lectura.yaExiste)) {
      await limpiarPendiente(telefonoCanon, actual);
      return { texto: 'Esos comprobantes ya existen.' };
    }
    actual.paso = 'confirmar';
    actual.lecturas = lecturas;
    actual.cajas = leido.cajas;
    actual.lectura = lecturas.find((lectura) => !lectura.yaExiste) || lecturas[0];
    actual.asignadoId = corto.id;
    actual.asignadoNombre = corto.nombre || corto.email || 'esa persona';
    await guardarPendiente(telefonoCanon, actual);
    return { texto: await preguntaConfirmarDoc(actual) };
  }
  const lectura = corregirLecturaEmpresa(leido.lectura, tipoLeido);
  if (await documentoYaCargado(tipoLeido, lectura)) {
    await limpiarPendiente(telefonoCanon, actual);
    return { texto: avisoDocumentoExiste(tipoLeido) };
  }
  actual.paso = 'confirmar';
  actual.lectura = lectura;
  actual.lecturas = null;
  actual.cajas = null;
  actual.asignadoId = corto.id;
  actual.asignadoNombre = corto.nombre || corto.email || 'esa persona';
  await guardarPendiente(telefonoCanon, actual);
  return { texto: await preguntaConfirmarDoc(actual) };
}

module.exports = {
  esPdf,
  esVolver,
  sigueEscaneo,
  preguntaTipo,
  preguntaClase,
  preguntaCantidad,
  leerTipo,
  leerClase,
  leerCantidad,
  eligeAdelanto,
  listoParaGuardar,
  recibirPdf: recibirArchivo,
  recibirArchivo,
  empezarEscaneo,
  seguirDocumento,
  limpiarPendiente,
};
