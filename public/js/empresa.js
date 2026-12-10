document.querySelectorAll('.logo-empresa.ec2 img').forEach(function (img) {
  img.addEventListener('error', function () { img.remove(); });
});

document.querySelectorAll('.empresa-desplegable').forEach(function (menu) {
  const boton = menu.querySelector('.empresa-actual');
  const lista = menu.querySelector('.empresa-opciones');
  const campo = menu.querySelector('input[name="empresa"]');
  if (!boton || !lista || !campo || boton.disabled) return;

  boton.addEventListener('click', function () {
    const abrir = lista.hidden;
    lista.hidden = !abrir;
    boton.setAttribute('aria-expanded', abrir ? 'true' : 'false');
  });

  lista.addEventListener('click', function (event) {
    const opcion = event.target.closest('[data-empresa]');
    if (!opcion) return;
    campo.value = opcion.dataset.empresa;
    boton.querySelector('.logo-empresa').replaceWith(opcion.querySelector('.logo-empresa').cloneNode(true));
    const copia = boton.querySelector('.logo-empresa.ec2 img');
    if (copia) copia.addEventListener('error', function () { copia.remove(); });
    boton.querySelector('.empresa-nombre').textContent = opcion.querySelector('.empresa-nombre').textContent;
    lista.hidden = true;
    boton.setAttribute('aria-expanded', 'false');
    menu.dispatchEvent(new CustomEvent('empresa', { bubbles: true }));
  });

  document.addEventListener('click', function (event) {
    if (!menu.contains(event.target)) {
      lista.hidden = true;
      boton.setAttribute('aria-expanded', 'false');
    }
  });
});
