const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const sharp = require('sharp');
const { sesion, ejecutar, texto, fallo } = require('./odoo');
const { formatPrecio } = require('./format');
const ProductoStock = require('../models/ProductoStock');
const { telefonoCanon } = require('./botWhatsapp');
const { propia } = require('./foto');
const { asegurarAvatar } = require('./compras');
const PlantillaPdf = require('../models/PlantillaPdf');
const User = require('../models/User');
const OrdenVenta = require('../models/OrdenVenta');

const LOGO = path.join(__dirname, '../../assets/logo-cotizacion.png');
const AZUL = '#1e3a8a';
const TINTA = '#1f2937';
const SUAVE = '#64748b';
const LINEA = '#cbd5e1';
const TOTAL = '#1e293b';
const MARGEN = 36;

function fuente(archivo, respaldo) {
  const ruta = path.join('C:/Windows/Fonts', archivo);
  return fs.existsSync(ruta) ? ruta : respaldo;
}

const FUENTE = fuente('arial.ttf', 'Helvetica');
const FUENTE_NEGRITA = fuente('arialbd.ttf', 'Helvetica-Bold');

function provincia(valor) {
  return texto(valor).replace(/\s*\([^)]*\)\s*$/, '').trim();
}

function diaOdoo(valor) {
  const coincidencia = String(valor || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!coincidencia) return '';
  return `${coincidencia[3]}/${coincidencia[2]}/${coincidencia[1]}`;
}

function etiquetaImpuesto(nombre) {
  return String(nombre || '').replace(/\bVAT\b/g, 'IVA');
}

function webLinda(url) {
  const host = texto(url).replace(/^https?:\/\//i, '').replace(/\/$/, '');
  if (!host) return '';
  if (/^www\./i.test(host) || host.split('.').length > 2) return host;
  return `www.${host}`;
}

function monedaSimbolo(moneda) {
  return texto(moneda && moneda.symbol) || texto(moneda && moneda.name) || '$';
}

function direccion(partido) {
  const lineas = [];
  if (partido.calle) lineas.push(partido.calle);
  if (partido.calle2) lineas.push(partido.calle2);
  const ciudad = [partido.ciudad, partido.provincia, partido.cp].filter(Boolean).join(' ');
  if (ciudad) lineas.push(ciudad);
  if (partido.pais) lineas.push(partido.pais);
  return lineas;
}

function htmlALineas(html) {
  let negrita = false;
  const trozos = String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<strong[^>]*>/gi, '\u0001')
    .replace(/<\/strong>/gi, '\u0002')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
  const lineas = [];
  trozos.split('\n').forEach((fila) => {
    const entra = negrita;
    let textoFila = '';
    let vioInicio = false;
    for (const char of fila) {
      if (char === '\u0001') {
        negrita = true;
        vioInicio = true;
      } else if (char === '\u0002') negrita = false;
      else textoFila += char;
    }
    const limpio = textoFila.replace(/\s+/g, ' ').trim();
    if (limpio) lineas.push({ texto: limpio, negrita: entra || vioInicio });
  });
  return lineas;
}

function camposPresentes(info, lista) {
  return lista.filter((campo) => info[campo]);
}

async function leerUno(uid, modelo, id, lista) {
  if (!id) return null;
  const info = await ejecutar(uid, modelo, 'fields_get', [lista], { attributes: ['string'] });
  const campos = camposPresentes(info, lista);
  if (!campos.length) return null;
  const filas = await ejecutar(uid, modelo, 'read', [[id], campos]);
  return filas[0] || null;
}

async function leerImpresion(id) {
  const uid = await sesion();
  const pedido = await leerUno(uid, 'sale.order', id, [
    'name', 'partner_id', 'user_id', 'date_order', 'validity_date', 'note',
    'amount_untaxed', 'amount_tax', 'amount_total', 'currency_id', 'company_id',
  ]);
  if (!pedido) throw fallo('No encontré la cotización.', 404);
  const partnerId = Array.isArray(pedido.partner_id) ? pedido.partner_id[0] : null;
  const companyId = Array.isArray(pedido.company_id) ? pedido.company_id[0] : null;
  const currencyId = Array.isArray(pedido.currency_id) ? pedido.currency_id[0] : null;
  const [cliente, empresa, moneda] = await Promise.all([
    leerUno(uid, 'res.partner', partnerId, ['name', 'street', 'street2', 'city', 'state_id', 'country_id', 'vat']),
    leerUno(uid, 'res.company', companyId, ['name', 'street', 'street2', 'city', 'state_id', 'zip', 'country_id', 'email', 'website']),
    leerUno(uid, 'res.currency', currencyId, ['name', 'symbol']),
  ]);
  const infoLinea = await ejecutar(uid, 'sale.order.line', 'fields_get', [[
    'sequence', 'display_type', 'product_id', 'name', 'product_uom_qty', 'product_uom_id',
    'price_unit', 'discount', 'price_subtotal', 'price_tax', 'tax_ids',
  ]], { attributes: ['string'] });
  const camposLinea = camposPresentes(infoLinea, [
    'sequence', 'display_type', 'product_id', 'name', 'product_uom_qty', 'product_uom_id',
    'price_unit', 'discount', 'price_subtotal', 'price_tax', 'tax_ids',
  ]);
  const crudas = await ejecutar(uid, 'sale.order.line', 'search_read', [[['order_id', '=', id]]], {
    fields: camposLinea,
    order: 'sequence asc, id asc',
    limit: 200,
  });
  const impuestosIds = [...new Set(crudas.flatMap((linea) => (Array.isArray(linea.tax_ids) ? linea.tax_ids : [])))];
  const impuestos = new Map();
  if (impuestosIds.length) {
    const filas = await ejecutar(uid, 'account.tax', 'read', [impuestosIds, ['name']]);
    filas.forEach((fila) => impuestos.set(fila.id, texto(fila.name)));
  }
  const lineas = crudas.map((linea) => {
    const tipo = linea.display_type && linea.display_type !== false ? String(linea.display_type) : '';
    const producto = texto(linea.product_id);
    let nombre = String(linea.name || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    let detalle = '';
    if (!tipo && producto && nombre.startsWith(producto)) {
      detalle = nombre.slice(producto.length).trim();
      nombre = producto;
    } else {
      const corte = nombre.indexOf('\n');
      if (corte >= 0) {
        detalle = nombre.slice(corte + 1).trim();
        nombre = nombre.slice(0, corte).trim();
      }
    }
    const ids = Array.isArray(linea.tax_ids) ? linea.tax_ids : [];
    const productoId = Array.isArray(linea.product_id) ? Number(linea.product_id[0]) : Number(linea.product_id);
    return {
      id: Number(linea.id) || 0,
      productoId: Number.isFinite(productoId) && productoId > 0 ? productoId : null,
      tipo,
      nombre: nombre.trim(),
      detalle,
      cantidad: Number(linea.product_uom_qty) || 0,
      unidad: texto(linea.product_uom_id) || 'Cantidad',
      precio: Number(linea.price_unit) || 0,
      descuento: Number(linea.discount) || 0,
      importe: Number(linea.price_subtotal) || 0,
      impuesto: Number(linea.price_tax) || 0,
      impuestos: etiquetaImpuesto(ids.map((item) => impuestos.get(item)).filter(Boolean).join(', ')),
    };
  });
  const armarParte = (fila) => ({
    nombre: texto(fila && fila.name),
    calle: texto(fila && fila.street),
    calle2: texto(fila && fila.street2),
    ciudad: texto(fila && fila.city),
    provincia: provincia(fila && fila.state_id),
    cp: texto(fila && fila.zip),
    pais: texto(fila && fila.country_id),
    cuit: texto(fila && fila.vat),
    email: texto(fila && fila.email),
    web: webLinda(fila && fila.website),
  });
  return {
    numero: texto(pedido.name),
    fecha: diaOdoo(pedido.date_order),
    vencimiento: diaOdoo(pedido.validity_date),
    vendedor: texto(pedido.user_id),
    vendedorId: Array.isArray(pedido.user_id) ? pedido.user_id[0] : null,
    nota: htmlALineas(pedido.note),
    neto: Number(pedido.amount_untaxed) || 0,
    impuesto: Number(pedido.amount_tax) || 0,
    total: Number(pedido.amount_total) || 0,
    requiereIva: true,
    agregarFoto: false,
    simbolo: monedaSimbolo(moneda),
    cliente: armarParte(cliente),
    empresa: armarParte(empresa),
    lineas,
  };
}

function dinero(simbolo, valor) {
  return `${simbolo} ${formatPrecio(valor)}`;
}

function cantidadPdf(valor) {
  return Number(valor || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function porcentaje(valor) {
  return Number(valor || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const AREAS_3 = new Set([
  '220', '221', '223', '230', '236', '237', '249', '260', '261', '263', '264', '266',
  '280', '291', '297', '298', '299', '336', '341', '342', '343', '345', '348', '351',
  '353', '358', '362', '364', '370', '376', '379', '380', '381', '383', '385', '387', '388',
]);

function formatoTelefonoPdf(valor) {
  const canon = telefonoCanon(valor);
  if (!canon) return '';
  if (canon.startsWith('549') && canon.length >= 12) {
    const resto = canon.slice(3);
    let area = resto.slice(0, 4);
    if (resto.startsWith('11')) area = '11';
    else if (AREAS_3.has(resto.slice(0, 3))) area = resto.slice(0, 3);
    const local = resto.slice(area.length);
    return `+54 9 ${area} ${local}`.trim();
  }
  return canon.startsWith('54') ? `+${canon}` : canon;
}

function archivoAvatar(avatar) {
  const limpio = String(avatar || '').split('?')[0];
  if (!propia(limpio)) return '';
  return path.join(__dirname, '../../public', limpio);
}

async function fichaVendedor(vendedorId, nombreOdoo) {
  const ficha = {
    nombre: nombreOdoo || '',
    email: '',
    telefono: '',
    foto: null,
  };
  let login = '';
  let emailOdoo = '';
  let telefonoOdoo = '';
  let fotoOdoo = null;
  if (vendedorId) {
    try {
      const uid = await sesion();
      const info = await ejecutar(uid, 'res.users', 'fields_get', [['login', 'email', 'phone', 'partner_id', 'avatar_128']], { attributes: ['string'] });
      const campos = ['name'].concat(['login', 'email', 'phone', 'partner_id', 'avatar_128'].filter((campo) => info[campo]));
      const filas = await ejecutar(uid, 'res.users', 'read', [[vendedorId], campos]);
      const fila = filas[0];
      if (fila) {
        if (!ficha.nombre) ficha.nombre = texto(fila.name);
        login = String(fila.login || '').trim().toLowerCase();
        emailOdoo = String(texto(fila.email) || '').trim().toLowerCase();
        telefonoOdoo = texto(fila.phone);
        if (fila.avatar_128 && fila.avatar_128 !== false) fotoOdoo = Buffer.from(fila.avatar_128, 'base64');
        if (!telefonoOdoo && Array.isArray(fila.partner_id)) {
          const partner = await leerUno(uid, 'res.partner', fila.partner_id[0], ['phone', 'mobile']);
          telefonoOdoo = texto(partner && (partner.mobile || partner.phone));
        }
      }
    } catch (err) {
      fotoOdoo = null;
    }
  }
  const correos = [...new Set([login, emailOdoo].filter(Boolean))];
  const usuario = correos.length
    ? await User.findOne({ email: { $in: correos } }).select('nombre email avatar whatsapp whatsappCanon').lean()
    : null;
  if (usuario) {
    if (usuario.nombre) ficha.nombre = usuario.nombre;
    ficha.email = usuario.email || '';
    ficha.telefono = formatoTelefonoPdf(usuario.whatsapp || usuario.whatsappCanon);
    const archivo = archivoAvatar(usuario.avatar);
    if (archivo && fs.existsSync(archivo)) ficha.foto = fs.readFileSync(archivo);
  }
  if (!ficha.telefono) ficha.telefono = formatoTelefonoPdf(telefonoOdoo);
  if (!ficha.foto && fotoOdoo) ficha.foto = fotoOdoo;
  if (!ficha.foto && vendedorId) {
    try { ficha.foto = await asegurarAvatar(vendedorId); } catch (err) { ficha.foto = null; }
  }
  return ficha;
}

async function logoActual() {
  const plantilla = await PlantillaPdf.findOne({ clave: 'cotizacion' }).select('logo').lean();
  if (plantilla && plantilla.logo && plantilla.logo.length) return Buffer.from(plantilla.logo.buffer || plantilla.logo);
  if (fs.existsSync(LOGO)) return fs.readFileSync(LOGO);
  return null;
}

function generar(datos, logo) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: MARGEN,
      bufferPages: true,
      info: { Title: `Cotización ${datos.numero}`, Author: datos.empresa.nombre || 'EC-Sputnik' },
    });
    const partes = [];
    doc.on('data', (parte) => partes.push(parte));
    doc.on('end', () => resolve(Buffer.concat(partes)));
    doc.on('error', reject);

    const derecha = doc.page.width - MARGEN;
    const ancho = derecha - MARGEN;
    const pie = doc.page.height - 32;
    const productos = datos.lineas.filter((linea) => !linea.tipo);
    const hayDescuento = productos.some((linea) => linea.descuento > 0.009);
    const hayImpuesto = datos.requiereIva !== false && (datos.impuesto > 0.009 || productos.some((linea) => linea.impuesto > 0.009));
    const columnas = [
      { id: 'desc', titulo: 'DESCRIPCIÓN', flexible: true, align: 'left' },
      { id: 'cant', titulo: 'CANTIDAD', ancho: 68, align: 'center' },
      { id: 'precio', titulo: 'PRECIO UNITARIO', ancho: 78, align: 'right' },
    ];
    if (hayDescuento) columnas.push({ id: 'descuento', titulo: 'DISC.%', ancho: 48, align: 'right' });
    if (hayImpuesto) columnas.push({ id: 'tax', titulo: 'TAXES', ancho: 58, align: 'right' });
    columnas.push({ id: 'importe', titulo: 'IMPORTE', ancho: 86, align: 'right' });
    const fijo = columnas.reduce((suma, col) => suma + (col.ancho || 0), 0);
    const descAncho = Math.max(160, ancho - fijo);
    let x = MARGEN;
    columnas.forEach((col) => {
      col.x = x;
      col.w = col.flexible ? descAncho : col.ancho;
      x += col.w;
    });

    let y = MARGEN;

    function asegurar(alto) {
      if (y + alto <= pie) return;
      doc.addPage();
      y = MARGEN;
    }

    function bloqueDerecha(lineas, inicio, tamano, negrita) {
      doc.font(negrita ? FUENTE_NEGRITA : FUENTE).fontSize(tamano).fillColor(TINTA);
      let cursor = inicio;
      lineas.forEach((fila, indice) => {
        if (indice === 0 && negrita) doc.font(FUENTE_NEGRITA);
        else doc.font(FUENTE);
        const alto = doc.heightOfString(fila, { width: 230, align: 'right' });
        doc.text(fila, derecha - 230, cursor, { width: 230, align: 'right', lineGap: 1 });
        cursor += alto + 1;
      });
      return cursor;
    }

    if (logo) {
      try { doc.image(logo, MARGEN, y, { fit: [68, 68] }); } catch (err) { /* el logo no se pudo dibujar */ }
    }
    const empresaLineas = [datos.empresa.nombre].concat(direccion(datos.empresa)).filter(Boolean);
    const finEmpresa = bloqueDerecha(empresaLineas, y, 9, true);
    y = Math.max(y + 78, finEmpresa + 14);
    const clienteLineas = [datos.cliente.nombre].concat(direccion(datos.cliente)).filter(Boolean);
    if (datos.cliente.cuit) clienteLineas.push(`CUIT: ${datos.cliente.cuit}`);
    const finCliente = bloqueDerecha(clienteLineas, y, 9, false);
    const tituloY = Math.max(MARGEN + 86, y);
    doc.font(FUENTE_NEGRITA).fontSize(15).fillColor(AZUL);
    doc.text(`Número de cotización ${datos.numero}`, MARGEN, tituloY, { width: ancho - 240 });
    y = Math.max(finCliente + 16, tituloY + 28);

    const metas = [
      ['Fecha de cotización', datos.fecha || '—'],
      ['Vencimiento', datos.vencimiento || '—'],
      ['Vendedor', datos.vendedor || '—'],
    ];
    const metaAncho = ancho / metas.length;
    metas.forEach((meta, indice) => {
      const mx = MARGEN + metaAncho * indice;
      doc.font(FUENTE).fontSize(8).fillColor(SUAVE).text(meta[0], mx, y, { width: metaAncho - 8 });
      doc.font(FUENTE).fontSize(10).fillColor(TINTA).text(meta[1], mx, y + 12, { width: metaAncho - 8 });
    });
    y += 36;

    function encabezadoTabla() {
      asegurar(22);
      doc.font(FUENTE_NEGRITA).fontSize(7.5).fillColor(SUAVE);
      columnas.forEach((col) => {
        doc.text(col.titulo, col.x + 3, y, { width: col.w - 6, align: col.align });
      });
      y += 14;
      doc.moveTo(MARGEN, y).lineTo(derecha, y).strokeColor(LINEA).lineWidth(0.6).stroke();
      y += 6;
    }

    encabezadoTabla();

    function textoColumna(valor, col, tamano, color, negrita) {
      doc.font(negrita ? FUENTE_NEGRITA : FUENTE).fontSize(tamano).fillColor(color);
      doc.text(valor, col.x + 3, y, { width: col.w - 6, align: col.align });
    }

    datos.lineas.forEach((linea) => {
      if (linea.tipo) {
        doc.font(FUENTE).fontSize(9);
        const alto = Math.max(14, doc.heightOfString(linea.nombre, { width: columnas[0].w - 6 }) + 4);
        asegurar(alto + 4);
        doc.fillColor(TINTA).text(linea.nombre, columnas[0].x + 3, y, { width: columnas[0].w - 6 });
        y += alto;
        return;
      }
      const fotoLado = 72;
      const fotoHueco = 8;
      const foto = datos.agregarFoto && linea.foto ? linea.foto : null;
      const descAncho = columnas[0].w - 6;
      const detalleAncho = foto ? Math.max(48, descAncho - fotoLado - fotoHueco) : descAncho;
      doc.font(FUENTE).fontSize(8);
      const detalleAlto = linea.detalle ? doc.heightOfString(linea.detalle, { width: detalleAncho }) : 0;
      doc.font(FUENTE_NEGRITA).fontSize(9);
      const nombreAlto = doc.heightOfString(linea.nombre || '—', { width: descAncho });
      const bloqueBajo = foto ? Math.max(fotoLado, detalleAlto) : detalleAlto;
      const alto = nombreAlto + (foto || linea.detalle ? 3 : 0) + bloqueBajo + 22;
      asegurar(alto + 4);
      const inicio = y;
      doc.font(FUENTE_NEGRITA).fontSize(9).fillColor(TINTA);
      doc.text(linea.nombre || '—', columnas[0].x + 3, y, { width: descAncho });
      const yBajo = inicio + nombreAlto + 3;
      if (foto) {
        try {
          doc.image(foto, columnas[0].x + 3, yBajo, { fit: [fotoLado, fotoLado] });
        } catch (err) { /* la foto del producto no se pudo dibujar */ }
        if (linea.detalle) {
          doc.font(FUENTE).fontSize(8).fillColor(TINTA);
          doc.text(linea.detalle, columnas[0].x + 3 + fotoLado + fotoHueco, yBajo, { width: detalleAncho });
        }
      } else if (linea.detalle) {
        doc.font(FUENTE).fontSize(8).fillColor(TINTA);
        doc.text(linea.detalle, columnas[0].x + 3, yBajo, { width: descAncho });
      }
      const cant = columnas.find((col) => col.id === 'cant');
      const precio = columnas.find((col) => col.id === 'precio');
      const descuento = columnas.find((col) => col.id === 'descuento');
      const tax = columnas.find((col) => col.id === 'tax');
      const importe = columnas.find((col) => col.id === 'importe');
      y = inicio;
      textoColumna(cantidadPdf(linea.cantidad), cant, 9, TINTA, false);
      doc.font(FUENTE).fontSize(7).fillColor(SUAVE);
      doc.text(linea.unidad, cant.x + 3, inicio + 12, { width: cant.w - 6, align: 'center' });
      y = inicio;
      textoColumna(formatPrecio(linea.precio), precio, 9, TINTA, false);
      if (descuento) textoColumna(porcentaje(linea.descuento), descuento, 9, TINTA, false);
      if (tax) textoColumna(linea.impuestos || '', tax, 8, TINTA, false);
      textoColumna(dinero(datos.simbolo, linea.importe), importe, 9, TINTA, false);
      y = inicio + alto;
    });

    const grupos = new Map();
    productos.forEach((linea) => {
      if (linea.impuesto <= 0.009) return;
      const nombre = linea.impuestos || 'Impuestos';
      grupos.set(nombre, (grupos.get(nombre) || 0) + linea.impuesto);
    });
    const filasTotal = [];
    if (hayImpuesto) {
      filasTotal.push({ etiqueta: 'Subtotal', valor: datos.neto, fuerte: false });
      if (grupos.size) {
        grupos.forEach((valor, etiqueta) => filasTotal.push({ etiqueta, valor, fuerte: false }));
      } else {
        filasTotal.push({ etiqueta: 'Impuestos', valor: datos.impuesto, fuerte: false });
      }
    }
    filasTotal.push({ etiqueta: 'Total', valor: datos.total, fuerte: true });
    const cajaAncho = 250;
    const cajaX = derecha - cajaAncho;
    asegurar(filasTotal.length * 20 + 8);
    y += 6;
    filasTotal.forEach((fila) => {
      if (fila.fuerte) doc.rect(cajaX, y - 3, cajaAncho, 20).fill(TOTAL);
      else {
        doc.moveTo(cajaX, y - 3).lineTo(derecha, y - 3).strokeColor(LINEA).lineWidth(0.5).stroke();
      }
      doc.font(fila.fuerte ? FUENTE_NEGRITA : FUENTE).fontSize(9).fillColor(fila.fuerte ? '#ffffff' : TINTA);
      doc.text(fila.etiqueta, cajaX + 8, y, { width: 90 });
      doc.text(dinero(datos.simbolo, fila.valor), cajaX + 100, y, { width: cajaAncho - 110, align: 'right' });
      y += 20;
    });
    y += 16;

    const notas = datos.nota.slice();
    if (!notas.some((fila) => /t[ée]rminos y condiciones/i.test(fila.texto))) {
      notas.push({ texto: '(Ver en términos y condiciones)', negrita: false });
    }
    if (notas.length) {
      asegurar(28);
      const tituloGuardado = notas[0] && /^condiciones de venta$/i.test(notas[0].texto) ? notas[0] : null;
      const resto = tituloGuardado ? notas.slice(1) : notas;
      const terminos = resto.filter((fila) => /t[ée]rminos y condiciones/i.test(fila.texto));
      const condiciones = resto.filter((fila) => !/t[ée]rminos y condiciones/i.test(fila.texto));
      if (condiciones.length) {
        doc.font(FUENTE_NEGRITA).fontSize(11).fillColor(TINTA);
        const alto = doc.heightOfString('Condiciones de venta', { width: ancho });
        asegurar(alto + 4);
        doc.text('Condiciones de venta', MARGEN, y, { width: ancho, underline: true });
        y += alto + 6;
      }
      if (condiciones.length) {
        const renglon = condiciones.map((fila) => fila.texto).join('   ');
        doc.font(FUENTE).fontSize(9).fillColor(TINTA);
        const alto = doc.heightOfString(renglon, { width: ancho });
        asegurar(alto + 4);
        doc.text(renglon, MARGEN, y, { width: ancho });
        y += alto + 2;
      }
      terminos.forEach((fila) => {
        doc.font(FUENTE).fontSize(9).fillColor(TINTA);
        const alto = doc.heightOfString(fila.texto, { width: ancho });
        asegurar(alto + 4);
        doc.text(fila.texto, MARGEN, y, { width: ancho });
        y += alto + 2;
      });
    }
    const ficha = datos.fichaVendedor;
    if (ficha && (ficha.nombre || ficha.email || ficha.telefono || ficha.foto)) {
      const foto = 48;
      const textoAncho = 176;
      const bloque = foto + 10 + textoAncho;
      const altoBloque = 56;
      asegurar(altoBloque + 18);
      y += 14;
      const yBloque = y;
      const x = derecha - bloque;
      if (ficha.foto) {
        try {
          doc.save();
          doc.circle(x + foto / 2, yBloque + foto / 2, foto / 2).clip();
          doc.image(ficha.foto, x, yBloque, { fit: [foto, foto], align: 'center', valign: 'center' });
          doc.restore();
        } catch (err) {
          try { doc.restore(); } catch (cierre) { /* el recorte ya estaba cerrado */ }
        }
      }
      const tx = x + foto + 10;
      let ty = yBloque + 4;
      if (ficha.nombre) {
        doc.font(FUENTE_NEGRITA).fontSize(10).fillColor(TINTA);
        doc.text(ficha.nombre, tx, ty, { width: textoAncho });
        ty += Math.max(13, doc.heightOfString(ficha.nombre, { width: textoAncho }) + 1);
      }
      doc.font(FUENTE).fontSize(8).fillColor(SUAVE);
      if (ficha.email) {
        doc.text(ficha.email, tx, ty, { width: textoAncho });
        ty += 12;
      }
      if (ficha.telefono) doc.text(ficha.telefono, tx, ty, { width: textoAncho });
      y = yBloque + altoBloque;
    }
    const rango = doc.bufferedPageRange();
    for (let i = 0; i < rango.count; i += 1) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0;
      const base = doc.page.height - 36;
      doc.moveTo(MARGEN, base - 8).lineTo(derecha, base - 8).strokeColor(LINEA).lineWidth(0.4).stroke();
      const contacto = [datos.empresa.email ? `email: ${datos.empresa.email}` : '', datos.empresa.web].filter(Boolean).join(' - ');
      doc.font(FUENTE).fontSize(8).fillColor(SUAVE);
      doc.text(contacto, MARGEN, base, { width: ancho - 70, lineBreak: false });
      doc.text(`Página ${i + 1} / ${rango.count}`, MARGEN, base, { width: ancho, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}

function etiquetaIvaLocal(valor) {
  const n = Number(valor);
  if (!Number.isFinite(n)) return 'IVA 21%';
  const textoIva = Number.isInteger(n) ? String(n) : String(n).replace('.', ',');
  return `IVA ${textoIva}%`;
}

async function aplicarIvaLocal(datos, local) {
  const unos = new Map(((local && local.lineasUno) || []).map((fila) => [Number(fila.lineaId), fila]));
  const ids = [...new Set(datos.lineas.map((linea) => Number(linea.productoId)).filter(Boolean))];
  const productos = ids.length
    ? await ProductoStock.find({ odooId: { $in: ids } }).select('odooId iva').lean()
    : [];
  const ivaProducto = new Map(productos.map((producto) => [Number(producto.odooId), producto.iva]));
  let impuesto = 0;
  let neto = 0;
  datos.lineas.forEach((linea) => {
    if (linea.tipo) return;
    const guardada = unos.get(Number(linea.id));
    const ivaGuardado = guardada && guardada.iva != null && Number.isFinite(Number(guardada.iva))
      ? Number(guardada.iva)
      : null;
    const ivaProductoLinea = linea.productoId != null && ivaProducto.has(Number(linea.productoId))
      ? ivaProducto.get(Number(linea.productoId))
      : null;
    const iva = ivaGuardado != null
      ? ivaGuardado
      : (ivaProductoLinea != null && Number.isFinite(Number(ivaProductoLinea)) ? Number(ivaProductoLinea) : 21);
    const unoPorc = guardada && Number.isFinite(Number(guardada.unoPorc)) ? Number(guardada.unoPorc) : 100;
    const precio1 = Math.round(linea.importe * unoPorc) / 100;
    linea.impuesto = Math.round(precio1 * iva) / 100;
    linea.impuestos = linea.impuesto > 0.009 ? etiquetaIvaLocal(iva) : '';
    impuesto += linea.impuesto;
    neto += Number(linea.importe) || 0;
  });
  datos.neto = Math.round(neto * 100) / 100;
  datos.impuesto = Math.round(impuesto * 100) / 100;
  datos.total = Math.round((datos.neto + datos.impuesto) * 100) / 100;
}

function bufferImagenOdoo(valor) {
  if (!valor || valor === true) return null;
  const crudo = String(valor).replace(/\s/g, '');
  if (crudo.length < 40) return null;
  try {
    const buffer = Buffer.from(crudo, 'base64');
    return buffer.length > 24 ? buffer : null;
  } catch (err) {
    return null;
  }
}

async function fotoPdf(buffer) {
  if (!buffer) return null;
  try {
    return await sharp(buffer)
      .rotate()
      .resize(256, 256, { fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer();
  } catch (err) {
    return null;
  }
}

async function cargarFotosProducto(lineas) {
  const ids = [...new Set((lineas || []).map((linea) => Number(linea.productoId)).filter(Boolean))];
  if (!ids.length) return;
  let filas = [];
  try {
    const uid = await sesion();
    filas = await ejecutar(uid, 'product.product', 'read', [ids, ['image_256', 'image_128']]);
  } catch (err) {
    return;
  }
  const fotos = new Map();
  for (const fila of filas || []) {
    const original = bufferImagenOdoo(fila.image_256) || bufferImagenOdoo(fila.image_128);
    const foto = await fotoPdf(original);
    if (foto) fotos.set(Number(fila.id), foto);
  }
  (lineas || []).forEach((linea) => {
    if (linea.productoId && fotos.has(Number(linea.productoId))) {
      linea.foto = fotos.get(Number(linea.productoId));
    }
  });
}

async function generarPdfCotizacion(id) {
  const datos = await leerImpresion(id);
  const local = await OrdenVenta.findOne({ odooId: Number(id) }).select('requiereIva lineasUno agregarFoto').lean();
  datos.requiereIva = !local || local.requiereIva !== false;
  datos.agregarFoto = Boolean(local && local.agregarFoto);
  if (!datos.requiereIva) {
    datos.impuesto = 0;
    datos.total = datos.neto;
    datos.lineas.forEach((linea) => {
      linea.impuesto = 0;
      linea.impuestos = '';
    });
  } else {
    await aplicarIvaLocal(datos, local);
  }
  if (datos.agregarFoto) await cargarFotosProducto(datos.lineas);
  datos.fichaVendedor = await fichaVendedor(datos.vendedorId, datos.vendedor);
  const logo = await logoActual();
  const buffer = await generar(datos, logo);
  return { buffer, nombre: `cotizacion-${datos.numero || id}.pdf` };
}

module.exports = { generarPdfCotizacion };
