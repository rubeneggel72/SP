const express = require('express');
const multer = require('multer');
const Tablero = require('../models/Tablero');
const { requireAdmin } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { avisar } = require('../lib/flash');
const { filtroProductos } = require('../lib/texto');
const { pageNum, paginar } = require('../lib/paginacion');
const { importarProductos, exportarExcel } = require('../lib/excel');

const PAGE_SIZE = 50;
const RUTA = '/administrador/tableros';
const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/\.xlsx?$/i.test(file.originalname)) return cb(null, true);
    return cb(new Error('Solo se aceptan archivos Excel .xlsx o .xls'));
  },
});

function subirExcel(req, res, next) {
  upload.single('archivo')(req, res, (err) => {
    if (!err) return next();
    const mensaje = err.code === 'LIMIT_FILE_SIZE'
      ? 'El archivo supera los 15 MB.'
      : (err.message || 'No se pudo leer el archivo.');
    avisar(req, 'error', mensaje);
    return res.redirect(RUTA);
  });
}

function numeroCodigo(codigo) {
  const s = String(codigo || '').trim();
  if (!s) return Number.POSITIVE_INFINITY;
  let n;
  if (s.includes(',') && s.includes('.')) n = Number(s.replace(/\./g, '').replace(',', '.'));
  else if (s.includes(',')) n = Number(s.replace(',', '.'));
  else n = Number(s);
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
}

function columnasDe(docs) {
  const columnas = [];
  docs.forEach((doc) => {
    let previo = -1;
    (doc.campos || []).forEach((campo) => {
      if (!campo.nombre) return;
      const ya = columnas.indexOf(campo.nombre);
      if (ya >= 0) {
        previo = ya;
        return;
      }
      columnas.splice(previo + 1, 0, campo.nombre);
      previo += 1;
    });
  });
  return columnas;
}

async function listar(req) {
  const q = String(req.query.q || '');
  const filtro = filtroProductos(q);
  const encontrados = await Tablero.find(filtro).select('codigo campos').lean();
  encontrados.sort((a, b) => numeroCodigo(a.codigo) - numeroCodigo(b.codigo)
    || String(a.codigo).localeCompare(String(b.codigo), 'es'));
  const total = encontrados.length;
  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const tableros = encontrados.slice((pagina - 1) * PAGE_SIZE, pagina * PAGE_SIZE);
  const origen = q ? await Tablero.find().select('campos.nombre').lean() : encontrados;
  return {
    q,
    total,
    pagina,
    paginas,
    tableros,
    columnas: columnasDe(origen),
    paginacion: paginar(pagina, paginas, q),
  };
}

router.get('/ventas/tableros/descargar', requireAdmin, (req, res) => {
  res.redirect(301, `${RUTA}/descargar`);
});

router.get('/ventas/tableros', requireAdmin, (req, res) => {
  const consulta = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
  res.redirect(301, `${RUTA}${consulta}`);
});

router.get(RUTA, requireAdmin, asyncRoute(async (req, res) => {
  const datos = await listar(req);
  const catalogo = await Tablero.countDocuments();
  res.render('tableros', {
    title: 'Tableros de Potencia',
    seccion: 'tableros',
    catalogo,
    ...datos,
  });
}));

router.get(`${RUTA}/descargar`, requireAdmin, asyncRoute(async (req, res) => {
  const tableros = await Tablero.find()
    .select('codigo precioEst campos')
    .lean();
  const archivo = exportarExcel(tableros, 'TABLEROS', false);
  res.setHeader('Content-Type', 'application/vnd.ms-excel');
  res.setHeader('Content-Disposition', 'attachment; filename="tableros-potencia.xls"');
  res.send(archivo);
}));

router.post(`${RUTA}/importar`, requireAdmin, subirExcel, asyncRoute(async (req, res) => {
  if (!req.file) {
    avisar(req, 'error', 'Elegí un archivo Excel.');
    return res.redirect(RUTA);
  }
  try {
    const resultado = await importarProductos(req.file.buffer, {
      reemplazar: req.body.reemplazar === '1',
      modelo: Tablero,
      libre: true,
      vacio: 'El archivo no tiene filas con datos.',
    });
    const partes = [
      `Se procesaron ${resultado.leidas} tableros:`,
      `${resultado.nuevas} nuevos,`,
      `${resultado.actualizadas} actualizados.`,
    ];
    if (req.body.reemplazar === '1') partes.push(`Se quitaron ${resultado.quitados} que no estaban en el archivo.`);
    avisar(req, 'ok', partes.join(' '));
  } catch (err) {
    if (!err.status) console.error(err);
    avisar(req, 'error', err.status === 400
      ? err.message
      : 'No se pudo procesar el Excel. Revisá que la primera fila tenga los encabezados.');
  }
  res.redirect(RUTA);
}));

module.exports = router;
