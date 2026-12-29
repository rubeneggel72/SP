(function () {
  const MINIMO = 900;
  const CIERRE = 820;

  function esperar(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function botonDe(form) {
    const botones = [...form.querySelectorAll('button')];
    return botones.find((boton) => boton.textContent.trim() === 'Actualizar')
      || form.querySelector('button[type="submit"], button:not([type])');
  }

  function esActualizar(form) {
    let ruta = '';
    try {
      ruta = new URL(form.action, location.href).pathname;
    } catch (error) {
      ruta = '';
    }
    if (ruta.endsWith('/actualizar')) return true;
    const boton = botonDe(form);
    return Boolean(boton && boton.textContent.trim() === 'Actualizar' && form.getAttribute('method') !== 'dialog');
  }

  function preparar(boton, etiqueta) {
    boton.dataset.texto = boton.dataset.texto || boton.textContent.trim();
    boton.classList.add('actualizando');
    boton.disabled = true;
    boton.setAttribute('aria-busy', 'true');
    boton.replaceChildren();

    const texto = document.createElement('span');
    texto.textContent = etiqueta || 'Actualizando';

    const marca = document.createElement('span');
    marca.className = 'actualizar-marca';
    marca.setAttribute('aria-hidden', 'true');

    const logo = document.createElement('img');
    logo.className = 'actualizar-logo';
    logo.src = '/logo-ec-oscuro.png';
    logo.alt = '';

    const check = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    check.setAttribute('class', 'actualizar-check');
    check.setAttribute('viewBox', '0 0 24 24');
    const trazo = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    trazo.setAttribute('d', 'M5 12.5l4.2 4.2L19 7.5');
    trazo.setAttribute('fill', 'none');
    trazo.setAttribute('stroke', 'currentColor');
    trazo.setAttribute('stroke-width', '2.6');
    trazo.setAttribute('stroke-linecap', 'round');
    trazo.setAttribute('stroke-linejoin', 'round');
    check.appendChild(trazo);

    marca.append(logo, check);
    boton.append(texto, marca);
  }

  function listo(boton) {
    boton.classList.add('listo');
  }

  function restaurar(boton) {
    boton.classList.remove('actualizando', 'listo');
    boton.disabled = false;
    boton.removeAttribute('aria-busy');
    boton.textContent = boton.dataset.texto || 'Actualizar';
  }

  function sostenerMenu(form) {
    const menu = form.closest('.menu');
    if (menu) menu.classList.add('menu-actualizando');
    return menu;
  }

  window.SputnikActualizar = { preparar, listo, restaurar, esperar, MINIMO, CIERRE };

  document.querySelectorAll('form').forEach((form) => {
    if (!esActualizar(form)) return;

    form.addEventListener('submit', async (event) => {
      const boton = botonDe(form);
      if (!boton) return;
      event.preventDefault();
      if (form.dataset.enviando === '1') return;
      form.dataset.enviando = '1';
      const menu = sostenerMenu(form);
      preparar(boton);
      const inicio = Date.now();
      try {
        const res = await fetch(form.action, {
          method: 'POST',
          body: new URLSearchParams(new FormData(form)),
          credentials: 'same-origin',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          },
        });
        if (res.status === 401) {
          location.assign('/login');
          return;
        }
        const falta = MINIMO - (Date.now() - inicio);
        if (falta > 0) await esperar(falta);
        const tipo = res.headers.get('content-type') || '';
        let destino = '';
        if (tipo.includes('application/json')) {
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'No se pudo actualizar.');
          destino = data.destino || '';
        } else if (!res.ok) {
          throw new Error('No se pudo actualizar.');
        } else {
          destino = res.url;
        }
        listo(boton);
        await esperar(CIERRE);
        location.assign(destino || location.href);
      } catch (error) {
        form.dataset.enviando = '';
        if (menu) menu.classList.remove('menu-actualizando');
        restaurar(boton);
      }
    });
  });

  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    document.querySelectorAll('form[data-enviando="1"]').forEach((form) => {
      form.dataset.enviando = '';
      const menu = form.closest('.menu');
      if (menu) menu.classList.remove('menu-actualizando');
      const boton = botonDe(form);
      if (boton) restaurar(boton);
    });
  });
})();
