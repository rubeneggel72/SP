const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const { sesion, ejecutar, texto, fallo } = require('./odoo');
const { formatCantidad, formatPrecio, formatIva, ivaDe } = require('./format');
const OrdenCompra = require('../models/OrdenCompra');
const PlantillaPdf = require('../models/PlantillaPdf');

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

function webLinda(url) {
  const host = texto(url).replace(/^https?:\/\//i, '').replace(/\/$/, '');
  if (!host) return '';
  if (/^www\./i.test(host) || host.split('.').length > 2) return host;
  return `www.${host}`;
}

function monedaSimbolo(moneda) {
  return texto(moneda && moneda.symbol) || texto(moneda && moneda.name) || '$';
}

function direccion(parte) {
  const lineas = [];
  if (!parte) return lineas;
  if (parte.calle) lineas.push(parte.calle);
  if (parte.calle2) lineas.push(parte.calle2);
  const ciudad = [parte.ciudad, parte.provincia, parte.cp].filter(Boolean).join(' ');
  if (ciudad) lineas.push(ciudad);
  if (parte.pais) lineas.push(parte.pais);
  if (parte.telefono) lineas.push(parte.telefono);
  if (parte.cuit) lineas.push(`CUIT: ${parte.cuit}`);
  return lineas;
}

function htmlATexto(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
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

function armarParte(fila) {
  return {
    nombre: texto(fila && fila.name),
    calle: texto(fila && fila.street),
    calle2: texto(fila && fila.street2),
    ciudad: texto(fila && fila.city),
    provincia: provincia(fila && fila.state_id),
    cp: texto(fila && fila.zip),
    pais: texto(fila && fila.country_id),
    cuit: texto(fila && fila.vat),
    telefono: texto(fila && (fila.phone || fila.mobile)),
    email: texto(fila && fila.email),
    web: webLinda(fila && fila.website),
  };
}

function enlaceDe(linea) {
  return texto(linea.x_studio_related_field_81_1jp8j9iod) || texto(linea.x_studio_related_field_10u_1k50h9k70);
}

async function leerImpresion(id) {
  const uid = await sesion();
  const infoOrden = await ejecutar(uid, 'purchase.order', 'fields_get', [[
    'name', 'state', 'partner_id', 'partner_ref', 'user_id', 'date_order', 'date_approve', 'date_planned',
    'amount_untaxed', 'amount_tax', 'amount_total', 'currency_id', 'company_id', 'note', 'payment_term_id',
    'dest_address_id', 'x_studio_titulo', 'x_studio_links', 'x_studio_ingles', 'x_studio_con_precios_1',
  ]], { attributes: ['string'] });
  const camposOrden = camposPresentes(infoOrden, [
    'name', 'state', 'partner_id', 'partner_ref', 'user_id', 'date_order', 'date_approve', 'date_planned',
    'amount_untaxed', 'amount_tax', 'amount_total', 'currency_id', 'company_id', 'note', 'payment_term_id',
    'dest_address_id', 'x_studio_titulo', 'x_studio_links', 'x_studio_ingles', 'x_studio_con_precios_1',
  ]);
  const pedidos = await ejecutar(uid, 'purchase.order', 'read', [[id], camposOrden]);
  const pedido = pedidos[0];
  if (!pedido) throw fallo('No encontré la orden de compra.', 404);

  const partnerId = Array.isArray(pedido.partner_id) ? pedido.partner_id[0] : null;
  const companyId = Array.isArray(pedido.company_id) ? pedido.company_id[0] : null;
  const currencyId = Array.isArray(pedido.currency_id) ? pedido.currency_id[0] : null;
  const destinoId = Array.isArray(pedido.dest_address_id) ? pedido.dest_address_id[0] : null;
  const [proveedor, empresa, moneda, destino, local] = await Promise.all([
    leerUno(uid, 'res.partner', partnerId, ['name', 'street', 'street2', 'city', 'state_id', 'zip', 'country_id', 'vat', 'phone', 'mobile']),
    leerUno(uid, 'res.company', companyId, ['name', 'street', 'street2', 'city', 'state_id', 'zip', 'country_id', 'email', 'website', 'phone']),
    leerUno(uid, 'res.currency', currencyId, ['name', 'symbol']),
    leerUno(uid, 'res.partner', destinoId, ['name', 'street', 'street2', 'city', 'state_id', 'zip', 'country_id', 'phone', 'mobile']),
    OrdenCompra.findOne({ odooId: id }).select('empresa sinIva lineasUno').lean(),
  ]);

  const infoLinea = await ejecutar(uid, 'purchase.order.line', 'fields_get', [[
    'sequence', 'display_type', 'product_id', 'name', 'product_qty', 'product_uom_id', 'price_unit',
    'discount', 'price_subtotal', 'tax_ids', 'x_studio_notas', 'x_studio_related_field_3c8_1jpai2sd9',
    'x_studio_related_field_63u_1k50ibcfg', 'x_studio_related_field_81_1jp8j9iod', 'x_studio_related_field_10u_1k50h9k70',
  ]], { attributes: ['string'] });
  const camposLinea = camposPresentes(infoLinea, [
    'sequence', 'display_type', 'product_id', 'name', 'product_qty', 'product_uom_id', 'price_unit',
    'discount', 'price_subtotal', 'tax_ids', 'x_studio_notas', 'x_studio_related_field_3c8_1jpai2sd9',
    'x_studio_related_field_63u_1k50ibcfg', 'x_studio_related_field_81_1jp8j9iod', 'x_studio_related_field_10u_1k50h9k70',
  ]);
  const crudas = await ejecutar(uid, 'purchase.order.line', 'search_read', [[['order_id', '=', id]]], {
    fields: camposLinea,
    order: 'sequence asc, id asc',
    limit: 300,
  });
  const impuestosIds = [...new Set(crudas.flatMap((linea) => (Array.isArray(linea.tax_ids) ? linea.tax_ids : [])))];
  const impuestos = new Map();
  if (impuestosIds.length) {
    const filas = await ejecutar(uid, 'account.tax', 'read', [impuestosIds, ['name', 'tax_label']]);
    filas.forEach((fila) => impuestos.set(fila.id, texto(fila.tax_label) || texto(fila.name)));
  }

  const ivas = new Map(((local && local.lineasUno) || []).map((fila) => [Number(fila.lineaId), fila.iva]));
  const lineas = crudas
    .filter((linea) => linea.display_type || Number(linea.product_qty) !== 0)
    .map((linea) => {
      const tipo = linea.display_type && linea.display_type !== false ? String(linea.display_type) : '';
      const producto = texto(linea.product_id);
      const nombreCompra = texto(linea.x_studio_related_field_63u_1k50ibcfg) || texto(linea.x_studio_related_field_3c8_1jpai2sd9);
      const descripcion = String(linea.name || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
      const nombreEs = producto || descripcion;
      const nombre = nombreCompra || nombreEs;
      let detalle = '';
      if (!tipo && descripcion && descripcion !== nombre && descripcion !== producto) detalle = descripcion;
      else if (!tipo && descripcion && producto && descripcion.startsWith(producto) && descripcion !== producto) {
        detalle = descripcion.slice(producto.length).trim();
      }
      const ids = Array.isArray(linea.tax_ids) ? linea.tax_ids : [];
      return {
        id: linea.id,
        tipo,
        nombre: tipo ? descripcion : nombre,
        nombreEs: tipo ? descripcion : nombreEs,
        detalle,
        notas: texto(linea.x_studio_notas),
        link: tipo ? '' : enlaceDe(linea),
        cantidad: Number(linea.product_qty) || 0,
        unidad: texto(linea.product_uom_id),
        precio: Number(linea.price_unit) || 0,
        descuento: Number(linea.discount) || 0,
        importe: Number(linea.price_subtotal) || 0,
        iva: ivaDe(ivas.has(linea.id) && ivas.get(linea.id) != null ? ivas.get(linea.id) : 21),
        impuestos: ids.map((item) => impuestos.get(item)).filter(Boolean).join(', '),
      };
    });

  const empresaParte = armarParte(empresa);
  if (local && local.empresa === 'ec2') empresaParte.nombre = 'ECU';
  const estado = pedido.state || '';
  return {
    numero: texto(pedido.name),
    estado,
    titulo: texto(pedido.x_studio_titulo),
    ingles: Boolean(pedido.x_studio_ingles),
    links: Boolean(pedido.x_studio_links),
    sinPrecios: Boolean(pedido.x_studio_con_precios_1),
    sinIva: Boolean(local && local.sinIva),
    referencia: texto(pedido.partner_ref),
    comprador: texto(pedido.user_id),
    fechaOrden: diaOdoo(estado === 'purchase' ? pedido.date_approve : pedido.date_order),
    llegada: diaOdoo(pedido.date_planned),
    pago: texto(pedido.payment_term_id),
    nota: htmlATexto(pedido.note),
    neto: Number(pedido.amount_untaxed) || 0,
    impuesto: Number(pedido.amount_tax) || 0,
    total: Number(pedido.amount_total) || 0,
    simbolo: monedaSimbolo(moneda),
    proveedor: armarParte(proveedor),
    destino: destino ? armarParte(destino) : null,
    empresa: empresaParte,
    lineas,
  };
}

function aplicarTotalesIva(datos) {
  const sinIva = Boolean(datos.sinIva);
  let neto = 0;
  let impuesto = 0;
  (datos.lineas || []).forEach((linea) => {
    if (!linea || linea.tipo) return;
    const base = Math.round((Number(linea.cantidad) || 0) * (Number(linea.precio) || 0) * 100) / 100;
    const iva = sinIva ? 0 : ivaDe(linea.iva == null ? 21 : linea.iva);
    const imp = sinIva ? 0 : Math.round(base * iva) / 100;
    linea.neto = base;
    linea.iva = iva;
    linea.impuesto = imp;
    linea.total = Math.round((base + imp) * 100) / 100;
    linea.importe = base;
    neto += base;
    impuesto += imp;
  });
  datos.neto = Math.round(neto * 100) / 100;
  datos.impuesto = Math.round(impuesto * 100) / 100;
  datos.total = Math.round((neto + impuesto) * 100) / 100;
}

async function logoActual() {
  const plantilla = await PlantillaPdf.findOne({ clave: 'cotizacion' }).select('logo').lean();
  if (plantilla && plantilla.logo && plantilla.logo.length) return Buffer.from(plantilla.logo.buffer || plantilla.logo);
  if (fs.existsSync(LOGO)) return fs.readFileSync(LOGO);
  return null;
}

function rotulos(ingles) {
  if (ingles) {
    return {
      solicitud: 'Request for Quotation #',
      orden: 'Purchase Order #',
      cancelada: 'Cancelled Purchase Order #',
      comprador: 'Buyer',
      referencia: 'Your Order Reference',
      fechaOrden: 'Order Date',
      fechaLimite: 'Order Deadline',
      llegada: 'Expected Arrival',
      envio: 'Shipping address',
      descripcion: 'DESCRIPTION',
      cantidad: 'QTY',
      precio: 'UNIT PRICE',
      descuento: 'DISC.',
      impuestos: 'TAXES',
      iva: 'VAT',
      importe: 'SUBTOTAL',
      totalLinea: 'TOTAL',
      subtotal: 'Net',
      ivaTotal: 'VAT',
      total: 'Total',
      pago: 'Payment Terms:',
      titulo: 'Title',
    };
  }
  return {
    solicitud: 'Solicitud de cotización #',
    orden: 'Orden de compra #',
    cancelada: 'Orden de compra cancelada #',
    comprador: 'Comprador',
    referencia: 'Su referencia de pedido',
    fechaOrden: 'Fecha de orden',
    fechaLimite: 'Fecha límite de orden',
    llegada: 'Llegada esperada',
    envio: 'Dirección de envío',
    descripcion: 'DESCRIPCIÓN',
    cantidad: 'CANT.',
    precio: 'P. UNITARIO',
    descuento: 'DESC.',
    impuestos: 'IMPUESTOS',
    iva: 'IVA',
    importe: 'SUBTOTAL',
    totalLinea: 'TOTAL',
    subtotal: 'Neto',
    ivaTotal: 'IVA',
    total: 'Total',
    pago: 'Términos de pago:',
    titulo: 'Título',
  };
}

function tituloDocumento(datos, t) {
  if (datos.estado === 'purchase') return `${t.orden} ${datos.numero}`;
  if (datos.estado === 'cancel') return `${t.cancelada} ${datos.numero}`;
  return `${t.solicitud} ${datos.numero}`;
}

function dibujarGancho(doc, x, y) {
  const escala = 16 / 24;
  doc.save();
  doc.translate(x, y).scale(escala);
  doc.path('M16.5 6.5v10.25a4.25 4.25 0 1 1-8.5 0V6a2.75 2.75 0 1 1 5.5 0v9.75a1.25 1.25 0 1 1-2.5 0V7.5h-1.5v8.25a2.75 2.75 0 1 0 5.5 0V6a4.25 4.25 0 1 0-8.5 0v10.75a5.75 5.75 0 1 0 11.5 0V6.5h-1.5z').fill(AZUL);
  doc.restore();
}

function generar(datos, logo) {
  const t = rotulos(datos.ingles);
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: MARGEN,
      bufferPages: true,
      info: { Title: `${tituloDocumento(datos, t)}`, Author: datos.empresa.nombre || 'EC-Sputnik' },
    });
    const partes = [];
    doc.on('data', (parte) => partes.push(parte));
    doc.on('end', () => resolve(Buffer.concat(partes)));
    doc.on('error', reject);

    const derecha = doc.page.width - MARGEN;
    const ancho = derecha - MARGEN;
    const pie = doc.page.height - 32;
    const PAD = 7;
    const verPrecio = !datos.sinPrecios;
    const verIva = verPrecio && !datos.sinIva;
    const columnas = [
      { id: 'desc', titulo: t.descripcion, flexible: true, align: 'left' },
      { id: 'link', titulo: '', ancho: 36, align: 'center' },
      { id: 'cant', titulo: t.cantidad, ancho: verPrecio ? 42 : 64, align: 'right' },
    ];
    if (verPrecio) columnas.push({ id: 'precio', titulo: t.precio, ancho: verIva ? 62 : 78, align: 'right' });
    if (verIva) columnas.push({ id: 'iva', titulo: t.iva, ancho: 40, align: 'right' });
    if (verPrecio) columnas.push({ id: 'importe', titulo: t.importe, ancho: verIva ? 68 : 82, align: 'right' });
    if (verIva) columnas.push({ id: 'total', titulo: t.totalLinea, ancho: 72, align: 'right' });
    const fijo = columnas.reduce((suma, col) => suma + (col.ancho || 0), 0);
    const descAncho = Math.max(150, ancho - fijo - PAD * 2);
    let x = MARGEN + PAD;
    columnas.forEach((col) => {
      col.x = x;
      col.w = col.flexible ? descAncho : col.ancho;
      x += col.w;
    });
    const col = (id) => columnas.find((item) => item.id === id);
    const ganchoLado = 16;
    function origenGancho() {
      const link = col('link');
      return link.x + (link.w - ganchoLado) / 2;
    }
    function ponerGancho(textoY, altoTexto, baja) {
      const gy = textoY + (altoTexto - ganchoLado) / 2 + (baja || 0);
      dibujarGancho(doc, origenGancho(), gy);
      return gy;
    }

    let y = MARGEN;

    function asegurar(alto) {
      if (y + alto <= pie) return;
      doc.addPage();
      y = MARGEN;
    }

    let tablaTope = null;
    const pieTabla = doc.page.height - 52;

    function cerrarTabla() {
      if (tablaTope == null) return;
      doc.save();
      doc.rect(MARGEN, tablaTope, ancho, Math.max(18, y - tablaTope)).strokeColor(LINEA).lineWidth(0.6).stroke();
      doc.restore();
      tablaTope = null;
      y += 10;
    }

    function asegurarLinea(alto) {
      if (y + alto + PAD <= pieTabla) return;
      y += PAD;
      cerrarTabla();
      doc.addPage();
      y = MARGEN;
      encabezadoTabla();
    }

    function bloqueDerecha(lineas, inicio, tamano, negrita) {
      let cursor = inicio;
      lineas.forEach((fila, indice) => {
        doc.font(indice === 0 && negrita ? FUENTE_NEGRITA : FUENTE).fontSize(tamano).fillColor(TINTA);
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
    const proveedorLineas = [datos.proveedor.nombre].concat(direccion(datos.proveedor)).filter(Boolean);
    const finProveedor = bloqueDerecha(proveedorLineas, y, 9, false);
    const tituloY = Math.max(MARGEN + 86, y);
    doc.font(FUENTE_NEGRITA).fontSize(15).fillColor(AZUL);
    doc.text(tituloDocumento(datos, t), MARGEN, tituloY, { width: ancho - 240 });
    y = Math.max(finProveedor + 12, tituloY + 24);
    if (datos.titulo) {
      doc.font(FUENTE).fontSize(10).fillColor(TINTA);
      doc.text(datos.titulo, MARGEN, y, { width: ancho - 240 });
      y += 16;
    }
    if (datos.destino && datos.destino.nombre) {
      doc.font(FUENTE_NEGRITA).fontSize(8).fillColor(SUAVE).text(t.envio, MARGEN, y);
      y += 12;
      doc.font(FUENTE).fontSize(9).fillColor(TINTA);
      [datos.destino.nombre].concat(direccion(datos.destino)).forEach((fila) => {
        doc.text(fila, MARGEN, y, { width: ancho - 240 });
        y += 12;
      });
      y += 4;
    }

    const metas = [];
    if (datos.comprador) metas.push([t.comprador, datos.comprador]);
    if (datos.referencia) metas.push([t.referencia, datos.referencia]);
    metas.push([datos.estado === 'purchase' ? t.fechaOrden : t.fechaLimite, datos.fechaOrden || '—']);
    if (datos.llegada) metas.push([t.llegada, datos.llegada]);
    const metaAncho = ancho / Math.max(metas.length, 1);
    metas.forEach((meta, indice) => {
      const mx = MARGEN + metaAncho * indice;
      doc.font(FUENTE).fontSize(8).fillColor(SUAVE).text(meta[0], mx, y, { width: metaAncho - 8 });
      doc.font(FUENTE).fontSize(10).fillColor(TINTA).text(meta[1], mx, y + 12, { width: metaAncho - 8 });
    });
    y += 36;

    function encabezadoTabla() {
      if (y + 28 > pieTabla) {
        doc.addPage();
        y = MARGEN;
      }
      tablaTope = y;
      y += PAD;
      doc.font(FUENTE_NEGRITA).fontSize(7.5).fillColor(SUAVE);
      const altoCab = doc.currentLineHeight();
      columnas.forEach((item) => {
        if (item.id === 'link' && datos.links) ponerGancho(y, altoCab);
        else if (item.id !== 'link') doc.text(item.titulo, item.x, y, { width: item.w, align: item.align });
      });
      y += 16;
      doc.moveTo(MARGEN, y).lineTo(derecha, y).strokeColor(LINEA).lineWidth(0.5).stroke();
      y += 6;
      primeraLinea = true;
    }

    let primeraLinea = true;
    encabezadoTabla();

    datos.lineas.forEach((linea) => {
      if (linea.tipo) {
        doc.font(linea.tipo === 'line_note' ? FUENTE : FUENTE_NEGRITA).fontSize(9);
        const alto = Math.max(14, doc.heightOfString(linea.nombre || '', { width: ancho - PAD * 2 }) + 4);
        asegurarLinea(alto + 8);
        if (!primeraLinea) {
          doc.moveTo(MARGEN, y).lineTo(derecha, y).strokeColor(LINEA).lineWidth(0.35).stroke();
          y += 5;
        }
        primeraLinea = false;
        doc.fillColor(TINTA).text(linea.nombre || '', MARGEN + PAD, y, { width: ancho - PAD * 2 });
        y += alto;
        return;
      }
      const desc = col('desc');
      const nombre = datos.ingles ? (linea.nombre || '—') : (linea.nombreEs || linea.nombre || '—');
      const detalle = datos.ingles ? linea.detalle : '';
      doc.font(FUENTE_NEGRITA).fontSize(9);
      const nombreAlto = doc.heightOfString(nombre, { width: desc.w });
      const altoNombre = doc.currentLineHeight();
      doc.font(FUENTE).fontSize(8);
      const detalleAlto = detalle ? doc.heightOfString(detalle, { width: desc.w }) : 0;
      const notasAlto = linea.notas ? doc.heightOfString(linea.notas, { width: desc.w }) : 0;
      const alto = nombreAlto + (detalle ? detalleAlto + 2 : 0) + (linea.notas ? notasAlto + 2 : 0) + 8;
      asegurarLinea(Math.max(alto, 18) + 8);
      if (!primeraLinea) {
        doc.moveTo(MARGEN, y).lineTo(derecha, y).strokeColor(LINEA).lineWidth(0.35).stroke();
        y += 5;
      }
      primeraLinea = false;
      const inicio = y;
      doc.font(FUENTE_NEGRITA).fontSize(9).fillColor(TINTA);
      doc.text(nombre, desc.x, y, { width: desc.w });
      let bajo = inicio + nombreAlto + 1;
      if (detalle) {
        doc.font(FUENTE).fontSize(8).fillColor(TINTA);
        doc.text(detalle, desc.x, bajo, { width: desc.w });
        bajo += detalleAlto + 1;
      }
      if (linea.notas) {
        doc.font(FUENTE).fontSize(8).fillColor(SUAVE);
        doc.text(linea.notas, desc.x, bajo, { width: desc.w });
      }
      const link = col('link');
      if (datos.links && linea.link) {
        const gy = ponerGancho(inicio, altoNombre, 4);
        if (/^https?:\/\//i.test(linea.link)) doc.link(origenGancho() - 1, gy, 16, 16, linea.link);
      } else {
        doc.font(FUENTE).fontSize(9).fillColor(SUAVE);
        doc.text('-', link.x, inicio, { width: link.w, align: 'center' });
      }
      const cant = col('cant');
      doc.font(FUENTE).fontSize(9).fillColor(TINTA);
      doc.text(formatCantidad(linea.cantidad), cant.x, inicio, { width: cant.w, align: 'right' });
      const precio = col('precio');
      if (precio) {
        doc.font(FUENTE).fontSize(8).fillColor(TINTA);
        doc.text(formatPrecio(linea.precio), precio.x, inicio, { width: precio.w, align: 'right' });
      }
      const iva = col('iva');
      if (iva) {
        doc.font(FUENTE).fontSize(8).fillColor(TINTA);
        doc.text(`${formatIva(linea.iva)}%`, iva.x, inicio, { width: iva.w, align: 'right' });
      }
      const importe = col('importe');
      if (importe) {
        doc.font(FUENTE).fontSize(8).fillColor(TINTA);
        doc.text(`${datos.simbolo} ${formatPrecio(linea.neto == null ? linea.importe : linea.neto)}`, importe.x, inicio, { width: importe.w, align: 'right' });
      }
      const totalLinea = col('total');
      if (totalLinea) {
        doc.font(FUENTE).fontSize(8).fillColor(TINTA);
        doc.text(`${datos.simbolo} ${formatPrecio(linea.total)}`, totalLinea.x, inicio, { width: totalLinea.w, align: 'right' });
      }
      y = inicio + Math.max(alto, 18);
    });

    y += PAD;
    cerrarTabla();

    if (verPrecio) {
      const filasTotal = [];
      if (datos.sinIva) filasTotal.push({ etiqueta: t.total, valor: datos.neto, fuerte: true });
      else {
        filasTotal.push({ etiqueta: t.subtotal, valor: datos.neto, fuerte: false });
        filasTotal.push({ etiqueta: t.ivaTotal, valor: datos.impuesto, fuerte: false });
        filasTotal.push({ etiqueta: t.total, valor: datos.total, fuerte: true });
      }
      const cajaAncho = 250;
      const cajaX = derecha - cajaAncho;
      asegurar(filasTotal.length * 20 + 8);
      y += 6;
      filasTotal.forEach((fila) => {
        if (fila.fuerte) doc.rect(cajaX, y - 3, cajaAncho, 20).fill(TOTAL);
        else doc.moveTo(cajaX, y - 3).lineTo(derecha, y - 3).strokeColor(LINEA).lineWidth(0.5).stroke();
        doc.font(fila.fuerte ? FUENTE_NEGRITA : FUENTE).fontSize(9).fillColor(fila.fuerte ? '#ffffff' : TINTA);
        doc.text(fila.etiqueta, cajaX + 8, y, { width: 90 });
        doc.text(`${datos.simbolo} ${formatPrecio(fila.valor)}`, cajaX + 100, y, { width: cajaAncho - 110, align: 'right' });
        y += 20;
      });
      y += 12;
    }

    if (datos.nota) {
      doc.font(FUENTE).fontSize(9).fillColor(TINTA);
      const alto = doc.heightOfString(datos.nota, { width: ancho });
      asegurar(alto + 8);
      doc.text(datos.nota, MARGEN, y, { width: ancho });
      y += alto + 8;
    }
    if (datos.pago) {
      asegurar(16);
      doc.font(FUENTE_NEGRITA).fontSize(9).fillColor(TINTA);
      doc.text(`${t.pago} `, MARGEN, y, { continued: true });
      doc.font(FUENTE).text(datos.pago);
      y += 16;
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

function flagImpresion(valor, respaldo) {
  if (valor === '1' || valor === 'true') return true;
  if (valor === '0' || valor === 'false') return false;
  return respaldo;
}

async function generarPdfCompra(id, opciones) {
  const datos = await leerImpresion(id);
  if (opciones) {
    datos.ingles = flagImpresion(opciones.ingles, datos.ingles);
    datos.links = flagImpresion(opciones.links, datos.links);
    datos.sinPrecios = flagImpresion(opciones.sinPrecios, datos.sinPrecios);
    datos.sinIva = flagImpresion(opciones.sinIva, datos.sinIva);
  }
  aplicarTotalesIva(datos);
  const logo = await logoActual();
  const buffer = await generar(datos, logo);
  const prefijo = datos.estado === 'purchase' ? 'orden-compra' : 'solicitud-compra';
  return { buffer, nombre: `${prefijo}-${datos.numero || id}.pdf`, links: datos.lineas.filter((linea) => linea.link).length };
}

module.exports = { generarPdfCompra, leerImpresion, flagImpresion, aplicarTotalesIva };
