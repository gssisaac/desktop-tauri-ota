/**
 * OTA signing credentials: load from .ota/credentials.env and check against crypto.rs
 * (.ota/credentials-windows.env on Windows: Windows bundles have their own key and constant).
 */
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { envVar } from './app-config.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const isWindows = process.platform === 'win32';
const credentialsFile = isWindows ? 'credentials-windows.env' : 'credentials.env';
const credentialsPath = join(root, '.ota', credentialsFile);
const cryptoRsPath = join(root, 'desktop', 'src-tauri', 'src', 'crypto.rs');
const PRIVATE_KEY_VAR = isWindows
  ? envVar('OTA_WINDOWS_PRIVATE_KEY_HEX')
  : envVar('OTA_PRIVATE_KEY_HEX');
/** The crypto.rs `OTA_PUBLIC_KEY_HEX` constant for this platform's `#[cfg(...)]`. */
const EMBEDDED_KEY = new RegExp(
  String.raw`(#\[cfg\(${isWindows ? 'windows' : String.raw`not\(windows\)`}\)\]\s*pub const OTA_PUBLIC_KEY_HEX:\s*&str\s*=\s*\n\s*")([0-9a-fA-F]{64})(")`,
);

export function parseEnvFile(filePath) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const line of readFileSync(filePath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

export function loadMergedEnvIntoProcess() {
  const merged = {};
  const envFiles = [
    join(root, '.env'),
    join(root, '.env.local'),
    join(root, 'app', '.env'),
    join(root, 'app', '.env.local'),
    credentialsPath,
  ];
  for (const filePath of envFiles) {
    if (existsSync(filePath)) {
      Object.assign(merged, parseEnvFile(filePath));
    }
  }
  for (const [key, value] of Object.entries(merged)) {
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

export function readEmbeddedPublicKeyHex() {
  const source = readFileSync(cryptoRsPath, 'utf8');
  const match = source.match(EMBEDDED_KEY);
  if (!match) {
    throw new Error(`Could not parse OTA_PUBLIC_KEY_HEX in ${cryptoRsPath}`);
  }
  return match[2].toLowerCase();
}

export function publicKeyHexFromSeed(seedHex) {
  const seed = Buffer.from(seedHex, 'hex');
  if (seed.length !== 32) {
    throw new Error('OTA private seed must be 32 bytes (64 hex chars)');
  }
  const derPrefix = Buffer.from('302e020100300506032b657004220420', 'hex');
  const pkcs8 = Buffer.concat([derPrefix, seed]);
  const privateKey = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
  const publicKey = createPublicKey(privateKey);
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  return Buffer.from(spki).subarray(-32).toString('hex');
}

/**
 * The 64-char hex Ed25519 seed that signs this platform's bundles, from the environment or `.ota/`.
 *
 * It is never made here, and crypto.rs is never rewritten to fit a key. Installed launchers accept
 * only the key they were built with, so a replacement made on the side leaves every installed copy
 * without updates (it happened to HQNote, Tablepad and Relaybase in 2026).
 */
export function ensureOtaPrivateKeyHex() {
  loadMergedEnvIntoProcess();

  const privateKeyHex = process.env[PRIVATE_KEY_VAR]?.trim().toLowerCase();
  if (!privateKeyHex) {
    throw new Error(
      `missing .ota/${credentialsFile} (${PRIVATE_KEY_VAR}). Restore it with envault restore, or for an app that has never shipped run scripts/create-ota-key.mjs. ` +
        'Do not make a new key: installed launchers only accept bundles signed with the key in crypto.rs.',
    );
  }
  if (publicKeyHexFromSeed(privateKeyHex) !== readEmbeddedPublicKeyHex()) {
    throw new Error(
      `${PRIVATE_KEY_VAR} does not match OTA_PUBLIC_KEY_HEX in desktop/src-tauri/src/crypto.rs. ` +
        `Restore the original .ota/${credentialsFile} from envault; crypto.rs is never changed to fit a key.`,
    );
  }
  return privateKeyHex;
}
