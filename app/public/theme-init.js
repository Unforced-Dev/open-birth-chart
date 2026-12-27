// Sets <html data-theme> before the first paint so a dark-mode reader never sees a light flash.
// A blocking classic script (script-src 'self'); app/src/lib/theme.js owns the theme after boot.
(function () {
  var pref = 'system';
  try {
    var raw = localStorage.getItem('obc_theme_v1');
    if (raw === 'system' || raw === 'light' || raw === 'dark') {
      pref = raw;
    } else {
      var legacy = localStorage.getItem('bodygraph-theme');
      if (legacy === 'light' || legacy === 'dark') pref = legacy;
    }
  } catch (e) {}
  var dark = pref === 'dark' ||
    (pref !== 'light' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  // The browser bar follows the app's theme (theme.js keeps it in step after boot)
  var meta = document.createElement('meta');
  meta.setAttribute('name', 'theme-color');
  meta.setAttribute('content', dark ? '#141210' : '#FAF8F4');
  document.head.appendChild(meta);
})();
