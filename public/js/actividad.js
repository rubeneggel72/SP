const panel = document.getElementById('panel-actividad');
const base = panel && panel.dataset.base;
if (panel && base) {
  const boton = document.getElementById('btn-actividad');
  const soloNota = panel.dataset.soloNota === '1';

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
    const sistema = Boolean(item.sistema);
    const cuerpo = item.tipo === 'cambio'
      ? `<ul class="actividad-cambios">${(item.cambios || []).map((linea) => `<li>${escapar(linea)}</li>`).join('')}</ul>`
      : `<p${sistema ? ' class="nota-cuerpo"' : ''}>${escapar(item.texto)}</p>`;
    const etiqueta = !soloNota && item.tipo === 'nota' && !sistema ? '<span class="actividad-etiqueta">Nota interna</span>' : '';
    const borrar = soloNota && item.propia && !sistema
      ? '<button type="button" class="nota-borrar" data-borrar>Borrar</button>'
      : '';
    return `<article class="actividad-item" data-id="${escapar(item.id)}">
      ${foto}
      <div>
        ${borrar}
        <strong>${escapar(item.nombre)}</strong>
        <span class="actividad-fecha">${escapar(item.fecha)}</span>
        ${etiqueta}
        ${cuerpo}
      </div>
    </article>`;
  }

  function pintar(items) {
    const lista = document.getElementById('actividad-lista');
    const visibles = soloNota ? items.filter((item) => item.tipo === 'nota') : items;
    if (!visibles.length) {
      lista.innerHTML = soloNota
        ? '<p class="actividad-vacio">Todavía no hay notas.</p>'
        : '<p class="actividad-vacio">Todavía no hay actividad.</p>';
      return;
    }
    lista.innerHTML = visibles.map(entrada).join('');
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

  function altoNav() {
    const nav = document.querySelector('header.top');
    const abajo = nav ? Math.max(0, nav.getBoundingClientRect().bottom) : 0;
    document.documentElement.style.setProperty('--alto-nav', abajo + 'px');
  }

  function espacio() {
    document.body.classList.toggle('con-actividad', !panel.hidden);
    altoNav();
  }

  const reducido = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let cerrando = false;

  function abrirPanel() {
    cerrando = false;
    panel.classList.remove('cerrando');
    panel.hidden = false;
    if (!reducido()) {
      panel.classList.remove('entra');
      void panel.offsetWidth;
      panel.classList.add('entra');
    }
  }

  function cerrar() {
    if (panel.hidden || cerrando) return;
    const terminar = () => {
      panel.hidden = true;
      panel.classList.remove('entra', 'cerrando');
      boton.setAttribute('aria-expanded', 'false');
      boton.classList.remove('activo');
      espacio();
      cerrando = false;
    };
    if (reducido()) return terminar();
    cerrando = true;
    panel.classList.remove('entra');
    panel.classList.add('cerrando');
    window.setTimeout(terminar, 180);
  }

  boton.addEventListener('click', () => {
    const abrir = panel.hidden;
    if (abrir) abrirPanel();
    else return cerrar();
    boton.setAttribute('aria-expanded', 'true');
    boton.classList.add('activo');
    espacio();
    cargar();
    const textoActividad = document.getElementById('actividad-texto');
    if (textoActividad) textoActividad.focus();
  });

  document.getElementById('actividad-cerrar').addEventListener('click', cerrar);
  espacio();
  window.addEventListener('scroll', altoNav, { passive: true });
  window.addEventListener('resize', altoNav);
  if (!panel.hidden) cargar();
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !panel.hidden) cerrar();
  });

  let tipo = soloNota ? 'nota' : 'mensaje';
  document.querySelectorAll('.actividad-modo').forEach((modo) => {
    modo.addEventListener('click', () => {
      tipo = modo.dataset.tipo;
      document.querySelectorAll('.actividad-modo').forEach((otro) => {
        const activo = otro === modo;
        otro.classList.toggle('activo', activo);
        otro.setAttribute('aria-selected', activo ? 'true' : 'false');
      });
      const nota = tipo === 'nota';
      const textoNota = document.getElementById('actividad-texto');
      const publicarNota = document.getElementById('actividad-publicar');
      if (textoNota) textoNota.placeholder = nota ? 'Registre una nota interna…' : 'Escribí un mensaje…';
      if (publicarNota) publicarNota.textContent = nota ? 'Registrar' : 'Enviar';
    });
  });

  document.getElementById('actividad-lista').addEventListener('click', async (event) => {
    const borrar = event.target.closest('[data-borrar]');
    if (!borrar || !soloNota) return;
    const articulo = borrar.closest('.actividad-item');
    const id = String(articulo && articulo.dataset.id || '');
    const mensajeId = id.startsWith('odoo-') ? id.slice(5) : '';
    if (!mensajeId || borrar.disabled) return;
    if (!window.confirm('¿Borrar esta nota?')) return;
    borrar.disabled = true;
    try {
      const res = await fetch(`${base}/${mensajeId}`, {
        method: 'DELETE',
        headers: { Accept: 'application/json' },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        borrar.disabled = false;
        window.alert(data.error || 'No se pudo borrar la nota.');
        return;
      }
      articulo.remove();
      const lista = document.getElementById('actividad-lista');
      if (!lista.querySelector('.actividad-item')) {
        lista.innerHTML = '<p class="actividad-vacio">Todavía no hay notas.</p>';
      }
    } catch (err) {
      borrar.disabled = false;
      window.alert('No se pudo borrar la nota.');
    }
  });

  const formActividad = document.getElementById('form-actividad');
  if (!formActividad) return;
  formActividad.addEventListener('submit', async (event) => {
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
