// Runtime decryption of the bundled default API key.
//
// The key is stored as an AES-GCM ciphertext in `secret.js`. The unlock phrase
// lives in `keyring.js`, split into masked fragments so that neither the key
// nor the phrase appears verbatim anywhere in the repository.
//
// IMPORTANT: this is obfuscation, not a secret vault. Anything that runs in a
// browser can be read by the person running it, so treat the bundled key as
// "public". It only stops the key from being found with a plain text search
// through the source, which is what was asked for.

const encoder = new TextEncoder();

function unhex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

function fromB64(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function toB64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

export function fromBase64(b64) {
  return fromB64(b64);
}

/**
 * @param {{alg:string, iv:string, salt:string, iterations:number, data:string}} blob
 * @param {Uint8Array} phrase
 * @returns {Promise<string>} the decrypted API key
 */
export async function decryptSecret(blob, phrase) {
  if (!globalThis.crypto || !globalThis.crypto.subtle) {
    throw new Error('WebCrypto is unavailable. Serve the site over https:// or http://localhost.');
  }
  const salt = fromB64(blob.salt);
  const iv = fromB64(blob.iv);
  const data = fromB64(blob.data);

  const material = await crypto.subtle.importKey('raw', phrase, 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: blob.iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
  return new TextDecoder().decode(plain);
}

export { unhex, fromB64 };
