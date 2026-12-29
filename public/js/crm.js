(function () {
  const tablero = document.querySelector('.kanban');
  if (!tablero) return;
  const recien = tablero.querySelector('.kanban-card.recien');
  if (recien) recien.scrollIntoView({ block: 'nearest', inline: 'nearest' });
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

  const prepararAlta = (form) => {
    const empresa = form.querySelector('[name="empresa"]');
    const lista = form.querySelector('.sugerencias');
    if (!empresa || empresa.dataset.listo === '1') return;
    empresa.dataset.listo = '1';
    const caja = empresa.closest('.alta-campo');
    const idInput = form.querySelector('[name="clienteId"]');
    const dunsInput = form.querySelector('[name="duns"]');
    const opciones = document.createElement('ul');
    opciones.className = 'sugerencias';
    opciones.hidden = true;
    opciones.setAttribute('role', 'listbox');
    caja.appendChild(opciones);
    let timer = 0;
    let pedido = 0;
    const cerrar = () => { opciones.hidden = true; };
    const elegir = (fila) => {
      empresa.value = fila.nombre;
      if (idInput) idInput.value = fila.id ? String(fila.id) : '';
      if (dunsInput) dunsInput.value = fila.duns || '';
      cerrar();
      if (!fila.id || fila.incompleta) abrirEmpresa(form, fila);
    };
    empresa.addEventListener('input', () => {
      if (idInput) idInput.value = '';
      if (dunsInput) dunsInput.value = '';
      const q = empresa.value.trim();
      window.clearTimeout(timer);
      if (q.length < 2) {
        cerrar();
        return;
      }
      timer = window.setTimeout(() => {
        const actual = pedido + 1;
        pedido = actual;
        fetch(`/ventas/crm/empresas?q=${encodeURIComponent(q)}`, { headers: { Accept: 'application/json' } })
          .then((res) => (res.ok ? res.json() : []))
          .then((filas) => {
            if (pedido !== actual) return;
            opciones.innerHTML = '';
            (Array.isArray(filas) ? filas : []).forEach((fila, indice) => {
              const boton = document.createElement('button');
              boton.type = 'button';
              boton.setAttribute('role', 'option');
              if (indice === 0) boton.classList.add('activa');
              if (fila.origen === 'internet' || !fila.id) boton.classList.add('de-internet');
              boton.insertAdjacentHTML('afterbegin', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20V6.5L12 3l8 3.5V20M9 20v-5h6v5"/></svg>');
              const titulo = document.createElement('span');
              titulo.textContent = fila.nombre;
              boton.appendChild(titulo);
              if (fila.ciudad) {
                const ciudad = document.createElement('small');
                ciudad.textContent = fila.ciudad;
                boton.appendChild(ciudad);
              }
              boton.addEventListener('mousedown', (event) => {
                event.preventDefault();
                elegir(fila);
              });
              opciones.appendChild(boton);
            });
            opciones.hidden = !opciones.children.length;
          })
          .catch(() => { if (pedido === actual) cerrar(); });
      }, 180);
    });
    empresa.addEventListener('blur', () => window.setTimeout(cerrar, 150));
    if (lista) lista.remove();
  };

  if (api === '/ventas/crm') {
    const cerrarNombre = (columna, nombre) => {
      const caja = columna.querySelector('header > div');
      const input = caja && caja.querySelector('.kanban-nombre-edit');
      const lapiz = caja && caja.querySelector('.kanban-lapiz');
      if (!input) return;
      const strong = document.createElement('strong');
      strong.className = 'kanban-nombre';
      strong.textContent = nombre;
      input.replaceWith(strong);
      if (lapiz) lapiz.hidden = false;
    };
    const guardarNombre = (columna) => {
      const input = columna.querySelector('.kanban-nombre-edit');
      if (!input || input.dataset.guardando === '1' || input.dataset.cancelado === '1') return;
      const actual = input.dataset.actual || '';
      const nombre = input.value.replace(/\s+/g, ' ').trim();
      if (!nombre || nombre === actual) {
        cerrarNombre(columna, actual);
        return;
      }
      input.dataset.guardando = '1';
      enviar(`${api}/columnas/${columna.dataset.etapa}`, { nombre }).then((data) => {
        const nuevo = (data.etapa && data.etapa.nombre) || nombre;
        cerrarNombre(columna, nuevo);
        const mas = columna.querySelector('.kanban-mas');
        const lapiz = columna.querySelector('.kanban-lapiz');
        if (mas) mas.setAttribute('aria-label', `Agregar en ${nuevo}`);
        if (lapiz) lapiz.setAttribute('aria-label', `Cambiar nombre de ${nuevo}`);
      }).catch((err) => {
        window.alert(err.message);
        cerrarNombre(columna, actual);
      });
    };
    const empezarNombre = (columna) => {
      const caja = columna.querySelector('header > div');
      const strong = caja && caja.querySelector('.kanban-nombre');
      const lapiz = caja && caja.querySelector('.kanban-lapiz');
      if (!caja || !strong || caja.querySelector('.kanban-nombre-edit')) return;
      tablero.querySelectorAll('.kanban-nombre-edit').forEach((otro) => {
        const otra = otro.closest('.kanban-col');
        if (otra) guardarNombre(otra);
      });
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'kanban-nombre-edit';
      input.maxLength = 80;
      input.value = strong.textContent;
      input.dataset.actual = strong.textContent;
      input.setAttribute('aria-label', 'Nombre de la columna');
      strong.replaceWith(input);
      if (lapiz) lapiz.hidden = true;
      input.focus();
      input.select();
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          guardarNombre(columna);
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          input.dataset.cancelado = '1';
          cerrarNombre(columna, input.dataset.actual || '');
        }
      });
      input.addEventListener('blur', () => guardarNombre(columna));
    };
    tablero.querySelectorAll('.kanban-lapiz').forEach((boton) => {
      boton.addEventListener('click', () => empezarNombre(boton.closest('.kanban-col')));
    });
  }

  tablero.querySelectorAll('.kanban-mas').forEach((boton) => {
    boton.addEventListener('click', () => {
      const form = boton.closest('.kanban-col').querySelector('.kanban-nueva');
      const abrir = form.hidden;
      tablero.querySelectorAll('.kanban-nueva').forEach((otro) => { otro.hidden = true; });
      form.hidden = !abrir;
      if (!abrir) return;
      if (form.classList.contains('alta-oportunidad')) {
        form.reset();
        prepararAlta(form);
        const empresa = form.querySelector('[name="empresa"]');
        if (empresa) empresa.focus();
        return;
      }
      const nombre = form.querySelector('input[name="nombre"]');
      if (nombre) {
        nombre.value = '';
        nombre.focus();
      }
    });
  });
  tablero.querySelectorAll('.alta-borrar').forEach((boton) => {
    boton.addEventListener('click', () => {
      const form = boton.closest('.kanban-nueva');
      if (form) form.hidden = true;
    });
  });
  tablero.querySelectorAll('.kanban-nueva').forEach((form) => {
    form.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        form.hidden = true;
      }
    });
    form.addEventListener('submit', (event) => {
      if (!form.classList.contains('alta-oportunidad')) return;
      const idInput = form.querySelector('[name="clienteId"]');
      const empresa = form.querySelector('[name="empresa"]');
      const nombre = empresa ? empresa.value.trim() : '';
      if (!nombre || (idInput && idInput.value)) return;
      event.preventDefault();
      const dunsInput = form.querySelector('[name="duns"]');
      fetch(`/ventas/crm/empresas?q=${encodeURIComponent(nombre)}`, { headers: { Accept: 'application/json' } })
        .then((res) => (res.ok ? res.json() : []))
        .then((filas) => {
          const lista = Array.isArray(filas) ? filas : [];
          const local = lista.find((fila) => fila.id && fila.nombre.trim().toLowerCase() === nombre.toLowerCase());
          if (local && idInput) {
            idInput.value = String(local.id);
            form.submit();
            return;
          }
          abrirEmpresa(form, {
            nombre,
            duns: dunsInput ? dunsInput.value : '',
          });
        })
        .catch(() => abrirEmpresa(form, { nombre, duns: dunsInput ? dunsInput.value : '' }));
    });
  });

  const dialogoEmpresa = document.getElementById('popup-empresa');
  const formEmpresa = document.getElementById('form-empresa');
  let altaEmpresa = null;
  let logoEmpresa = '';

  const opcionesSelect = (select, filas, elegido) => {
    if (!select) return;
    select.innerHTML = '<option value=""></option>';
    (filas || []).forEach((fila) => {
      const opcion = document.createElement('option');
      opcion.value = String(fila.id);
      opcion.textContent = fila.nombre;
      select.appendChild(opcion);
    });
    select.value = elegido ? String(elegido) : '';
  };

  const mostrarLogo = (logo) => {
    if (!dialogoEmpresa) return;
    const img = dialogoEmpresa.querySelector('.empresa-logo img');
    const icono = dialogoEmpresa.querySelector('.empresa-logo svg');
    logoEmpresa = logo || '';
    if (!img) return;
    if (logoEmpresa) {
      img.src = logoEmpresa;
      img.hidden = false;
      if (icono) icono.hidden = true;
    } else {
      img.removeAttribute('src');
      img.hidden = true;
      if (icono) icono.hidden = false;
    }
  };

  const completarEmpresa = (datos) => {
    if (!formEmpresa || !datos) return;
    const poner = (nombre, valor) => {
      const campo = formEmpresa.elements[nombre];
      if (campo) campo.value = valor || '';
    };
    poner('nombre', datos.nombre);
    poner('telefono', datos.telefono);
    poner('email', datos.email);
    poner('calle', datos.calle);
    poner('calle2', datos.calle2);
    poner('ciudad', datos.ciudad);
    poner('cp', datos.cp);
    poner('cuit', datos.cuit);
    poner('website', datos.website);
    const tipo = formEmpresa.querySelector(`input[name="tipo"][value="${datos.empresa === false ? 'persona' : 'empresa'}"]`);
    if (tipo) tipo.checked = true;
    opcionesSelect(formEmpresa.elements.paisId, datos.paises, datos.paisId);
    opcionesSelect(formEmpresa.elements.provinciaId, datos.provincias, datos.provinciaId);
    opcionesSelect(formEmpresa.elements.responsabilidadId, datos.responsabilidades, datos.responsabilidadId);
    mostrarLogo(datos.logo || '');
  };

  function abrirEmpresa(form, fila) {
    if (!dialogoEmpresa || !formEmpresa) return;
    altaEmpresa = form;
    formEmpresa.reset();
    mostrarLogo('');
    const error = dialogoEmpresa.querySelector('.empresa-error');
    if (error) {
      error.hidden = true;
      error.textContent = '';
    }
    if (formEmpresa.elements.nombre) formEmpresa.elements.nombre.value = fila.nombre || '';
    dialogoEmpresa.showModal();
    const params = new URLSearchParams();
    if (fila.nombre) params.set('nombre', fila.nombre);
    if (fila.duns) params.set('duns', fila.duns);
    fetch(`/ventas/crm/empresas/datos?${params.toString()}`, { headers: { Accept: 'application/json' } })
      .then((res) => (res.ok ? res.json() : null))
      .then((datos) => {
        if (datos && !datos.error) completarEmpresa(datos);
      })
      .catch(() => {});
  }

  if (dialogoEmpresa && formEmpresa) {
    const pais = formEmpresa.elements.paisId;
    if (pais) {
      pais.addEventListener('change', () => {
        fetch(`/ventas/crm/empresas/provincias?pais=${encodeURIComponent(pais.value)}`, { headers: { Accept: 'application/json' } })
          .then((res) => (res.ok ? res.json() : []))
          .then((filas) => opcionesSelect(formEmpresa.elements.provinciaId, filas, ''))
          .catch(() => opcionesSelect(formEmpresa.elements.provinciaId, [], ''));
      });
    }
    const descartar = document.getElementById('empresa-descartar');
    if (descartar) descartar.addEventListener('click', () => dialogoEmpresa.close());
    formEmpresa.addEventListener('submit', (event) => {
      event.preventDefault();
      const error = dialogoEmpresa.querySelector('.empresa-error');
      const cuerpo = {
        tipo: (formEmpresa.querySelector('input[name="tipo"]:checked') || {}).value || 'empresa',
        nombre: formEmpresa.elements.nombre.value,
        telefono: formEmpresa.elements.telefono.value,
        email: formEmpresa.elements.email.value,
        calle: formEmpresa.elements.calle.value,
        calle2: formEmpresa.elements.calle2.value,
        ciudad: formEmpresa.elements.ciudad.value,
        provinciaId: formEmpresa.elements.provinciaId.value,
        cp: formEmpresa.elements.cp.value,
        paisId: formEmpresa.elements.paisId.value,
        cuit: formEmpresa.elements.cuit.value,
        responsabilidadId: formEmpresa.elements.responsabilidadId.value,
        website: formEmpresa.elements.website.value,
        logo: logoEmpresa,
      };
      fetch('/ventas/crm/empresas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(cuerpo),
      })
        .then((res) => res.json().then((datos) => ({ ok: res.ok, datos })))
        .then(({ ok, datos }) => {
          if (!ok || !datos || !datos.empresa) {
            if (error) {
              error.hidden = false;
              error.textContent = (datos && datos.error) || 'No se pudo guardar la empresa.';
            }
            return;
          }
          if (altaEmpresa) {
            const empresa = altaEmpresa.querySelector('[name="empresa"]');
            const idInput = altaEmpresa.querySelector('[name="clienteId"]');
            if (empresa) empresa.value = datos.empresa.nombre;
            if (idInput) idInput.value = String(datos.empresa.id);
          }
          dialogoEmpresa.close();
        })
        .catch(() => {
          if (error) {
            error.hidden = false;
            error.textContent = 'No se pudo guardar la empresa.';
          }
        });
    });
  }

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
    const compacto = (valor) => normalizar(valor).replace(/[^a-z0-9]+/g, '');
    const coincide = (haystack, termino) => {
      const pedido = normalizar(termino.texto);
      if (!pedido) return true;
      const junto = compacto(pedido);
      const palabras = haystack.split(/[^a-z0-9]+/).filter(Boolean);
      if (!termino.prefijo) {
        if (haystack.includes(pedido)) return true;
        return Boolean(junto) && compacto(haystack).includes(junto);
      }
      if (haystack.startsWith(pedido) || (junto && compacto(haystack).startsWith(junto))) return true;
      if (palabras.some((parte) => parte.startsWith(pedido) || (junto && parte.startsWith(junto)))) return true;
      if (!junto) return false;
      return palabras.some((parte, indice) => {
        let acumulado = '';
        for (let i = indice; i < palabras.length; i += 1) {
          acumulado += palabras[i];
          if (acumulado.startsWith(junto)) return true;
          if (acumulado.length >= junto.length) return false;
        }
        return false;
      });
    };
    filtro.addEventListener('input', () => {
      const terminos = terminosDe(filtro.value);
      tablero.querySelectorAll('.kanban-card').forEach((tarjeta) => {
        const texto = normalizar(tarjeta.dataset.texto || tarjeta.textContent);
        tarjeta.hidden = terminos.length > 0 && !terminos.every((termino) => coincide(texto, termino));
      });
      tablero.querySelectorAll('.kanban-col').forEach(pintarColumna);
    });
  }
}());
