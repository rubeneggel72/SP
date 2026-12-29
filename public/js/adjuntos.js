(function () {
  const panel = document.getElementById('panel-actividad');
  const base = panel && panel.dataset.adjuntos;
  if (!panel || !base) return;

  const gancho = document.getElementById('btn-adjuntar');
  const mas = document.getElementById('btn-adjunto-mas');
  const input = document.getElementById('actividad-archivo');
  const seccion = document.getElementById('actividad-adjuntos');
  const lista = document.getElementById('adjuntos-lista');
  const error = document.getElementById('adjuntos-error');
  const form = document.getElementById('form-actividad');
  const actividad = document.getElementById('actividad-lista');
  const mensaje = document.getElementById('btn-actividad-mensaje');
  const soloLectura = panel.dataset.soloLectura === '1';
  if (!gancho || !input || !seccion || !lista) return;
  if (!soloLectura && !mas) return;

  function escapar(texto) {
    return String(texto ?? '').replace(/[&<>"']/g, (letra) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[letra]));
  }

  function extension(nombre) {
    const punto = String(nombre || '').lastIndexOf('.');
    if (punto < 0) return 'FILE';
    return String(nombre).slice(punto + 1).toUpperCase().slice(0, 5) || 'FILE';
  }

  function vista(item) {
    const url = `${base}/${encodeURIComponent(item.id)}`;
    const tipo = String(item.tipo || '');
    const ext = `<span class="adjunto-ext">${escapar(extension(item.nombre))}</span>`;
    if (/^image\//i.test(tipo)) {
      return `<img src="${escapar(url)}" alt="">${ext}`;
    }
    if (/^application\/pdf$/i.test(tipo)) {
      return `<iframe src="${escapar(url)}#toolbar=0&navpanes=0&scrollbar=0&view=FitH" title="${escapar(item.nombre)}" tabindex="-1" scrolling="no"></iframe>${ext}`;
    }
    return `<span class="adjunto-tipo">${escapar(extension(item.nombre))}</span>`;
  }

  function fila(item) {
    const url = `${base}/${encodeURIComponent(item.id)}`;
    return `<article class="adjunto-item" data-id="${escapar(item.id)}">
      <a href="${escapar(url)}" target="_blank" rel="noopener noreferrer" title="${escapar(item.nombre)}">
        ${vista(item)}
      </a>
      ${soloLectura ? '' : '<button type="button" class="adjunto-borrar" data-borrar aria-label="Borrar adjunto">×</button>'}
    </article>`;
  }

  function pintar(items) {
    lista.innerHTML = items.map(fila).join('');
  }

  async function cargar() {
    if (error) error.textContent = '';
    const res = await fetch(base, { headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      lista.innerHTML = '';
      if (error) error.textContent = data.error || 'No se pudieron leer los adjuntos.';
      return;
    }
    pintar(data.adjuntos || []);
  }

  function mostrarAdjuntos(abrir) {
    seccion.hidden = !abrir;
    if (form) form.hidden = abrir;
    if (actividad) actividad.hidden = abrir;
    gancho.classList.toggle('activo', abrir);
    gancho.setAttribute('aria-pressed', abrir ? 'true' : 'false');
    if (mensaje) {
      mensaje.classList.toggle('activo', !abrir);
      mensaje.setAttribute('aria-selected', abrir ? 'false' : 'true');
    }
    if (abrir) cargar();
  }

  gancho.addEventListener('click', () => {
    mostrarAdjuntos(seccion.hidden);
  });

  if (mensaje) {
    mensaje.addEventListener('click', () => mostrarAdjuntos(false));
  }

  if (mas && !soloLectura) mas.addEventListener('click', () => input.click());

  function marcaCarga(visible) {
    if (window.SputnikCarga) {
      if (visible) window.SputnikCarga.mostrar();
      else window.SputnikCarga.ocultar();
      return;
    }
    let capa = document.getElementById('adjunto-carga');
    if (!capa) {
      capa = document.createElement('div');
      capa.id = 'adjunto-carga';
      capa.className = 'adjunto-carga';
      capa.hidden = true;
      capa.setAttribute('aria-hidden', 'true');
      const logo = document.createElement('img');
      logo.src = '/logo-ec-oscuro.png';
      logo.alt = '';
      capa.appendChild(logo);
      document.body.appendChild(capa);
    }
    capa.hidden = !visible;
  }

  async function subir(archivos) {
    if (soloLectura || !archivos.length) return;
    if (error) error.textContent = '';
    if (mas) mas.disabled = true;
    marcaCarga(true);
    try {
      for (const archivo of archivos) {
        const cuerpo = new FormData();
        cuerpo.append('archivo', archivo);
        const res = await fetch(base, { method: 'POST', body: cuerpo, headers: { Accept: 'application/json' } });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.adjunto) {
          if (error) error.textContent = data.error || 'No se pudo subir el adjunto.';
          break;
        }
      }
      await cargar();
    } catch (err) {
      if (error) error.textContent = 'No se pudo subir el adjunto.';
    } finally {
      if (mas) mas.disabled = false;
      marcaCarga(false);
    }
  }

  input.addEventListener('change', async () => {
    const archivos = [...(input.files || [])];
    input.value = '';
    await subir(archivos);
  });

  const soltar = document.getElementById('adjuntos-soltar');
  let arrastre = 0;

  function hayArchivos(event) {
    return [...((event.dataTransfer && event.dataTransfer.types) || [])].includes('Files');
  }

  function mostrarSoltar(visible) {
    seccion.classList.toggle('soltar', visible);
    if (soltar) soltar.hidden = !visible;
  }

  seccion.addEventListener('dragenter', (event) => {
    if (soloLectura || !hayArchivos(event)) return;
    event.preventDefault();
    arrastre += 1;
    mostrarSoltar(true);
  });

  seccion.addEventListener('dragover', (event) => {
    if (soloLectura || !hayArchivos(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    mostrarSoltar(true);
  });

  seccion.addEventListener('dragleave', (event) => {
    if (soloLectura || !hayArchivos(event)) return;
    arrastre = Math.max(0, arrastre - 1);
    if (!arrastre) mostrarSoltar(false);
  });

  seccion.addEventListener('drop', async (event) => {
    if (soloLectura || !hayArchivos(event)) return;
    event.preventDefault();
    arrastre = 0;
    mostrarSoltar(false);
    await subir([...(event.dataTransfer.files || [])]);
  });

  function pedirBorrar() {
    return new Promise((resolve) => {
      const dialogo = document.getElementById('dlg-adjunto-borrar');
      const si = document.getElementById('adjunto-borrar-si');
      const no = document.getElementById('adjunto-borrar-no');
      if (!dialogo || !si || !no || typeof dialogo.showModal !== 'function') {
        resolve(false);
        return;
      }
      let listo = false;
      function terminar(ok) {
        if (listo) return;
        listo = true;
        si.removeEventListener('click', aceptar);
        no.removeEventListener('click', cancelar);
        dialogo.removeEventListener('cancel', cancelar);
        dialogo.removeEventListener('close', alCerrar);
        if (dialogo.open) dialogo.close();
        resolve(ok);
      }
      function aceptar() { terminar(true); }
      function cancelar(event) {
        if (event) event.preventDefault();
        terminar(false);
      }
      function alCerrar() { terminar(false); }
      si.addEventListener('click', aceptar);
      no.addEventListener('click', cancelar);
      dialogo.addEventListener('cancel', cancelar);
      dialogo.addEventListener('close', alCerrar);
      dialogo.showModal();
    });
  }

  lista.addEventListener('click', async (event) => {
    const borrar = event.target.closest('[data-borrar]');
    if (!borrar) return;
    event.preventDefault();
    const articulo = borrar.closest('.adjunto-item');
    const id = String(articulo && articulo.dataset.id || '');
    if (!id || borrar.disabled) return;
    if (!await pedirBorrar()) return;
    borrar.disabled = true;
    try {
      const res = await fetch(`${base}/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Accept: 'application/json' },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        borrar.disabled = false;
        if (error) error.textContent = data.error || 'No se pudo borrar el adjunto.';
        return;
      }
      articulo.remove();
    } catch (err) {
      borrar.disabled = false;
      if (error) error.textContent = 'No se pudo borrar el adjunto.';
    }
  });

  cargar();
})();
