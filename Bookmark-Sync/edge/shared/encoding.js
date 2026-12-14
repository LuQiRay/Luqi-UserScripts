/** UTF-8-safe Base64 helpers for GitHub's Contents API. */

export function encodeUtf8Base64(text) {
  if (typeof text !== 'string') throw new TypeError('Expected a string');
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
  }
  return btoa(binary);
}

export function decodeUtf8Base64(base64) {
  if (typeof base64 !== 'string') throw new TypeError('Expected a Base64 string');
  const normalized = base64.replace(/\s/g, '');
  let binary;
  try {
    binary = atob(normalized);
  } catch {
    throw new TypeError('Invalid Base64 content returned by GitHub');
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}
