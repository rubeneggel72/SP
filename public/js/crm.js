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
    const terminosDe = (valor) => {
      const crudo = String(valor || '').slice(0, 300);
      const terminos = [];
      let i = 0;
      while (i < crudo.length && terminos.length < 12) {
        while (i < crudo.length && crudo[i] !== '+' && /\s/.test(crudo[i])) i += 1;
        if (i >= crudo.length) break;
        let prefijo = false;
        if (crudo.startsWith('++', i)) {
          prefijo = true;
          i += 2;
        } else if (crudo[i] === '+') {
          i += 1;
          continue;
        }
        const fin = crudo.indexOf('+', i);
        const corte = fin < 0 ? crudo.length : fin;
        const texto = crudo.slice(i, corte).trim().slice(0, 80);
        if (texto) terminos.push({ texto: normalizar(texto), prefijo });
        i = corte;
      }
      return terminos;
    };
    const coincide = (haystack, termino) => {
      if (!termino.prefijo) return haystack.includes(termino.texto);
      if (haystack.startsWith(termino.texto)) return true;
      return haystack.split(/[^a-z0-9]+/).some((parte) => parte.startsWith(termino.texto));
    };
    filtro.addEventListener('input', () => {
      const terminos = terminosDe(filtro.value);
      tablero.querySelectorAll('.kanban-card').forEach((tarjeta) => {
        const texto = normalizar(tarjeta.dataset.texto);
        tarjeta.hidden = terminos.length > 0 && !terminos.every((termino) => coincide(texto, termino));
      });
      tablero.querySelectorAll('.kanban-col').forEach(pintarColumna);
    });
  }
}());
