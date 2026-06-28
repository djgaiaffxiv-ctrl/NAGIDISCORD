// Baul cifrado para credenciales (email + password) de cada cuenta.
// - Clave derivada de la contrasena maestra con scrypt (sal aleatoria por baul).
// - Cada entrada cifrada con AES-256-GCM (IV aleatorio + tag de autenticacion).
// - La contrasena maestra NUNCA se guarda. La clave derivada vive solo en memoria
//   del proceso principal mientras el baul esta desbloqueado.
const crypto = require('crypto');
const fs = require('fs');

const SCRYPT = { N: 32768, r: 8, p: 1, keylen: 32, maxmem: 96 * 1024 * 1024 };
const CHECK_PLAINTEXT = 'NAGI-DISCORD-VAULT-OK';

class Vault {
  constructor(filePath) {
    this.filePath = filePath;
    this.key = null; // Buffer mientras esta desbloqueado
    this.data = this._load();
  }

  _load() {
    try {
      return JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
    } catch (_) {
      return null;
    }
  }

  _save() {
    fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf8');
  }

  exists() {
    return !!(this.data && this.data.kdf && this.data.check);
  }

  isUnlocked() {
    return !!this.key;
  }

  _deriveKey(password, saltHex) {
    const salt = Buffer.from(saltHex, 'hex');
    return crypto.scryptSync(Buffer.from(password, 'utf8'), salt, SCRYPT.keylen, {
      N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: SCRYPT.maxmem
    });
  }

  _encrypt(plaintext, key) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return { iv: iv.toString('hex'), tag: tag.toString('hex'), data: data.toString('hex') };
  }

  _decrypt(blob, key) {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(blob.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(blob.tag, 'hex'));
    const out = Buffer.concat([decipher.update(Buffer.from(blob.data, 'hex')), decipher.final()]);
    return out.toString('utf8');
  }

  // Crear baul nuevo con una contrasena maestra
  create(password) {
    if (!password || password.length < 4) {
      return { ok: false, error: 'La contrasena maestra es demasiado corta (min 4).' };
    }
    const saltHex = crypto.randomBytes(16).toString('hex');
    const kdf = { algo: 'scrypt', N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, keylen: SCRYPT.keylen, salt: saltHex };
    const key = this._deriveKey(password, saltHex);
    const check = this._encrypt(CHECK_PLAINTEXT, key);
    this.data = { version: 1, kdf, check, entries: {} };
    this.key = key;
    this._save();
    return { ok: true };
  }

  // Desbloquear baul existente
  unlock(password) {
    if (!this.exists()) return { ok: false, error: 'No hay baul creado.' };
    let key;
    try {
      key = this._deriveKey(password, this.data.kdf.salt);
      const check = this._decrypt(this.data.check, key); // lanza si la clave es incorrecta (GCM)
      if (check !== CHECK_PLAINTEXT) throw new Error('check mismatch');
    } catch (_) {
      return { ok: false, error: 'Contrasena maestra incorrecta.' };
    }
    this.key = key;
    return { ok: true };
  }

  lock() {
    if (this.key) this.key.fill(0);
    this.key = null;
  }

  // Cambiar contrasena maestra (re-cifra todo)
  changePassword(oldPassword, newPassword) {
    const u = this.unlock(oldPassword);
    if (!u.ok) return u;
    if (!newPassword || newPassword.length < 4) {
      return { ok: false, error: 'La nueva contrasena es demasiado corta (min 4).' };
    }
    // Descifrar todas las entradas con la clave antigua
    const plain = {};
    for (const [id, blob] of Object.entries(this.data.entries || {})) {
      plain[id] = this._decrypt(blob, this.key);
    }
    // Nueva sal + clave
    const saltHex = crypto.randomBytes(16).toString('hex');
    const newKey = this._deriveKey(newPassword, saltHex);
    this.data.kdf.salt = saltHex;
    this.data.check = this._encrypt(CHECK_PLAINTEXT, newKey);
    const entries = {};
    for (const [id, p] of Object.entries(plain)) {
      entries[id] = this._encrypt(p, newKey);
    }
    this.data.entries = entries;
    this.lock();
    this.key = newKey;
    this._save();
    return { ok: true };
  }

  hasEntry(accountId) {
    return !!(this.data && this.data.entries && this.data.entries[accountId]);
  }

  setCredentials(accountId, email, password) {
    if (!this.isUnlocked()) return { ok: false, error: 'El baul esta bloqueado.' };
    const payload = JSON.stringify({ email: email || '', password: password || '' });
    this.data.entries[accountId] = this._encrypt(payload, this.key);
    this._save();
    return { ok: true };
  }

  getCredentials(accountId) {
    if (!this.isUnlocked()) return { ok: false, error: 'El baul esta bloqueado.' };
    const blob = this.data.entries[accountId];
    if (!blob) return { ok: false, error: 'No hay credenciales guardadas para esta cuenta.' };
    try {
      return { ok: true, credentials: JSON.parse(this._decrypt(blob, this.key)) };
    } catch (_) {
      return { ok: false, error: 'No se pudieron descifrar las credenciales.' };
    }
  }

  deleteCredentials(accountId) {
    if (this.data && this.data.entries && this.data.entries[accountId]) {
      delete this.data.entries[accountId];
      this._save();
    }
    return { ok: true };
  }
}

module.exports = Vault;
