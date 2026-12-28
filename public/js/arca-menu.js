(function () {
  function armar(abrirId, popupId, cerrarId) {
    const abrir = document.getElementById(abrirId);
    const popup = document.getElementById(popupId);
    if (!abrir || !popup) return;

    const cerrarBtn = document.getElementById(cerrarId);
    const logos = [...popup.querySelectorAll('.arca-logo')];

    function cerrarMenus() {
      logos.forEach((logo) => {
        logo.setAttribute('aria-expanded', 'false');
        logo.classList.remove('abierto');
        const menu = document.getElementById(logo.getAttribute('aria-controls'));
        if (menu) menu.hidden = true;
      });
    }

    function abrirPopup() {
      cerrarMenus();
      if (typeof popup.showModal === 'function') popup.showModal();
      else popup.setAttribute('open', '');
    }

    function cerrarPopup() {
      cerrarMenus();
      if (typeof popup.close === 'function') popup.close();
      else popup.removeAttribute('open');
    }

    abrir.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      abrirPopup();
    });

    if (cerrarBtn) cerrarBtn.addEventListener('click', cerrarPopup);

    popup.addEventListener('click', (event) => {
      if (event.target === popup) cerrarPopup();
    });

    logos.forEach((logo) => {
      logo.addEventListener('click', () => {
        const abierto = logo.getAttribute('aria-expanded') === 'true';
        cerrarMenus();
        if (abierto) return;
        logo.setAttribute('aria-expanded', 'true');
        logo.classList.add('abierto');
        const menu = document.getElementById(logo.getAttribute('aria-controls'));
        if (menu) menu.hidden = false;
      });
    });

    popup.querySelectorAll('.arca-opciones a').forEach((enlace) => {
      enlace.addEventListener('click', () => {
        if (window.SputnikCarga) window.SputnikCarga.mostrar();
      });
    });
  }

  armar('arca-abrir', 'popup-arca', 'arca-cerrar');
  armar('colppy-abrir', 'popup-colppy', 'colppy-cerrar');
})();
