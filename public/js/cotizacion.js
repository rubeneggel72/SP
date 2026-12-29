const form = document.getElementById('form-cotizacion');
const quoteId = form.dataset.id;
const estado = document.getElementById('estado');
const cuerpo = document.getElementById('items-body');
const piezasAuto = JSON.parse(document.getElementById('piezas-auto').textContent || '{}');
const piezaMontaje = piezasAuto.mecanico || null;
const indicesMontaje = JSON.parse(document.getElementById('indices-montaje').textContent || '{}');
const indiceMontaje = indicesMontaje.montajeMecanico == null ? null : indicesMontaje.montajeMecanico;
const tarifasElectricas = JSON.parse(document.getElementById('tarifas-electricas').textContent || '[]');
const tarifasSensores = JSON.parse(document.getElementById('tarifas-sensores').textContent || '[]');
const cuerpoElec = document.getElementById('electricos-body');
const cuerpoSen = document.getElementById('sensores-body');

function formatPrecio(n) {
  return Number(n).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function textoPrecio(valor) {
  if (valor == null || valor === '') return '';
  return String(valor).replace('.', ',');
}

function setEstado(texto) {
  estado.textContent = texto || '';
}

function itemsPayload() {
  return [...cuerpo.querySelectorAll('tr.item')].map((tr) => ({
    id: tr.dataset.id,
    cantidad: tr.querySelector('.cant').value,
    precioVenta: tr.querySelector('.precio').value,
    precioManual: tr.dataset.manualPrecio === '1',
  }));
}

async function guardar() {
  const res = await fetch(`/cotizaciones/${quoteId}/guardar`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      empresa: (document.querySelector('input[name="empresa"]') || {}).value || 'ec',
      titulo: document.getElementById('titulo').value,
      numero: document.getElementById('numero-cotizacion').value,
      cliente: document.getElementById('cliente').value,
      nota: document.getElementById('nota').value,
      montajeMecanico: document.getElementById('montaje-mecanico').checked,
      montajeElectrico: document.getElementById('montaje-electrico').checked,
      cablesMontaje: document.getElementById('cables-montaje').checked,
      tablerosPotencia: document.getElementById('tableros-potencia').checked,
      tableroHmi: document.getElementById('tablero-hmi').checked,
      plc: document.getElementById('plc').checked,
      scada: document.getElementById('scada').checked,
      ceroVelocidad: document.getElementById('cero-velocidad').checked,
      items: itemsPayload(),
      electricos: electricosPayload(),
      sensores: sensoresPayload(),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    setEstado(data.error || 'No se pudo guardar.');
    return false;
  }
  if (Array.isArray(data.electricos)) pintarCostos(data.electricos);
  if (Array.isArray(data.sensores)) pintarCostosSensores(data.sensores);
  aplicarRespuestaAuto('montaje-mecanico', 'montaje-mecanico', data.montaje);
  aplicarRespuestaAuto('montaje-electrico', 'montaje-electrico', data.electrico);
  aplicarRespuestaAuto('cables-montaje', 'cables-montaje', data.cables);
  aplicarRespuestaAuto('tableros-potencia', 'tableros-potencia', data.tableros);
  aplicarRespuestaAuto('tablero-hmi', 'tablero-hmi', data.hmi);
  aplicarRespuestaAuto('plc', 'plc', data.plc);
  aplicarRespuestaAuto('scada', 'scada', data.scada);
  aplicarRespuestaAuto('cero-velocidad', 'cero-velocidad', data.cero);
  actualizarTotal();
  sumarActividades(data.actividades);
  setEstado('Cotización guardada.');
  return true;
}

function escapar(texto) {
  return String(texto ?? '').replace(/[&<>"']/g, (letra) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[letra]));
}

function avisoCreacion(item) {
  if (!item || item.tipo === 'cambio') return false;
  if (item.sistema) return true;
  const t = String(item.texto || '').toLowerCase();
  return /cread[ao]/.test(t) && /orden|fabricaci|producci|manufactur/.test(t);
}

function entradaActividad(item) {
  const foto = item.avatar
    ? `<img class="avatar" src="${escapar(item.avatar)}" alt="">`
    : `<span class="avatar avatar-vacio">${escapar(item.inicial || '?')}</span>`;
  const aviso = avisoCreacion(item);
  const cuerpo = item.tipo === 'cambio'
    ? `<ul class="actividad-cambios">${(item.cambios || []).map((linea) => `<li>${escapar(linea)}</li>`).join('')}</ul>`
    : `<p${aviso ? ' class="nota-cuerpo"' : ''}>${escapar(item.texto)}</p>`;
  const etiqueta = item.tipo === 'nota' && !aviso ? '<span class="actividad-etiqueta">Nota interna</span>' : '';
  return `<article class="actividad-item" data-id="${escapar(item.id)}">
    ${foto}
    <div>
      <strong>${escapar(item.nombre)}</strong>
      <span class="actividad-fecha">${escapar(item.fecha)}</span>
      ${etiqueta}
      ${cuerpo}
    </div>
  </article>`;
}

function sumarActividades(items) {
  if (!Array.isArray(items) || !items.length) return;
  const panel = document.getElementById('panel-actividad');
  if (!panel || panel.hidden) return;
  const lista = document.getElementById('actividad-lista');
  const vacio = lista.querySelector('.actividad-vacio');
  if (vacio) vacio.remove();
  items.forEach((item) => {
    if (!item || !item.id || lista.querySelector(`[data-id="${CSS.escape(item.id)}"]`)) return;
    lista.insertAdjacentHTML('afterbegin', entradaActividad(item));
  });
}

function pintarActividades(items) {
  const lista = document.getElementById('actividad-lista');
  if (!items.length) {
    lista.innerHTML = '<p class="actividad-vacio">Todavía no hay actividad.</p>';
    return;
  }
  lista.innerHTML = items.map(entradaActividad).join('');
}

async function cargarActividad() {
  const lista = document.getElementById('actividad-lista');
  lista.innerHTML = '<p class="actividad-vacio">Cargando…</p>';
  const res = await fetch(`/cotizaciones/${quoteId}/actividad`, { headers: { Accept: 'application/json' } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    lista.innerHTML = `<p class="actividad-vacio">${escapar(data.error || 'No se pudo leer la actividad.')}</p>`;
    return;
  }
  pintarActividades(data.actividades || []);
}

function altoNavActividad() {
  const nav = document.querySelector('header.top');
  const abajo = nav ? Math.max(0, nav.getBoundingClientRect().bottom) : 0;
  document.documentElement.style.setProperty('--alto-nav', abajo + 'px');
}

function espacioActividad() {
  const panel = document.getElementById('panel-actividad');
  document.body.classList.toggle('con-actividad', Boolean(panel && !panel.hidden));
  altoNavActividad();
}

let cerrandoActividad = false;
function reducidoActividad() {
  return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function abrirActividad() {
  const panel = document.getElementById('panel-actividad');
  cerrandoActividad = false;
  panel.classList.remove('cerrando');
  panel.hidden = false;
  if (!reducidoActividad()) {
    panel.classList.remove('entra');
    void panel.offsetWidth;
    panel.classList.add('entra');
  }
}

function cerrarActividad() {
  const panel = document.getElementById('panel-actividad');
  const boton = document.getElementById('btn-actividad');
  if (panel.hidden || cerrandoActividad) return;
  const terminar = () => {
    panel.hidden = true;
    panel.classList.remove('entra', 'cerrando');
    boton.setAttribute('aria-expanded', 'false');
    boton.classList.remove('activo');
    espacioActividad();
    cerrandoActividad = false;
  };
  if (reducidoActividad()) return terminar();
  cerrandoActividad = true;
  panel.classList.remove('entra');
  panel.classList.add('cerrando');
  window.setTimeout(terminar, 180);
}

document.getElementById('btn-actividad').addEventListener('click', () => {
  const panel = document.getElementById('panel-actividad');
  const boton = document.getElementById('btn-actividad');
  const abrir = panel.hidden;
  if (abrir) abrirActividad();
  else return cerrarActividad();
  boton.setAttribute('aria-expanded', 'true');
  boton.classList.add('activo');
  espacioActividad();
  cargarActividad();
  document.getElementById('actividad-texto').focus();
});

document.getElementById('actividad-cerrar').addEventListener('click', cerrarActividad);
espacioActividad();
window.addEventListener('scroll', altoNavActividad, { passive: true });
window.addEventListener('resize', altoNavActividad);
if (!document.getElementById('panel-actividad').hidden) cargarActividad();

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !document.getElementById('panel-actividad').hidden) cerrarActividad();
});

let tipoActividad = 'mensaje';
document.querySelectorAll('.actividad-modo').forEach((boton) => {
  boton.addEventListener('click', () => {
    tipoActividad = boton.dataset.tipo;
    document.querySelectorAll('.actividad-modo').forEach((otro) => {
      const activo = otro === boton;
      otro.classList.toggle('activo', activo);
      otro.setAttribute('aria-selected', activo ? 'true' : 'false');
    });
    const nota = tipoActividad === 'nota';
    document.getElementById('actividad-texto').placeholder = nota ? 'Registre una nota interna…' : 'Escribí un mensaje…';
    document.getElementById('actividad-publicar').textContent = nota ? 'Registrar' : 'Enviar';
  });
});

document.getElementById('form-actividad').addEventListener('submit', async (event) => {
  event.preventDefault();
  const texto = document.getElementById('actividad-texto');
  const error = document.getElementById('actividad-error');
  const publicar = document.getElementById('actividad-publicar');
  error.textContent = '';
  publicar.disabled = true;
  try {
    const res = await fetch(`/cotizaciones/${quoteId}/actividad`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ tipo: tipoActividad, texto: texto.value }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      error.textContent = data.error || 'No se pudo publicar.';
      return;
    }
    texto.value = '';
    const panel = document.getElementById('panel-actividad');
    panel.hidden = false;
    sumarActividades(data.actividad ? [data.actividad] : []);
  } finally {
    publicar.disabled = false;
  }
});

function numero(valor) {
  let s = String(valor ?? '').trim().replace(/\s/g, '');
  if (s.includes(',') && s.includes('.')) s = s.replace(/\./g, '').replace(',', '.');
  else if (s.includes(',')) s = s.replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

function formatUn(n) {
  return Number(n).toLocaleString('es-AR', { maximumFractionDigits: 3 });
}

function esAuto(tr) {
  return !!tr && !!tr.dataset.auto;
}

function filasDe(marca) {
  return [...cuerpo.querySelectorAll('tr.item')].filter((tr) => tr.dataset.auto === marca);
}

function quitarMarca(marca) {
  filasDe(marca).forEach((tr) => {
    const desc = filaDescripcion(tr);
    tr.remove();
    if (desc) desc.remove();
  });
}

function precioMontaje(suma) {
  if (indiceMontaje == null) return null;
  return Math.round(suma * Number(indiceMontaje) * 100) / 100;
}

function unidadesFila(tr) {
  if (!tr || tr.dataset.auto) return null;
  if (tr.dataset.d === '' || tr.dataset.op === '') return null;
  return Math.round(numero(tr.dataset.d) * numero(tr.dataset.op) * numero(tr.querySelector('.cant').value) * 1000) / 1000;
}

function colocarPieza(item) {
  const marca = item.automatico || '';
  const filas = filasDe(marca);
  let tr = filas[0] || null;
  let desc = tr ? filaDescripcion(tr) : null;
  if (!tr) {
    const frag = document.getElementById('tpl-item').content.cloneNode(true);
    tr = frag.querySelector('tr.item');
    desc = frag.querySelector('tr.desc-row');
    const vacio = document.getElementById('vacio');
    if (vacio) vacio.remove();
    cuerpo.appendChild(frag);
  }
  llenar(tr, desc, item);
  cuerpo.appendChild(tr);
  if (desc) cuerpo.appendChild(desc);
  filas.slice(1).forEach((extra) => {
    const sobra = filaDescripcion(extra);
    extra.remove();
    if (sobra) sobra.remove();
  });
  pintarBandas();
}

function aplicarRespuestaAuto(marca, checkId, item) {
  if (item) colocarPieza(item);
  else if (!document.getElementById(checkId).checked) quitarMarca(marca);
}

function ponerAuto(marca, checkId, pieza, precio) {
  const check = document.getElementById(checkId);
  if (!check || !check.checked) {
    quitarMarca(marca);
    return;
  }
  if (!pieza) return;
  const fila = filasDe(marca)[0];
  const manual = !!(fila && fila.dataset.manualPrecio === '1');
  const escrito = manual ? fila.querySelector('.precio').value.trim() : '';
  colocarPieza({
    id: fila ? fila.dataset.id : '',
    cantidad: 1,
    precioVenta: manual ? (escrito === '' ? null : numero(escrito)) : precio,
    precioEst: precio,
    precioManual: manual,
    modelo: pieza.modelo,
    nombre: pieza.nombre,
    familia: pieza.familia,
    descripcion: pieza.descripcion,
    dMontaje: null,
    opMontaje: null,
    automatico: marca,
  });
}

function actualizarMontaje() {
  let suma = 0;
  cuerpo.querySelectorAll('tr.item').forEach((tr) => {
    const un = unidadesFila(tr);
    const celda = tr.querySelector('.col-un');
    if (celda) celda.textContent = un == null ? '—' : formatUn(un);
    if (un != null) suma += un;
  });
  suma = Math.round(suma * 1000) / 1000;
  const totalUn = document.getElementById('total-montaje');
  if (totalUn) totalUn.textContent = formatUn(suma);
  const unidades = document.getElementById('unidades-montaje');
  if (unidades) unidades.value = formatUn(suma);
  ponerImporte('importe-montaje-mecanico', suma, indicesMontaje.montajeMecanico);
  ponerAuto('montaje-mecanico', 'montaje-mecanico', piezaMontaje, precioMontaje(suma));
}

function actualizarTotal() {
  let total = 0;
  cuerpo.querySelectorAll('tr.item').forEach((tr) => {
    const cant = numero(tr.querySelector('.cant').value);
    const escrito = tr.querySelector('.precio').value.trim();
    const tieneEscrito = escrito !== '';
    const tieneEstimado = String(tr.dataset.precioEst || '') !== '';
    const precio = tieneEscrito ? numero(escrito) : numero(tr.dataset.precioEst);
    const importe = cant * precio;
    const celda = tr.querySelector('.col-importe');
    if (celda) {
      if (!tieneEscrito && !tieneEstimado) {
        celda.textContent = '—';
        celda.classList.remove('estimado');
      } else {
        celda.textContent = formatPrecio(importe);
        celda.classList.toggle('estimado', !tieneEscrito);
      }
    }
    if (tieneEscrito || tieneEstimado) total += importe;
  });
  const nodo = document.getElementById('total-cotizado');
  if (nodo) nodo.textContent = formatPrecio(total);
}

function pintarBandas() {
  cuerpo.querySelectorAll('tr.item').forEach((tr, i) => {
    tr.classList.toggle('banda', i % 2 === 1);
  });
}

function filaDescripcion(tr) {
  const desc = tr.nextElementSibling;
  return desc && desc.classList.contains('desc-row') ? desc : null;
}

function llenar(tr, desc, item) {
  tr.dataset.id = item.id || '';
  tr.dataset.precioEst = item.precioEst == null ? '' : item.precioEst;
  tr.dataset.d = item.dMontaje == null ? '' : String(item.dMontaje);
  tr.dataset.op = item.opMontaje == null ? '' : String(item.opMontaje);
  tr.dataset.auto = item.automatico || '';
  if (item.precioManual) tr.dataset.manualPrecio = '1';
  else delete tr.dataset.manualPrecio;
  const auto = esAuto(tr);
  const cant = tr.querySelector('.cant');
  cant.value = item.cantidad ?? 1;
  cant.readOnly = auto;
  tr.querySelector('.modelo').textContent = item.modelo || '—';
  tr.querySelector('.nombre').textContent = item.nombre || '—';
  tr.querySelector('.familia').textContent = item.familia || '—';
  tr.querySelector('.est').textContent = item.precioEst == null ? '—' : formatPrecio(item.precioEst);
  const precio = tr.querySelector('.precio');
  if (document.activeElement !== precio) {
    precio.value = item.precioVenta == null ? '' : textoPrecio(item.precioVenta);
  }
  precio.readOnly = false;
  if (item.precioEst != null) {
    precio.placeholder = textoPrecio(item.precioEst);
    precio.classList.add('usa-est');
  }
  desc.querySelector('.desc-text').textContent = item.descripcion || 'Este producto no tiene campos con datos.';
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  guardar();
});

document.getElementById('btn-pdf').addEventListener('click', async () => {
  const ok = await guardar();
  if (ok) window.location.href = `/cotizaciones/${quoteId}/pdf`;
});

function elegirModoOdoo() {
  const dlg = document.getElementById('dlg-odoo');
  dlg.returnValue = '';
  dlg.dataset.animando = '';
  dlg.showModal();
  return new Promise((resolve) => {
    const alCerrar = () => {
      dlg.removeEventListener('actualizar-elegido', alElegir);
      resolve(dlg.returnValue);
    };
    const alElegir = () => {
      dlg.removeEventListener('close', alCerrar);
      resolve('actualizar');
    };
    dlg.addEventListener('close', alCerrar, { once: true });
    dlg.addEventListener('actualizar-elegido', alElegir, { once: true });
  });
}

const dlgOdoo = document.getElementById('dlg-odoo');
if (dlgOdoo) {
  dlgOdoo.querySelector('form').addEventListener('submit', (event) => {
    const boton = event.submitter;
    if (!boton || boton.value !== 'actualizar' || !window.SputnikActualizar) return;
    event.preventDefault();
    if (dlgOdoo.dataset.animando === '1') return;
    dlgOdoo.dataset.animando = '1';
    dlgOdoo.returnValue = 'actualizar';
    window.SputnikActualizar.preparar(boton);
    dlgOdoo.dispatchEvent(new Event('actualizar-elegido'));
  });
}

function sincronizarBotonesCotizacion() {
  const numero = String((document.getElementById('numero-cotizacion') || {}).value || '').trim();
  const pasar = document.getElementById('btn-odoo');
  const crear = document.getElementById('btn-crear-cotizacion');
  if (pasar) pasar.hidden = !numero;
  if (crear) crear.hidden = Boolean(numero);
}

const campoNumero = document.getElementById('numero-cotizacion');
if (campoNumero) {
  campoNumero.addEventListener('input', sincronizarBotonesCotizacion);
  sincronizarBotonesCotizacion();
}

const btnCrear = document.getElementById('btn-crear-cotizacion');
if (btnCrear) {
  btnCrear.addEventListener('click', async () => {
    const ok = await guardar();
    if (!ok) return;
    if (String((document.getElementById('numero-cotizacion') || {}).value || '').trim()) {
      sincronizarBotonesCotizacion();
      return;
    }
    setEstado('Creando cotización…');
    const res = await fetch(`/cotizaciones/${quoteId}/crear-venta`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.numero) {
      document.getElementById('numero-cotizacion').value = data.numero;
      sincronizarBotonesCotizacion();
    }
    setEstado(data.mensaje || data.error || 'No se pudo crear la cotización.');
  });
}

document.getElementById('btn-odoo').addEventListener('click', async () => {
  const modo = await elegirModoOdoo();
  if (!modo) return;
  const dlg = document.getElementById('dlg-odoo');
  const boton = dlg.querySelector('button[value="actualizar"]');
  const animar = modo === 'actualizar' && window.SputnikActualizar && boton;
  const inicio = Date.now();
  const cerrarAnimacion = async (exito) => {
    if (!animar) return;
    const falta = window.SputnikActualizar.MINIMO - (Date.now() - inicio);
    if (falta > 0) await window.SputnikActualizar.esperar(falta);
    if (exito) {
      window.SputnikActualizar.listo(boton);
      await window.SputnikActualizar.esperar(window.SputnikActualizar.CIERRE);
    } else {
      window.SputnikActualizar.restaurar(boton);
    }
    dlg.dataset.animando = '';
    if (dlg.open) dlg.close();
    if (exito) window.SputnikActualizar.restaurar(boton);
  };
  const ok = await guardar();
  if (!ok) {
    await cerrarAnimacion(false);
    return;
  }
  setEstado('Pasando a cotización…');
  const res = await fetch(`/cotizaciones/${quoteId}/odoo`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ modo }),
  });
  const data = await res.json().catch(() => ({}));
  if (res.ok) {
    if (data.cliente) document.getElementById('cliente').value = data.cliente;
    if (data.titulo) document.getElementById('titulo').value = data.titulo;
  }
  sumarActividades(data.actividades);
  setEstado(data.mensaje || data.error || 'No se pudo pasar a cotización.');
  await cerrarAnimacion(res.ok);
});

document.getElementById('agregar').addEventListener('click', () => {
  const popup = window.open(
    `/cotizaciones/${quoteId}/buscar`,
    'sputnik-buscar',
    'width=1100,height=760'
  );
  if (!popup) {
    setEstado('El navegador bloqueó la ventana. Permití las ventanas emergentes de este sitio y volvé a intentar.');
  }
  guardar();
});

cuerpo.addEventListener('click', async (event) => {
  const btn = event.target.closest('.quitar');
  if (!btn) return;
  const tr = btn.closest('tr.item');
  if (!tr || !confirm('¿Quitar este ítem de la cotización?')) return;
  if (esAuto(tr)) {
    const check = document.getElementById(tr.dataset.auto);
    if (check) {
      check.dataset.silencio = '1';
      check.checked = false;
      delete check.dataset.silencio;
    }
  }
  if (tr.dataset.id) {
    const res = await fetch(`/cotizaciones/${quoteId}/items/${tr.dataset.id}`, {
      method: 'DELETE',
      headers: { Accept: 'application/json' },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setEstado('No se pudo quitar el ítem.');
      return;
    }
    sumarActividades(data.actividad ? [data.actividad] : []);
  }
  const desc = tr.nextElementSibling;
  if (desc && desc.classList.contains('desc-row')) desc.remove();
  tr.remove();
  quitarMotores(tr.dataset.id);
  quitarSensores(tr.dataset.id);
  pintarBandas();
  actualizarMontaje();
  actualizarTotal();
  if (!cuerpo.querySelector('tr.item')) {
    const vacio = document.createElement('tr');
    vacio.id = 'vacio';
    vacio.innerHTML = '<td colspan="9" class="vacio">Todavía no hay ítems. Agregá productos con el botón de arriba.</td>';
    cuerpo.appendChild(vacio);
  }
  setEstado('Ítem quitado.');
});

window.addEventListener('message', (event) => {
  if (event.origin !== window.location.origin) return;
  if (!event.data || event.data.type !== 'sputnik-item') return;
  const vacio = document.getElementById('vacio');
  if (vacio) vacio.remove();
  const frag = document.getElementById('tpl-item').content.cloneNode(true);
  const tr = frag.querySelector('tr.item');
  const desc = frag.querySelector('tr.desc-row');
  llenar(tr, desc, event.data.item);
  if (cuerpo.querySelectorAll('tr.item').length % 2 === 1) tr.classList.add('banda');
  cuerpo.appendChild(frag);
  pintarBandas();
  actualizarMontaje();
  actualizarTotal();
  agregarMotores(event.data.item);
  agregarSensores(event.data.item);
  sumarActividades(event.data.actividad ? [event.data.actividad] : []);
  tr.scrollIntoView({ block: 'nearest' });
  setEstado('Se agregó el producto.');
});

let guardarPrecio = 0;
cuerpo.addEventListener('input', (event) => {
  if (!event.target.closest('.cant, .precio')) return;
  const tr = event.target.closest('tr.item');
  if (event.target.classList.contains('cant')) sincronizarCantidad(tr);
  if (event.target.classList.contains('precio') && tr && tr.dataset.auto) {
    tr.dataset.manualPrecio = '1';
    window.clearTimeout(guardarPrecio);
    guardarPrecio = window.setTimeout(() => guardar(), 500);
  }
  if (!event.target.classList.contains('precio')) actualizarMontaje();
  actualizarTotal();
});

function vigilarAuto(checkId, pieza, codigo) {
  const check = document.getElementById(checkId);
  if (!check) return;
  check.addEventListener('change', () => {
    if (check.dataset.silencio) return;
    if (check.checked && !pieza) {
      setEstado(`No encontré ${codigo} en el campo Cod. Calipso.`);
      return;
    }
    actualizarMontaje();
    actualizarCajasMo();
    actualizarTotal();
    guardar();
  });
}
function precioCatalogo(pieza) {
  return pieza && pieza.precioEst != null ? Number(pieza.precioEst) : null;
}

vigilarAuto('montaje-mecanico', piezaMontaje, 'EC-001854');
vigilarAuto('montaje-electrico', piezasAuto.electrico, 'EC-001855');
vigilarAuto('cables-montaje', piezasAuto.cables, 'EC-001861');
vigilarAuto('tableros-potencia', piezasAuto.tableros, 'EC-001856');
vigilarAuto('tablero-hmi', piezasAuto.hmi, 'EC-001858');
vigilarAuto('plc', piezasAuto.plc, 'EC-001857');
vigilarAuto('scada', piezasAuto.scada, 'EC-001859');
vigilarAuto('cero-velocidad', piezasAuto.cero, 'EC-001860');

let origen = null;
let movio = false;

function filaItem(nodo) {
  const tr = nodo && nodo.closest ? nodo.closest('tr') : null;
  if (!tr) return null;
  if (tr.classList.contains('item')) return tr;
  if (tr.classList.contains('desc-row')) return tr.previousElementSibling;
  return null;
}

cuerpo.addEventListener('dragstart', (event) => {
  const asa = event.target.closest && event.target.closest('.arrastre');
  if (!asa) return;
  origen = asa.closest('tr.item');
  movio = false;
  origen.classList.add('arrastrando');
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', origen.dataset.id);
});

function reordenar(event) {
  const destino = filaItem(event.target);
  if (!destino || destino === origen) return;
  const caja = destino.getBoundingClientRect();
  const despues = event.clientY > caja.top + caja.height / 2;
  const descOrigen = filaDescripcion(origen);
  const descDestino = filaDescripcion(destino);
  const referencia = despues ? (descDestino || destino).nextSibling : destino;
  if (referencia === origen || referencia === descOrigen) return;
  const antes = [...cuerpo.querySelectorAll('tr.item')].map((tr) => tr.dataset.id).join();
  cuerpo.insertBefore(origen, referencia);
  if (descOrigen) cuerpo.insertBefore(descOrigen, origen.nextSibling);
  const despuesIds = [...cuerpo.querySelectorAll('tr.item')].map((tr) => tr.dataset.id).join();
  if (antes !== despuesIds) movio = true;
}

cuerpo.addEventListener('dragover', (event) => {
  if (!origen) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  reordenar(event);
});

cuerpo.addEventListener('drop', (event) => {
  if (!origen) return;
  event.preventDefault();
  reordenar(event);
});

cuerpo.addEventListener('dragend', () => {
  if (origen) origen.classList.remove('arrastrando');
  origen = null;
  if (!movio) return;
  movio = false;
  pintarBandas();
  actualizarMontaje();
  guardar();
});

function potenciasEn(descripcion) {
  const texto = String(descripcion || '');
  const lista = [];
  const re = /(\d+(?:[.,]\d+)?)\s*CV-/gi;
  let encontrado;
  while ((encontrado = re.exec(texto))) lista.push(encontrado[1]);
  return lista;
}

function tarifaDe(potencia) {
  const clave = Math.round(numero(potencia) * 1000);
  return tarifasElectricas.find((tarifa) => Math.round(Number(tarifa.potencia) * 1000) === clave) || null;
}

function textoCosto(valor) {
  return valor == null || Number.isNaN(valor) ? '—' : formatPrecio(valor);
}

function textoNumero(valor) {
  if (valor == null || valor === '' || Number.isNaN(Number(valor))) return '—';
  return Number(valor).toLocaleString('es-AR', { maximumFractionDigits: 4 });
}

function ponerNumero(celda, valor) {
  const vacio = valor == null || valor === '' || Number.isNaN(Number(valor));
  celda.dataset.valor = vacio ? '' : String(valor);
  celda.textContent = textoNumero(valor);
}

function ponerCosto(celda, valor) {
  const vacio = valor == null || Number.isNaN(Number(valor));
  celda.dataset.valor = vacio ? '' : String(valor);
  celda.textContent = textoCosto(valor);
}

function potenciaDe(tr) {
  const input = tr.querySelector('.elec-pot-input');
  return input ? input.value : tr.querySelector('.elec-pot').textContent;
}

function cantidadCables(tr, tarifa) {
  const input = tr.querySelector('.elec-cables-input');
  if (!input) return tarifa && tarifa.cantCables != null ? tarifa.cantCables : null;
  if (!input.dataset.manual && tarifa && tarifa.cantCables != null) {
    input.value = String(tarifa.cantCables).replace('.', ',');
  }
  const texto = String(input.value || '').trim();
  if (!texto) return null;
  return numero(texto);
}

function espacioTablero(tarifa, variador, suave) {
  if (!tarifa || tarifa.espacio == null) return null;
  if (variador && tarifa.espacioV != null) return tarifa.espacio * tarifa.espacioV;
  if (suave && tarifa.espacioAS != null) return tarifa.espacio * tarifa.espacioAS;
  return tarifa.espacio;
}

function recalcularElectrico(tr) {
  const tarifa = tarifaDe(potenciaDe(tr));
  const cant = numero(tr.querySelector('.elec-cant').value);
  const largo = numero(tr.querySelector('.elec-largo').value);
  const cables = cantidadCables(tr, tarifa);
  const variador = tr.querySelector('.elec-var');
  const suave = tr.querySelector('.elec-sua');
  const sinSuave = !tarifa || tarifa.factorAS == null;
  suave.hidden = sinSuave;
  if (sinSuave) suave.checked = false;
  if (variador.checked && suave.checked) suave.checked = false;
  let arrancador = tarifa && tarifa.costoMat != null ? tarifa.costoMat : null;
  if (arrancador != null && variador.checked && tarifa.factorV != null) {
    arrancador = Math.round(arrancador * tarifa.factorV * 100) / 100;
  }
  if (arrancador != null && suave.checked && tarifa.factorAS != null) {
    arrancador = Math.round(arrancador * tarifa.factorAS * 100) / 100;
  }
  let cable = null;
  if (tarifa && tarifa.costoCable != null && cables != null) {
    cable = Math.round(tarifa.costoCable * cables * largo * 100) / 100;
  }
  tr.querySelector('.elec-tipo').textContent = tarifa && tarifa.tipoCable ? tarifa.tipoCable : '—';
  ponerNumero(tr.querySelector('.elec-mo'), tarifa && tarifa.mo);
  ponerNumero(tr.querySelector('.elec-tendido'), tarifa && tarifa.moTendido);
  ponerNumero(tr.querySelector('.elec-espacio'), tarifa ? tarifa.espacio : null);
  ponerNumero(tr.querySelector('.elec-ctab'), espacioTablero(tarifa, variador.checked, suave.checked));
  ponerCosto(tr.querySelector('.elec-arr'), arrancador == null ? null : arrancador * cant);
  ponerCosto(tr.querySelector('.elec-cab'), cable == null ? null : cable * cant);
  const cab = tr.querySelector('.elec-cab');
  cab.title = tarifa && tarifa.costoCable != null && cables != null
    ? `${tarifa.costoCable} × ${cables} cables × ${largo} m × ${cant}`
    : '';
  if (tr.isConnected) sumarElectricos();
}

function sumarElectricos() {
  const suma = (selector) => {
    let hay = false;
    let total = 0;
    cuerpoElec.querySelectorAll(selector).forEach((td) => {
      if (td.dataset.valor === '' || td.dataset.valor == null) return;
      const n = Number(td.dataset.valor);
      if (!Number.isFinite(n)) return;
      hay = true;
      total += n;
    });
    return hay ? total : null;
  };
  const mo = document.getElementById('suma-mo');
  const tendido = document.getElementById('suma-tendido');
  const espacio = document.getElementById('suma-espacio');
  const arr = document.getElementById('suma-arr');
  const cab = document.getElementById('suma-cab');
  if (mo) mo.textContent = textoNumero(suma('.elec-mo'));
  if (tendido) tendido.textContent = textoNumero(suma('.elec-tendido'));
  if (espacio) espacio.textContent = textoNumero(suma('.elec-espacio'));
  if (arr) arr.textContent = textoCosto(suma('.elec-arr'));
  if (cab) cab.textContent = textoCosto(suma('.elec-cab'));
  const cant = document.getElementById('suma-cant');
  if (cant) cant.textContent = textoNumero(sumaCantidad(cuerpoElec, '.elec-cant'));
  actualizarCajasMo();
}

function pintarElectricos() {
  const filas = [...cuerpoElec.querySelectorAll('tr.elec')];
  const vacio = document.getElementById('elec-vacio');
  if (!filas.length) {
    if (!vacio) {
      const tr = document.createElement('tr');
      tr.id = 'elec-vacio';
      tr.innerHTML = '<td colspan="14" class="vacio">Todavía no hay motores en los ítems.</td>';
      cuerpoElec.appendChild(tr);
    }
    return;
  }
  if (vacio) vacio.remove();
  filas.forEach((tr, i) => tr.classList.toggle('banda', i % 2 === 1));
}

function filaElectrica(linea) {
  const manual = !!linea.manual;
  const tr = document.createElement('tr');
  tr.className = 'elec';
  tr.dataset.item = manual ? '' : (linea.item || '');
  tr.dataset.orden = String(linea.orden || 0);
  tr.dataset.manual = manual ? '1' : '';
  const cant = document.createElement('td');
  const inputCant = document.createElement('input');
  inputCant.className = 'elec-cant';
  inputCant.type = 'number';
  inputCant.min = '0';
  inputCant.step = '0.001';
  inputCant.value = linea.cantidad ?? 1;
  inputCant.setAttribute('aria-label', 'Cantidad');
  cant.appendChild(inputCant);
  const nombre = document.createElement('td');
  nombre.className = 'elec-nombre';
  const pot = document.createElement('td');
  pot.className = 'elec-pot';
  if (manual) {
    const inputNombre = document.createElement('input');
    inputNombre.className = 'elec-nombre-input';
    inputNombre.type = 'text';
    inputNombre.value = linea.nombre || '';
    inputNombre.setAttribute('aria-label', 'Nombre');
    nombre.appendChild(inputNombre);
    const quitar = document.createElement('button');
    quitar.type = 'button';
    quitar.className = 'quitar';
    quitar.title = 'Quitar motor';
    quitar.setAttribute('aria-label', 'Quitar motor');
    quitar.textContent = '×';
    nombre.appendChild(quitar);
    const inputPot = document.createElement('input');
    inputPot.className = 'elec-pot-input';
    inputPot.type = 'text';
    inputPot.inputMode = 'decimal';
    inputPot.value = linea.potencia || '';
    inputPot.setAttribute('aria-label', 'Potencia');
    pot.appendChild(inputPot);
  } else {
    nombre.textContent = linea.nombre || '—';
    pot.textContent = linea.potencia || '—';
  }
  const variador = document.createElement('td');
  variador.className = 'centro';
  const inputVar = document.createElement('input');
  inputVar.className = 'elec-var';
  inputVar.type = 'checkbox';
  inputVar.checked = !!linea.variador;
  inputVar.setAttribute('aria-label', 'Variador');
  variador.appendChild(inputVar);
  const suave = document.createElement('td');
  suave.className = 'centro';
  const inputSua = document.createElement('input');
  inputSua.className = 'elec-sua';
  inputSua.type = 'checkbox';
  inputSua.checked = !!linea.arranqueSuave;
  inputSua.setAttribute('aria-label', 'Arranque suave');
  suave.appendChild(inputSua);
  const cables = document.createElement('td');
  cables.className = 'num';
  const inputCables = document.createElement('input');
  inputCables.className = 'elec-cables-input';
  inputCables.type = 'text';
  inputCables.inputMode = 'decimal';
  inputCables.setAttribute('aria-label', 'Cantidad de cables');
  if (linea.cantCables != null) {
    inputCables.value = String(linea.cantCables).replace('.', ',');
    inputCables.dataset.manual = '1';
  }
  cables.appendChild(inputCables);
  const tipo = document.createElement('td');
  tipo.className = 'elec-tipo';
  const mo = document.createElement('td');
  mo.className = 'num elec-mo';
  const tendido = document.createElement('td');
  tendido.className = 'num elec-tendido';
  const espacio = document.createElement('td');
  espacio.className = 'num elec-espacio';
  const ctab = document.createElement('td');
  ctab.className = 'num elec-ctab';
  const largo = document.createElement('td');
  const inputLargo = document.createElement('input');
  inputLargo.className = 'elec-largo';
  inputLargo.type = 'number';
  inputLargo.min = '0';
  inputLargo.step = '0.01';
  inputLargo.value = linea.largoCable == null ? 40 : linea.largoCable;
  inputLargo.setAttribute('aria-label', 'Largo de cable');
  largo.appendChild(inputLargo);
  const arr = document.createElement('td');
  arr.className = 'num elec-arr';
  const cab = document.createElement('td');
  cab.className = 'num elec-cab';
  tr.append(cant, nombre, pot, variador, suave, cables, tipo, mo, tendido, espacio, ctab, largo, arr, cab);
  recalcularElectrico(tr);
  return tr;
}

function agregarMotores(item) {
  if (!item || !item.id) return;
  const nombre = item.nombre || '—';
  potenciasEn(item.descripcion).forEach((potencia, orden) => {
    const ya = cuerpoElec.querySelector(`tr.elec[data-item="${CSS.escape(item.id)}"][data-orden="${orden}"]`);
    if (ya) {
      ya.querySelector('.elec-nombre').textContent = nombre;
      ya.querySelector('.elec-pot').textContent = potencia;
      if (!ya.querySelector('.elec-cant').dataset.manual) ya.querySelector('.elec-cant').value = item.cantidad ?? 1;
      recalcularElectrico(ya);
      return;
    }
    const fila = filaElectrica({
      item: item.id,
      orden,
      cantidad: item.cantidad ?? 1,
      nombre,
      potencia,
      variador: false,
      arranqueSuave: false,
      largoCable: 40,
    });
    const ancla = cuerpoElec.querySelector('tr.elec[data-manual="1"]');
    if (ancla) cuerpoElec.insertBefore(fila, ancla);
    else cuerpoElec.appendChild(fila);
  });
  pintarElectricos();
  sumarElectricos();
}

function quitarMotores(itemId) {
  if (!itemId) return;
  cuerpoElec.querySelectorAll(`tr.elec[data-item="${CSS.escape(itemId)}"]`).forEach((tr) => tr.remove());
  pintarElectricos();
  sumarElectricos();
}

function sincronizarCantidad(tr) {
  if (!tr || !tr.dataset.id) return;
  const cant = tr.querySelector('.cant').value;
  cuerpoElec.querySelectorAll(`tr.elec[data-item="${CSS.escape(tr.dataset.id)}"]`).forEach((fila) => {
    const input = fila.querySelector('.elec-cant');
    if (input.dataset.manual) return;
    input.value = cant;
    recalcularElectrico(fila);
  });
  if (!cuerpoSen) return;
  cuerpoSen.querySelectorAll(`tr.sen[data-item="${CSS.escape(tr.dataset.id)}"]`).forEach((fila) => {
    const input = fila.querySelector('.sen-cant');
    if (input.dataset.manual) return;
    input.value = cant;
    recalcularSensor(fila);
  });
}

function electricosPayload() {
  return [...cuerpoElec.querySelectorAll('tr.elec')].map((tr) => {
    const cables = tr.querySelector('.elec-cables-input');
    const nombre = tr.querySelector('.elec-nombre-input');
    const pot = tr.querySelector('.elec-pot-input');
    return {
      item: tr.dataset.item || '',
      orden: Number(tr.dataset.orden) || 0,
      manual: tr.dataset.manual === '1',
      nombre: nombre ? nombre.value : '',
      potencia: pot ? pot.value : '',
      cantidad: tr.querySelector('.elec-cant').value,
      variador: tr.querySelector('.elec-var').checked,
      arranqueSuave: tr.querySelector('.elec-sua').checked,
      largoCable: tr.querySelector('.elec-largo').value,
      cantCables: cables && cables.dataset.manual ? cables.value : '',
    };
  });
}

function pintarCostos(lista) {
  const filas = [...cuerpoElec.querySelectorAll('tr.elec')];
  lista.forEach((linea, i) => {
    const tr = filas[i];
    if (!tr) return;
    ponerCosto(tr.querySelector('.elec-arr'), linea.costoArrancador);
    ponerCosto(tr.querySelector('.elec-cab'), linea.costoCable);
  });
  sumarElectricos();
}

let guardarElectrico = 0;
cuerpoElec.addEventListener('input', (event) => {
  const tr = event.target.closest('tr.elec');
  if (!tr) return;
  if (event.target.classList.contains('elec-cant') || event.target.classList.contains('elec-cables-input')) {
    event.target.dataset.manual = '1';
  }
  recalcularElectrico(tr);
  window.clearTimeout(guardarElectrico);
  guardarElectrico = window.setTimeout(() => guardar(), 500);
});
cuerpoElec.addEventListener('change', (event) => {
  const tr = event.target.closest('tr.elec');
  if (!tr) return;
  if (event.target.classList.contains('elec-var') && event.target.checked) {
    tr.querySelector('.elec-sua').checked = false;
  }
  if (event.target.classList.contains('elec-sua') && event.target.checked) {
    tr.querySelector('.elec-var').checked = false;
  }
  recalcularElectrico(tr);
  guardar();
});
cuerpoElec.addEventListener('click', (event) => {
  const boton = event.target.closest('.quitar');
  if (!boton) return;
  const tr = boton.closest('tr.elec');
  if (!tr || tr.dataset.manual !== '1') return;
  tr.remove();
  pintarElectricos();
  sumarElectricos();
  guardar();
});
document.getElementById('agregar-motor').addEventListener('click', () => {
  const vacio = document.getElementById('elec-vacio');
  if (vacio) vacio.remove();
  cuerpoElec.appendChild(filaElectrica({
    manual: true,
    orden: cuerpoElec.querySelectorAll('tr.elec[data-manual="1"]').length,
    cantidad: 1,
    nombre: '',
    potencia: '',
    largoCable: 40,
  }));
  pintarElectricos();
  sumarElectricos();
  const nombre = cuerpoElec.querySelector('tr.elec[data-manual="1"]:last-of-type .elec-nombre-input');
  if (nombre) nombre.focus();
  guardar();
});
cuerpoElec.querySelectorAll('tr.elec').forEach(recalcularElectrico);
sumarElectricos();

function tarifaSensorDe(clave) {
  return tarifasSensores.find((tarifa) => tarifa.clave === clave) || null;
}

function cablesSensor(tr, tarifa) {
  const input = tr.querySelector('.sen-cables-input');
  if (!input) return tarifa && tarifa.cantCables != null ? tarifa.cantCables : null;
  if (!input.dataset.manual && tarifa && tarifa.cantCables != null) {
    input.value = String(tarifa.cantCables).replace('.', ',');
  }
  const texto = String(input.value || '').trim();
  if (!texto) return null;
  return numero(texto);
}

function recalcularSensor(tr) {
  if (!tr || tr.dataset.fija) return;
  const tarifa = tarifaSensorDe(tr.dataset.clave);
  const cant = numero(tr.querySelector('.sen-cant').value);
  const largo = numero(tr.querySelector('.sen-largo').value);
  const cables = cablesSensor(tr, tarifa);
  const sap = tr.querySelector('.sen-sap');
  sap.textContent = tarifa && tarifa.sap ? tarifa.sap : (sap.textContent || '—');
  sap.title = tarifa && tarifa.descripcion ? tarifa.descripcion : '';
  tr.querySelector('.sen-tipo').textContent = tarifa && tarifa.tipoCable ? tarifa.tipoCable : '—';
  ponerNumero(tr.querySelector('.sen-mo'), tarifa ? tarifa.mo : null);
  ponerNumero(tr.querySelector('.sen-tendido'), tarifa ? tarifa.moTendido : null);
  ponerNumero(tr.querySelector('.sen-espacio'), tarifa ? tarifa.espacio : null);
  const mat = tarifa && tarifa.costoMat != null ? tarifa.costoMat : null;
  let cable = null;
  if (tarifa && tarifa.costoCable != null && cables != null) {
    cable = Math.round(tarifa.costoCable * cables * largo * 100) / 100;
  }
  ponerCosto(tr.querySelector('.sen-mat'), mat == null ? null : mat * cant);
  ponerCosto(tr.querySelector('.sen-cab'), cable == null ? null : cable * cant);
  const cab = tr.querySelector('.sen-cab');
  cab.title = tarifa && tarifa.costoCable != null && cables != null
    ? `${tarifa.costoCable} × ${cables} cables × ${largo} m × ${cant}`
    : '';
  if (tr.isConnected) sumarSensores();
}

function sumaCantidad(root, selector) {
  if (!root) return 0;
  let total = 0;
  root.querySelectorAll(selector).forEach((input) => {
    total += numero(input.value);
  });
  return Math.round(total * 1000) / 1000;
}

function tarifaCero() {
  return tarifasSensores.find((tarifa) => String(tarifa.grupo).trim().toUpperCase() === 'SI' && String(tarifa.id).trim() === '1') || null;
}

function filaFija(marca) {
  let tr = cuerpoSen.querySelector(`tr[data-fija="${marca}"]`);
  if (tr) return tr;
  tr = document.createElement('tr');
  tr.className = 'sen';
  tr.dataset.fija = marca;
  tr.innerHTML = '<td><input class="sen-cant" type="number" readonly aria-label="Cantidad"></td><td class="sen-nombre"></td><td class="sen-sap"></td><td class="num sen-cables-texto"></td><td class="sen-tipo"></td><td class="num sen-mo"></td><td class="num sen-tendido"></td><td class="num sen-espacio"></td><td class="sen-largo-texto"></td><td class="num sen-mat"></td><td class="num sen-cab"></td>';
  return tr;
}

function sincronizarFilasFijas() {
  if (!cuerpoSen) return;
  const cant = sumaCantidad(cuerpoElec, '.elec-cant');
  const vacio = document.getElementById('sen-vacio');
  if (vacio) vacio.remove();
  const ver = filaFija('verificacion');
  ver.querySelector('.sen-cant').value = cant;
  ver.querySelector('.sen-nombre').textContent = 'Verificación de contactores/guardamotores';
  ver.querySelector('.sen-sap').textContent = '—';
  ver.querySelector('.sen-cables-texto').textContent = '—';
  ver.querySelector('.sen-tipo').textContent = '—';
  ponerNumero(ver.querySelector('.sen-mo'), 0.25);
  ponerNumero(ver.querySelector('.sen-tendido'), 0);
  ponerNumero(ver.querySelector('.sen-espacio'), 0.01);
  ver.querySelector('.sen-largo-texto').textContent = '—';
  ver.querySelector('.sen-mat').textContent = '—';
  ver.querySelector('.sen-cab').textContent = '—';
  cuerpoSen.insertBefore(ver, cuerpoSen.firstChild);
  const check = document.getElementById('cero-velocidad');
  if (!check || !check.checked) {
    const previa = cuerpoSen.querySelector('tr[data-fija="cero"]');
    if (previa) previa.remove();
    return;
  }
  const cero = filaFija('cero');
  const tarifa = tarifaCero();
  const cables = tarifa && tarifa.cantCables != null ? tarifa.cantCables : null;
  const largo = 40;
  cero.querySelector('.sen-cant').value = cant;
  cero.querySelector('.sen-nombre').textContent = 'Cero velocidad';
  const sap = cero.querySelector('.sen-sap');
  sap.textContent = tarifa && tarifa.sap ? tarifa.sap : '—';
  sap.title = tarifa && tarifa.descripcion ? tarifa.descripcion : '';
  cero.querySelector('.sen-cables-texto').textContent = cables == null ? '—' : textoNumero(cables);
  cero.querySelector('.sen-tipo').textContent = tarifa && tarifa.tipoCable ? tarifa.tipoCable : '—';
  ponerNumero(cero.querySelector('.sen-mo'), tarifa ? tarifa.mo : null);
  ponerNumero(cero.querySelector('.sen-tendido'), tarifa ? tarifa.moTendido : null);
  ponerNumero(cero.querySelector('.sen-espacio'), tarifa ? tarifa.espacio : null);
  cero.querySelector('.sen-largo-texto').textContent = String(largo);
  const mat = tarifa && tarifa.costoMat != null ? tarifa.costoMat : null;
  const unitario = tarifa && tarifa.costoCable != null && cables != null
    ? Math.round(tarifa.costoCable * cables * largo * 100) / 100
    : null;
  ponerCosto(cero.querySelector('.sen-mat'), mat == null ? null : Math.round(mat * cant * 100) / 100);
  ponerCosto(cero.querySelector('.sen-cab'), unitario == null ? null : Math.round(unitario * cant * 100) / 100);
  cero.querySelector('.sen-cab').title = unitario == null ? '' : `${tarifa.costoCable} × ${cables} cables × ${largo} m × ${cant}`;
  cuerpoSen.appendChild(cero);
}

function escribirFooterSensores() {
  if (!cuerpoSen) return;
  const suma = (selector) => {
    let hay = false;
    let total = 0;
    cuerpoSen.querySelectorAll(selector).forEach((td) => {
      if (td.dataset.valor === '' || td.dataset.valor == null) return;
      const n = Number(td.dataset.valor);
      if (!Number.isFinite(n)) return;
      hay = true;
      total += n;
    });
    return hay ? total : null;
  };
  const mo = document.getElementById('suma-sen-mo');
  const tendido = document.getElementById('suma-sen-tendido');
  const espacio = document.getElementById('suma-sen-espacio');
  const mat = document.getElementById('suma-sen-mat');
  const cab = document.getElementById('suma-sen-cab');
  if (mo) mo.textContent = textoNumero(suma('.sen-mo'));
  if (tendido) tendido.textContent = textoNumero(suma('.sen-tendido'));
  if (espacio) espacio.textContent = textoNumero(suma('.sen-espacio'));
  if (mat) mat.textContent = textoCosto(suma('.sen-mat'));
  if (cab) cab.textContent = textoCosto(suma('.sen-cab'));
  const cant = document.getElementById('suma-sen-cant');
  if (cant) cant.textContent = textoNumero(sumaCantidad(cuerpoSen, '.sen-cant'));
}

function sumarSensores() {
  sincronizarFilasFijas();
  escribirFooterSensores();
  actualizarCajasMo();
}

function actualizarCajasMo() {
  sincronizarFilasFijas();
  escribirFooterSensores();
  const suma = (selector) => {
    let hay = false;
    let total = 0;
    document.querySelectorAll(selector).forEach((td) => {
      if (!td.closest('tbody')) return;
      if (td.dataset.valor === '' || td.dataset.valor == null) return;
      const n = Number(td.dataset.valor);
      if (!Number.isFinite(n)) return;
      hay = true;
      total += n;
    });
    return hay ? Math.round(total * 10000) / 10000 : null;
  };
  const poner = (id, valor) => {
    const input = document.getElementById(id);
    if (input) input.value = valor == null ? '' : textoNumero(valor);
  };
  const tendido = suma('.elec-tendido, .sen-tendido');
  const mo = suma('.elec-mo, .sen-mo');
  poner('suma-mo-tendido', tendido);
  poner('suma-mo-total', mo);
  ponerImporte('importe-montaje-electrico', tendido, indicesMontaje.montajeElectrico);
  ponerImporte('importe-electricidad', mo, indicesMontaje.electricidad);
  const cables = suma('.elec-cab, .sen-cab');
  ponerTexto('suma-cables-montaje', textoCosto(cables));
  const arrancador = suma('.elec-arr');
  ponerTexto('suma-arrancador', arrancador == null ? '—' : `${textoCosto(arrancador)} USD`);
  let espacios = suma('.elec-espacio, .sen-espacio');
  const plc = document.getElementById('plc');
  if (plc && plc.checked) espacios = Math.round(((espacios || 0) + 0.5) * 10000) / 10000;
  const gabinetes = espacios == null ? null : Math.ceil(espacios);
  ponerTexto('suma-gabinetes', gabinetes == null ? '—' : String(gabinetes));
  const costoGabinetes = gabinetes == null || piezasAuto.gabineteEst == null
    ? null
    : Math.round(gabinetes * Number(piezasAuto.gabineteEst) * 100) / 100;
  ponerTexto('costo-gabinetes', costoGabinetes == null ? '—' : `${textoCosto(costoGabinetes)} USD`);
  const precioElectrico = tendido == null || indicesMontaje.montajeElectrico == null
    ? null
    : Math.round(tendido * Number(indicesMontaje.montajeElectrico) * 100) / 100;
  const costoHs = mo == null || indicesMontaje.electricidad == null
    ? null
    : Math.round(mo * Number(indicesMontaje.electricidad) * 100) / 100;
  const partes = [costoHs, arrancador, costoGabinetes].filter((valor) => valor != null && Number.isFinite(Number(valor)));
  const precioTableros = partes.length
    ? Math.round(partes.reduce((acc, valor) => acc + Number(valor), 0) * 100) / 100
    : null;
  ponerAuto('montaje-electrico', 'montaje-electrico', piezasAuto.electrico, precioElectrico);
  ponerAuto('cables-montaje', 'cables-montaje', piezasAuto.cables, cables);
  ponerAuto('tableros-potencia', 'tableros-potencia', piezasAuto.tableros, precioTableros);
  ponerAuto('tablero-hmi', 'tablero-hmi', piezasAuto.hmi, precioCatalogo(piezasAuto.hmi));
  const modulos = Math.ceil((sumaCantidad(cuerpoElec, '.elec-cant') + sumaCantidad(cuerpoSen, '.sen-cant')) / 16);
  ponerTexto('modulos-plc', String(modulos));
  const estPlc = precioCatalogo(piezasAuto.plc);
  ponerAuto('plc', 'plc', piezasAuto.plc, estPlc == null ? null : Math.round(modulos * estPlc * 100) / 100);
  ponerAuto('scada', 'scada', piezasAuto.scada, precioCatalogo(piezasAuto.scada));
  ponerAuto('cero-velocidad', 'cero-velocidad', piezasAuto.cero, precioCatalogo(piezasAuto.cero));
  actualizarTotal();
}

function ponerTexto(id, texto) {
  const nodo = document.getElementById(id);
  if (nodo) nodo.textContent = texto;
}

function ponerImporte(id, cantidad, indice) {
  const nodo = document.getElementById(id);
  if (!nodo) return;
  if (cantidad == null || indice == null) {
    nodo.textContent = '—';
    return;
  }
  const total = Math.round(Number(cantidad) * Number(indice) * 100) / 100;
  nodo.textContent = `${formatPrecio(total)} USD`;
}

function pintarSensores() {
  if (!cuerpoSen) return;
  const filas = [...cuerpoSen.querySelectorAll('tr.sen')];
  const vacio = document.getElementById('sen-vacio');
  if (!filas.length) {
    if (!vacio) {
      const tr = document.createElement('tr');
      tr.id = 'sen-vacio';
      tr.innerHTML = '<td colspan="11" class="vacio">Todavía no hay sensores en los ítems.</td>';
      cuerpoSen.appendChild(tr);
    }
    return;
  }
  if (vacio) vacio.remove();
  filas.forEach((tr, i) => tr.classList.toggle('banda', i % 2 === 1));
}

function filaSensor(linea) {
  const tr = document.createElement('tr');
  tr.className = 'sen';
  tr.dataset.item = linea.item || '';
  tr.dataset.orden = String(linea.orden || 0);
  tr.dataset.clave = linea.clave || '';
  const cant = document.createElement('td');
  const inputCant = document.createElement('input');
  inputCant.className = 'sen-cant';
  inputCant.type = 'number';
  inputCant.min = '0';
  inputCant.step = '0.001';
  inputCant.value = linea.cantidad ?? 1;
  inputCant.setAttribute('aria-label', 'Cantidad');
  cant.appendChild(inputCant);
  const nombre = document.createElement('td');
  nombre.className = 'sen-nombre';
  nombre.textContent = linea.nombre || '—';
  const sap = document.createElement('td');
  sap.className = 'sen-sap';
  sap.textContent = linea.sap || '—';
  const cables = document.createElement('td');
  cables.className = 'num';
  const inputCables = document.createElement('input');
  inputCables.className = 'sen-cables-input';
  inputCables.type = 'text';
  inputCables.inputMode = 'decimal';
  inputCables.setAttribute('aria-label', 'Cantidad de cables');
  if (linea.cantCables != null) {
    inputCables.value = String(linea.cantCables).replace('.', ',');
    inputCables.dataset.manual = '1';
  }
  cables.appendChild(inputCables);
  const tipo = document.createElement('td');
  tipo.className = 'sen-tipo';
  const mo = document.createElement('td');
  mo.className = 'num sen-mo';
  const tendido = document.createElement('td');
  tendido.className = 'num sen-tendido';
  const espacio = document.createElement('td');
  espacio.className = 'num sen-espacio';
  const largo = document.createElement('td');
  const inputLargo = document.createElement('input');
  inputLargo.className = 'sen-largo';
  inputLargo.type = 'number';
  inputLargo.min = '0';
  inputLargo.step = '0.01';
  inputLargo.value = linea.largoCable == null ? 40 : linea.largoCable;
  inputLargo.setAttribute('aria-label', 'Largo de cable');
  largo.appendChild(inputLargo);
  const mat = document.createElement('td');
  mat.className = 'num sen-mat';
  const cab = document.createElement('td');
  cab.className = 'num sen-cab';
  tr.append(cant, nombre, sap, cables, tipo, mo, tendido, espacio, largo, mat, cab);
  recalcularSensor(tr);
  return tr;
}

function agregarSensores(item) {
  if (!cuerpoSen || !item || !item.id || !Array.isArray(item.sensores)) return;
  item.sensores.forEach((ref) => {
    const ya = cuerpoSen.querySelector(`tr.sen[data-item="${CSS.escape(item.id)}"][data-orden="${ref.orden}"]`);
    if (ya) {
      ya.querySelector('.sen-nombre').textContent = item.nombre || '—';
      if (!ya.querySelector('.sen-cant').dataset.manual) ya.querySelector('.sen-cant').value = item.cantidad ?? 1;
      recalcularSensor(ya);
      return;
    }
    cuerpoSen.appendChild(filaSensor({
      item: item.id,
      orden: ref.orden,
      clave: ref.clave,
      cantidad: item.cantidad ?? 1,
      nombre: item.nombre || '',
      sap: ref.grupo && ref.id ? `${ref.grupo} · ${ref.id}` : '',
      largoCable: 40,
    }));
  });
  pintarSensores();
  sumarSensores();
}

function quitarSensores(itemId) {
  if (!cuerpoSen || !itemId) return;
  cuerpoSen.querySelectorAll(`tr.sen[data-item="${CSS.escape(itemId)}"]`).forEach((tr) => tr.remove());
  pintarSensores();
  sumarSensores();
}

function sensoresPayload() {
  if (!cuerpoSen) return [];
  return [...cuerpoSen.querySelectorAll('tr.sen:not([data-fija])')].map((tr) => {
    const cables = tr.querySelector('.sen-cables-input');
    return {
      item: tr.dataset.item || '',
      orden: Number(tr.dataset.orden) || 0,
      cantidad: tr.querySelector('.sen-cant').value,
      largoCable: tr.querySelector('.sen-largo').value,
      cantCables: cables && cables.dataset.manual ? cables.value : '',
    };
  });
}

function pintarCostosSensores(lista) {
  if (!cuerpoSen) return;
  lista.forEach((linea) => {
    const tr = cuerpoSen.querySelector(`tr.sen[data-item="${CSS.escape(linea.item)}"][data-orden="${linea.orden}"]`);
    if (!tr) return;
    ponerCosto(tr.querySelector('.sen-mat'), linea.costoMat);
    ponerCosto(tr.querySelector('.sen-cab'), linea.costoCable);
  });
  sumarSensores();
}

let guardarSensor = 0;
if (cuerpoSen) {
  cuerpoSen.addEventListener('input', (event) => {
    const tr = event.target.closest('tr.sen');
    if (!tr || tr.dataset.fija) return;
    if (event.target.classList.contains('sen-cant') || event.target.classList.contains('sen-cables-input')) {
      event.target.dataset.manual = '1';
    }
    recalcularSensor(tr);
    window.clearTimeout(guardarSensor);
    guardarSensor = window.setTimeout(() => guardar(), 500);
  });
  cuerpoSen.querySelectorAll('tr.sen').forEach(recalcularSensor);
  sumarSensores();
}

const avisoMontaje = document.querySelector('.aviso-montaje');
if (avisoMontaje && avisoMontaje.textContent.trim()) setEstado(avisoMontaje.textContent.trim());
actualizarMontaje();
actualizarCajasMo();
