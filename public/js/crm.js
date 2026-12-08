(function () {
  const tablero = document.querySelector('.kanban');
  if (!tablero) return;
  const api = tablero.dataset.api || '/ventas/crm';
  let arrastrada = null;
  let movio = false;

  const dinero = (valor, moneda) => {
    const n = Number(valor) || 0;
    const texto = n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return moneda ? `${texto} ${moneda}` : texto;
  };

  const pintarColumna = (columna) => {
    const tarjetas = [...columna.querySelectorAll('.kanban-card')].filter((tarjeta) => !tarjeta.hidden);
    const cuenta = columna.querySelector('.kanban-cuenta');
    const suma = columna.querySelector('.kanban-suma');
    if (cuenta) cuenta.textContent = String(tarjetas.length);
    if (suma) suma.textContent = dinero(tarjetas.reduce((total, tarjeta) => total + (Number(tarjeta.dataset.ingreso) || 0), 0), suma.dataset.moneda || '');
    const barra = columna.querySelector('.kanban-barra');
    if (!barra) return;
    const total = tarjetas.length || 1;
    barra.querySelectorAll('i').forEach((parte) => {
      const estado = parte.dataset.estado || parte.classList[0];
      const cantidad = tarjetas.filter((tarjeta) => tarjeta.dataset.actividad === estado).length;
      parte.style.width = `${(cantidad / total) * 100}%`;
    });
  };

  const enviar = (url, cuerpo) => fetch(url, {
    method: 'POST',
    keepalive: true,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(cuerpo),
  }).then(async (res) => {
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error(data.error || 'No se pudo guardar en Odoo.');
    return data;
  });

  tablero.querySelectorAll('.kanban-card').forEach((tarjeta) => {
    tarjeta.addEventListener('dragstart', (event) => {
      if (event.target.closest('.tarea-editar, .estrellas')) {
        event.preventDefault();
        return;
      }
      arrastrada = tarjeta;
      movio = false;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', tarjeta.dataset.id);
      tarjeta.classList.add('arrastrando');
    });
    tarjeta.addEventListener('dragend', () => {
      tarjeta.classList.remove('arrastrando');
      tablero.querySelectorAll('.kanban-col.sobre').forEach((columna) => columna.classList.remove('sobre'));
      window.setTimeout(() => { arrastrada = null; }, 0);
    });
    tarjeta.addEventListener('click', (event) => {
      if (movio) {
        movio = false;
        return;
      }
      if (event.target.closest('button, a, input, form')) return;
      if (tarjeta.dataset.href) window.location.href = tarjeta.dataset.href;
    });
    tarjeta.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && tarjeta.dataset.href) window.location.href = tarjeta.dataset.href;
    });
    tarjeta.querySelectorAll('.estrellas button').forEach((boton) => {
      boton.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const pedida = boton.dataset.prioridad;
        const actual = [...tarjeta.querySelectorAll('.estrellas button.llena')].length;
        const prioridad = String(actual) === pedida ? String(Number(pedida) - 1) : pedida;
        enviar(`${api}/${tarjeta.dataset.id}/prioridad`, { prioridad }).then(() => {
          tarjeta.querySelectorAll('.estrellas button').forEach((estrella) => {
            estrella.classList.toggle('llena', Number(estrella.dataset.prioridad) <= Number(prioridad));
          });
        }).catch((err) => {
          window.alert(err.message);
        });
      });
    });
  });

  tablero.querySelectorAll('.kanban-mas').forEach((boton) => {
    boton.addEventListener('click', () => {
      const form = boton.closest('.kanban-col').querySelector('.kanban-nueva');
      const abrir = form.hidden;
      tablero.querySelectorAll('.kanban-nueva').forEach((otro) => { otro.hidden = true; });
      form.hidden = !abrir;
      if (abrir) {
        const nombre = form.querySelector('input[name="nombre"]');
        nombre.value = '';
        nombre.focus();
      }
    });
  });
  tablero.querySelectorAll('.kanban-nueva').forEach((form) => {
    form.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        form.hidden = true;
      }
    });
  });

  tablero.querySelectorAll('.kanban-col').forEach((columna) => {
    columna.addEventListener('dragover', (event) => {
      event.preventDefault();
      columna.classList.add('sobre');
    });
    columna.addEventListener('dragleave', (event) => {
      if (!columna.contains(event.relatedTarget)) columna.classList.remove('sobre');
    });
    columna.addEventListener('drop', (event) => {
      event.preventDefault();
      columna.classList.remove('sobre');
      const tarjeta = arrastrada;
      if (!tarjeta) return;
      const lista = columna.querySelector('.kanban-lista');
      const origen = tarjeta.closest('.kanban-col');
      if (!lista || !origen || origen === columna) return;
      lista.prepend(tarjeta);
      movio = true;
      pintarColumna(origen);
      pintarColumna(columna);
      enviar(`${api}/${tarjeta.dataset.id}/etapa`, { etapa: columna.dataset.etapa }).catch((err) => {
        const vuelta = origen.querySelector('.kanban-lista');
        if (vuelta) vuelta.prepend(tarjeta);
        pintarColumna(origen);
        pintarColumna(columna);
        window.alert(err.message);
      });
    });
  });

  const filtro = document.querySelector('[data-filtro-kanban]') || document.getElementById('filtro-crm');
  if (filtro) {
    const normalizar = (valor) => String(valor || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    filtro.addEventListener('input', () => {
      const q = normalizar(filtro.value.trim());
      tablero.querySelectorAll('.kanban-card').forEach((tarjeta) => {
        tarjeta.hidden = Boolean(q) && !normalizar(tarjeta.dataset.texto).includes(q);
      });
      tablero.querySelectorAll('.kanban-col').forEach(pintarColumna);
    });
  }
}());
