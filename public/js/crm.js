(function () {
  const tablero = document.querySelector('.kanban');
  if (!tablero) return;
  const api = tablero.dataset.api || '/ventas/crm';
  const puedeOrdenar = api === '/proyectos' || api === '/proyectos/tareas';
  const reducirMovimiento = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let arrastrada = null;
  let movio = false;
  let modo = '';
  let hueco = null;
  let fantasma = null;
  let origenLista = null;
  let origenSiguiente = null;
  let soltada = false;

  const idsDe = (columna) => [...columna.querySelectorAll('.kanban-card:not(.arrastrando)')].map((tarjeta) => Number(tarjeta.dataset.id)).filter((id) => id > 0);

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

  const moverFantasma = (event) => {
    if (!fantasma || (!event.clientX && !event.clientY)) return;
    fantasma.style.left = `${event.clientX + 10}px`;
    fantasma.style.top = `${event.clientY + 10}px`;
  };

  const limpiarArrastre = () => {
    if (fantasma) fantasma.remove();
    if (hueco) hueco.remove();
    fantasma = null;
    hueco = null;
    tablero.querySelectorAll('.kanban-col.sobre').forEach((columna) => columna.classList.remove('sobre'));
    tablero.querySelectorAll('.kanban-card').forEach((tarjeta) => {
      tarjeta.style.transition = '';
      tarjeta.style.transform = '';
    });
  };

  const restaurar = () => {
    if (arrastrada && !soltada && origenLista) {
      if (origenSiguiente && origenSiguiente.parentElement === origenLista) origenLista.insertBefore(arrastrada, origenSiguiente);
      else origenLista.appendChild(arrastrada);
    }
    if (arrastrada) arrastrada.classList.remove('arrastrando');
    limpiarArrastre();
    window.setTimeout(() => {
      arrastrada = null;
      modo = '';
      origenLista = null;
      origenSiguiente = null;
      soltada = false;
    }, 0);
  };

  const animarLista = (lista, mover) => {
    const piezas = [...lista.querySelectorAll('.kanban-card, .kanban-hueco')];
    const antes = new Map(piezas.map((pieza) => [pieza, pieza.getBoundingClientRect().top]));
    mover();
    if (reducirMovimiento) return;
    piezas.forEach((pieza) => {
      if (pieza === hueco || !pieza.isConnected) return;
      const dy = antes.get(pieza) - pieza.getBoundingClientRect().top;
      if (!dy) return;
      pieza.style.transition = 'none';
      pieza.style.transform = `translateY(${dy}px)`;
      requestAnimationFrame(() => {
        pieza.style.transition = 'transform 0.16s ease';
        pieza.style.transform = '';
      });
    });
  };

  const ponerHueco = (lista, referencia, despues) => {
    if (!hueco || !lista) return;
    if (referencia === hueco) return;
    const yaEsta = despues ? referencia.nextElementSibling === hueco : referencia.previousElementSibling === hueco;
    if (hueco.parentElement === lista && yaEsta) return;
    animarLista(lista, () => {
      if (despues) referencia.after(hueco);
      else referencia.before(hueco);
    });
    if (hueco.parentElement !== lista) lista.append(hueco);
  };

  const empezarArrastre = (tarjeta, event, nuevoModo) => {
    arrastrada = tarjeta;
    modo = nuevoModo;
    movio = false;
    soltada = false;
    origenLista = tarjeta.parentElement;
    origenSiguiente = tarjeta.nextElementSibling;
    hueco = document.createElement('div');
    hueco.className = 'kanban-hueco';
    hueco.style.height = `${tarjeta.offsetHeight}px`;
    tarjeta.before(hueco);
    fantasma = tarjeta.cloneNode(true);
    fantasma.classList.add('kanban-fantasma');
    fantasma.classList.remove('arrastrando', 'soltar-antes', 'soltar-despues');
    fantasma.style.width = `${tarjeta.offsetWidth}px`;
    document.body.appendChild(fantasma);
    moverFantasma(event);
    tarjeta.classList.add('arrastrando');
    const vacio = document.createElement('canvas');
    vacio.width = 1;
    vacio.height = 1;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', tarjeta.dataset.id);
    event.dataTransfer.setDragImage(vacio, 0, 0);
  };

  const columnaOrigen = () => (origenLista ? origenLista.closest('.kanban-col') : null);

  tablero.querySelectorAll('.kanban-asa').forEach((asa) => {
    asa.addEventListener('mousedown', (event) => event.stopPropagation());
    asa.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    asa.addEventListener('dragstart', (event) => {
      const tarjeta = asa.closest('.kanban-card');
      if (!tarjeta) {
        event.preventDefault();
        return;
      }
      empezarArrastre(tarjeta, event, 'orden');
      event.stopPropagation();
    });
  });

  tablero.querySelectorAll('.kanban-card').forEach((tarjeta) => {
    tarjeta.addEventListener('dragstart', (event) => {
      if (event.target.closest('.estrellas')) {
        event.preventDefault();
        return;
      }
      if (event.target.closest('.kanban-asa')) return;
      empezarArrastre(tarjeta, event, 'etapa');
    });
    tarjeta.addEventListener('dragover', (event) => {
      if (!arrastrada || !hueco || tarjeta.classList.contains('arrastrando')) return;
      const columna = tarjeta.closest('.kanban-col');
      if (modo === 'orden' && columna !== columnaOrigen()) return;
      event.preventDefault();
      event.stopPropagation();
      const caja = tarjeta.getBoundingClientRect();
      ponerHueco(tarjeta.parentElement, tarjeta, event.clientY > caja.top + caja.height / 2);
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

  document.addEventListener('dragover', (event) => {
    if (!arrastrada) return;
    moverFantasma(event);
  });
  document.addEventListener('dragend', () => {
    window.setTimeout(() => {
      if (!arrastrada) return;
      restaurar();
    }, 0);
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
      if (!arrastrada || !hueco) return;
      if (modo === 'orden' && columna !== columnaOrigen()) return;
      event.preventDefault();
      columna.classList.add('sobre');
      const lista = columna.querySelector('.kanban-lista');
      if (!lista) return;
      if (event.target.closest('.kanban-card')) return;
      if (hueco.parentElement !== lista) animarLista(lista, () => lista.append(hueco));
    });
    columna.addEventListener('dragleave', (event) => {
      if (!columna.contains(event.relatedTarget)) columna.classList.remove('sobre');
    });
    columna.addEventListener('drop', (event) => {
      event.preventDefault();
      columna.classList.remove('sobre');
      const tarjeta = arrastrada;
      if (!tarjeta || !hueco) return;
      const lista = columna.querySelector('.kanban-lista');
      const origen = columnaOrigen();
      if (!lista || !origen) return;
      if (modo === 'orden' && origen !== columna) return;
      if (hueco.parentElement !== lista) lista.append(hueco);
      hueco.before(tarjeta);
      hueco.remove();
      hueco = null;
      tarjeta.classList.remove('arrastrando');
      soltada = true;
      movio = true;
      limpiarArrastre();
      if (modo === 'orden' || origen === columna) {
        if (puedeOrdenar) {
          enviar(`${api}/orden`, { ids: idsDe(columna) }).catch((err) => {
            window.alert(err.message);
            window.location.reload();
          });
        }
        return;
      }
      pintarColumna(origen);
      pintarColumna(columna);
      enviar(`${api}/${tarjeta.dataset.id}/etapa`, { etapa: columna.dataset.etapa }).then(() => {
        if (!puedeOrdenar) return null;
        return enviar(`${api}/orden`, { ids: idsDe(columna) });
      }).catch((err) => {
        window.alert(err.message);
        window.location.reload();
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
      while (i < crudo.length && terminos.length < 16) {
        while (i < crudo.length && (crudo[i] === '+' || /\s/.test(crudo[i])) && !crudo.startsWith('++', i)) i += 1;
        if (i >= crudo.length) break;
        let prefijo = false;
        if (crudo.startsWith('++', i)) {
          prefijo = true;
          i += 2;
          while (i < crudo.length && /\s/.test(crudo[i])) i += 1;
          if (crudo[i] === '(') {
            i += 1;
            let cierre = crudo.indexOf(')', i);
            if (cierre < 0) cierre = crudo.length;
            const texto = crudo.slice(i, cierre).trim().slice(0, 80);
            if (texto) terminos.push({ texto: normalizar(texto), prefijo });
            i = cierre < crudo.length ? cierre + 1 : cierre;
            continue;
          }
        }
        let fin = i;
        while (fin < crudo.length && crudo[fin] !== '+' && !/\s/.test(crudo[fin])) fin += 1;
        const texto = crudo.slice(i, fin).trim().slice(0, 80);
        if (texto) terminos.push({ texto: normalizar(texto), prefijo });
        i = fin;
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
