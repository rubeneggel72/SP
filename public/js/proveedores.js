document.querySelectorAll('[data-sugerencias]').forEach((input) => {
  if (input.readOnly) return;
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

  const marcar = () => {
    Array.from(lista.children).forEach((nodo, i) => {
      nodo.classList.toggle('activa', i === activo);
    });
    const nodo = lista.children[activo];
    if (nodo && nodo.scrollIntoView) nodo.scrollIntoView({ block: 'nearest' });
  };

  const elegir = (fila) => {
    input.value = fila.nombre;
    if (idInput) {
      idInput.value = String(fila.id);
      idInput.dispatchEvent(new Event('change'));
    }
    cerrar();
  };

  const pintar = (filas) => {
    items = filas;
    activo = filas.length ? 0 : -1;
    lista.innerHTML = '';
    filas.forEach((fila) => {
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
    });
    if (lista.children[activo]) lista.children[activo].classList.add('activa');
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
      fetch(`${url}?q=${encodeURIComponent(q)}`, { headers: { Accept: 'application/json' } })
        .then((res) => (res.ok ? res.json() : []))
        .then((filas) => {
          if (actual !== pedido) return;
          pintar(Array.isArray(filas) ? filas : []);
        })
        .catch(() => {
          if (actual === pedido) cerrar();
        });
    }, 160);
  });

  input.addEventListener('keydown', (event) => {
    if (lista.hidden || !items.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      activo = Math.min(items.length - 1, activo + 1);
      marcar();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      activo = Math.max(0, activo - 1);
      marcar();
    } else if (event.key === 'Enter' && activo >= 0) {
      event.preventDefault();
      elegir(items[activo]);
    } else if (event.key === 'Escape') {
      cerrar();
    }
  });

  document.addEventListener('click', (event) => {
    if (!caja.contains(event.target)) cerrar();
  });
});
