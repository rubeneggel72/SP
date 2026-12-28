(function () {
  const form = document.querySelector('form.ficha-plana, form.ficha, form.agregar-material-odoo');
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

  function cajaDestino(destino) {
    if (!destino || !/^[a-z0-9-]+$/.test(destino)) return null;
    const cajas = Array.from(document.querySelectorAll('[data-elegir="' + destino + '"]'));
    return cajas.find((caja) => {
      const input = caja.querySelector('input[data-sugerencias], input[type="text"]');
      return input && !String(input.value || '').trim();
    }) || cajas[0] || null;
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
    if (productoId) {
      const caja = cajaDestino(params.get('destino'));
      const raiz = caja || form;
      const nombre = caja
        ? caja.querySelector('input[data-sugerencias], input[type="text"]')
        : (raiz && raiz.querySelector('input[name="nuevoProducto"], input[name="producto"], input[data-sugerencias]'));
      const id = caja
        ? caja.querySelector('input[type="hidden"]')
        : (raiz && raiz.querySelector('input[name="nuevoProductoId"], input[name="productoId"]'));
      if (nombre && !nombre.readOnly) nombre.value = params.get('productoNombre') || nombre.value;
      if (id) {
        id.value = productoId;
        id.dispatchEvent(new Event('change'));
      }
      if (caja && caja.dataset.elegirAccion === 'agregar' && nombre) {
        const filaDespiece = caja.closest('tr.fila-despiece');
        if (filaDespiece) filaDespiece.hidden = false;
        if (caja.hidden) caja.hidden = false;
        nombre.dispatchEvent(new CustomEvent('sugerencia', {
          detail: {
            id: productoId,
            nombre: params.get('productoNombre') || '',
            unidad: params.get('unidad') || 'Cantidad',
            codigo: params.get('codigo') || '',
            existencia: 0,
          },
        }));
      } else if (nombre) {
        nombre.dispatchEvent(new Event('change'));
      }
    }
    params.delete('elegirCliente');
    params.delete('clienteNombre');
    params.delete('elegirProducto');
    params.delete('productoNombre');
    params.delete('destino');
    params.delete('unidad');
    params.delete('codigo');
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
