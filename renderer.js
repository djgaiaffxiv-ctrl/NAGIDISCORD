const { ipcRenderer } = require('electron');
const path = require('path');

const PRELOAD = 'file://' + path.join(__dirname, 'inject.js').replace(/\\/g, '/');
const DISCORD_URL = 'https://discord.com/app';

let accounts = [];
let activeId = null;
const unread = {}; // id -> numero

const sidebar = document.getElementById('sidebar');
const stage = document.getElementById('stage');
const empty = document.getElementById('empty');
const ctx = document.getElementById('ctx');

let ctxTargetId = null;

// ---------- Util ----------
function initials(name) {
  return (name || '?').trim().slice(0, 2).toUpperCase();
}
function persistPartition(id) { return `persist:nagi-discord-${id}`; }

async function persist() {
  await ipcRenderer.invoke('save-accounts', accounts);
}

function totalUnread() {
  return Object.values(unread).reduce((a, b) => a + (b || 0), 0);
}

// ---------- Render ----------
function render() {
  // Sidebar
  sidebar.innerHTML = '';
  accounts.forEach(acc => {
    const el = document.createElement('div');
    el.className = 'acc' + (acc.id === activeId ? ' active' : '');
    el.style.background = acc.color || '#5865F2';
    el.title = acc.name;
    el.dataset.id = acc.id;
    el.innerHTML = `
      <span class="pill"></span>
      ${acc.avatar ? `<img src="${acc.avatar}" alt="${initials(acc.name)}" onerror="this.remove()" />` : initials(acc.name)}
      <span class="badge" id="badge-${acc.id}"></span>`;
    el.addEventListener('click', () => setActive(acc.id));
    el.addEventListener('contextmenu', (e) => openCtx(e, acc.id));
    sidebar.appendChild(el);
    refreshBadge(acc.id);
  });
  const add = document.createElement('div');
  add.className = 'add';
  add.textContent = '+';
  add.title = 'Anadir cuenta';
  add.addEventListener('click', addAccount);
  sidebar.appendChild(add);

  // Webviews (crear los que falten)
  accounts.forEach(acc => {
    if (!document.getElementById(`wv-${acc.id}`)) createWebview(acc);
  });
  // Quitar webviews de cuentas borradas
  document.querySelectorAll('webview').forEach(wv => {
    const id = wv.id.replace('wv-', '');
    if (!accounts.find(a => a.id === id)) wv.remove();
  });

  if (empty) empty.style.display = accounts.length ? 'none' : 'flex';
  updateActiveView();
}

function createWebview(acc) {
  const wv = document.createElement('webview');
  wv.id = `wv-${acc.id}`;
  wv.setAttribute('src', DISCORD_URL);
  wv.setAttribute('partition', persistPartition(acc.id));
  wv.setAttribute('preload', PRELOAD);
  wv.setAttribute('allowpopups', 'true');
  // contextIsolation off + sandbox off => inject.js puede sustituir Notification
  wv.setAttribute('webpreferences', 'contextIsolation=no, sandbox=no, nativeWindowOpen=yes');
  wv.setAttribute('useragent', navigator.userAgent.replace(/Electron\/[\d.]+ /, '').replace(/NAGIDISCORD\/[\d.]+ /, ''));

  // Mensaje capturado por inject.js
  wv.addEventListener('ipc-message', (e) => {
    if (e.channel === 'discord-notification') {
      const data = e.args[0] || {};
      ipcRenderer.send('show-popup', {
        accountName: acc.name,
        accountColor: acc.color,
        title: data.title || acc.name,
        body: data.body || '',
        icon: data.icon || ''
      });
    }
  });

  // Contador de no leidos a partir del titulo "(N) Discord"
  wv.addEventListener('page-title-updated', (e) => {
    const m = /\((\d+)\)/.exec(e.title || '');
    unread[acc.id] = m ? parseInt(m[1], 10) : 0;
    refreshBadge(acc.id);
    ipcRenderer.send('update-badge', totalUnread());
  });

  // Extraer foto de perfil cuando la sesion ya esta iniciada
  wv.addEventListener('dom-ready', () => scheduleAvatarGrab(acc.id, wv));

  stage.appendChild(wv);
}

function refreshBadge(id) {
  const b = document.getElementById(`badge-${id}`);
  if (!b) return;
  const n = unread[id] || 0;
  if (n > 0) { b.textContent = n > 99 ? '99+' : n; b.classList.add('show'); }
  else { b.classList.remove('show'); }
}

function setActive(id) {
  activeId = id;
  render();
}

function updateActiveView() {
  document.querySelectorAll('webview').forEach(wv => {
    wv.classList.toggle('active', wv.id === `wv-${activeId}`);
  });
}

// ---------- Acciones de cuenta ----------
async function addAccount() {
  const colors = ['#5865F2', '#2fe6d6', '#eb459e', '#faa61a', '#3ba55d', '#ed4245', '#9b59b6'];
  // Numero de cuenta automatico (se renombra solo con el usuario de Discord al loguear)
  let n = accounts.length + 1;
  const used = new Set(accounts.map(a => a.name));
  while (used.has(`Cuenta ${n}`)) n++;
  const acc = {
    id: 'cuenta-' + Date.now().toString(36),
    name: `Cuenta ${n}`,
    color: colors[accounts.length % colors.length],
    avatar: null
  };
  accounts.push(acc);
  await persist();
  setActive(acc.id);
  // Abrir ventana de login dedicada para esta cuenta
  ipcRenderer.send('open-login', { id: acc.id, name: acc.name });
  toast('Inicia sesión en la ventana nueva. Cierra y pulsa + para añadir otra.');
}

function openCtx(e, id) {
  e.preventDefault();
  ctxTargetId = id;
  ctx.style.display = 'block';
  ctx.style.left = Math.min(e.clientX, window.innerWidth - 180) + 'px';
  ctx.style.top = Math.min(e.clientY, window.innerHeight - 180) + 'px';
}
function closeCtx() { ctx.style.display = 'none'; ctxTargetId = null; }

document.addEventListener('click', (e) => { if (!ctx.contains(e.target)) closeCtx(); });

document.getElementById('ctx-autofill').addEventListener('click', () => {
  const id = ctxTargetId; closeCtx(); autofill(id);
});
document.getElementById('ctx-creds').addEventListener('click', () => {
  const id = ctxTargetId; closeCtx(); openCredsModal(id);
});
document.getElementById('ctx-creds-del').addEventListener('click', async () => {
  const id = ctxTargetId; closeCtx();
  if (confirm('Borrar las credenciales guardadas de esta cuenta?')) {
    await ipcRenderer.invoke('vault-delete', id);
    render();
    toast('Credenciales borradas.');
  }
});

document.getElementById('ctx-rename').addEventListener('click', async () => {
  const acc = accounts.find(a => a.id === ctxTargetId);
  closeCtx();
  if (!acc) return;
  const name = await inputDialog('Renombrar cuenta', acc.name);
  if (name && name.trim()) { acc.name = name.trim(); await persist(); render(); }
});

document.getElementById('ctx-reload').addEventListener('click', () => {
  const wv = document.getElementById(`wv-${ctxTargetId}`);
  if (wv) wv.reload();
  closeCtx();
});

document.getElementById('ctx-logout').addEventListener('click', async () => {
  const wv = document.getElementById(`wv-${ctxTargetId}`);
  if (wv && confirm('Esto cierra la sesion (borra datos) de esta cuenta. Continuar?')) {
    try { await wv.clearData(); } catch (_) {}
    wv.reload();
  }
  closeCtx();
});

document.getElementById('ctx-remove').addEventListener('click', async () => {
  if (accounts.length <= 1) { alert('Debe quedar al menos una cuenta.'); return closeCtx(); }
  if (!confirm('Eliminar esta cuenta del panel?')) return closeCtx();
  await ipcRenderer.invoke('vault-delete', ctxTargetId);
  accounts = accounts.filter(a => a.id !== ctxTargetId);
  delete unread[ctxTargetId];
  if (activeId === ctxTargetId) activeId = accounts[0].id;
  await persist();
  render();
  closeCtx();
});

// ---------- Barra superior ----------
document.getElementById('btn-add').addEventListener('click', addAccount);
document.getElementById('btn-reload').addEventListener('click', () => {
  const wv = document.getElementById(`wv-${activeId}`);
  if (wv) wv.reload();
});

// ---------- IPC desde main ----------
ipcRenderer.on('focus-account', (e, accountName) => {
  const acc = accounts.find(a => a.name === accountName);
  if (acc) setActive(acc.id);
});

// ---------- Toast ----------
let toastTimer = null;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

// ---------- Baul cifrado ----------
const overlay = document.getElementById('overlay');
const vaultTitle = document.getElementById('vault-title');
const vaultDesc = document.getElementById('vault-desc');
const vaultErr = document.getElementById('vault-err');
const vaultPass = document.getElementById('vault-pass');
const vaultPass2 = document.getElementById('vault-pass2');
const vaultGo = document.getElementById('vault-go');
const vaultSkip = document.getElementById('vault-skip');
const vaultHint = document.getElementById('vault-hint');
const vaultRemember = document.getElementById('vault-remember');
const vaultWarn = document.getElementById('vault-warn');
const lockstate = document.getElementById('lockstate');
const lockText = document.getElementById('lockstate-text');

let vaultMode = 'unlock'; // 'create' | 'unlock'
let vaultUnlocked = false;

async function refreshVaultUI() {
  const st = await ipcRenderer.invoke('vault-status');
  vaultUnlocked = st.unlocked;
  if (st.unlocked) {
    lockstate.classList.remove('locked'); lockstate.classList.add('unlocked');
    lockstate.querySelector('.ico').textContent = '🔓';
    lockText.textContent = 'Baul abierto';
    lockstate.title = 'Baul desbloqueado — clic para bloquear';
  } else {
    lockstate.classList.add('locked'); lockstate.classList.remove('unlocked');
    lockstate.querySelector('.ico').textContent = '🔒';
    lockText.textContent = st.exists ? 'Desbloquear' : 'Crear baul';
    lockstate.title = st.exists ? 'Baul bloqueado — clic para desbloquear' : 'Crear baul cifrado';
  }
  return st;
}

function showOverlay(mode) {
  vaultMode = mode;
  vaultErr.textContent = '';
  vaultPass.value = ''; vaultPass2.value = '';
  if (mode === 'create') {
    vaultTitle.textContent = 'Crea tu contrasena maestra';
    vaultDesc.textContent = 'Cifrara los emails y contrasenas de tus cuentas.';
    vaultPass.placeholder = 'Nueva contrasena maestra';
    vaultPass2.style.display = 'block';
    vaultWarn.style.display = 'block';
    vaultGo.textContent = 'Crear baul';
    vaultHint.textContent = 'Usala larga y unica. Sin ella, el baul es ilegible incluso copiando los archivos.';
  } else {
    vaultTitle.textContent = 'Baul bloqueado';
    vaultDesc.textContent = 'Introduce tu contrasena maestra para usar las credenciales guardadas.';
    vaultPass.placeholder = 'Contrasena maestra';
    vaultPass2.style.display = 'none';
    vaultWarn.style.display = 'none';
    vaultGo.textContent = 'Desbloquear';
    vaultHint.textContent = '';
  }
  overlay.classList.add('show');
  setTimeout(() => vaultPass.focus(), 50);
}
function hideOverlay() { overlay.classList.remove('show'); }

vaultGo.addEventListener('click', doVaultAction);
vaultPass.addEventListener('keydown', (e) => { if (e.key === 'Enter') { if (vaultMode === 'create') vaultPass2.focus(); else doVaultAction(); } });
vaultPass2.addEventListener('keydown', (e) => { if (e.key === 'Enter') doVaultAction(); });

async function doVaultAction() {
  vaultErr.textContent = '';
  const pass = vaultPass.value;
  const remember = !!vaultRemember.checked;
  if (vaultMode === 'create') {
    if (pass.length < 4) { vaultErr.textContent = 'Minimo 4 caracteres.'; return; }
    if (pass !== vaultPass2.value) { vaultErr.textContent = 'Las contrasenas no coinciden.'; return; }
    const r = await ipcRenderer.invoke('vault-create', pass, remember);
    if (!r.ok) { vaultErr.textContent = r.error || 'Error al crear el baul.'; return; }
    hideOverlay(); await refreshVaultUI(); render();
    toast(remember ? 'Baul creado. Se recordara en este equipo.' : 'Baul cifrado creado y desbloqueado.');
  } else {
    const r = await ipcRenderer.invoke('vault-unlock', pass, remember);
    if (!r.ok) { vaultErr.textContent = r.error || 'Contrasena incorrecta.'; return; }
    hideOverlay(); await refreshVaultUI(); render();
    toast(remember ? 'Baul desbloqueado. Se recordara en este equipo.' : 'Baul desbloqueado.');
  }
}

vaultSkip.addEventListener('click', () => { hideOverlay(); refreshVaultUI(); });

lockstate.addEventListener('click', async () => {
  const st = await ipcRenderer.invoke('vault-status');
  if (st.unlocked) {
    await ipcRenderer.invoke('vault-lock');
    await refreshVaultUI(); render();
    toast('Baul bloqueado.');
  } else {
    showOverlay(st.exists ? 'unlock' : 'create');
  }
});

// Asegura que el baul este desbloqueado; devuelve true si lo esta
async function ensureUnlocked() {
  const st = await ipcRenderer.invoke('vault-status');
  if (st.unlocked) return true;
  showOverlay(st.exists ? 'unlock' : 'create');
  return false;
}

// ---------- Modal guardar credenciales ----------
const modal = document.getElementById('modal');
const mEmail = document.getElementById('m-email');
const mPass = document.getElementById('m-pass');
let modalTargetId = null;

async function openCredsModal(accountId) {
  if (!(await ensureUnlocked())) { toast('Desbloquea el baul primero.'); return; }
  modalTargetId = accountId;
  const acc = accounts.find(a => a.id === accountId);
  document.getElementById('modal-title').textContent = 'Credenciales de ' + (acc ? acc.name : 'cuenta');
  mEmail.value = ''; mPass.value = '';
  // Precargar si ya existen
  const r = await ipcRenderer.invoke('vault-get', accountId);
  if (r.ok) { mEmail.value = r.credentials.email || ''; mPass.value = r.credentials.password || ''; }
  modal.classList.add('show');
  setTimeout(() => mEmail.focus(), 50);
}
document.getElementById('m-cancel').addEventListener('click', () => modal.classList.remove('show'));
document.getElementById('m-save').addEventListener('click', async () => {
  const r = await ipcRenderer.invoke('vault-set', modalTargetId, mEmail.value.trim(), mPass.value);
  if (!r.ok) { toast(r.error || 'No se pudo guardar.'); return; }
  modal.classList.remove('show');
  render();
  toast('Credenciales cifradas y guardadas.');
});

// ---------- Autofill del login de Discord ----------
const FILL_SCRIPT = (email, password) => `(() => {
  function setVal(el, val){
    const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, val);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const email = document.querySelector('input[name="email"], input[type="email"], input[autocomplete="username"], input[autocomplete="email"]');
  const pass = document.querySelector('input[name="password"], input[type="password"], input[autocomplete="current-password"]');
  if (!email && !pass) return 'nofields';
  if (email) setVal(email, ${JSON.stringify(email)});
  if (pass) setVal(pass, ${JSON.stringify(password)});
  return 'filled';
})();`;

async function autofill(accountId) {
  if (!(await ensureUnlocked())) { toast('Desbloquea el baul primero.'); return; }
  const r = await ipcRenderer.invoke('vault-get', accountId);
  if (!r.ok) { toast(r.error || 'No hay credenciales para esta cuenta.'); return; }
  setActive(accountId);
  const wv = document.getElementById(`wv-${accountId}`);
  if (!wv) return;
  try {
    const res = await wv.executeJavaScript(FILL_SCRIPT(r.credentials.email, r.credentials.password), true);
    if (res === 'nofields') toast('No hay formulario de login (puede que ya estes dentro).');
    else toast('Login rellenado. Pulsa "Iniciar sesion" en Discord.');
  } catch (e) {
    toast('No se pudo autocompletar en esta pagina.');
  }
}

// ---------- Foto de perfil ----------
const PROFILE_GRAB = `(() => {
  try {
    const sels = [
      'section[class*="panels"] img[src*="/avatars/"]',
      '[class*="avatarWrapper"] img[src*="/avatars/"]',
      'img[src*="cdn.discordapp.com/avatars/"]'
    ];
    let img = null;
    for (const s of sels) { const el = document.querySelector(s); if (el && el.src) { img = el; break; } }
    let name = null;
    const nameSels = ['section[class*="panels"] [class*="nameTag"]','[class*="nameTag"]'];
    for (const s of nameSels) { const el = document.querySelector(s); if (el && el.textContent && el.textContent.trim()) { name = el.textContent.trim().split('\\n')[0]; break; } }
    return { avatar: img ? img.src : null, name: name };
  } catch (e) { return { avatar: null, name: null }; }
})();`;

function bumpAvatarSize(url) {
  if (!url) return url;
  try { return url.replace(/([?&])size=\d+/, '$1size=128'); } catch (_) { return url; }
}

const avatarTimers = {};
function scheduleAvatarGrab(id, wv) {
  let tries = 0;
  clearInterval(avatarTimers[id]);
  const grab = async () => {
    tries++;
    const acc = accounts.find(a => a.id === id);
    if (!acc || !wv || wv.isConnected === false) { clearInterval(avatarTimers[id]); return; }
    try {
      const info = await wv.executeJavaScript(PROFILE_GRAB, true);
      if (info && info.avatar) {
        applyProfile({ id, avatar: info.avatar, name: info.name });
        clearInterval(avatarTimers[id]);
      }
    } catch (_) {}
    if (tries >= 20) clearInterval(avatarTimers[id]);
  };
  grab();
  avatarTimers[id] = setInterval(grab, 2500);
}

async function applyProfile({ id, avatar, name }) {
  const acc = accounts.find(a => a.id === id);
  if (!acc) return;
  let changed = false;
  const a = bumpAvatarSize(avatar);
  if (a && acc.avatar !== a) { acc.avatar = a; changed = true; }
  // Renombrar automaticamente solo si sigue con el nombre por defecto
  if (name && /^Cuenta \d+$/.test(acc.name) && name !== acc.name) { acc.name = name; changed = true; }
  if (changed) { await persist(); render(); }
}

// Perfil capturado desde la ventana de login dedicada
ipcRenderer.on('account-profile', (e, info) => {
  applyProfile(info);
  // Recargar el webview de esa cuenta para que refleje la sesion iniciada
  const wv = document.getElementById(`wv-${info.id}`);
  if (wv) { try { wv.reload(); } catch (_) {} }
});

// ---------- Dialogo de texto (renombrar) ----------
const promptModal = document.getElementById('prompt-modal');
const pmInput = document.getElementById('pm-input');
let pmResolve = null;
function inputDialog(title, value) {
  return new Promise((resolve) => {
    document.getElementById('pm-title').textContent = title;
    pmInput.value = value || '';
    promptModal.classList.add('show');
    setTimeout(() => { pmInput.focus(); pmInput.select(); }, 50);
    pmResolve = resolve;
  });
}
function closePrompt(val) {
  promptModal.classList.remove('show');
  if (pmResolve) { pmResolve(val); pmResolve = null; }
}
document.getElementById('pm-ok').addEventListener('click', () => closePrompt(pmInput.value.trim()));
document.getElementById('pm-cancel').addEventListener('click', () => closePrompt(null));
pmInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') closePrompt(pmInput.value.trim());
  if (e.key === 'Escape') closePrompt(null);
});

// ---------- Init ----------
(async function init() {
  accounts = await ipcRenderer.invoke('get-accounts');
  activeId = accounts[0] ? accounts[0].id : null;
  render();
  let st = await refreshVaultUI();
  if (st.exists && st.remembered) {
    // Auto-desbloqueo con la clave recordada (cifrada por Windows)
    const r = await ipcRenderer.invoke('vault-try-remembered');
    if (r.ok) { await refreshVaultUI(); render(); }
    else showOverlay('unlock'); // la clave guardada fallo (raro): pedirla
  } else {
    // Pedir baul al arrancar (crear la primera vez, desbloquear si existe)
    showOverlay(st.exists ? 'unlock' : 'create');
  }
})();

// El baul cambio desde el menu de la bandeja (p.ej. "olvidar contrasena")
ipcRenderer.on('vault-changed', async () => {
  await refreshVaultUI();
  render();
});
