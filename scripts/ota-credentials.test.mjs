/** A release without the signing key must stop, and must leave crypto.rs and .ota/ alone. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const scripts = dirname(fileURLToPath(import.meta.url));
const SEED = '11'.repeat(32);
const OTHER = '22'.repeat(32);

function publicHex(seed) {
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(seed, 'hex')]);
  const key = createPublicKey(createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }));
  return key.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
}

/** Runs ensureOtaPrivateKeyHex() in a throwaway repository whose launcher trusts SEED. */
function run(seed) {
  const root = mkdtempSync(join(tmpdir(), 'ota-key-'));
  try {
    mkdirSync(join(root, 'scripts'));
    for (const file of ['ota-credentials.mjs', 'app-config.mjs']) cpSync(join(scripts, file), join(root, 'scripts', file));
    const rs = join(root, 'desktop', 'src-tauri', 'src', 'crypto.rs');
    mkdirSync(dirname(rs), { recursive: true });
    const constant = `pub const OTA_PUBLIC_KEY_HEX: &str =\n    "${publicHex(SEED)}";\n`;
    const source = `#[cfg(not(windows))]\n${constant}#[cfg(windows)]\n${constant}`;
    writeFileSync(rs, source);
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.includes('OTA_')));
    const code = `
      import { envVar } from './scripts/app-config.mjs';
      const name = envVar(process.platform === 'win32' ? 'OTA_WINDOWS_PRIVATE_KEY_HEX' : 'OTA_PRIVATE_KEY_HEX');
      if (${JSON.stringify(seed ?? '')}) process.env[name] = ${JSON.stringify(seed ?? '')};
      const { ensureOtaPrivateKeyHex } = await import('./scripts/ota-credentials.mjs');
      ensureOtaPrivateKeyHex();`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: root, env, encoding: 'utf8' });
    return {
      ok: result.status === 0,
      stderr: result.stderr,
      untouched: readFileSync(rs, 'utf8') === source && !existsSync(join(root, '.ota')),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('OTA signing key', () => {
  it('stops when the key is missing', () => {
    const result = run(undefined);
    assert.equal(result.ok, false);
    assert.match(result.stderr, /missing \.ota\/credentials/);
    assert.equal(result.untouched, true);
  });
  it('stops when the key is not the one installed launchers trust', () => {
    const result = run(OTHER);
    assert.equal(result.ok, false);
    assert.match(result.stderr, /does not match/);
    assert.equal(result.untouched, true);
  });
  it('accepts the key installed launchers trust', () => {
    const result = run(SEED);
    assert.equal(result.stderr, '');
    assert.equal(result.ok, true);
    assert.equal(result.untouched, true);
  });
});
