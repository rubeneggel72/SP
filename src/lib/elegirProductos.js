const ProductoStock = require('../models/ProductoStock');
const { asegurarStock } = require('./stock');
const { terminosBusqueda, coincideBusqueda, fold } = require('./texto');
const { pageNum, paginar } = require('./paginacion');
const { formatPrecio } = require('./format');

function volverConDestino(valor, permitido, defecto) {
  const texto = String(valor || '').split('#')[0];
  const corte = texto.indexOf('?');
  const ruta = corte === -1 ? texto : texto.slice(0, corte);
  const consulta = corte === -1 ? '' : texto.slice(corte + 1);
  if (!permitido(ruta)) return defecto;
  const destino = new URLSearchParams(consulta).get('destino');
  if (destino && /^[a-z0-9-]+$/.test(destino)) return `${ruta}?destino=${destino}`;
  return ruta;
}

function compararTexto(dir) {
  return (a, b) => {
    const va = fold(a);
    const vb = fold(b);
    if (!va && !vb) return 0;
    if (!va) return 1;
    if (!vb) return -1;
    const cmp = va.localeCompare(vb, 'es', { sensitivity: 'base', numeric: true });
    return dir === 'desc' ? -cmp : cmp;
  };
}

function urlEleccion(base, cambios, actual) {
  const params = new URLSearchParams();
  const q = Object.prototype.hasOwnProperty.call(cambios, 'q') ? cambios.q : actual.q;
  const col = cambios.col || actual.col;
  const dir = cambios.dir || actual.dir;
  const page = cambios.page || '';
  if (actual.volver) params.set('volver', actual.volver);
  if (q) params.set('q', q);
  if (!(col === 'codigo' && dir === 'asc')) {
    params.set('col', col);
    params.set('dir', dir);
  }
  if (page && page !== 1) params.set('page', String(page));
  const consulta = params.toString();
  return consulta ? `${base}?${consulta}` : base;
}

function hrefEleccion(volver, producto) {
  const params = new URLSearchParams();
  params.set('elegirProducto', String(producto.odooId));
  params.set('productoNombre', producto.nombre || '');
  if (producto.unidad) params.set('unidad', producto.unidad);
  if (producto.codigo) params.set('codigo', producto.codigo);
  const extra = params.toString();
  return `${volver}${volver.includes('?') ? '&' : '?'}${extra}`;
}

async function renderElegirProductos(req, res, opciones) {
  const volver = opciones.volver;
  const q = String(req.query.q || '');
  const columnas = {
    codigo: (fila) => fila.codigo,
    nombre: (fila) => fila.nombre,
    categoria: (fila) => fila.categoria,
    unidad: (fila) => fila.unidad,
    precio: (fila) => fila.precio,
  };
  const col = Object.prototype.hasOwnProperty.call(columnas, req.query.col) ? req.query.col : 'codigo';
  const dir = req.query.dir === 'desc' ? 'desc' : 'asc';
  let aviso = '';
  let productos = [];
  try {
    await asegurarStock();
    productos = await ProductoStock.find(opciones.filtro).lean();
  } catch (err) {
    aviso = 'No se pudieron leer los productos.';
  }
  const terminos = terminosBusqueda(q);
  const lista = productos.filter((producto) => {
    if (!terminos.length) return true;
    return coincideBusqueda(producto.texto || `${producto.codigo} ${producto.nombre}`, terminos);
  });
  lista.sort((a, b) => {
    if (col === 'precio') {
      const cmp = (Number(a.precio) || 0) - (Number(b.precio) || 0);
      return dir === 'desc' ? -cmp : cmp;
    }
    return compararTexto(dir)(columnas[col](a), columnas[col](b));
  });
  const paginas = Math.max(1, Math.ceil(lista.length / 40));
  const pagina = Math.min(pageNum(req.query.page), paginas);
  const paginaLista = lista.slice((pagina - 1) * 40, pagina * 40);
  const actual = { q, col, dir, volver };
  const extra = { volver };
  if (!(col === 'codigo' && dir === 'asc')) {
    extra.col = col;
    extra.dir = dir;
  }
  return res.render('elegir-lista', {
    title: 'Productos',
    seccion: opciones.seccion,
    accion: opciones.accion,
    placeholder: 'código o nombre',
    volver,
    q,
    col,
    dir,
    colDefecto: 'codigo',
    columnas: [
      { clave: 'codigo', etiqueta: 'Código' },
      { clave: 'nombre', etiqueta: 'Nombre' },
      { clave: 'categoria', etiqueta: 'Categoría' },
      { clave: 'unidad', etiqueta: 'Unidad' },
      { clave: 'precio', etiqueta: 'Precio', num: true },
    ],
    filas: paginaLista.map((producto) => ({
      codigo: producto.codigo || '—',
      nombre: producto.nombre || '—',
      categoria: producto.categoria || '—',
      unidad: producto.unidad || '—',
      precio: producto.precio == null ? '—' : formatPrecio(producto.precio),
      href: hrefEleccion(volver, producto),
    })),
    total: lista.length,
    pagina,
    paginas,
    paginacion: paginar(pagina, paginas, q, extra),
    hrefColumna: (clave) => urlEleccion(opciones.accion, { col: clave, dir: col === clave && dir === 'asc' ? 'desc' : 'asc' }, actual),
    hrefLimpiar: urlEleccion(opciones.accion, { q: '' }, actual),
    aviso,
  });
}

module.exports = { volverConDestino, renderElegirProductos };
