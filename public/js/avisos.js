(function () {
  const caja = document.getElementById('avisos-vivos');
  if (!caja) return;

  const vistosAvisos = new Set();
  const vistosHilos = new Map();
  let listoAvisos = false;
  let listoChat = false;

  function escapar(valor) {
    return String(valor ?? '').replace(/[&<>"']/g, (letra) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[letra]));
  }

  function reducido() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function cerrarAviso(aviso) {
    if (!aviso || aviso.classList.contains('saliendo')) return;
    if (reducido()) {
      aviso.remove();
      return;
    }
    aviso.classList.add('saliendo');
    window.setTimeout(() => aviso.remove(), 180);
  }

  function mostrar(opciones) {
    const aviso = document.createElement('article');
    aviso.className = 'aviso-vivo';
    const cuerpo = opciones.href
      ? `<a href="${escapar(opciones.href)}"><strong>${escapar(opciones.titulo)}</strong><span>${escapar(opciones.texto)}</span></a>`
      : `<button type="button" class="aviso-vivo-abrir"><strong>${escapar(opciones.titulo)}</strong><span>${escapar(opciones.texto)}</span></button>`;
    aviso.innerHTML = cuerpo + '<button type="button" class="aviso-vivo-cerrar" aria-label="Cerrar">×</button>';
    aviso.querySelector('.aviso-vivo-cerrar').addEventListener('click', () => cerrarAviso(aviso));
    const abrir = aviso.querySelector('.aviso-vivo-abrir');
    if (abrir && opciones.abrir) abrir.addEventListener('click', opciones.abrir);
    caja.appendChild(aviso);
  }

  function pintarCampana(data) {
    const campana = document.querySelector('.campana');
    const lista = document.getElementById('campana-lista');
    if (!campana || !lista) return;
    const avisos = data.avisos || [];
    campana.classList.toggle('con-avisos', Number(data.nuevas) > 0);
    const boton = campana.querySelector('.campana-boton');
    let punto = boton && boton.querySelector('.campana-punto');
    if (Number(data.nuevas) > 0) {
      if (!punto && boton) {
        punto = document.createElement('span');
        punto.className = 'campana-punto';
        boton.appendChild(punto);
      }
    } else if (punto) punto.remove();
    if (!avisos.length) {
      lista.innerHTML = '<p class="campana-vacia">No hay notificaciones.</p>';
    } else {
      lista.innerHTML = avisos.map((aviso) => {
        const foto = aviso.autorAvatar
          ? `<img class="avatar" src="${escapar(aviso.autorAvatar)}" alt="">`
          : `<span class="avatar avatar-vacio">${escapar(aviso.autorInicial || '?')}</span>`;
        return `<a class="aviso-item${aviso.leida ? '' : ' no-leida'}" href="/notificaciones/${escapar(aviso.id)}">
          ${foto}
          <span class="aviso-texto">
            <strong>${escapar(aviso.texto)}</strong>
            <span>${escapar(aviso.titulo || 'Sin título')}</span>
          </span>
        </a>`;
      }).join('');
    }
    const pie = campana.querySelector('.campana-pie');
    if (!pie) return;
    let form = pie.querySelector('form');
    if (avisos.length && !form) {
      form = document.createElement('form');
      form.method = 'post';
      form.action = '/notificaciones/campana';
      form.innerHTML = '<button class="boton borrar" type="submit">Borrar</button>';
      pie.insertBefore(form, pie.firstChild);
    }
    if (!avisos.length && form) form.remove();
  }

  function hiloAbierto(tipo, id) {
    const activo = document.querySelector('.chat-item.activo');
    if (activo && activo.dataset.tipo === tipo && activo.dataset.id === id) return true;
    return document.body.dataset.chatAbierto === `${tipo}:${id}`;
  }

  function claveHilo(tipo, id) {
    return `${tipo}:${id}`;
  }

  async function leer(url) {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (res.status === 401) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'No se pudo leer.');
    return data;
  }

  async function mirarAvisos() {
    const data = await leer('/notificaciones/recientes');
    if (!data) return;
    pintarCampana(data);
    (data.avisos || []).forEach((aviso) => {
      if (!listoAvisos) {
        vistosAvisos.add(aviso.id);
        return;
      }
      if (vistosAvisos.has(aviso.id) || aviso.leida) return;
      vistosAvisos.add(aviso.id);
      mostrar({
        titulo: aviso.texto,
        texto: aviso.titulo || 'Sin título',
        href: `/notificaciones/${aviso.id}`,
      });
    });
    listoAvisos = true;
  }

  function abrirChat(tipo, id) {
    if (typeof window.SputnikChatAbrir === 'function') {
      window.SputnikChatAbrir(tipo, id);
      return;
    }
    window.location.href = tipo === 'sector'
      ? `/chat?sector=${encodeURIComponent(id)}`
      : `/chat?con=${encodeURIComponent(id)}`;
  }

  function mirarHilos(filas, tipo) {
    (filas || []).forEach((fila) => {
      const clave = claveHilo(tipo, fila.id);
      const ahora = Number(fila.noLeidos) || 0;
      const antes = vistosHilos.get(clave);
      vistosHilos.set(clave, ahora);
      if (!listoChat || ahora <= (antes || 0) || hiloAbierto(tipo, fila.id)) return;
      mostrar({
        titulo: fila.nombre || 'Mensaje',
        texto: fila.ultimo || 'Nuevo mensaje',
        abrir: () => abrirChat(tipo, fila.id),
      });
    });
  }

  async function mirarChat() {
    const data = await leer('/chat/bandeja');
    if (!data) return;
    mirarHilos(data.directos, 'con');
    mirarHilos(data.sectores, 'sector');
    listoChat = true;
  }

  function mirar() {
    if (document.hidden) return;
    mirarAvisos().catch(() => {});
    mirarChat().catch(() => {});
  }

  mirar();
  window.setInterval(mirar, 5000);
}());
