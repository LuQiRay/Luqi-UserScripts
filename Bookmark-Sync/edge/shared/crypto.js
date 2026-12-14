/** Browser Web Crypto implementation shared by Edge and Safari. */

export const ENVELOPE_FORMAT = 'luqi-bookmark-sync';
export const ENVELOPE_VERSION = 1;
export const KDF_NAME = 'PBKDF2-SHA-256';
export const CIPHER_NAME = 'AES-256-GCM';
export const DEFAULT_ITERATIONS = 310_000;
export const MIN_PASSPHRASE_LENGTH = 12;
export const AAD = 'luqi-bookmark-sync:v1';

function getCrypto(cryptoImpl) {
  const implementation = cryptoImpl ?? globalThis.crypto;
  if (!implementation?.subtle || !implementation?.getRandomValues) {
    throw new Error('Web Crypto API is unavailable in this environment');
  }
  return implementation;
}

function utf8Encode(value) {
  return new TextEncoder().encode(value);
}

function utf8Decode(value) {
  return new TextDecoder('utf-8', { fatal: true }).decode(value);
}

function toBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function fromBase64(value) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError('Invalid Base64 value');
  }
  let binary;
  try {
    binary = atob(value);
  } catch {
    throw new TypeError('Invalid Base64 value');
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function validatePassphrase(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new TypeError(`Passphrase must contain at least ${MIN_PASSPHRASE_LENGTH} characters`);
  }
}

async function deriveAesKey(passphrase, salt, iterations, cryptoImpl) {
  const crypto = getCrypto(cryptoImpl);
  const material = await crypto.subtle.importKey(
    'raw', utf8Encode(passphrase), 'PBKDF2', false, ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Encrypt a snapshot into a versioned JSON envelope suitable for GitHub. */
export async function encryptSnapshot(snapshot, passphrase, {
  iterations = DEFAULT_ITERATIONS,
  cryptoImpl,
} = {}) {
  validatePassphrase(passphrase);
  if (!Number.isInteger(iterations) || iterations < 100_000 || iterations > 2_000_000) {
    throw new RangeError('PBKDF2 iterations must be between 100000 and 2000000');
  }

  const crypto = getCrypto(cryptoImpl);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(passphrase, salt, iterations, crypto);
  const plaintext = utf8Encode(JSON.stringify(snapshot));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: utf8Encode(AAD), tagLength: 128 },
    key,
    plaintext,
  );

  return {
    format: ENVELOPE_FORMAT,
    envelopeVersion: ENVELOPE_VERSION,
    kdf: KDF_NAME,
    iterations,
    cipher: CIPHER_NAME,
    salt: toBase64(salt),
    iv: toBase64(iv),
    aad: AAD,
    ciphertext: toBase64(new Uint8Array(ciphertext)),
  };
}

/** Decrypt and parse a vault envelope. Authentication failures are not hidden. */
export async function decryptSnapshot(envelope, passphrase, { cryptoImpl } = {}) {
  validatePassphrase(passphrase);
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new TypeError('Encrypted envelope must be an object');
  }
  if (envelope.format !== ENVELOPE_FORMAT || envelope.envelopeVersion !== ENVELOPE_VERSION) {
    throw new TypeError('Unsupported encrypted envelope format or version');
  }
  if (envelope.kdf !== KDF_NAME || envelope.cipher !== CIPHER_NAME || envelope.aad !== AAD) {
    throw new TypeError('Encrypted envelope algorithms do not match this client');
  }
  if (!Number.isInteger(envelope.iterations) || envelope.iterations < 100_000 || envelope.iterations > 2_000_000) {
    throw new TypeError('Encrypted envelope has an unsafe PBKDF2 iteration count');
  }

  const crypto = getCrypto(cryptoImpl);
  const salt = fromBase64(envelope.salt);
  const iv = fromBase64(envelope.iv);
  const ciphertext = fromBase64(envelope.ciphertext);
  if (salt.length !== 16 || iv.length !== 12 || ciphertext.length < 16) {
    throw new TypeError('Encrypted envelope has invalid cryptographic parameters');
  }

  const key = await deriveAesKey(passphrase, salt, envelope.iterations, crypto);
  let plaintext;
  try {
    plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: utf8Encode(AAD), tagLength: 128 },
      key,
      ciphertext,
    );
  } catch {
    throw new Error('Unable to decrypt vault: wrong passphrase or corrupted data');
  }

  try {
    return JSON.parse(utf8Decode(new Uint8Array(plaintext)));
  } catch {
    throw new Error('Decrypted vault is not valid UTF-8 JSON');
  }
}

export function serializeEnvelope(envelope) {
  return `${JSON.stringify(envelope, null, 2)}\n`;
}

export function parseEnvelope(text) {
  if (typeof text !== 'string') throw new TypeError('Envelope content must be text');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new TypeError('GitHub vault file is not valid JSON');
  }
  if (parsed?.format !== ENVELOPE_FORMAT) throw new TypeError('GitHub file is not a LuQi Bookmark Sync vault');
  return parsed;
}
