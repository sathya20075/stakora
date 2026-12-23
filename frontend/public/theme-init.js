// Applies the saved light/dark theme before the page paints (no flash).
// A separate file because the Content-Security-Policy allows no inline scripts.
(function () {
  try {
    var t = localStorage.getItem('mad-theme');
    if (t === 'dark') {
      document.documentElement.dataset.theme = 'dark';
      var m = document.querySelector('meta[name="theme-color"]');
      if (m) m.setAttribute('content', '#0B1322');
    }
  } catch (e) { /* storage blocked: light theme */ }
})();
