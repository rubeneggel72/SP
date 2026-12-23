const crypto = require('crypto');

function claveCifrado() {
  const secreto = process.env.SESSION_SECRET || 'sputnik-dev-secret';
  return crypto.createHash('sha256').update(`sputnik-clave-usuario:${secreto}`).digest();
}

function cifrarClave(texto) {
  const valor = String(texto || '');
  if (!valor) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', claveCifrado(), iv);
  const cifrado = Buffer.concat([cipher.update(valor, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${cifrado.toString('base64')}`;
}

function descifrarClave(guardada) {
  const partes = String(guardada || '').split('.');
  if (partes.length !== 3) return '';
  try {
    const iv = Buffer.from(partes[0], 'base64');
    const tag = Buffer.from(partes[1], 'base64');
    const cifrado = Buffer.from(partes[2], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', claveCifrado(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(cifrado), decipher.final()]).toString('utf8');
  } catch (err) {
    return '';
  }
}

function claveValida(texto) {
  const valor = String(texto || '');
  if (valor.length < 6) return 'La contraseña tiene que tener al menos 6 caracteres.';
  if (valor.length > 200) return 'La contraseña es demasiado larga.';
  return '';
}

module.exports = { cifrarClave, descifrarClave, claveValida };
