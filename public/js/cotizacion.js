const form = document.getElementById('form-cotizacion');
const quoteId = form.dataset.id;
const estado = document.getElementById('estado');
const cuerpo = document.getElementById('items-body');

function formatPrecio(n) {
  return Number(n).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function setEstado(texto) {
  estado.textContent = texto || '';
}

function itemsPayload() {
  return [...cuerpo.querySelectorAll('tr.item')].map((tr) => ({
    id: tr.dataset.id,
    cantidad: tr.querySelector('.cant').value,
    precioVenta: tr.querySelector('.precio').value,
  }));
}

async function guardar() {
  const res = await fetch(`/cotizaciones/${quoteId}/guardar`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      titulo: document.getElementById('titulo').value,
      numero: document.getElementById('numero-cotizacion').value,
      cliente: document.getElementById('cliente').value,
      nota: document.getElementById('nota').value,
      items: itemsPayload(),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    setEstado(data.error || 'No se pudo guardar.');
    return false;
  }
  setEstado('Cotización guardada.');
  return true;
}

function numero(valor) {
  const n = Number(String(valor ?? '').trim().replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

function actualizarTotal() {
  let total = 0;
  cuerpo.querySelectorAll('tr.item').forEach((tr) => {
    const cant = numero(tr.querySelector('.cant').value);
    const escrito = tr.querySelector('.precio').value.trim();
    const precio = escrito === '' ? numero(tr.dataset.precioEst) : numero(escrito);
    total += cant * precio;
  });
  const nodo = document.getElementById('total-cotizado');
  if (nodo) nodo.textContent = formatPrecio(total);
}

function pintarBandas() {
  cuerpo.querySelectorAll('tr.item').forEach((tr, i) => {
    tr.classList.toggle('banda', i % 2 === 1);
  });
}

function filaDescripcion(tr) {
  const desc = tr.nextElementSibling;
  return desc && desc.classList.contains('desc-row') ? desc : null;
}

function llenar(tr, desc, item) {
  tr.dataset.id = item.id;
  tr.dataset.precioEst = item.precioEst == null ? '' : item.precioEst;
  tr.querySelector('.cant').value = item.cantidad ?? 1;
  tr.querySelector('.modelo').textContent = item.modelo || '—';
  tr.querySelector('.nombre').textContent = item.nombre || '—';
  tr.querySelector('.familia').textContent = item.familia || '—';
  tr.querySelector('.est').textContent = item.precioEst == null ? '—' : formatPrecio(item.precioEst);
  const precio = tr.querySelector('.precio');
  precio.value = item.precioVenta == null ? '' : item.precioVenta;
  if (item.precioEst != null) {
    precio.placeholder = formatPrecio(item.precioEst);
    precio.classList.add('usa-est');
  }
  desc.querySelector('.desc-text').textContent = item.descripcion || 'Este producto no tiene campos con datos.';
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  guardar();
});

document.getElementById('btn-pdf').addEventListener('click', async () => {
  const ok = await guardar();
  if (ok) window.location.href = `/cotizaciones/${quoteId}/pdf`;
});

function elegirModoOdoo() {
  const dlg = document.getElementById('dlg-odoo');
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue), { once: true });
  });
}

document.getElementById('btn-odoo').addEventListener('click', async () => {
  const modo = await elegirModoOdoo();
  if (!modo) return;
  const ok = await guardar();
  if (!ok) return;
  setEstado('Enviando a Odoo…');
  const res = await fetch(`/cotizaciones/${quoteId}/odoo`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ modo }),
  });
  const data = await res.json().catch(() => ({}));
  if (res.ok) {
    if (data.cliente) document.getElementById('cliente').value = data.cliente;
    if (data.titulo) document.getElementById('titulo').value = data.titulo;
  }
  setEstado(data.mensaje || data.error || 'No se pudo enviar a Odoo.');
});

document.getElementById('agregar').addEventListener('click', () => {
  const popup = window.open(
    `/cotizaciones/${quoteId}/buscar`,
    'sputnik-buscar',
    'width=1100,height=760'
  );
  if (!popup) {
    setEstado('El navegador bloqueó la ventana. Permití las ventanas emergentes de este sitio y volvé a intentar.');
  }
  guardar();
});

cuerpo.addEventListener('click', async (event) => {
  const btn = event.target.closest('.quitar');
  if (!btn) return;
  const tr = btn.closest('tr.item');
  if (!tr || !confirm('¿Quitar este ítem de la cotización?')) return;
  const res = await fetch(`/cotizaciones/${quoteId}/items/${tr.dataset.id}`, {
    method: 'DELETE',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    setEstado('No se pudo quitar el ítem.');
    return;
  }
  const desc = tr.nextElementSibling;
  if (desc && desc.classList.contains('desc-row')) desc.remove();
  tr.remove();
  pintarBandas();
  actualizarTotal();
  if (!cuerpo.querySelector('tr.item')) {
    const vacio = document.createElement('tr');
    vacio.id = 'vacio';
    vacio.innerHTML = '<td colspan="7" class="vacio">Todavía no hay ítems. Agregá productos con el botón de arriba.</td>';
    cuerpo.appendChild(vacio);
  }
  setEstado('Ítem quitado.');
});

window.addEventListener('message', (event) => {
  if (event.origin !== window.location.origin) return;
  if (!event.data || event.data.type !== 'sputnik-item') return;
  const vacio = document.getElementById('vacio');
  if (vacio) vacio.remove();
  const frag = document.getElementById('tpl-item').content.cloneNode(true);
  const tr = frag.querySelector('tr.item');
  const desc = frag.querySelector('tr.desc-row');
  llenar(tr, desc, event.data.item);
  if (cuerpo.querySelectorAll('tr.item').length % 2 === 1) tr.classList.add('banda');
  cuerpo.appendChild(frag);
  pintarBandas();
  actualizarTotal();
  tr.scrollIntoView({ block: 'nearest' });
  setEstado('Se agregó el producto.');
});

cuerpo.addEventListener('input', (event) => {
  if (event.target.closest('.cant, .precio')) actualizarTotal();
});

let origen = null;
let movio = false;

function filaItem(nodo) {
  const tr = nodo && nodo.closest ? nodo.closest('tr') : null;
  if (!tr) return null;
  if (tr.classList.contains('item')) return tr;
  if (tr.classList.contains('desc-row')) return tr.previousElementSibling;
  return null;
}

cuerpo.addEventListener('dragstart', (event) => {
  const asa = event.target.closest && event.target.closest('.arrastre');
  if (!asa) return;
  origen = asa.closest('tr.item');
  movio = false;
  origen.classList.add('arrastrando');
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', origen.dataset.id);
});

function reordenar(event) {
  const destino = filaItem(event.target);
  if (!destino || destino === origen) return;
  const caja = destino.getBoundingClientRect();
  const despues = event.clientY > caja.top + caja.height / 2;
  const descOrigen = filaDescripcion(origen);
  const descDestino = filaDescripcion(destino);
  const referencia = despues ? (descDestino || destino).nextSibling : destino;
  if (referencia === origen || referencia === descOrigen) return;
  const antes = [...cuerpo.querySelectorAll('tr.item')].map((tr) => tr.dataset.id).join();
  cuerpo.insertBefore(origen, referencia);
  if (descOrigen) cuerpo.insertBefore(descOrigen, origen.nextSibling);
  const despuesIds = [...cuerpo.querySelectorAll('tr.item')].map((tr) => tr.dataset.id).join();
  if (antes !== despuesIds) movio = true;
}

cuerpo.addEventListener('dragover', (event) => {
  if (!origen) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  reordenar(event);
});

cuerpo.addEventListener('drop', (event) => {
  if (!origen) return;
  event.preventDefault();
  reordenar(event);
});

cuerpo.addEventListener('dragend', () => {
  if (origen) origen.classList.remove('arrastrando');
  origen = null;
  if (!movio) return;
  movio = false;
  pintarBandas();
  guardar();
});

actualizarTotal();
