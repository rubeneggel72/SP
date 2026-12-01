function avisar(req, tipo, mensaje) {
  req.session.flash = { tipo, mensaje };
}

module.exports = { avisar };
