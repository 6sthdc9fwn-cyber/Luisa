/* pwa.js — collega la versione web come app installabile. Non fa nulla in Electron (file://). */
(function () {
  if (!/^https?:$/.test(location.protocol)) return;
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function (e) { console.warn('Service worker non registrato', e); });
    });
  }
})();
