const corteMarcado = document.querySelector('tr.corte-marcado');
if (corteMarcado) corteMarcado.scrollIntoView({ block: 'center' });

document.querySelectorAll('tr.abre').forEach((tr) => {
  tr.addEventListener('dblclick', (event) => {
    if (tr.dataset.panel) return;
    if (event.target.closest('a, button, input, form')) return;
    const oc = event.target.closest('[data-oc]');
    if (oc && oc.dataset.oc) {
      window.open(oc.dataset.oc, '_blank', 'noopener');
      return;
    }
    if (tr.dataset.href) window.location.href = tr.dataset.href;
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
      if (event.target.closest('input, button, a, select, form')) return;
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

const origenInfo = document.createElement('aside');
origenInfo.className = 'origen-info';
origenInfo.hidden = true;
document.body.appendChild(origenInfo);

document.querySelectorAll('td.origen-dato[data-cliente]').forEach((td) => {
  const mostrar = () => {
    origenInfo.replaceChildren();
    [
      ['Cliente', td.dataset.cliente],
      ['Título', td.dataset.titulo],
      ['Producto', td.dataset.producto],
    ].forEach(([etiqueta, valor]) => {
      const fila = document.createElement('div');
      const nombre = document.createElement('span');
      const dato = document.createElement('strong');
      nombre.textContent = etiqueta;
      dato.textContent = valor || '—';
      fila.append(nombre, dato);
      origenInfo.append(fila);
    });
    origenInfo.hidden = false;
    const margen = 12;
    const fila = td.closest('tr');
    const arriba = (fila || td).getBoundingClientRect().top;
    const alto = origenInfo.offsetHeight;
    const tope = Math.min(Math.max(margen, arriba), window.innerHeight - alto - margen);
    origenInfo.style.top = `${tope}px`;
  };

  td.addEventListener('pointerenter', mostrar);
  td.addEventListener('pointerleave', () => { origenInfo.hidden = true; });
});

document.querySelectorAll('button.nota-ver').forEach((boton) => {
  const fila = boton.closest('tr');
  const detalle = fila ? fila.nextElementSibling : null;
  if (!detalle || !detalle.classList.contains('nota-fila')) return;
  const form = detalle.querySelector('form.nota-editar');
  let editando = false;
  const cerrar = () => { if (!editando) detalle.hidden = true; };
  boton.addEventListener('pointerdown', (event) => {
    if (event.button != null && event.button !== 0) return;
    event.preventDefault();
    detalle.hidden = false;
    boton.setPointerCapture(event.pointerId);
  });
  boton.addEventListener('pointerup', cerrar);
  boton.addEventListener('pointercancel', cerrar);
  boton.addEventListener('dblclick', (event) => {
    if (!form) return;
    event.preventDefault();
    event.stopPropagation();
    editando = true;
    detalle.hidden = false;
    const texto = detalle.querySelector('.nota-texto');
    if (texto) texto.hidden = true;
    form.hidden = false;
    const area = form.querySelector('textarea');
    if (area) area.focus();
  });
});

(function () {
  const tabla = document.querySelector('table.orden-vivo');
  if (!tabla || !tabla.tBodies[0]) return;
  const tbody = tabla.tBodies[0];
  const numericas = new Set(['creacion', 'compra', 'esperada', 'precio', 'dolar', 'dolares', 'estimada', 'finalizacion', 'venta', 'entrega', 'costo', 'confirmacion', 'llegada', 'total', 'porc', 'fecha']);

  const comparar = (col, dir) => (a, b) => {
    const va = a.dataset[col] || '';
    const vb = b.dataset[col] || '';
    if (!va && !vb) return 0;
    if (!va) return 1;
    if (!vb) return -1;
    const cmp = numericas.has(col)
      ? Number(va) - Number(vb)
      : va.localeCompare(vb, 'es', { sensitivity: 'base', numeric: true });
    return dir === 'desc' ? -cmp : cmp;
  };

  tabla.addEventListener('click', (event) => {
    const link = event.target.closest('th.ordenable a');
    if (!link || !tabla.contains(link)) return;
    event.preventDefault();
    const th = link.closest('th');
    const col = th.dataset.col;
    if (!col) return;
    const flecha = th.querySelector('i');
    const dir = th.classList.contains('activa') && flecha && flecha.textContent === '↑' ? 'desc' : 'asc';
    const grupos = [];
    const filas = Array.from(tbody.children);
    for (let n = 0; n < filas.length; n += 1) {
      const tr = filas[n];
      if (tr.classList.contains('nota-fila') || tr.querySelector('.vacio')) continue;
      const nota = filas[n + 1] && filas[n + 1].classList.contains('nota-fila') ? filas[n + 1] : null;
      grupos.push({ tr, nota });
    }
    grupos.sort((a, b) => comparar(col, dir)(a.tr, b.tr));
    const frag = document.createDocumentFragment();
    grupos.forEach(({ tr, nota }) => {
      frag.append(tr);
      if (nota) frag.append(nota);
    });
    tbody.append(frag);
    grupos.forEach(({ tr }, i) => {
      tr.classList.toggle('banda', i % 2 === 1);
    });
    tabla.querySelectorAll('th.ordenable').forEach((otro) => {
      const activo = otro.dataset.col === col;
      otro.classList.toggle('activa', activo);
      const marca = otro.querySelector('i');
      if (marca) marca.textContent = activo ? (dir === 'desc' ? '↓' : '↑') : '';
      const ancla = otro.querySelector('a');
      if (!ancla) return;
      const url = new URL(ancla.getAttribute('href'), window.location.href);
      url.searchParams.set('col', otro.dataset.col);
      url.searchParams.set('dir', activo && dir === 'asc' ? 'desc' : 'asc');
      url.searchParams.delete('page');
      ancla.setAttribute('href', `${url.pathname}?${url.searchParams}`);
    });
    const visible = new URL(window.location.href);
    visible.searchParams.set('col', col);
    visible.searchParams.set('dir', dir);
    visible.searchParams.delete('page');
    history.replaceState(null, '', `${visible.pathname}?${visible.searchParams}`);
  });
})();

(function () {
  const tablas = [...document.querySelectorAll('.tabla-panel > .tabla-wrap > table.datos')].filter((tabla) => (
    !tabla.classList.contains('compras') && !tabla.classList.contains('materiales-compra')
  ));
  if (!tablas.length) return;
  function monitorChico() {
    return document.body.classList.contains('monitor-chico');
  }
  function encajar(tabla) {
    const wrap = tabla.parentElement;
    if (!wrap) return;
    if ((tabla.classList.contains('manufactura') || tabla.classList.contains('cortes')) && monitorChico()) {
      wrap.style.overflow = 'auto';
      tabla.style.zoom = '1';
      return;
    }
    wrap.style.overflow = 'hidden';
    tabla.style.zoom = '1';
    const ancho = tabla.offsetWidth;
    const alto = tabla.offsetHeight;
    const dw = wrap.clientWidth;
    const dh = wrap.clientHeight;
    if (!ancho || !alto || dw <= 0 || dh <= 0) return;
    tabla.style.zoom = String(Math.min(1, (dw - 2) / ancho, (dh - 2) / alto));
  }
  function todas() { tablas.forEach(encajar); }
  const botonMonitor = document.querySelector('.monitor-modo');
  if (botonMonitor) {
    const pintarMonitor = () => {
      const chico = monitorChico();
      botonMonitor.setAttribute('aria-pressed', chico ? 'true' : 'false');
      botonMonitor.setAttribute('aria-label', 'Cambiar visualizacion');
    };
    pintarMonitor();
    botonMonitor.addEventListener('click', () => {
      const chico = !monitorChico();
      document.body.classList.toggle('monitor-chico', chico);
      try { localStorage.setItem('sputnik-monitor', chico ? 'chico' : 'grande'); } catch (error) {}
      pintarMonitor();
      todas();
    });
  }
  todas();
  window.addEventListener('resize', todas);
})();
