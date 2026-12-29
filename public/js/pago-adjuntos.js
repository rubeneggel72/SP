(function () {
  const seccion = document.getElementById('pago-adjuntos');
  const mas = document.getElementById('pago-adjunto-mas');
  const input = document.getElementById('pago-adjunto-archivo');
  const lista = document.getElementById('pago-adjuntos-lista');
  const error = document.getElementById('pago-adjuntos-error');
  const soltar = document.getElementById('pago-adjuntos-soltar');
  if (!seccion || !mas || !input || !lista) return;

  let base = seccion.dataset.pagoAdjuntos || '';
  let preparar = null;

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
      <button type="button" class="adjunto-borrar" data-borrar aria-label="Borrar adjunto">×</button>
    </article>`;
  }

  function pintar(items) {
    lista.innerHTML = items.map(fila).join('');
  }

  function mostrarError(texto) {
    if (error) error.textContent = texto || '';
  }

  async function cargar() {
    mostrarError('');
    if (!base) {
      pintar([]);
      return;
    }
    const res = await fetch(base, { headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      lista.innerHTML = '';
      mostrarError(data.error || 'No se pudieron leer los adjuntos.');
      return;
    }
    pintar(data.adjuntos || []);
  }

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

  async function asegurar() {
    if (base) return base;
    if (!preparar) throw new Error('No se pudo preparar la orden de pago.');
    await preparar();
    if (!base) throw new Error('No se pudo preparar la orden de pago.');
    return base;
  }

  async function subir(archivos) {
    if (!archivos.length) return;
    mostrarError('');
    mas.disabled = true;
    marcaCarga(true);
    try {
      await asegurar();
      for (const archivo of archivos) {
        const cuerpo = new FormData();
        cuerpo.append('archivo', archivo);
        const res = await fetch(base, { method: 'POST', body: cuerpo, headers: { Accept: 'application/json' } });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.adjunto) {
          mostrarError(data.error || 'No se pudo subir el adjunto.');
          break;
        }
      }
      await cargar();
    } catch (err) {
      mostrarError(err.message || 'No se pudo subir el adjunto.');
    } finally {
      mas.disabled = false;
      marcaCarga(false);
    }
  }

  mas.addEventListener('click', () => input.click());

  input.addEventListener('cancel', (event) => {
    event.stopPropagation();
  });

  input.addEventListener('change', async () => {
    const archivos = [...(input.files || [])];
    input.value = '';
    await subir(archivos);
  });

  let arrastre = 0;

  function hayArchivos(event) {
    return [...((event.dataTransfer && event.dataTransfer.types) || [])].includes('Files');
  }

  function mostrarSoltar(visible) {
    seccion.classList.toggle('soltar', visible);
    if (soltar) soltar.hidden = !visible;
  }

  seccion.addEventListener('dragenter', (event) => {
    if (!hayArchivos(event)) return;
    event.preventDefault();
    arrastre += 1;
    mostrarSoltar(true);
  });

  seccion.addEventListener('dragover', (event) => {
    if (!hayArchivos(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    mostrarSoltar(true);
  });

  seccion.addEventListener('dragleave', (event) => {
    if (!hayArchivos(event)) return;
    arrastre = Math.max(0, arrastre - 1);
    if (!arrastre) mostrarSoltar(false);
  });

  seccion.addEventListener('drop', async (event) => {
    if (!hayArchivos(event)) return;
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
    if (!id || !base || borrar.disabled) return;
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
        mostrarError(data.error || 'No se pudo borrar el adjunto.');
        return;
      }
      articulo.remove();
    } catch (err) {
      borrar.disabled = false;
      mostrarError('No se pudo borrar el adjunto.');
    }
  });

  window.SputnikPagoAdjuntos = {
    usar(url) {
      base = url || '';
      seccion.dataset.pagoAdjuntos = base;
      if (!base) {
        pintar([]);
        mostrarError('');
        return;
      }
      cargar();
    },
    alPreparar(fn) {
      preparar = fn;
    },
  };

  if (base) cargar();
})();
