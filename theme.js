// theme.js – sätter ljust eller mörkt läge innan sidan ritas (Inställningar → Utseende).
// Vanligt skript (inte modul) så att det hinner köras före första ritningen.
(function () {
  var mq = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
  function pref() {
    try { return JSON.parse(localStorage.getItem('parkera.theme')) || 'auto'; } catch (e) { return 'auto'; }
  }
  function apply() {
    var p = pref();
    var t = p === 'dark' || p === 'light' ? p : (mq && mq.matches ? 'dark' : 'light');
    if (document.documentElement.dataset.theme === t) return;
    document.documentElement.dataset.theme = t;
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', t === 'dark' ? '#0b0b0c' : '#f5f2ed');
    document.dispatchEvent(new CustomEvent('themechange', { detail: t }));
  }
  window.frammeTheme = { apply: apply, pref: pref };
  apply();
  if (mq) {
    if (mq.addEventListener) mq.addEventListener('change', apply);
    else if (mq.addListener) mq.addListener(apply);
  }
})();
