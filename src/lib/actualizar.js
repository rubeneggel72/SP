const { quiereJson } = require('../middleware/auth');

function terminarActualizacion(req, res, destino) {
  if (quiereJson(req)) return res.json({ destino });
  return res.redirect(destino);
}

module.exports = { terminarActualizacion };
