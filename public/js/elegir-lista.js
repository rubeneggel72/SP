(function () {
  const form = document.querySelector('form.ficha-plana, form.ficha');
  const clave = 'sputnik-elegir:' + location.pathname;

  const claveVuelta = clave + ':vuelta';

  function guardarBorrador() {
    if (!form) return;
    const campos = [];
    form.querySelectorAll('input, select, textarea').forEach((campo) => {
      if (!campo.name || campo.disabled) return;
      if ((campo.type === 'checkbox' || campo.type === 'radio') && !campo.checked) return;
      campos.push({ name: campo.name, value: campo.value, type: campo.type, checked: campo.checked });
    });
    try {
      sessionStorage.setItem(clave, JSON.stringify(campos));
      sessionStorage.setItem(claveVuelta, '1');
    } catch (error) {}
  }

  function restaurarBorrador() {
    if (!form) return;
    let volver = '';
    try { volver = sessionStorage.getItem(claveVuelta) || ''; } catch (error) { volver = ''; }
    if (volver !== '1') return;
    let campos = null;
    try { campos = JSON.parse(sessionStorage.getItem(clave) || 'null'); } catch (error) { campos = null; }
    if (!Array.isArray(campos)) return;
    const porNombre = new Map();
    campos.forEach((campo) => {
      if (!porNombre.has(campo.name)) porNombre.set(campo.name, []);
      porNombre.get(campo.name).push(campo);
    });
    const vistos = new Map();
    form.querySelectorAll('input, select, textarea').forEach((campo) => {
      if (!campo.name || campo.disabled) return;
      const lista = porNombre.get(campo.name) || [];
      const indice = vistos.get(campo.name) || 0;
      vistos.set(campo.name, indice + 1);
      const guardado = lista[indice];
      if (!guardado) {
        if (campo.type === 'checkbox' || campo.type === 'radio') campo.checked = false;
        return;
      }
      if (campo.type === 'checkbox' || campo.type === 'radio') campo.checked = Boolean(guardado.checked);
      else campo.value = guardado.value;
    });
  }

  function aplicarEleccion() {
    const params = new URLSearchParams(location.search);
    const clienteId = params.get('elegirCliente');
    const productoId = params.get('elegirProducto');
    if (!clienteId && !productoId) return false;
    if (clienteId && form) {
      const nombre = form.querySelector('input[name="cliente"]');
      const id = form.querySelector('input[name="clienteId"]');
      if (nombre && !nombre.readOnly) nombre.value = params.get('clienteNombre') || nombre.value;
      if (id) id.value = clienteId;
    }
    if (productoId && form) {
      const nombre = form.querySelector('input[name="nuevoProducto"], input[name="producto"]');
      const id = form.querySelector('input[name="nuevoProductoId"], input[name="productoId"]');
      if (nombre && !nombre.readOnly) nombre.value = params.get('productoNombre') || nombre.value;
      if (id) {
        id.value = productoId;
        id.dispatchEvent(new Event('change'));
      }
    }
    params.delete('elegirCliente');
    params.delete('clienteNombre');
    params.delete('elegirProducto');
    params.delete('productoNombre');
    const resto = params.toString();
    history.replaceState(null, '', location.pathname + (resto ? '?' + resto : ''));
    return true;
  }

  document.querySelectorAll('a.lupa-lista').forEach((enlace) => {
    enlace.addEventListener('click', guardarBorrador);
  });

  restaurarBorrador();
  aplicarEleccion();
  try {
    sessionStorage.removeItem(clave);
    sessionStorage.removeItem(claveVuelta);
  } catch (error) {}
})();
