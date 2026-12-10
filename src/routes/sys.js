const crypto = require('crypto');
const express = require('express');
const { requireUser } = require('../middleware/auth');

const router = express.Router();

function tokenDe(user) {
  const payload = Buffer.from(JSON.stringify({
    email: user.email,
    nombre: user.nombre || '',
    nivel: user.nivel || 'usuario',
    exp: Date.now() + 60000,
  })).toString('base64url');
  const firma = crypto.createHmac('sha256', process.env.SESSION_SECRET || 'sputnik-dev-secret')
    .update(payload)
    .digest('base64url');
  return `${payload}.${firma}`;
}

router.get('/sys', requireUser, (req, res) => {
  if (!res.locals.veVentas) return res.redirect('/');
  const host = req.hostname || '127.0.0.1';
  const puerto = process.env.SYS_PORT || '5050';
  return res.redirect(`${req.protocol}://${host}:${puerto}/entrar?t=${encodeURIComponent(tokenDe(req.session.user))}`);
});

module.exports = router;
