// Publishing a finished theme to the public gallery.
//
// Everything happens straight from the browser through the GitHub REST API:
// the finished IPSW goes into a GitHub release (so the firmware file itself is
// not committed into the repository), the preview picture is committed as a
// small PNG, and the gallery manifest is updated.
//
// The user's token is used for these requests only and is never stored.

const OWNER = 'zevrochon-hash';
const REPO = 'ipod-nano-ai-theme-maker';
const BRANCH = 'main';
const RELEASE_TAG = 'themes';

const API = `https://api.github.com/repos/${OWNER}/${REPO}`;

export const GALLERY_URL = `https://${OWNER}.github.io/${REPO}/themes/`;
export const RAW_BASE = `https://raw.githubusercontent.com/${OWNER}/${REPO}/${BRANCH}`;

class PublishError extends Error {
  constructor(message, detail) {
    super(message);
    this.name = 'PublishError';
    this.detail = detail;
  }
}

async function api(path, { method = 'GET', token, body = null, raw = false } = {}) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';

  const response = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }

  if (!response.ok) {
    const detail = data?.message || text?.slice(0, 300) || `HTTP ${response.status}`;
    throw new PublishError(
      response.status === 401 || response.status === 403
        ? `GitHub refused the request (${response.status}). Check that the token is valid and has write access to ${OWNER}/${REPO}.`
        : `GitHub returned an error: ${detail}`,
      data,
    );
  }
  return raw ? text : data;
}

function toBase64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

async function putFile(token, path, bytes, message) {
  let sha;
  try {
    const existing = await api(`/contents/${path}?ref=${BRANCH}`, { token });
    sha = existing.sha;
  } catch {
    sha = undefined; // the file does not exist yet
  }
  const payload = { message, content: toBase64(bytes), branch: BRANCH };
  if (sha) payload.sha = sha;
  return api(`/contents/${path}`, { method: 'PUT', token, body: payload });
}

async function uploadAsset(token, releaseId, name, bytes, contentType, onProgress) {
  const url = `https://uploads.github.com/repos/${OWNER}/${REPO}/releases/${releaseId}/assets?name=${encodeURIComponent(name)}`;
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url, true);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Content-Type', contentType);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try { resolve(JSON.parse(xhr.responseText)); } catch { resolve({}); }
      } else {
        let detail = xhr.responseText?.slice(0, 300);
        try { detail = JSON.parse(xhr.responseText).message; } catch { /* keep text */ }
        reject(new PublishError(`Could not upload the firmware (HTTP ${xhr.status}): ${detail}`));
      }
    };
    xhr.onerror = () => reject(new PublishError('Could not upload the firmware — the request failed.'));
    xhr.send(bytes);
  });
}

async function ensureRelease(token, themeName, description) {
  try {
    const existing = await api(`/releases/tags/${RELEASE_TAG}`, { token });
    return existing;
  } catch {
    return api('/releases', {
      method: 'POST',
      token,
      body: {
        tag_name: RELEASE_TAG,
        name: 'Published themes',
        body: `Finished themes built with the iPod nano AI theme maker.\n\nEach asset in this release is a themed firmware; the gallery lists them with previews.`,
        draft: false,
        prerelease: false,
      },
    });
  }
}

function slugify(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'theme';
}

/**
 * Publish one theme.
 *
 * @param {Object} options
 * @param {string} options.token       GitHub personal access token
 * @param {string} options.name        theme name
 * @param {string} options.author
 * @param {string} options.description
 * @param {Object} options.palette
 * @param {Uint8Array} options.ipsw    the finished firmware
 * @param {string} options.fileName    file name to use for the download
 * @param {Uint8Array} options.previewPng
 * @param {string} options.device
 * @param {(fraction:number)=>void} [options.onProgress]
 * @returns {Promise<{id:string, galleryUrl:string, downloadUrl:string}>}
 */
export async function publishTheme({
  token, name, author, description, palette, ipsw, fileName, previewPng, device, onProgress,
}) {
  if (!token) throw new PublishError('A GitHub token is needed to publish.');
  if (!ipsw) throw new PublishError('There is no finished firmware to publish yet.');
  if (!previewPng) throw new PublishError('There is no preview image to publish yet.');

  const id = `${slugify(name)}-${Date.now().toString(36)}`;
  const assetName = `${id}.ipsw`;

  onProgress?.(0.02);
  const release = await ensureRelease(token, name, description);

  // Replace an asset with the same name if one is already there.
  const existingAsset = (release.assets || []).find((a) => a.name === assetName);
  if (existingAsset) {
    await api(`/releases/assets/${existingAsset.id}`, { method: 'DELETE', token });
    release.assets = (release.assets || []).filter((a) => a.id !== existingAsset.id);
  }

  onProgress?.(0.08);
  const uploaded = await uploadAsset(
    token, release.id, assetName, ipsw, 'application/octet-stream',
    (f) => onProgress?.(0.08 + f * 0.72),
  );

  onProgress?.(0.84);
  const previewPath = `themes/previews/${id}.png`;
  await putFile(token, previewPath, previewPng, `Add preview for ${name}`);

  onProgress?.(0.92);
  const manifest = await readManifest(token);
  const entry = {
    id,
    name: name || 'Untitled theme',
    author: author || 'anonymous',
    description: description || '',
    palette: palette || {},
    device: device || 'nano 7',
    createdAt: new Date().toISOString(),
    preview: `${RAW_BASE}/${previewPath}`,
    ipsw: uploaded?.browser_download_url
      || `https://github.com/${OWNER}/${REPO}/releases/download/${RELEASE_TAG}/${assetName}`,
    ipswName: fileName || assetName,
    size: ipsw.length,
  };
  manifest.unshift(entry);
  await putFile(
    token,
    'data/themes.json',
    new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`),
    `Add ${entry.name} to the theme gallery`,
  );

  onProgress?.(1);
  return { id, galleryUrl: `${GALLERY_URL}#${id}`, downloadUrl: entry.ipsw };
}

async function readManifest(token) {
  try {
    const raw = await api(`/contents/data/themes.json?ref=${BRANCH}`, { token, raw: true });
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Read the gallery manifest. Used by the gallery page; works without a token.
 */
export async function loadManifest() {
  const response = await fetch(`${RAW_BASE}/data/themes.json?cachebust=${Date.now()}`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`Could not load the theme list (HTTP ${response.status}).`);
  const data = await response.json();
  return Array.isArray(data) ? data : [];
}
