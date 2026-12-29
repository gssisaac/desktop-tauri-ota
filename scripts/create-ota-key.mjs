#!/usr/bin/env node
/**
 * One time per app and platform, before its first release: make the Ed25519 key that signs app
 * bundles, store it in envault, then write its public half into crypto.rs.
 *
 * Usage (on a computer with envault): node scripts/create-ota-key.mjs [--windows]
 *
 * It refuses once crypto.rs holds a real key. Installed launchers trust only that key, so a new one
 * would leave them without updates. If envault cannot store the key, the key is thrown away.
 */
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { envVar } from './app-config.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const windows = process.argv.includes('--windows');
const file = join(root, '.ota', windows ? 'credentials-windows.env' : 'credentials.env');
const cryptoRs = join(root, 'desktop', 'src-tauri', 'src', 'crypto.rs');
const cfg = windows ? 'windows' : String.raw`not\(windows\)`;
const placeholder = new RegExp(String.raw`(#\[cfg\(${cfg}\)\]\s*pub const OTA_PUBLIC_KEY_HEX:\s*&str\s*=\s*")0{64}(")`);

function fail(message) {
  console.error(`[create-ota-key] ${message}`);
  process.exit(1);
}

const source = readFileSync(cryptoRs, 'utf8');
if (!placeholder.test(source)) fail('crypto.rs already holds a key. Restore that key: envault restore');
if (existsSync(file)) fail(`${file} already exists`);

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const seed = privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32).toString('hex');
const pub = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
const prefix = windows ? 'OTA_WINDOWS' : 'OTA';
mkdirSync(dirname(file), { recursive: true });
writeFileSync(
  file,
  `${envVar(`${prefix}_PRIVATE_KEY_HEX`)}=${seed}\n${envVar(`${prefix}_PUBLIC_KEY_HEX`)}=${pub}\n`,
  { mode: 0o600 },
);
const stored = spawnSync('envault', ['track', file], { cwd: root, stdio: 'inherit' });
if (stored.status !== 0) {
  rmSync(file);
  fail('envault did not store the key, so it was thrown away. Set up the envault project, then run this again.');
}
writeFileSync(cryptoRs, source.replace(placeholder, `$1${pub}$2`));
console.log(`[create-ota-key] key stored in envault, public half ${pub.slice(0, 8)}… written to crypto.rs. Commit crypto.rs.`);
