function pageNum(value) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n) || n < 1) return 1;
  return n;
}

function paginar(page, pages, q, extra) {
  const query = encodeURIComponent(q || '');
  const resto = extra
    ? Object.entries(extra)
      .filter(([, valor]) => valor != null && valor !== '')
      .map(([clave, valor]) => `${encodeURIComponent(clave)}=${encodeURIComponent(valor)}`)
      .join('&')
    : '';
  const href = (n) => `?q=${query}&page=${n}${resto ? `&${resto}` : ''}`;
  const nums = [];
  const add = (n) => {
    if (n >= 1 && n <= pages && !nums.includes(n)) nums.push(n);
  };
  add(1);
  for (let n = page - 2; n <= page + 2; n += 1) add(n);
  add(pages);
  nums.sort((a, b) => a - b);

  const items = [];
  let prev = 0;
  for (const n of nums) {
    if (prev && n - prev > 1) items.push({ ellipsis: true });
    items.push({ n, actual: n === page, url: href(n) });
    prev = n;
  }

  return {
    items,
    prevUrl: page > 1 ? href(page - 1) : null,
    nextUrl: page < pages ? href(page + 1) : null,
    firstUrl: href(1),
    lastUrl: href(pages),
  };
}

module.exports = { pageNum, paginar };
