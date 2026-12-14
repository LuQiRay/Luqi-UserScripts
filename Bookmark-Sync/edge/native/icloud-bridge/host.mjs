import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = join(ROOT, 'config.json');
const MAX_BYTES = 8 * 1024 * 1024;
const VAULT_FILENAME = 'luqi-bookmarks.v1.enc.json';

function readMessage() {
  return new Promise((resolveMessage, reject) => {
    let header = Buffer.alloc(0);
    let expected = null;
    let body = Buffer.alloc(0);
    const onData = (chunk) => {
      let data = chunk;
      if (expected === null) {
        const needed = 4 - header.length;
        header = Buffer.concat([header, data.subarray(0, needed)]);
        data = data.subarray(Math.min(needed, data.length));
        if (header.length < 4) return;
        expected = header.readUInt32LE(0);
        if (expected <= 0 || expected > MAX_BYTES) {
          process.stdin.off('data', onData);
          reject(new Error('Invalid native message length'));
          return;
        }
      }
      if (data.length) body = Buffer.concat([body, data]);
      if (body.length >= expected) {
        process.stdin.off('data', onData);
        try { resolveMessage(JSON.parse(body.subarray(0, expected).toString('utf8'))); }
        catch (error) { reject(error); }
      }
    };
    process.stdin.on('data', onData);
    process.stdin.on('error', reject);
    process.stdin.on('end', () => {
      if (expected === null || body.length < expected) reject(new Error('Incomplete native message'));
    });
  });
}

function sendMessage(value) {
  const payload = Buffer.from(JSON.stringify(value), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length, 0);
  process.stdout.write(Buffer.concat([header, payload]));
}

async function loadConfig() {
  const configText = (await readFile(CONFIG_PATH, 'utf8')).replace(/^\uFEFF/, '');
  const config = JSON.parse(configText);
  if (typeof config.icloudDirectory !== 'string' || !config.icloudDirectory.trim()) {
    throw new Error('请先配置 iCloud Drive 文件夹');
  }
  return { directory: resolve(config.icloudDirectory) };
}

function resolveVaultPath(directory, filename) {
  if (filename !== VAULT_FILENAME || basename(filename) !== filename) {
    throw new Error('Invalid vault filename');
  }
  const target = resolve(directory, filename);
  if (dirname(target) !== directory) throw new Error('Vault path escapes configured directory');
  return target;
}

async function handle(message) {
  const { directory } = await loadConfig();
  await mkdir(directory, { recursive: true });
  if (message?.action === 'verify') {
    const info = await stat(directory);
    if (!info.isDirectory()) throw new Error('配置的 iCloud 路径不是文件夹');
    return { ok: true, directory };
  }

  const path = resolveVaultPath(directory, message?.filename);
  if (message.action === 'read') {
    try {
      const bytes = await readFile(path);
      if (bytes.byteLength > MAX_BYTES) throw new Error('Vault 超过 8 MB 限制');
      return {
        ok: true,
        exists: true,
        contentBase64: bytes.toString('base64'),
        size: bytes.byteLength,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
    } catch (error) {
      if (error.code === 'ENOENT') return { ok: true, exists: false };
      throw error;
    }
  }

  if (message.action === 'write') {
    if (typeof message.contentBase64 !== 'string' || message.contentBase64.length > Math.ceil(MAX_BYTES * 4 / 3) + 8) {
      throw new Error('Invalid or oversized encrypted content');
    }
    const bytes = Buffer.from(message.contentBase64, 'base64');
    if (!bytes.length || bytes.byteLength > MAX_BYTES) throw new Error('Vault 内容为空或超过 8 MB 限制');
    const tempPath = `${path}.tmp`;
    await writeFile(tempPath, bytes, { mode: 0o600 });
    await rename(tempPath, path);
    return {
      ok: true,
      path,
      size: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  }

  throw new Error('Unsupported native host action');
}

try {
  const message = await readMessage();
  sendMessage(await handle(message));
} catch (error) {
  sendMessage({ ok: false, error: error?.message || 'iCloud Bridge failed' });
  process.exitCode = 1;
}
