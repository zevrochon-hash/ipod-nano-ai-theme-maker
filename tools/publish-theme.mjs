// Rebuild a published theme on GitHub Actions.
//
// The browser cannot upload a ~190 MB release asset (uploads.github.com does
// not allow cross-origin requests), so it commits a small patch archive and
// dispatches this script through a workflow. The script downloads the stock
// firmware, applies the patch with the very same JavaScript the browser uses,
// uploads the finished IPSW to the public release and marks the gallery entry
// as ready.
//
// Inputs come from the workflow as INPUT_* environment variables. The token is
// the automatic GITHUB_TOKEN with `contents: write`.

import { readFile } from 'node:fs/promises';

import { rebuildFirmware, readPatchArchive } from '../js/rebuild.js';
import { WORKFLOW_BASES } from '../js/sources.js';

const OWNER = 'zevrochon-hash';
const REPO = 'ipod-nano-ai-theme-maker';
const BRANCH = 'main';
const RELEASE_TAG = 'themes';
const API = `https://api.github.com/repos/${OWNER}/${REPO}`;

const token = process.env.GH_TOKEN;
if (!token) {
  console.error('GH_TOKEN is not set');
  process.exit(1);
}

const input = {
  id: env('INPUT_ID'),
  patch: env('INPUT_PATCH'),
  preview: env('INPUT_PREVIEW', ''),
};

function env(name, fallback = '') {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

async function api(path, { method = 'GET', body = null, raw = false } = {}) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    Authorization: `Bearer ${token}`,
  };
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
    throw new Error(`GitHub ${method} ${path} -> ${response.status}: ${data?.message || text?.slice(0, 200)}`);
  }
  return raw ? text : data;
}

function toBase64(bytes) {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString('base64');
}

async function download(urls) {
  let lastError;
  for (const url of urls) {
    try {
      console.log(`Downloading ${url}`);
      const response = await fetch(url, { redirect: 'follow' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      console.log(`  ${(bytes.length / 1048576).toFixed(1)} MB`);
      return bytes;
    } catch (error) {
      console.warn(`  download failed: ${error.message}`);
      lastError = error;
    }
  }
  throw lastError;
}

async function readPatch(patchPath) {
  const buffer = await readFile(patchPath);
  const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.length);
  const patch = readPatchArchive(bytes);
  return { bytes, meta: patch.meta };
}

async function ensureRelease() {
  try {
    return await api(`/releases/tags/${RELEASE_TAG}`);
  } catch {
    console.log('Creating the themes release');
    return api('/releases', {
      method: 'POST',
      body: {
        tag_name: RELEASE_TAG,
        name: 'Published themes',
        body: 'Finished themes built with the iPod nano AI theme maker.\n\nEach asset is a themed firmware; the gallery lists them with previews.',
        draft: false,
        prerelease: false,
      },
    });
  }
}

async function uploadAsset(releaseId, assetName, bytes) {
  const existing = (await api(`/releases/${releaseId}/assets?per_page=100`))
    .filter((a) => a.name === assetName);
  for (const asset of existing) {
    console.log(`Removing the old ${asset.name}`);
    await api(`/releases/assets/${asset.id}`, { method: 'DELETE' });
  }

  console.log(`Uploading ${assetName} (${(bytes.length / 1048576).toFixed(1)} MB)`);
  const response = await fetch(
    `https://uploads.github.com/repos/${OWNER}/${REPO}/releases/${releaseId}/assets?name=${encodeURIComponent(assetName)}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: bytes,
    },
  );
  if (!response.ok) {
    throw new Error(`asset upload failed: ${response.status} ${(await response.text()).slice(0, 300)}`);
  }
  return response.json();
}

async function commitFiles(files, message) {
  const ref = await api(`/git/ref/heads/${BRANCH}`);
  const headSha = ref.object.sha;
  const head = await api(`/git/commits/${headSha}`);
  const tree = [];
  for (const file of files) {
    const blob = await api('/git/blobs', {
      method: 'POST',
      body: { content: toBase64(file.bytes), encoding: 'base64' },
    });
    tree.push({ path: file.path, mode: '100644', type: 'blob', sha: blob.sha });
  }
  const newTree = await api('/git/trees', { method: 'POST', body: { base_tree: head.tree.sha, tree } });
  const commit = await api('/git/commits', {
    method: 'POST',
    body: { message, tree: newTree.sha, parents: [headSha] },
  });
  await api(`/git/refs/heads/${BRANCH}`, { method: 'PATCH', body: { sha: commit.sha, force: false } });
  return commit.sha;
}

/** Read/modify/write data/themes.json, retrying if it moved under us. */
async function updateManifest(mutate, message) {
  let lastError;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      let manifest = [];
      let sha = null;
      try {
        const existing = await api(`/contents/data/themes.json?ref=${BRANCH}`);
        sha = existing.sha;
        manifest = JSON.parse(Buffer.from(existing.content, 'base64').toString('utf8'));
        if (!Array.isArray(manifest)) manifest = [];
      } catch (error) {
        if (!/404/.test(error.message)) throw error;
      }
      mutate(manifest);
      const bytes = new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`);
      if (sha) {
        await api('/contents/data/themes.json', {
          method: 'PUT',
          body: { message, content: toBase64(bytes), branch: BRANCH, sha },
        });
      } else {
        await commitFiles([{ path: 'data/themes.json', bytes }], message);
      }
      return;
    } catch (error) {
      lastError = error;
      console.warn(`manifest update failed (attempt ${attempt + 1}): ${error.message}`);
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function markFailed(error) {
  try {
    await updateManifest((manifest) => {
      const entry = manifest.find((e) => e.id === input.id);
      if (entry) {
        entry.status = 'failed';
        entry.error = String(error.message || error).slice(0, 300);
      }
    }, `Mark ${input.id} as failed to build`);
  } catch (secondary) {
    console.error(`could not mark the theme as failed: ${secondary.message}`);
  }
}

async function main() {
  if (!input.id || !input.patch) throw new Error('INPUT_ID and INPUT_PATCH are required');

  const patch = await readPatch(input.patch);
  const meta = patch.meta;
  const variant = meta.variant || (Number(meta.device) === 6 ? '6g' : '2015');
  console.log(`Building "${meta.name || input.id}" (${input.id}) for the nano ${meta.device}, ${variant} variant`);
  console.log(`Patch has ${(meta.assets || []).length} asset(s)`);

  const baseUrls = WORKFLOW_BASES[variant];
  if (!baseUrls) throw new Error(`unknown firmware variant ${variant}`);
  const base = await download(baseUrls);

  console.log('Opening the firmware and applying the patch');
  const { ipsw } = rebuildFirmware(base, patch.bytes);
  console.log(`  ${(ipsw.length / 1048576).toFixed(1)} MB, ${meta.assets?.length || 0} asset(s) patched`);

  const release = await ensureRelease();
  const assetName = `${input.id}.ipsw`;
  const uploaded = await uploadAsset(release.id, assetName, ipsw);
  const downloadUrl = uploaded.browser_download_url
    || `https://github.com/${OWNER}/${REPO}/releases/download/${RELEASE_TAG}/${assetName}`;

  await updateManifest((manifest) => {
    let entry = manifest.find((e) => e.id === input.id);
    if (!entry) {
      entry = { id: input.id, createdAt: new Date().toISOString() };
      manifest.unshift(entry);
    }
    entry.name = meta.name || entry.name || 'Untitled theme';
    entry.author = meta.author || entry.author || 'anonymous';
    entry.description = meta.description || entry.description || '';
    entry.palette = meta.palette || entry.palette || {};
    entry.device = `nano ${meta.device || 7}`;
    entry.variant = variant;
    entry.preview = entry.preview || input.preview;
    entry.ipsw = downloadUrl;
    entry.ipswName = meta.fileName || entry.ipswName || assetName;
    entry.size = ipsw.length;
    entry.status = 'ready';
    entry.builtAt = new Date().toISOString();
    delete entry.error;
  }, `Publish the firmware for ${meta.name || input.id}`);

  console.log(`Done: ${downloadUrl}`);
}

main().catch(async (error) => {
  console.error(error);
  await markFailed(error);
  process.exit(1);
});
