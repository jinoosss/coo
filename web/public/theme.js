// Runs before the app (a blocking classic script, so the first paint has the
// right colours): the saved choice (src/lib/theme.ts), else the system's.
(function () {
  var pref = null;
  try {
    pref = localStorage.getItem('coo:theme');
  } catch (e) {}
  var dark = pref === 'dark' || (pref !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  var metas = document.querySelectorAll('meta[name="theme-color"]');
  for (var i = 0; i < metas.length; i++) metas[i].setAttribute('content', dark ? '#16181e' : '#f6f1e7');
})();
