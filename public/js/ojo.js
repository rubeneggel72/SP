document.addEventListener('click', (event) => {
  const btn = event.target.closest('.ojo');
  if (!btn) return;
  let desc = null;
  if (btn.dataset.ojoTarget) {
    desc = document.getElementById(btn.dataset.ojoTarget);
  } else {
    const row = btn.closest('tr');
    desc = row && row.nextElementSibling;
    if (!desc || !desc.classList.contains('desc-row')) return;
  }
  if (!desc) return;
  const open = desc.hasAttribute('hidden');
  if (open) desc.removeAttribute('hidden');
  else desc.setAttribute('hidden', '');
  btn.classList.toggle('abierto', open);
  btn.setAttribute('aria-pressed', open ? 'true' : 'false');
  const label = open
    ? (btn.dataset.cerrar || 'Ocultar descripción')
    : (btn.dataset.abrir || 'Ver descripción');
  btn.title = label;
  btn.setAttribute('aria-label', label);
});
