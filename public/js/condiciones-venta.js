(function () {
  const caja = document.querySelector('[data-condiciones]');
  if (!caja) return;
  const check = document.querySelector('[data-condiciones-check]');
  const bloque = caja.querySelector('[data-condiciones-caja]');
  const texto = caja.querySelector('[data-condiciones-texto]');
  const defecto = caja.querySelector('[data-condiciones-defecto]');
  if (!check || !bloque || !texto) return;

  function sync() {
    const activo = check.checked;
    bloque.hidden = !activo;
    texto.disabled = !activo || check.disabled;
    if (activo && !String(texto.value || '').trim() && defecto) texto.value = defecto.value;
  }

  check.addEventListener('change', sync);
  sync();
})();
