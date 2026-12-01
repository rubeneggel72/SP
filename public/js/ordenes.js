document.querySelectorAll('tr.abre').forEach((tr) => {
  tr.addEventListener('dblclick', (event) => {
    if (event.target.closest('a, button, input, form')) return;
    const oc = event.target.closest('[data-oc]');
    if (oc && oc.dataset.oc) {
      window.open(oc.dataset.oc, '_blank', 'noopener');
      return;
    }
    if (tr.dataset.href) window.open(tr.dataset.href, '_blank', 'noopener');
  });
});

if (document.body.classList.contains('lista-fit')) {
  const caja = document.createElement('div');
  caja.className = 'campo-entero';
  caja.hidden = true;
  document.body.appendChild(caja);

  document.querySelectorAll('table.datos tbody td').forEach((td) => {
    if (td.classList.contains('ocultar') || td.classList.contains('vacio')) return;
    const campo = td.querySelector('.recorte') || td;
    let inicio = 0;
    let activo = false;

    const cerrar = () => {
      caja.hidden = true;
      activo = false;
    };

    td.addEventListener('pointerdown', (event) => {
      if (event.button != null && event.button !== 0) return;
      const texto = (campo.textContent || '').replace(/\s+/g, ' ').trim();
      if (!texto || texto === '—') return;
      inicio = performance.now();
      activo = true;
      caja.textContent = texto;
      caja.hidden = false;
      const margen = 8;
      let left = event.clientX;
      let top = event.clientY + 16;
      if (left + caja.offsetWidth > window.innerWidth - margen) {
        left = window.innerWidth - caja.offsetWidth - margen;
      }
      if (left < margen) left = margen;
      if (top + caja.offsetHeight > window.innerHeight - margen) {
        top = Math.max(margen, event.clientY - caja.offsetHeight - 12);
      }
      caja.style.left = `${left}px`;
      caja.style.top = `${top}px`;
      try { td.setPointerCapture(event.pointerId); } catch (error) { /* el puntero ya no está activo */ }
    });

    td.addEventListener('pointerup', () => {
      if (!activo) return;
      const sostuvo = performance.now() - inicio > 280;
      cerrar();
      if (!sostuvo) return;
      const cancelar = (click) => {
        click.preventDefault();
        click.stopPropagation();
        td.removeEventListener('click', cancelar, true);
      };
      td.addEventListener('click', cancelar, true);
    });
    td.addEventListener('pointercancel', cerrar);
  });
}

document.querySelectorAll('button.nota-ver').forEach((boton) => {
  const fila = boton.closest('tr');
  const detalle = fila ? fila.nextElementSibling : null;
  if (!detalle || !detalle.classList.contains('nota-fila')) return;
  const cerrar = () => { detalle.hidden = true; };
  boton.addEventListener('pointerdown', (event) => {
    if (event.button != null && event.button !== 0) return;
    event.preventDefault();
    detalle.hidden = false;
    boton.setPointerCapture(event.pointerId);
  });
  boton.addEventListener('pointerup', cerrar);
  boton.addEventListener('pointercancel', cerrar);
});
