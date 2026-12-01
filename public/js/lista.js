document.querySelectorAll('tr.abre').forEach((tr) => {
  const abrir = () => {
    if (tr.dataset.href) window.location.href = tr.dataset.href;
  };
  tr.addEventListener('dblclick', abrir);
  tr.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') abrir();
  });
});
