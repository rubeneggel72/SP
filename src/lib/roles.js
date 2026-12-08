const ROLES = [
  { id: 'usuario', etiqueta: 'Usuario' },
  { id: 'supervisor', etiqueta: 'Supervisor' },
  { id: 'administrador', etiqueta: 'Administrador' },
  { id: 'ventas', etiqueta: 'Ventas' },
  { id: 'compras', etiqueta: 'Compras' },
  { id: 'ingenieria', etiqueta: 'Ingeniería' },
  { id: 'produccion', etiqueta: 'Producción' },
  { id: 'calidad', etiqueta: 'Calidad' },
  { id: 'administracion', etiqueta: 'Administración' },
];

const IDS = ROLES.map((rol) => rol.id);

function etiquetaNivel(nivel) {
  const rol = ROLES.find((item) => item.id === nivel);
  return rol ? rol.etiqueta : 'Usuario';
}

module.exports = { ROLES, IDS, etiquetaNivel };
