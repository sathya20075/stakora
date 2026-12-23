// Light / dark theme. The choice is saved in this browser (localStorage) and
// applied before the first paint by the inline script in index.html.
const KEY = 'mad-theme';

export function getTheme() {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

export function setTheme(theme) {
  const t = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem(KEY, t); } catch { /* private mode: still switches for this visit */ }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', t === 'dark' ? '#0B1322' : '#EAF2FC');
  window.dispatchEvent(new CustomEvent('themechange', { detail: t }));
}
