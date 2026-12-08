const root = document.getElementById('buscar');
const quoteId = root.dataset.cotizacion;
const aviso = document.getElementById('aviso');

root.addEventListener('dblclick', async (event) => {
  const tr = event.target.closest('tr.producto');
  if (!tr || tr.dataset.busy === '1') return;
  tr.dataset.busy = '1';
  aviso.textContent = 'Agregando…';
  try {
    const res = await fetch(`/cotizaciones/${quoteId}/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ productoId: tr.dataset.id }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      aviso.textContent = data.error || 'No se pudo agregar el producto.';
      return;
    }
    if (window.opener && !window.opener.closed) {
      window.opener.postMessage({ type: 'sputnik-item', item: data.item, actividad: data.actividad || null }, window.location.origin);
      aviso.textContent = `Se agregó ${data.item.nombre || data.item.modelo || 'el producto'}.`;
    } else {
      aviso.textContent = 'Se guardó en la cotización. Volvé a esa ventana y actualizala.';
    }
    tr.classList.add('recien');
    window.setTimeout(() => tr.classList.remove('recien'), 1200);
  } catch (err) {
    aviso.textContent = 'No se pudo agregar el producto.';
  } finally {
    tr.dataset.busy = '0';
  }
});
