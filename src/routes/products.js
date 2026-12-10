const express = require('express');
const multer = require('multer');
const Product = require('../models/Product');
const { requireAlgunaSeccion, requireAdmin } = require('../middleware/auth');
const { asyncRoute } = require('../lib/asyncRoute');
const { avisar } = require('../lib/flash');
const { filtroProductos } = require('../lib/texto');
const { pageNum, paginar } = require('../lib/paginacion');
const { importarProductos, exportarExcel } = require('../lib/excel');

const PAGE_SIZE = 12;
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
    return res.redirect('/productos');
  });
}

async function listar(req) {
  const q = String(req.query.q || '');
  const filtro = filtroProductos(q);
  const total = await Product.countDocuments(filtro);
  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const productos = await Product.find(filtro)
    .sort({ nombre: 1, modelo: 1, codigo: 1 })
    .skip((pagina - 1) * PAGE_SIZE)
    .limit(PAGE_SIZE)
    .select('codigo modelo nombre familia precioEst descripcion')
    .lean();
  return {
    q,
    total,
    pagina,
    paginas,
    productos,
    paginacion: paginar(pagina, paginas, q),
  };
}

router.get('/productos', requireAlgunaSeccion(['ventas', 'ordenesVenta', 'preeditor', 'stock']), asyncRoute(async (req, res) => {
  const datos = await listar(req);
  const catalogo = await Product.countDocuments();
  res.render('productos', {
    title: 'Producto-Ventas',
    seccion: 'productos',
    catalogo,
    ...datos,
  });
}));

router.get('/productos/descargar', requireAdmin, asyncRoute(async (req, res) => {
  const productos = await Product.find()
    .select('codigo precioEst campos')
    .lean();
  const archivo = exportarExcel(productos);
  res.setHeader('Content-Type', 'application/vnd.ms-excel');
  res.setHeader('Content-Disposition', 'attachment; filename="productos.xls"');
  res.send(archivo);
}));

router.post('/productos/importar', requireAdmin, subirExcel, asyncRoute(async (req, res) => {
  if (!req.file) {
    avisar(req, 'error', 'Elegí un archivo Excel.');
    return res.redirect('/productos');
  }
  try {
    const resultado = await importarProductos(req.file.buffer, {
      reemplazar: req.body.reemplazar === '1',
    });
    const partes = [
      `Se procesaron ${resultado.leidas} productos:`,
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
  res.redirect('/productos');
}));

module.exports = router;
