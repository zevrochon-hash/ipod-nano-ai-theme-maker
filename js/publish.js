// Publishing a finished theme to the public gallery.
//
// A browser cannot upload a ~190 MB release asset by itself: the
// uploads.github.com endpoint rejects CORS preflight requests, so the request
// never leaves the page. Instead we use the parts of the GitHub API that do
// allow cross-origin calls:
//
//   1. the browser commits a small "theme patch" (the changed assets as PNGs
//      plus a little metadata) and the gallery preview,
//   2. the browser asks a GitHub Actions workflow to rebuild the firmware,
//   3. the workflow downloads the stock firmware, applies the patch with the
//      very same JavaScript the browser uses, uploads the finished IPSW to the
//      public release and marks the gallery entry as ready.
//
// The user's token is used for these requests only and is never stored.

import { buildPatchArchive } from './rebuild.js';

const OWNER = 'zevrochon-hash';
const REPO = 'ipod-nano-ai-theme-maker';
const BRANCH = 'main';
const RELEASE_TAG = 'themes';
const WORKFLOW_FILE = 'publish-theme.yml';

const API = `https://api.github.com/repos/${OWNER}/${REPO}`;

export const RAW_BASE = `https://raw.githubusercontent.com/${OWNER}/${REPO}/${BRANCH}`;
export const RELEASE_DOWNLOAD_BASE = `https://github.com/${OWNER}/${REPO}/releases/download/${RELEASE_TAG}`;

// The site may be served from github.io or from an account level custom domain,
// so everything that points back at the site is derived from where we are.
function siteRoot() {
  if (typeof location !== 'undefined') {
    return `${location.origin}${location.pathname.replace(/themes(?:\/.*)?$/, '')}`;
  }
  return `https://${OWNER}.github.io/${REPO}/`;
}

/** Link to the public gallery, from either the maker page or the gallery page. */
export function galleryUrl() {
  return `${siteRoot()}themes/`;
}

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

  let response;
  try {
    response = await fetch(`${API}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (error) {
    throw new PublishError('Could not reach GitHub — check your connection and try again.');
  }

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

/**
 * Commit a set of files in one atomic commit using the Git data API. The
 * contents API refuses files larger than a megabyte or so; the blob API is
 * happy with much more, which matters for a patch full of PNGs.
 *
 * @param {string} token
 * @param {Array<{path:string, bytes:Uint8Array}>} files
 * @param {string} message
 */
async function commitFiles(token, files, message) {
  const ref = await api(`/git/ref/heads/${BRANCH}`, { token });
  const headSha = ref.object.sha;
  const head = await api(`/git/commits/${headSha}`, { token });

  const tree = [];
  for (const file of files) {
    const blob = await api('/git/blobs', {
      method: 'POST',
      token,
      body: { content: toBase64(file.bytes), encoding: 'base64' },
    });
    tree.push({ path: file.path, mode: '100644', type: 'blob', sha: blob.sha });
  }

  const newTree = await api('/git/trees', {
    method: 'POST',
    token,
    body: { base_tree: head.tree.sha, tree },
  });
  const commit = await api('/git/commits', {
    method: 'POST',
    token,
    body: { message, tree: newTree.sha, parents: [headSha] },
  });
  await api(`/git/refs/heads/${BRANCH}`, {
    method: 'PATCH',
    token,
    body: { sha: commit.sha, force: false },
  });
  return commit.sha;
}

async function readManifest(token) {
  try {
    const data = await api(`/contents/data/themes.json?ref=${BRANCH}`, { token });
    const base64 = String(data.content || '').replace(/\s+/g, '');
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function slugify(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'theme';
}

function clip(text, max) {
  const value = String(text ?? '');
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/**
 * Build the patch archive: the replacement artwork plus a manifest that tells
 * the workflow which assets to replace and how to rebuild the firmware.
 */
function buildPatch({ id, name, author, description, palette, device, variant, fileName, assets }) {
  return buildPatchArchive(
    {
      id,
      name: clip(name, 80),
      author: clip(author, 40),
      description: clip(description, 400),
      palette: palette || {},
      device,
      variant,
      fileName: clip(fileName, 120),
    },
    assets,
  );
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
 * @param {Uint8Array[]} options.assets  the replacement artwork: { id, width, height, rgba }
 * @param {Uint8Array} options.previewPng
 * @param {number} options.device      6 or 7
 * @param {string} options.variant     '2015', '2012' or '6g'
 * @param {string} options.fileName    file name to use for the download
 * @param {(fraction:number)=>void} [options.onProgress]
 * @returns {Promise<{id:string, galleryUrl:string, downloadUrl:string|null}>}
 */
export async function publishTheme({
  token, name, author, description, palette, assets, previewPng,
  device, variant, fileName, onProgress,
}) {
  if (!token) throw new PublishError('A GitHub token is needed to publish.');
  if (!assets || !assets.length) {
    throw new PublishError('There are no changed assets to publish — edit some artwork first.');
  }
  if (!previewPng) throw new PublishError('There is no preview image to publish yet.');

  const id = `${slugify(name)}-${Date.now().toString(36)}`;
  const patchPath = `themes/patches/${id}.zip`;
  const previewPath = `themes/previews/${id}.png`;

  onProgress?.(0.05);
  const patchZip = buildPatch({
    id, name, author, description, palette, device, variant, fileName, assets,
  });

  onProgress?.(0.25);
  const manifest = await readManifest(token);
  const entry = {
    id,
    name: clip(name || 'Untitled theme', 80),
    author: clip(author || 'anonymous', 40),
    description: clip(description || '', 400),
    palette: palette || {},
    device: device === 6 ? 'nano 6' : 'nano 7',
    variant: variant || '2015',
    createdAt: new Date().toISOString(),
    preview: `${RAW_BASE}/${previewPath}`,
    ipsw: null,
    ipswName: clip(fileName || `${id}.ipsw`, 120),
    size: 0,
    status: 'building',
  };
  manifest.unshift(entry);

  onProgress?.(0.4);
  await commitFiles(
    token,
    [
      { path: patchPath, bytes: patchZip },
      { path: previewPath, bytes: previewPng },
      { path: 'data/themes.json', bytes: new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`) },
    ],
    `Add ${entry.name} to the theme gallery`,
  );

  onProgress?.(0.75);
  try {
    await api(`/actions/workflows/${WORKFLOW_FILE}/dispatches`, {
      method: 'POST',
      token,
      body: {
        ref: BRANCH,
        inputs: {
          id,
          patch: patchPath,
          preview: previewPath,
        },
      },
    });
  } catch (error) {
    throw new PublishError(
      `The theme was saved to the gallery, but the firmware could not be built: ${error.message}`,
    );
  }

  onProgress?.(1);
  return { id, galleryUrl: `${galleryUrl()}#${id}`, downloadUrl: null };
}

/**
 * Read the gallery manifest. Used by the gallery page; works without a token.
 */
export async function loadManifest() {
  const stamp = Date.now();
  const candidates = [
    `${RAW_BASE}/data/themes.json?cachebust=${stamp}`,
    `${siteRoot()}data/themes.json?cachebust=${stamp}`,
  ];
  let lastError = null;
  for (const url of candidates) {
    try {
      const response = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      return Array.isArray(data) ? data : [];
    } catch (error) {
      lastError = error;
    }
  }
  throw new PublishError(`Could not load the theme list (${lastError?.message || 'unknown error'}).`);
}
