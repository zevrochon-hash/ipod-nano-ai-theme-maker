// Theme gallery page.

import { loadManifest } from '/ipod-nano-ai-theme-maker/js/publish.js';

const $ = (id) => document.getElementById(id);

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function formatSize(bytes) {
  if (!bytes) return '';
  if (bytes > 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function formatDate(iso) {
  try {
    return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

function render(manifest) {
  const grid = $('themeGrid');
  grid.innerHTML = '';
  if (!manifest.length) {
    $('emptyBox').hidden = false;
    return;
  }
  $('emptyBox').hidden = true;

  for (const theme of manifest) {
    const card = document.createElement('article');
    card.className = 'theme-card';
    card.id = theme.id;

    const shot = document.createElement('div');
    shot.className = 'shot';
    if (theme.preview) {
      const img = document.createElement('img');
      img.src = theme.preview;
      img.alt = `Preview of the ${theme.name} theme`;
      img.loading = 'lazy';
      shot.appendChild(img);
    }
    card.appendChild(shot);

    const body = document.createElement('div');
    body.className = 'body';

    const title = document.createElement('h3');
    title.textContent = theme.name;
    body.appendChild(title);

    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = `by ${theme.author || 'anonymous'} · ${theme.device || 'nano 7'} · ${formatDate(theme.createdAt)}`;
    body.appendChild(meta);

    if (theme.description) {
      const desc = document.createElement('p');
      desc.className = 'desc';
      desc.textContent = theme.description;
      body.appendChild(desc);
    }

    const palette = Object.values(theme.palette || {}).filter((c) => /^#[0-9a-f]{6}$/i.test(c));
    if (palette.length) {
      const row = document.createElement('div');
      row.className = 'palette';
      row.innerHTML = palette.map((c) => `<span class="swatch" style="background:${escapeHtml(c)}" title="${escapeHtml(c)}"></span>`).join('');
      body.appendChild(row);
    }

    const actions = document.createElement('div');
    actions.className = 'card-actions';
    if (theme.ipsw) {
      const link = document.createElement('a');
      link.className = 'btn primary';
      link.href = theme.ipsw;
      link.rel = 'noopener';
      link.textContent = 'Download IPSW';
      actions.appendChild(link);
      const size = document.createElement('span');
      size.className = 'tiny dim';
      size.textContent = [formatSize(theme.size), theme.ipswName].filter(Boolean).join(' · ');
      actions.appendChild(size);
    } else if (theme.status === 'failed') {
      const note = document.createElement('span');
      note.className = 'pill warn tiny';
      note.textContent = 'build failed';
      actions.appendChild(note);
    } else {
      const note = document.createElement('span');
      note.className = 'pill warn tiny';
      note.textContent = 'building the IPSW…';
      actions.appendChild(note);
    }

    if (theme.variant) {
      const variant = document.createElement('span');
      variant.className = 'tiny dim';
      variant.textContent = theme.variant === '6g' ? 'nano 6' : `nano 7 · ${theme.variant}`;
      actions.appendChild(variant);
    }
    body.appendChild(actions);

    if (theme.error) {
      const error = document.createElement('p');
      error.className = 'tiny dim';
      error.textContent = theme.error;
      body.appendChild(error);
    }

    card.appendChild(body);
    grid.appendChild(card);
  }
}

async function init() {
  try {
    const manifest = await loadManifest();
    render(manifest);
  } catch (error) {
    const banner = $('statusBanner');
    banner.className = 'banner error show';
    banner.textContent = `Could not load the theme list: ${error.message}`;
    $('themeGrid').innerHTML = '';
    $('emptyBox').hidden = true;
  }
}

init();
