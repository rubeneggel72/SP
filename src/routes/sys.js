const express = require('express');
const { requireUser } = require('../middleware/auth');

const router = express.Router();
const SYS_URL = process.env.SYS_URL || 'http://vps-3900364-x.dattaweb.com:8081';

router.get('/sys', requireUser, (req, res) => {
  if (!res.locals.veVentas) return res.redirect('/');
  return res.redirect(SYS_URL);
});

module.exports = router;
