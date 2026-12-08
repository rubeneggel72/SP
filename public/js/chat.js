(function () {
  const sectores = document.getElementById('chat-sectores');
  const directos = document.getElementById('chat-directos');
  const personas = document.getElementById('chat-personas');
  const titulo = document.getElementById('chat-titulo');
  const lista = document.getElementById('chat-mensajes');
  const form = document.getElementById('chat-form');
  const texto = document.getElementById('chat-texto');
  const error = document.getElementById('chat-error');
  let abierto = null;
  let vistos = '';
  let bandejaVista = '';

  function escapar(valor) {
    return String(valor ?? '').replace(/[&<>"']/g, (letra) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[letra]));
  }

  function foto(item) {
    if (item.avatar) return `<img class="avatar" src="${escapar(item.avatar)}" alt="">`;
    return `<span class="avatar avatar-vacio">${escapar(item.inicial || '?')}</span>`;
  }

  function fila(item, tipo) {
    const cuenta = item.noLeidos ? `<span class="chat-cuenta">${item.noLeidos}</span>` : '';
    return `<button type="button" class="chat-item" data-tipo="${tipo}" data-id="${escapar(item.id)}">
      ${foto(item)}
      <span><strong>${escapar(item.nombre)}</strong>${item.ultimo ? `<small>${escapar(item.ultimo)}</small>` : ''}</span>
      ${cuenta}
    </button>`;
  }

  function pintarBandeja(data) {
    const firma = JSON.stringify(data);
    if (firma === bandejaVista) return;
    bandejaVista = firma;
    sectores.innerHTML = (data.sectores || []).map((item) => fila({ ...item, inicial: item.nombre.charAt(0) }, 'sector')).join('')
      || '<p class="chat-vacio">No tenés un sector asignado.</p>';
    directos.innerHTML = (data.directos || []).map((item) => fila(item, 'con')).join('')
      || '<p class="chat-vacio">Todavía no hay charlas directas.</p>';
    personas.innerHTML = (data.grupos || []).map((grupo) => `
      <p class="chat-grupo">${escapar(grupo.nombre)}</p>
      ${grupo.personas.map((item) => fila(item, 'con')).join('')}
    `).join('');
    marcarActivo();
  }

  function marcarActivo() {
    document.querySelectorAll('.chat-item').forEach((boton) => {
      const activo = abierto && boton.dataset.tipo === abierto.tipo && boton.dataset.id === abierto.id;
      boton.classList.toggle('activo', Boolean(activo));
    });
  }

  function pintarMensajes(items) {
    if (!items.length) {
      lista.innerHTML = '<p class="chat-vacio">Todavía no hay mensajes.</p>';
      return;
    }
    const abajo = lista.scrollHeight - lista.scrollTop - lista.clientHeight < 80;
    const firma = items.map((item) => item.id).join();
    if (firma === vistos) return;
    vistos = firma;
    lista.innerHTML = items.map((item) => `<article class="chat-msg${item.propio ? ' propio' : ''}">
      ${foto(item)}
      <div>
        <strong>${escapar(item.nombre)}</strong>
        <time>${escapar(item.fecha)}</time>
        <p>${escapar(item.texto)}</p>
      </div>
    </article>`).join('');
    if (abajo || lista.scrollTop === 0) lista.scrollTop = lista.scrollHeight;
  }

  async function leer(url) {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'No se pudo leer.');
    return data;
  }

  async function cargarBandeja() {
    const data = await leer('/chat/bandeja');
    pintarBandeja(data);
  }

  async function abrir(tipo, id, nombre) {
    abierto = { tipo, id };
    vistos = '';
    titulo.textContent = nombre || 'Chat';
    form.hidden = false;
    error.textContent = '';
    marcarActivo();
    const data = await leer(`/chat/${tipo}/${id}`);
    if (data.titulo) titulo.textContent = data.titulo;
    pintarMensajes(data.mensajes || []);
    await cargarBandeja();
  }

  document.querySelector('.chat-lado').addEventListener('click', (event) => {
    const boton = event.target.closest('.chat-item');
    if (!boton) return;
    const nombre = boton.querySelector('strong');
    abrir(boton.dataset.tipo, boton.dataset.id, nombre ? nombre.textContent : '').catch((err) => {
      error.textContent = err.message;
    });
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!abierto) return;
    error.textContent = '';
    const cuerpo = texto.value;
    const boton = form.querySelector('button');
    boton.disabled = true;
    try {
      const res = await fetch(`/chat/${abierto.tipo}/${abierto.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ texto: cuerpo }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.mensaje) throw new Error(data.error || 'No se pudo enviar.');
      texto.value = '';
      const vacio = lista.querySelector('.chat-vacio');
      if (vacio) vacio.remove();
      vistos = '';
      const actuales = await leer(`/chat/${abierto.tipo}/${abierto.id}`);
      pintarMensajes(actuales.mensajes || []);
      await cargarBandeja();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      boton.disabled = false;
      texto.focus();
    }
  });

  texto.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  window.setInterval(() => {
    if (document.hidden) return;
    cargarBandeja().catch(() => {});
    if (!abierto) return;
    leer(`/chat/${abierto.tipo}/${abierto.id}`).then((data) => pintarMensajes(data.mensajes || [])).catch(() => {});
  }, 4000);

  const params = new URLSearchParams(window.location.search);
  const pedidoSector = params.get('sector');
  const pedidoCon = params.get('con');
  cargarBandeja().then(() => {
    if (pedidoSector) return abrir('sector', pedidoSector, '');
    if (pedidoCon) return abrir('con', pedidoCon, '');
  }).catch((err) => {
    sectores.innerHTML = `<p class="chat-vacio">${escapar(err.message)}</p>`;
  });
}());
