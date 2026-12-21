const multer = require('multer');

const TOPE = 15 * 1024 * 1024;
const BLOQUEADOS = /\.(exe|bat|cmd|com|msi|scr|js|html|htm|shtml)$/i;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: TOPE, files: 8 },
  fileFilter: (req, file, cb) => {
    if (BLOQUEADOS.test(file.originalname || '')) {
      return cb(new Error('Ese tipo de archivo no se puede adjuntar.'));
    }
    return cb(null, true);
  },
});

function recibirAdjunto(req, res, next) {
  upload.single('archivo')(req, res, (err) => {
    if (!err) return next();
    const mensaje = err.code === 'LIMIT_FILE_SIZE'
      ? 'El archivo supera los 15 MB.'
      : (err.message || 'No se pudo leer el archivo.');
    return res.status(400).json({ error: mensaje });
  });
}

module.exports = { recibirAdjunto, TOPE };
