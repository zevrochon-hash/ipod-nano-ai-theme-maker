// AI providers.
//
// Everything runs directly in the browser: Gemini, OpenAI and Anthropic all
// send permissive CORS headers, so no server side proxy is required.
//
// The default Gemini key is shipped encrypted (see crypto.js / secret.js).
// Users can also paste their own key for any of the three providers, which is
// kept in localStorage only if they ask for it.

import { DEFAULT_KEY_BLOB } from './secret.js';
import { unlockPhrase } from './keyring.js';
import { decryptSecret } from './crypto.js';

/** Error thrown when a provider reports a usage limit. */
export class BusyError extends Error {
  constructor(message, { provider, retryAfter = null, quota = false } = {}) {
    super(message);
    this.name = 'BusyError';
    this.code = 'busy';
    this.provider = provider;
    this.retryAfter = retryAfter;
    // True when the provider says the quota itself is exhausted (rather than a
    // temporary overload), which is what the bundled key does for images.
    this.quota = quota;
  }
}

/** Generic API failure. */
export class ApiError extends Error {
  constructor(message, { provider, status = 0, body = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = 'api';
    this.provider = provider;
    this.status = status;
    this.body = body;
  }
}

export const PROVIDERS = {
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    needsKey: true,
    hasImages: true,
    defaultTextModel: 'gemini-3.5-flash-lite',
    defaultImageModel: 'gemini-3.1-flash-lite-image',
    textModels: [
      'gemini-3.5-flash-lite',
      'gemini-flash-lite-latest',
      'gemini-3.1-flash-lite-preview',
    ],
    imageModels: [
      'gemini-3.1-flash-lite-image',
      'gemini-2.5-flash-image',
      'gemini-nano-banana-2.1',
      'gemini-3.1-flash-image',
    ],
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    needsKey: true,
    hasImages: true,
    defaultTextModel: 'gpt-4o-mini',
    defaultImageModel: 'gpt-image-1',
    textModels: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'],
    imageModels: ['gpt-image-1', 'gpt-image-1-mini'],
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic Claude',
    needsKey: true,
    hasImages: false,
    defaultTextModel: 'claude-3-5-haiku-latest',
    defaultImageModel: null,
    textModels: ['claude-3-5-haiku-latest', 'claude-haiku-4-5-20251001'],
    imageModels: [],
  },
  // Free cloud image generation via Pollinations.ai (no API key required)
  pollinations: {
    id: 'pollinations',
    label: 'Pollinations (Free Cloud)',
    needsKey: false,
    hasImages: true,
    defaultTextModel: null,
    defaultImageModel: 'flux',
    textModels: [],
    imageModels: ['flux', 'gptimage', 'midjourney', 'dalle3'],
  },
};

let cachedDefaultKey = null;

/**
 * The bundled default Gemini key, decrypted on first use.
 * @returns {Promise<string>}
 */
export async function getDefaultGeminiKey() {
  if (cachedDefaultKey) return cachedDefaultKey;
  cachedDefaultKey = await decryptSecret(DEFAULT_KEY_BLOB, unlockPhrase());
  return cachedDefaultKey;
}

const KEY_STORE = 'ipod-theme-maker:keys';

export function loadStoredKeys() {
  try {
    return JSON.parse(localStorage.getItem(KEY_STORE) || '{}');
  } catch {
    return {};
  }
}

export function storeKey(provider, key, remember) {
  const keys = loadStoredKeys();
  if (remember && key) keys[provider] = key;
  else delete keys[provider];
  try {
    localStorage.setItem(KEY_STORE, JSON.stringify(keys));
  } catch { /* storage may be unavailable */ }
  return keys;
}

/**
 * Resolve the API key to use for a provider.
 * @param {string} provider
 * @param {string} [userKey]
 * @returns {Promise<string>}
 */
export async function resolveApiKey(provider, userKey) {
  if (userKey && userKey.trim()) return userKey.trim();
  if (provider === 'gemini') return getDefaultGeminiKey();
  throw new ApiError(`${PROVIDERS[provider].label} needs an API key of its own.`, { provider });
}

function parseRetryAfter(response) {
  const header = response.headers.get('retry-after');
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return seconds;
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(0, Math.round((date - Date.now()) / 1000));
  }
  return null;
}

async function request(url, options, provider) {
  let response;
  try {
    response = await fetch(url, options);
  } catch (err) {
    throw new ApiError(`Could not reach ${PROVIDERS[provider]?.label || provider}: ${err.message}`, { provider });
  }

  if (response.status === 429 || response.status === 503) {
    const retryAfter = parseRetryAfter(response);
    let detail = '';
    try {
      const body = await response.json();
      detail = body?.error?.message || body?.message || '';
    } catch { /* not json */ }
    const quota = /quota|exceeded|billing/i.test(detail);
    throw new BusyError(
      detail || `${PROVIDERS[provider]?.label || provider} is busy right now — the free tier usage limit was reached.`,
      { provider, retryAfter, quota },
    );
  }

  if (!response.ok) {
    let detail = '';
    let body = null;
    try {
      body = await response.json();
      detail = body?.error?.message || body?.message || JSON.stringify(body).slice(0, 300);
    } catch {
      detail = await response.text().catch(() => '');
    }
    throw new ApiError(detail || `Request failed with HTTP ${response.status}`, { provider, status: response.status, body });
  }
  return response;
}

function bytesToBase64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/* ------------------------------------------------------------------ Gemini */

function geminiUrl(model, method = 'generateContent') {
  return `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:${method}`;
}

async function geminiGenerate({ model, key, parts, generationConfig = {}, provider = 'gemini' }) {
  const response = await request(geminiUrl(model), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig }),
  }, provider);
  const data = await response.json();
  const candidate = data?.candidates?.[0];
  if (!candidate) {
    const blocked = data?.promptFeedback?.blockReason;
    throw new ApiError(blocked ? `The request was blocked (${blocked}).` : 'The model returned no response.', { provider, body: data });
  }
  return data;
}

function geminiParts(prompt, referenceImages = []) {
  const parts = [{ text: prompt }];
  for (const img of referenceImages) {
    parts.push({ inlineData: { mimeType: img.mimeType || 'image/png', data: bytesToBase64(img.data) } });
  }
  return parts;
}

/* ------------------------------------------------------------------ OpenAI */

async function openaiChat({ model, key, system, prompt, referenceImages = [], json = false }) {
  const content = [{ type: 'text', text: prompt }];
  for (const img of referenceImages) {
    content.push({
      type: 'image_url',
      image_url: { url: `data:${img.mimeType || 'image/png'};base64,${bytesToBase64(img.data)}` },
    });
  }
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content });

  const body = { model, messages };
  if (json) body.response_format = { type: 'json_object' };

  const response = await request('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  }, 'openai');
  const data = await response.json();
  return data?.choices?.[0]?.message?.content ?? '';
}

/* --------------------------------------------------------------- Anthropic */

async function anthropicMessages({ model, key, system, prompt, referenceImages = [] }) {
  const content = [];
  for (const img of referenceImages) {
    content.push({
      type: 'image',
      source: { type: 'base64', media_type: img.mimeType || 'image/png', data: bytesToBase64(img.data) },
    });
  }
  content.push({ type: 'text', text: prompt });

  const response = await request('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({ model, max_tokens: 2048, system, messages: [{ role: 'user', content }] }),
  }, 'anthropic');
  const data = await response.json();
  return (data?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
}

/* ----------------------------------------------------------------- Public */

/**
 * Ask the model for a theme plan.
 *
 * @param {Object} options
 * @param {string} options.provider
 * @param {string} options.key
 * @param {string} options.model
 * @param {string} options.prompt
 * @param {string} options.system
 * @param {Array<{mimeType:string,data:Uint8Array}>} [options.referenceImages]
 * @returns {Promise<string>} the raw model response
 */
export async function generateText({ provider, key, model, prompt, system = '', referenceImages = [] }) {
  if (provider === 'gemini') {
    const parts = [];
    if (system) parts.push({ text: system });
    parts.push(...geminiParts(prompt, referenceImages));
    const data = await geminiGenerate({
      model, key, parts,
      generationConfig: { temperature: 0.9, maxOutputTokens: 4096 },
    });
    return (data.candidates[0].content?.parts || [])
      .filter((p) => p.text)
      .map((p) => p.text)
      .join('\n');
  }
  if (provider === 'openai') return openaiChat({ model, key, system, prompt, referenceImages, json: true });
  if (provider === 'anthropic') return anthropicMessages({ model, key, system, prompt, referenceImages });
  throw new ApiError(`Unknown provider "${provider}"`, { provider });
}

/**
 * Generate an image.
 *
 * @param {Object} options
 * @returns {Promise<{mimeType:string, data:Uint8Array}>}
 */
export async function generateImage({ provider, key, model, prompt, referenceImages = [] }) {
  if (provider === 'gemini') {
    const data = await geminiGenerate({
      model, key,
      parts: geminiParts(prompt, referenceImages),
      generationConfig: {
        responseModalities: ['TEXT', 'IMAGE'],
        imageConfig: { aspectRatio: '3:4' },
      },
    });
    const parts = data.candidates?.[0]?.content?.parts || [];
    for (const part of parts) {
      if (part.inlineData?.data) {
        return { mimeType: part.inlineData.mimeType || 'image/png', data: base64ToBytes(part.inlineData.data) };
      }
    }
    const text = parts.filter((p) => p.text).map((p) => p.text).join(' ').trim();
    throw new ApiError(
      text || 'The model did not return an image. Try a different prompt or another image model.',
      { provider, body: data },
    );
  }

  if (provider === 'openai') {
    const response = await request('https://api.openai.com/v1/images/generations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, prompt, n: 1, size: '1024x1024' }),
    }, 'openai');
    const data = await response.json();
    const item = data?.data?.[0];
    if (!item) throw new ApiError('OpenAI returned no image.', { provider, body: data });
    if (item.b64_json) return { mimeType: 'image/png', data: base64ToBytes(item.b64_json) };
    if (item.url) {
      const img = await fetch(item.url);
      if (!img.ok) throw new ApiError('Could not download the generated image.', { provider });
      return { mimeType: img.headers.get('content-type') || 'image/png', data: new Uint8Array(await img.arrayBuffer()) };
    }
    throw new ApiError('OpenAI returned no image.', { provider, body: data });
  }

  // Pollinations.ai - free cloud image generation (no API key required)
  if (provider === 'pollinations') {
    const pollinationsModel = model || 'flux';
    // Build URL with prompt and options
    const encodedPrompt = encodeURIComponent(prompt);
    const url = `https://image.pollinations.ai/prompt/${encodedPrompt}?model=${pollinationsModel}&width=1024&height=1024&nologo=true&private=true&enhance=true`;
    
    const response = await fetch(url);
    if (!response.ok) {
      throw new ApiError(`Pollinations image generation failed: HTTP ${response.status}`, { provider });
    }
    
    const blob = await response.blob();
    const arrayBuffer = await blob.arrayBuffer();
    const data = new Uint8Array(arrayBuffer);
    
    return { mimeType: response.headers.get('content-type') || 'image/png', data };
  }

  throw new ApiError(`${PROVIDERS[provider].label} cannot generate images. Pick Gemini, OpenAI, or Pollinations for image generation.`, { provider });
}

/**
 * Parse a JSON object out of a model response, tolerating code fences.
 * @param {string} text
 */
export function parseJsonResponse(text) {
  if (!text) throw new ApiError('The model returned an empty response.', {});
  let cleaned = text.trim();
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) cleaned = fence[1].trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) cleaned = cleaned.slice(start, end + 1);
  try {
    return JSON.parse(cleaned);
  } catch (err) {
    throw new ApiError(`Could not read the model's answer as JSON: ${err.message}`, {});
  }
}
