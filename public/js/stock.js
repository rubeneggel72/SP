function enlazarSugerencias(input) {
  if (!input || input.dataset.lista) return;
  input.dataset.lista = '1';
  const caja = input.closest('.busca') || input.parentElement;
  const idInput = caja.querySelector('input[type="hidden"]');
  const extra = input.dataset.extra || '';
  const url = input.dataset.sugerencias;
  const lista = document.createElement('ul');
  lista.className = 'sugerencias';
  lista.hidden = true;
  lista.setAttribute('role', 'listbox');
  caja.appendChild(lista);

  let timer = 0;
  let pedido = 0;
  let items = [];
  let activo = -1;

  const cerrar = () => {
    lista.hidden = true;
    activo = -1;
  };
  const elegir = (fila) => {
    input.value = fila.nombre;
    if (idInput) idInput.value = String(fila.id);
    cerrar();
    input.dispatchEvent(new CustomEvent('sugerencia', { detail: fila }));
  };
  const pintar = (filas) => {
    items = filas;
    activo = filas.length ? 0 : -1;
    lista.innerHTML = '';
    filas.forEach((fila, i) => {
      const boton = document.createElement('button');
      boton.type = 'button';
      boton.setAttribute('role', 'option');
      const nombre = document.createElement('span');
      nombre.textContent = fila.nombre;
      boton.appendChild(nombre);
      if (extra && fila[extra]) {
        const detalle = document.createElement('small');
        detalle.textContent = fila[extra];
        boton.appendChild(detalle);
      }
      boton.addEventListener('mousedown', (event) => {
        event.preventDefault();
        elegir(fila);
      });
      lista.appendChild(boton);
      if (i === activo) boton.classList.add('activa');
    });
    lista.hidden = !filas.length;
  };

  input.addEventListener('input', () => {
    if (idInput) idInput.value = '';
    const q = input.value.trim();
    window.clearTimeout(timer);
    if (!q) {
      cerrar();
      return;
    }
    timer = window.setTimeout(() => {
      const actual = pedido + 1;
      pedido = actual;
      const separador = url.includes('?') ? '&' : '?';
      fetch(`${url}${separador}q=${encodeURIComponent(q)}`, { headers: { Accept: 'application/json' } })
        .then((res) => (res.ok ? res.json() : []))
        .then((filas) => {
          if (actual !== pedido) return;
          pintar(Array.isArray(filas) ? filas : []);
        })
        .catch(cerrar);
    }, 180);
  });
  input.addEventListener('keydown', (event) => {
    if (lista.hidden) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      activo = Math.min(items.length - 1, activo + 1);
      Array.from(lista.children).forEach((nodo, i) => nodo.classList.toggle('activa', i === activo));
      const nodo = lista.children[activo];
      if (nodo && nodo.scrollIntoView) nodo.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      activo = Math.max(0, activo - 1);
      Array.from(lista.children).forEach((nodo, i) => nodo.classList.toggle('activa', i === activo));
      const nodo = lista.children[activo];
      if (nodo && nodo.scrollIntoView) nodo.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter' && items[activo]) {
      event.preventDefault();
      elegir(items[activo]);
    } else if (event.key === 'Escape') {
      cerrar();
    }
  });
  input.addEventListener('blur', () => window.setTimeout(cerrar, 120));
}

window.enlazarSugerencias = enlazarSugerencias;
document.querySelectorAll('[data-sugerencias]').forEach(enlazarSugerencias);

const lineas = document.getElementById('lineas-stock');
const agregar = document.getElementById('agregar-linea');
if (lineas && agregar) {
  const molde = lineas.querySelector('.linea-stock');
  agregar.addEventListener('click', () => {
    const copia = molde.cloneNode(true);
    copia.querySelectorAll('input').forEach((input) => {
      input.value = '';
      delete input.dataset.lista;
    });
    copia.querySelectorAll('.sugerencias').forEach((lista) => lista.remove());
    lineas.appendChild(copia);
    copia.querySelectorAll('[data-sugerencias]').forEach(enlazarSugerencias);
  });
}
