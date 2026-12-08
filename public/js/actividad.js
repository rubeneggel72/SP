const panel = document.getElementById('panel-actividad');
const base = panel && panel.dataset.base;
if (panel && base) {
  const boton = document.getElementById('btn-actividad');

  function escapar(texto) {
    return String(texto ?? '').replace(/[&<>"']/g, (letra) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[letra]));
  }

  function entrada(item) {
    const foto = item.avatar
      ? `<img class="avatar" src="${escapar(item.avatar)}" alt="">`
      : `<span class="avatar avatar-vacio">${escapar(item.inicial || '?')}</span>`;
    const cuerpo = item.tipo === 'cambio'
      ? `<ul class="actividad-cambios">${(item.cambios || []).map((linea) => `<li>${escapar(linea)}</li>`).join('')}</ul>`
      : `<p>${escapar(item.texto)}</p>`;
    const etiqueta = item.tipo === 'nota' ? '<span class="actividad-etiqueta">Nota interna</span>' : '';
    return `<article class="actividad-item" data-id="${escapar(item.id)}">
      ${foto}
      <div>
        <strong>${escapar(item.nombre)}</strong>
        <span class="actividad-fecha">${escapar(item.fecha)}</span>
        ${etiqueta}
        ${cuerpo}
      </div>
    </article>`;
  }

  function pintar(items) {
    const lista = document.getElementById('actividad-lista');
    if (!items.length) {
      lista.innerHTML = '<p class="actividad-vacio">Todavía no hay actividad.</p>';
      return;
    }
    lista.innerHTML = items.map(entrada).join('');
  }

  async function cargar() {
    const lista = document.getElementById('actividad-lista');
    lista.innerHTML = '<p class="actividad-vacio">Cargando…</p>';
    const res = await fetch(base, { headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      lista.innerHTML = `<p class="actividad-vacio">${escapar(data.error || 'No se pudo leer la actividad.')}</p>`;
      return;
    }
    pintar(data.actividades || []);
  }

  function cerrar() {
    panel.hidden = true;
    boton.setAttribute('aria-expanded', 'false');
    boton.classList.remove('activo');
  }

  boton.addEventListener('click', () => {
    const abrir = panel.hidden;
    panel.hidden = !abrir;
    boton.setAttribute('aria-expanded', abrir ? 'true' : 'false');
    boton.classList.toggle('activo', abrir);
    if (abrir) {
      cargar();
      document.getElementById('actividad-texto').focus();
    }
  });

  document.getElementById('actividad-cerrar').addEventListener('click', cerrar);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !panel.hidden) cerrar();
  });

  let tipo = 'mensaje';
  document.querySelectorAll('.actividad-modo').forEach((modo) => {
    modo.addEventListener('click', () => {
      tipo = modo.dataset.tipo;
      document.querySelectorAll('.actividad-modo').forEach((otro) => {
        const activo = otro === modo;
        otro.classList.toggle('activo', activo);
        otro.setAttribute('aria-selected', activo ? 'true' : 'false');
      });
      const nota = tipo === 'nota';
      document.getElementById('actividad-texto').placeholder = nota ? 'Registre una nota interna…' : 'Escribí un mensaje…';
      document.getElementById('actividad-publicar').textContent = nota ? 'Registrar' : 'Enviar';
    });
  });

  document.getElementById('form-actividad').addEventListener('submit', async (event) => {
    event.preventDefault();
    const texto = document.getElementById('actividad-texto');
    const error = document.getElementById('actividad-error');
    const publicar = document.getElementById('actividad-publicar');
    error.textContent = '';
    publicar.disabled = true;
    try {
      const res = await fetch(base, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ tipo, texto: texto.value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.actividad) {
        error.textContent = data.error || 'No se pudo publicar.';
        return;
      }
      texto.value = '';
      const lista = document.getElementById('actividad-lista');
      const vacio = lista.querySelector('.actividad-vacio');
      if (vacio) vacio.remove();
      if (!lista.querySelector(`[data-id="${CSS.escape(data.actividad.id)}"]`)) {
        lista.insertAdjacentHTML('afterbegin', entrada(data.actividad));
      }
    } finally {
      publicar.disabled = false;
    }
  });
}
