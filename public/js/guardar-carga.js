(function () {
  let pendientes = 0;
  let navegando = false;
  let gesto = 0;

  function marcaCarga(visible) {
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
    capa.style.pointerEvents = visible ? 'auto' : 'none';
  }

  function rutaDe(url) {
    try {
      return new URL(url, location.href).pathname;
    } catch (error) {
      return '';
    }
  }

  function pedidoExcluido(url, init) {
    if (init && init.keepalive) return true;
    const ruta = rutaDe(url);
    if (!ruta) return false;
    if (ruta.endsWith('/actualizar')) return true;
    if (ruta === '/dolar' || ruta.endsWith('/dolar')) return true;
    if (ruta === '/chat' || ruta.startsWith('/chat/')) return true;
    if (ruta.includes('/actividad')) return true;
    if (ruta.includes('/bot-whatsapp/estado')) return true;
    return false;
  }

  function esActualizar(form) {
    const ruta = rutaDe(form.action || location.href);
    if (ruta.endsWith('/actualizar')) return true;
    const boton = form.querySelector('button[type="submit"], button:not([type]), input[type="submit"]');
    const texto = boton ? String(boton.tagName === 'INPUT' ? boton.value : boton.textContent || '').replace(/\s+/g, ' ').trim() : '';
    return texto === 'Actualizar';
  }

  function formExcluido(form) {
    if (!(form instanceof HTMLFormElement)) return true;
    if ((form.getAttribute('method') || '').toLowerCase() === 'dialog') return true;
    if (form.id === 'form-actividad' || form.id === 'burbuja-form' || form.id === 'chat-form') return true;
    return esActualizar(form);
  }

  function abreOtraVentana(form, submitter) {
    const propio = submitter && submitter.getAttribute('formtarget');
    const target = String(propio || form.getAttribute('target') || '').trim();
    return Boolean(target && target !== '_self' && target !== '_parent' && target !== '_top');
  }

  function mostrarNavegacion() {
    navegando = true;
    marcaCarga(true);
  }

  function ocultarSiLibre() {
    window.setTimeout(() => {
      if (navegando || pendientes) return;
      marcaCarga(false);
    }, 180);
  }

  function enlaceNavega(enlace, event) {
    if (!enlace || event.defaultPrevented || event.button !== 0) return false;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
    if (enlace.target && enlace.target !== '_self') return false;
    if (enlace.hasAttribute('download')) return false;
    const href = enlace.getAttribute('href') || '';
    if (!href || href.charAt(0) === '#' || href.indexOf('javascript:') === 0) return false;
    let url;
    try {
      url = new URL(enlace.href, location.href);
    } catch (error) {
      return false;
    }
    if (url.origin !== location.origin) return false;
    return url.pathname !== location.pathname || url.search !== location.search;
  }

  function filaAbre(destino, event) {
    const fila = destino.closest('tr.abre');
    if (!fila || !fila.dataset.href) return false;
    if (destino.closest('a, button, input, select, textarea, form')) return false;
    if (destino.closest('[data-oc]')) return false;
    return true;
  }

  window.SputnikCarga = {
    mostrar: () => marcaCarga(true),
    ocultar: () => {
      if (navegando || pendientes) return;
      marcaCarga(false);
    },
  };

  const original = window.fetch.bind(window);
  window.fetch = function (entrada, init) {
    const metodo = String((init && init.method) || (entrada && entrada.method) || 'GET').toUpperCase();
    const url = typeof entrada === 'string' ? entrada : (entrada && entrada.url) || '';
    const pedido = original(entrada, init);
    if (pedidoExcluido(url, init)) return pedido;
    const muta = metodo !== 'GET' && metodo !== 'HEAD';
    const porGesto = Date.now() - gesto < 1200;
    if (!muta && !porGesto) return pedido;
    pendientes += 1;
    marcaCarga(true);
    return pedido.finally(() => {
      pendientes = Math.max(0, pendientes - 1);
      if (!pendientes) ocultarSiLibre();
    });
  };

  const enviarNativo = HTMLFormElement.prototype.submit;
  HTMLFormElement.prototype.submit = function () {
    if (!formExcluido(this)) mostrarNavegacion();
    return enviarNativo.apply(this, arguments);
  };

  document.addEventListener('click', (event) => {
    const destino = event.target;
    if (!(destino instanceof Element)) return;
    if (!destino.closest('input, textarea, select, option')) {
      if (destino.closest('button, a, tr.abre, .kanban-card')) gesto = Date.now();
    }
    const enlace = destino.closest('a[href]');
    if (enlaceNavega(enlace, event)) mostrarNavegacion();
  });

  document.addEventListener('dblclick', (event) => {
    const destino = event.target;
    if (!(destino instanceof Element)) return;
    if (!filaAbre(destino, event)) return;
    gesto = Date.now();
    mostrarNavegacion();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    const destino = event.target;
    if (!(destino instanceof Element)) return;
    if (filaAbre(destino, event) || (destino.classList.contains('kanban-card') && destino.dataset.href)) {
      mostrarNavegacion();
    }
  });

  document.addEventListener('submit', (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || event.defaultPrevented || formExcluido(form)) return;
    if (abreOtraVentana(form, event.submitter)) return;
    mostrarNavegacion();
  });

  window.addEventListener('pageshow', () => {
    pendientes = 0;
    navegando = false;
    marcaCarga(false);
  });
})();
