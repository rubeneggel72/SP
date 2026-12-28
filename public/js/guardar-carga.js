(function () {
  let pendientes = 0;
  let espera = 0;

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
  }

  function esGuardar(boton) {
    if (!boton || boton.disabled) return false;
    const texto = String(boton.tagName === 'INPUT' ? boton.value : boton.textContent || '').replace(/\s+/g, ' ').trim();
    return /^guardar\b/i.test(texto);
  }

  function botonDe(form, submitter) {
    if (submitter) return submitter;
    const propios = [...form.querySelectorAll('button, input[type="submit"]')];
    const externos = form.id
      ? [...document.querySelectorAll('button[form="' + form.id + '"], input[form="' + form.id + '"]')]
      : [];
    return [...propios, ...externos].find((item) => item.type === 'submit' || item.tagName === 'INPUT') || null;
  }

  function terminarAjax() {
    window.setTimeout(() => {
      if (pendientes || document.body.dataset.guardando !== 'ajax') return;
      document.body.dataset.guardando = '';
      marcaCarga(false);
    }, 180);
  }

  function iniciarAjax() {
    document.body.dataset.guardando = 'ajax';
    marcaCarga(true);
    window.clearTimeout(espera);
    espera = window.setTimeout(() => {
      if (document.body.dataset.guardando === 'ajax' && !pendientes) {
        document.body.dataset.guardando = '';
        marcaCarga(false);
      }
    }, 700);
  }

  window.SputnikCarga = { mostrar: () => marcaCarga(true), ocultar: () => marcaCarga(false) };

  const original = window.fetch.bind(window);
  window.fetch = function (entrada, init) {
    const metodo = String((init && init.method) || (entrada && entrada.method) || 'GET').toUpperCase();
    const seguir = document.body.dataset.guardando === 'ajax' && metodo !== 'GET' && metodo !== 'HEAD';
    const pedido = original(entrada, init);
    if (!seguir) return pedido;
    pendientes += 1;
    window.clearTimeout(espera);
    marcaCarga(true);
    return pedido.finally(() => {
      pendientes = Math.max(0, pendientes - 1);
      if (!pendientes) terminarAjax();
    });
  };

  document.addEventListener('click', (event) => {
    const boton = event.target.closest('button');
    if (!esGuardar(boton) || boton.type !== 'button' || boton.dataset.confirma === '1') return;
    iniciarAjax();
  }, true);

  document.addEventListener('submit', (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (!esGuardar(botonDe(form, event.submitter))) return;
    if (event.defaultPrevented) {
      iniciarAjax();
      return;
    }
    document.body.dataset.guardando = 'form';
    marcaCarga(true);
  });

  window.addEventListener('pageshow', () => {
    pendientes = 0;
    document.body.dataset.guardando = '';
    marcaCarga(false);
  });
})();
