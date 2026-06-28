// Preload inyectado en cada <webview> de Discord.
// contextIsolation=false + sandbox=false  => comparte el contexto de la pagina
// y puede sustituir window.Notification para capturar los avisos.
const { ipcRenderer } = require('electron');

(function () {
  const Native = window.Notification;

  function FakeNotification(title, options) {
    options = options || {};
    this.title = title;
    this.body = options.body || '';
    this.icon = options.icon || '';
    this.onclick = null;
    this.onclose = null;
    this.onerror = null;
    this.onshow = null;

    // Avisar al host (renderer) para que dispare el pop-up nativo
    try {
      ipcRenderer.sendToHost('discord-notification', {
        title: this.title,
        body: this.body,
        icon: this.icon
      });
    } catch (_) {}
  }

  FakeNotification.prototype.close = function () {
    if (typeof this.onclose === 'function') {
      try { this.onclose(); } catch (_) {}
    }
  };
  FakeNotification.prototype.addEventListener = function () {};
  FakeNotification.prototype.removeEventListener = function () {};

  FakeNotification.permission = 'granted';
  FakeNotification.maxActions = 2;
  FakeNotification.requestPermission = function (cb) {
    if (typeof cb === 'function') cb('granted');
    return Promise.resolve('granted');
  };

  try {
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      get() { return FakeNotification; },
      set() {}
    });
  } catch (_) {
    window.Notification = FakeNotification;
  }

  // Guardar referencia por si hace falta el nativo
  window.__nativeNotification = Native;
})();
