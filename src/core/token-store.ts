import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { homedir } from 'os';
import { createHash } from 'crypto';
import { CONFIG } from './config.js';

/**
 * Token storage abstraction using keytar (optional) with encrypted file fallback.
 *
 * The file fallback is the default so authentication works in headless
 * environments (SSH, CI, containers, AI agent terminals). It stores an
 * AES-256-GCM encrypted JSON blob in ~/.config/kvasar-cli/tokens.enc with
 * mode 0600. Passwords are never persisted.
 */

// Lazy-load keytar only when explicitly requested to avoid issues on headless/serial terminals
let keytar: any = null;
let keytarAvailable = false;

/**
 * Encrypt data for fallback file storage
 */
async function encrypt(data: string, salt: string): Promise<string> {
  // Derive a fixed 32-byte salt using SHA-256
  const saltHash = createHash('sha256').update(salt, 'utf8').digest();

  const encoder = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    saltHash,
    { name: 'PBKDF2' },
    false,
    ['deriveBits', 'deriveKey']
  );

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltHash,
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );

  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder.encode(data)
  );

  // Store: saltHash (32) + iv + encrypted
  const combined = new Uint8Array(saltHash.length + iv.byteLength + encrypted.byteLength);
  combined.set(saltHash, 0);
  combined.set(iv, saltHash.length);
  combined.set(new Uint8Array(encrypted), saltHash.length + iv.byteLength);

  return Buffer.from(combined).toString('base64');
}

async function decrypt(encryptedBase64: string): Promise<string> {
  const combined = Uint8Array.from(Buffer.from(encryptedBase64, 'base64'));

  // Salt hash is first 32 bytes, iv is next 12 bytes
  const salt = combined.slice(0, 32);
  const iv = combined.slice(32, 44);
  const encrypted = combined.slice(44);

  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    salt,
    { name: 'PBKDF2' },
    false,
    ['deriveBits', 'deriveKey']
  );

  const key = await crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );

  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    key,
    encrypted
  );

  return new TextDecoder().decode(decrypted);
}

/**
 * Get storage directory (override with KVASAR_CONFIG_DIR for tests/CI)
 */
function getStorageDir(): string {
  const dir = process.env.KVASAR_CONFIG_DIR
    ? path.resolve(process.env.KVASAR_CONFIG_DIR)
    : path.join(homedir(), '.config', 'kvasar-cli');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  return dir;
}

/**
 * Get fallback storage file path
 */
function getStoragePath(): string {
  return path.join(getStorageDir(), 'tokens.enc');
}

/**
 * Token Store - wraps both keytar and encrypted fallback file storage
 */
export class TokenStore {
  private useKeytar: boolean;

  constructor() {
    // Use file fallback by default to avoid keytar issues on headless/serial terminals
    // Set KVASAR_USE_KEYTAR=1 to force keytar if available
    this.useKeytar = false;
    if (process.env.KVASAR_USE_KEYTAR === '1') {
      try {
        keytar = require('keytar');
        keytarAvailable = true;
        this.useKeytar = true;
      } catch (err) {
        // keytar not available, will use file fallback
        this.useKeytar = false;
      }
    }
  }

  async setAccessToken(token: string): Promise<void> {
    await this.setValue(CONFIG.tokens.accessTokenKey, token);
  }

  async getAccessToken(): Promise<string | null> {
    return await this.getValue(CONFIG.tokens.accessTokenKey);
  }

  async setRefreshToken(token: string): Promise<void> {
    await this.setValue(CONFIG.tokens.refreshTokenKey, token);
  }

  async getRefreshToken(): Promise<string | null> {
    return await this.getValue(CONFIG.tokens.refreshTokenKey);
  }

  async setExpiresAt(timestamp: number): Promise<void> {
    await this.setValue(CONFIG.tokens.expiresAtKey, String(timestamp));
  }

  async getExpiresAt(): Promise<number | null> {
    const val = await this.getValue(CONFIG.tokens.expiresAtKey);
    return val ? parseInt(val, 10) : null;
  }

  async setIdToken(token: string): Promise<void> {
    await this.setValue(CONFIG.tokens.idTokenKey, token);
  }

  async getIdToken(): Promise<string | null> {
    return await this.getValue(CONFIG.tokens.idTokenKey);
  }

  async setAuthMethod(method: string): Promise<void> {
    await this.setValue(CONFIG.tokens.authMethodKey, method);
  }

  async getAuthMethod(): Promise<string | null> {
    return await this.getValue(CONFIG.tokens.authMethodKey);
  }

  async setUserProfile(profile: Record<string, unknown>): Promise<void> {
    await this.setValue(CONFIG.tokens.userProfileKey, JSON.stringify(profile));
  }

  async getUserProfile(): Promise<Record<string, unknown> | null> {
    const raw = await this.getValue(CONFIG.tokens.userProfileKey);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  /**
   * Store multiple values in a single atomic write (file fallback).
   * Used to persist a complete session without leaving partially written state
   * if the process is interrupted.
   */
  async setMany(values: Record<string, string>): Promise<void> {
    if (this.useKeytar) {
      for (const [key, value] of Object.entries(values)) {
        await keytar.setPassword(CONFIG.tokens.serviceName, key, value);
      }
      return;
    }
    await this.setFallbackMany(values);
  }

  async clearAll(): Promise<void> {
    if (this.useKeytar) {
      await keytar.deletePassword(CONFIG.tokens.serviceName, CONFIG.tokens.accessTokenKey);
      await keytar.deletePassword(CONFIG.tokens.serviceName, CONFIG.tokens.refreshTokenKey);
      await keytar.deletePassword(CONFIG.tokens.serviceName, CONFIG.tokens.expiresAtKey);
      await keytar.deletePassword(CONFIG.tokens.serviceName, CONFIG.tokens.idTokenKey);
      await keytar.deletePassword(CONFIG.tokens.serviceName, CONFIG.tokens.authMethodKey);
      await keytar.deletePassword(CONFIG.tokens.serviceName, CONFIG.tokens.userProfileKey);
    } else {
      try {
        fs.unlinkSync(getStoragePath());
      } catch (e) {
        // File may not exist, ignore
      }
    }
  }

  private async getValue(key: string): Promise<string | null> {
    if (this.useKeytar) {
      return await keytar.getPassword(CONFIG.tokens.serviceName, key);
    }
    return await this.getFallback(key);
  }

  private async setValue(key: string, value: string): Promise<void> {
    if (this.useKeytar) {
      await keytar.setPassword(CONFIG.tokens.serviceName, key, value);
    } else {
      await this.setFallback(key, value);
    }
  }

  // Fallback file storage methods
  private async setFallback(key: string, value: string): Promise<void> {
    await this.setFallbackMany({ [key]: value });
  }

  private async setFallbackMany(values: Record<string, string>): Promise<void> {
    const path = getStoragePath();
    let data: Record<string, string> = {};

    if (fs.existsSync(path)) {
      try {
        const content = await decrypt(fs.readFileSync(path, 'utf-8'));
        data = JSON.parse(content);
      } catch {
        // Corrupted file, start fresh
      }
    }

    Object.assign(data, values);
    const jsonStr = JSON.stringify(data);
    if (!jsonStr) return;

    const encrypted = await encrypt(jsonStr, this.getUserSalt());
    // Write atomically so an interrupted registration/login cannot leave a
    // partially written or corrupted credential file behind.
    const tmpPath = `${path}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmpPath, encrypted, { mode: 0o600 });
      fs.renameSync(tmpPath, path);
      try {
        fs.chmodSync(path, 0o600);
      } catch {
        // Best effort on filesystems that do not support chmod
      }
    } catch (error) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup errors
      }
      throw error;
    }
  }

  private async getFallback(key: string): Promise<string | null> {
    const path = getStoragePath();
    if (!fs.existsSync(path)) {
      return null;
    }

    try {
      const encrypted = fs.readFileSync(path, 'utf-8');
      const decrypted = await decrypt(encrypted);
      const data = JSON.parse(decrypted);
      return data[key] || null;
    } catch {
      return null;
    }
  }

  private getUserSalt(): string {
    // Use OS-specific user information to derive salt
    const user = os.userInfo().username;
    const home = homedir();
    return `${user}-${home.length}-kvasar-cli`;
  }
}

export const tokenStore = new TokenStore();
