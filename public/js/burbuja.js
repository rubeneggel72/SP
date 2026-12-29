(function () {
  const caja = document.querySelector('.burbuja');
  if (!caja) return;
  const boton = caja.querySelector('.burbuja-boton');
  const panel = caja.querySelector('.burbuja-panel');
  const quien = document.getElementById('burbuja-quien');
  const contactos = document.getElementById('burbuja-contactos');
  const mensajes = document.getElementById('burbuja-mensajes');
  const form = document.getElementById('burbuja-form');
  const texto = document.getElementById('burbuja-texto');
  const grande = document.getElementById('burbuja-grande');
  const punto = boton.querySelector('.campana-punto');
  let abierto = null;
  let bandeja = null;
  let vistos = '';

  function escapar(valor) {
    return String(valor ?? '').replace(/[&<>"']/g, (letra) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[letra]));
  }

  function foto(item) {
    if (item.avatar) return `<img class="avatar" src="${escapar(item.avatar)}" alt="">`;
    return `<span class="avatar avatar-vacio">${escapar(item.inicial || '?')}</span>`;
  }

  function pendientes(data) {
    let total = 0;
    (data.directos || []).forEach((fila) => { total += fila.noLeidos || 0; });
    (data.sectores || []).forEach((fila) => { total += fila.noLeidos || 0; });
    return total;
  }

  function marcarPunto(data) {
    punto.hidden = pendientes(data) < 1;
  }

  function candidatos(data) {
    const lista = [];
    (data.directos || []).forEach((fila) => {
      if (fila.noLeidos) lista.push({ tipo: 'con', id: fila.id, nombre: fila.nombre, avatar: fila.avatar, inicial: fila.inicial, noLeidos: fila.noLeidos });
    });
    (data.sectores || []).forEach((fila) => {
      if (fila.noLeidos) lista.push({ tipo: 'sector', id: fila.id, nombre: fila.nombre, avatar: '', inicial: fila.nombre.charAt(0), noLeidos: fila.noLeidos });
    });
    (data.directos || []).forEach((fila) => {
      if (!lista.some((item) => item.tipo === 'con' && item.id === fila.id)) {
        lista.push({ tipo: 'con', id: fila.id, nombre: fila.nombre, avatar: fila.avatar, inicial: fila.inicial, noLeidos: fila.noLeidos || 0 });
      }
    });
    return lista;
  }

  function elegir(data) {
    const lista = candidatos(data);
    const conAviso = lista.find((item) => item.noLeidos);
    if (conAviso) return conAviso;
    let guardado = '';
    try { guardado = sessionStorage.getItem('sputnik-chat') || ''; } catch (error) {}
    const partes = guardado.split(':');
    if (partes.length === 2 && lista.some((item) => item.tipo === partes[0] && item.id === partes[1])) {
      return lista.find((item) => item.tipo === partes[0] && item.id === partes[1]);
    }
    if (lista[0]) return lista[0];
    const sector = (data.sectores || [])[0];
    if (sector) return { tipo: 'sector', id: sector.id, nombre: sector.nombre, avatar: '', inicial: sector.nombre.charAt(0), noLeidos: 0 };
    return null;
  }

  function pintarContactos(lista) {
    if (lista.length < 2) {
      contactos.hidden = true;
      contactos.innerHTML = '';
      return;
    }
    contactos.hidden = false;
    contactos.innerHTML = lista.map((item) => `<button type="button" class="burbuja-contacto${abierto && abierto.tipo === item.tipo && abierto.id === item.id ? ' activo' : ''}" data-tipo="${escapar(item.tipo)}" data-id="${escapar(item.id)}" title="${escapar(item.nombre)}">
      ${foto(item)}
      ${item.noLeidos ? '<i></i>' : ''}
    </button>`).join('');
  }

  function pintarMensajes(items) {
    if (!items.length) {
      mensajes.innerHTML = '<p class="chat-vacio">Este es el inicio de la conversación.</p>';
      vistos = '';
      return;
    }
    const firma = items.map((item) => item.id).join();
    if (firma === vistos) return;
    const abajo = mensajes.scrollHeight - mensajes.scrollTop - mensajes.clientHeight < 80;
    vistos = firma;
    mensajes.innerHTML = items.map((item) => `<article class="chat-msg${item.propio ? ' propio' : ''}">
      ${foto(item)}
      <div>
        <strong>${escapar(item.nombre)}</strong>
        <p>${escapar(item.texto)}</p>
      </div>
    </article>`).join('');
    if (abajo || mensajes.scrollTop === 0) mensajes.scrollTop = mensajes.scrollHeight;
  }

  function pintarQuien(item) {
    quien.innerHTML = `${foto(item)}<strong>${escapar(item.nombre || 'Chat')}</strong>`;
    texto.placeholder = `Mensaje ${item.nombre || ''}…`;
    grande.href = item.tipo === 'sector' ? `/chat?sector=${encodeURIComponent(item.id)}` : `/chat?con=${encodeURIComponent(item.id)}`;
  }

  async function leer(url) {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'No se pudo leer.');
    return data;
  }

  async function cargarBandeja() {
    bandeja = await leer('/chat/bandeja');
    marcarPunto(bandeja);
    return bandeja;
  }

  async function abrirHilo(item) {
    abierto = { tipo: item.tipo, id: item.id, nombre: item.nombre };
    document.body.dataset.chatAbierto = `${item.tipo}:${item.id}`;
    try { sessionStorage.setItem('sputnik-chat', `${item.tipo}:${item.id}`); } catch (error) {}
    vistos = '';
    pintarQuien(item);
    form.hidden = false;
    volver.hidden = false;
    contactos.hidden = true;
    const data = await leer(`/chat/${item.tipo}/${item.id}`);
    if (data.titulo) {
      abierto.nombre = data.titulo;
      pintarQuien({ ...item, nombre: data.titulo });
    }
    pintarMensajes(data.mensajes || []);
    await cargarBandeja();
  }

  const volver = document.getElementById('burbuja-volver');

  let listaVista = '';

  function pintarLista() {
    abierto = null;
    delete document.body.dataset.chatAbierto;
    form.hidden = true;
    contactos.hidden = true;
    volver.hidden = true;
    quien.innerHTML = '<strong>Chat</strong>';
    grande.href = '/chat';
    const avisos = new Map((bandeja.directos || []).map((fila) => [fila.id, fila.noLeidos || 0]));
    const grupos = bandeja.grupos || [];
    const firma = JSON.stringify(grupos) + JSON.stringify([...avisos.entries()]);
    if (firma === listaVista && mensajes.querySelector('.burbuja-persona, .chat-vacio')) return;
    listaVista = firma;
    if (!grupos.length) {
      mensajes.innerHTML = '<p class="chat-vacio">No hay personas para conversar.</p>';
      return;
    }
    mensajes.innerHTML = grupos.map((grupo) => `<p class="chat-grupo">${escapar(grupo.nombre)}</p>
      ${grupo.personas.map((persona) => {
        const cuenta = avisos.get(persona.id) || 0;
        return `<button type="button" class="chat-item burbuja-persona" data-id="${escapar(persona.id)}">
          ${foto(persona)}
          <span><strong>${escapar(persona.nombre)}</strong></span>
          ${cuenta ? `<span class="chat-cuenta">${cuenta}</span>` : ''}
        </button>`;
      }).join('')}`).join('');
  }

  const reducido = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let cerrando = false;

  async function mostrar() {
    cerrando = false;
    panel.classList.remove('cerrando');
    panel.hidden = false;
    if (!reducido()) {
      panel.classList.remove('entra');
      void panel.offsetWidth;
      panel.classList.add('entra');
    }
    boton.setAttribute('aria-expanded', 'true');
    await cargarBandeja();
    pintarLista();
  }

  function cerrar() {
    if (panel.hidden || cerrando) return;
    const terminar = () => {
      panel.hidden = true;
      panel.classList.remove('entra', 'cerrando');
      boton.setAttribute('aria-expanded', 'false');
      delete document.body.dataset.chatAbierto;
      cerrando = false;
    };
    if (reducido()) return terminar();
    cerrando = true;
    panel.classList.remove('entra');
    panel.classList.add('cerrando');
    window.setTimeout(terminar, 160);
  }

  window.SputnikChatAbrir = (tipo, id) => {
    mostrar().then(() => {
      if (tipo === 'con') {
        const item = (bandeja.grupos || []).flatMap((grupo) => grupo.personas).find((fila) => fila.id === id)
          || (bandeja.directos || []).find((fila) => fila.id === id);
        if (item) return abrirHilo({ tipo: 'con', ...item });
      }
      const sector = (bandeja.sectores || []).find((fila) => fila.id === id);
      if (sector) return abrirHilo({ tipo: 'sector', id: sector.id, nombre: sector.nombre, avatar: '', inicial: sector.nombre.charAt(0) });
      return null;
    }).catch((err) => { mensajes.innerHTML = `<p class="chat-vacio">${escapar(err.message)}</p>`; });
  };

  boton.addEventListener('click', (event) => {
    event.stopPropagation();
    if (panel.hidden) mostrar().catch((err) => { mensajes.innerHTML = `<p class="chat-vacio">${escapar(err.message)}</p>`; });
    else cerrar();
  });
  volver.addEventListener('click', () => pintarLista());
  document.getElementById('burbuja-cerrar').addEventListener('click', cerrar);
  mensajes.addEventListener('click', (event) => {
    const persona = event.target.closest('.burbuja-persona');
    if (!persona || !bandeja) return;
    const item = (bandeja.grupos || []).flatMap((grupo) => grupo.personas).find((fila) => fila.id === persona.dataset.id);
    if (item) abrirHilo({ tipo: 'con', ...item }).catch((err) => { mensajes.innerHTML = `<p class="chat-vacio">${escapar(err.message)}</p>`; });
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !panel.hidden) cerrar();
  });
  contactos.addEventListener('click', (event) => {
    const elegido = event.target.closest('.burbuja-contacto');
    if (!elegido || !bandeja) return;
    const item = candidatos(bandeja).find((fila) => fila.tipo === elegido.dataset.tipo && fila.id === elegido.dataset.id);
    if (item) abrirHilo(item).catch((err) => { mensajes.innerHTML = `<p class="chat-vacio">${escapar(err.message)}</p>`; });
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!abierto) return;
    const cuerpo = texto.value;
    const enviar = form.querySelector('button');
    enviar.disabled = true;
    try {
      const res = await fetch(`/chat/${abierto.tipo}/${abierto.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ texto: cuerpo }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.mensaje) throw new Error(data.error || 'No se pudo enviar.');
      texto.value = '';
      vistos = '';
      const actuales = await leer(`/chat/${abierto.tipo}/${abierto.id}`);
      pintarMensajes(actuales.mensajes || []);
      await cargarBandeja();
    } catch (err) {
      mensajes.insertAdjacentHTML('beforeend', `<p class="chat-error">${escapar(err.message)}</p>`);
    } finally {
      enviar.disabled = false;
      texto.focus();
    }
  });

  window.setInterval(() => {
    if (document.hidden) return;
    if (panel.hidden) {
      cargarBandeja().catch(() => {});
      return;
    }
    if (!abierto) {
      cargarBandeja().then(() => { if (!abierto && !panel.hidden) pintarLista(); }).catch(() => {});
      return;
    }
    leer(`/chat/${abierto.tipo}/${abierto.id}`).then((data) => pintarMensajes(data.mensajes || [])).catch(() => {});
    cargarBandeja().catch(() => {});
  }, 5000);

  if (Number(caja.dataset.pendientes) > 0) punto.hidden = false;
}());
