// iPod nano AI theme maker — application logic.

import { ThemeFirmware } from './ipsw/build.js';
import { decodePNG, encodePNG } from './ipsw/png.js';
import { resizeCover } from './ipsw/resample.js';
import { adjustPixels, PRESETS } from './ipsw/recolor.js';
import {
  PROVIDERS, BusyError, ApiError, resolveApiKey, generateText, generateImage,
  parseJsonResponse, loadStoredKeys, storeKey, getDefaultGeminiKey,
} from './ai.js';
import { APP_ICONS, WALLPAPERS_BY_COLOR, DEVICE_SPECS, THEME_GUIDE, categoriseBySize } from './catalog.js';
import { publishTheme, loadManifest } from './publish.js';
import { FIRMWARE_SOURCES, applyVariant, variantLabel } from './sources.js';

const $ = (id) => document.getElementById(id);
const encoder = new TextEncoder();

/* ---------------------------------------------------------------- state */

const state = {
  firmware: null,
  sourceKey: null,
  variant: '2015',
  assets: [],
  filter: 'wallpaper',
  selected: null,
  references: [],
  plan: null,
  exported: null,
  exportedName: null,
  provider: 'local', // 'local', 'gemini', 'openai'
  previewTab: 'home',
  localModel: null,
  localPipeline: null,
};

/* --------------------------------------------------------------- helpers */

function banner(kind, title, body = '') {
  const el = $('statusBanner');
  el.className = `banner ${kind} show`;
  el.innerHTML = `<strong>${escapeHtml(title)}</strong>${body ? escapeHtml(body) : ''}`;
}

function clearBanner() {
  const el = $('statusBanner');
  el.className = 'banner';
  el.innerHTML = '';
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function setBusy(on, message = '') {
  const btn = $('planBtn');
  btn.disabled = on;
  if (on) {
    btn.innerHTML = `<span class="spinner"></span> ${escapeHtml(message || 'Working…')}`;
  } else {
    btn.textContent = 'Create theme plan';
  }
}

function busyBanner(error) {
  const retry = error.retryAfter
    ? ` The limit usually resets in about ${formatDuration(error.retryAfter)}.`
    : ' The free tier limit resets later — try again in a little while.';
  banner('busy', `${PROVIDERS[error.provider]?.label || 'The AI service'} is busy right now`, retry);
}

function formatDuration(seconds) {
  if (seconds < 60) return `${seconds} seconds`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} minutes`;
  const hours = Math.round(seconds / 3600);
  return `${hours} hour${hours === 1 ? '' : 's'}`;
}

function reportError(error, kind = '') {
  if (error instanceof BusyError) {
    busyBanner(error);
  } else if (error instanceof ApiError) {
    banner('error', 'Something went wrong', error.message);
  } else {
    banner('error', 'Something went wrong', error?.message || String(error));
  }
  console.error(error);
}

function setProgress(id, fraction) {
  const bar = $(id);
  if (!bar) return;
  bar.querySelector('i').style.width = `${Math.max(0, Math.min(100, fraction * 100))}%`;
  const progressText = bar.querySelector('.progress-text');
  if (progressText) progressText.textContent = `${Math.round(fraction * 100)}%`;
}

function updateStepProgress(step, complete = false) {
  const indicators = document.querySelectorAll('.step-indicator');
  indicators.forEach((indicator, index) => {
    const stepNum = index + 1;
    indicator.classList.remove('active', 'complete');
    if (stepNum < step || (stepNum === step && complete)) {
      indicator.classList.add('complete');
    } else if (stepNum === step) {
      indicator.classList.add('active');
    }
    // Update connector
    const connector = indicator.nextElementSibling;
    if (connector && connector.classList.contains('step-connector')) {
      connector.classList.toggle('filled', stepNum < step || (stepNum === step && complete));
    }
  });
}

/* ------------------------------------------------------------ Theme toggle */

function initThemeToggle() {
  const toggle = $('themeToggle');
  const html = document.documentElement;
  
  // Load saved preference
  const saved = localStorage.getItem('theme');
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const isDark = saved ? saved === 'dark' : prefersDark;
  
  html.setAttribute('data-theme', isDark ? 'dark' : 'light');
  
  toggle.addEventListener('click', () => {
    const newTheme = html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    html.setAttribute('data-theme', newTheme);
    localStorage.setItem('theme', newTheme);
  });
  
  // Listen for system changes
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
    if (!localStorage.getItem('theme')) {
      html.setAttribute('data-theme', e.matches ? 'dark' : 'light');
    }
  });
}

/* --------------------------------------------------------- Local AI (WebGPU) */

async function initLocalAI() {
  const statusEl = $('localAiStatus');
  const dotEl = $('localAiDot');
  const noteEl = $('localAiNote');
  const modelSelect = $('localModelSelect');
  const stepsSelect = $('localStepsSelect');
  
  // Check WebGPU support
  if (!navigator.gpu) {
    statusEl.textContent = 'WebGPU not available — using free cloud AI';
    statusEl.className = 'local-ai-badge error';
    noteEl.innerHTML = '<strong>WebGPU not supported in this browser.</strong> Automatically switching to <strong>Pollinations (free cloud AI)</strong> for image generation. No API key needed.';
    // Auto-select Pollinations as the provider
    state.provider = 'pollinations';
    updateProviderModels();
    $('cloudProvidersBox').hidden = true; // Hide since we're using the free fallback
    return true; // Successfully configured fallback
  }
  
  try {
    // Dynamically import Transformers.js and Optimum WebGPU
    const { pipeline, env } = await import('https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2');
    env.allowLocalModels = false;
    env.useBrowserCache = true;
    
    statusEl.textContent = 'Loading model…';
    statusEl.className = 'local-ai-badge';
    
    const modelId = modelSelect.value === 'sdxl-turbo' 
      ? 'Xenova/sdxl-turbo' 
      : 'Xenova/stable-diffusion-turbo';
    
    // Try text-to-image pipeline first (for stable diffusion)
    // Fall back to image-to-image if not available
    let pipe;
    try {
      pipe = await pipeline('text-to-image', modelId, {
        device: 'webgpu',
        dtype: 'fp16',
        progress_callback: (progress) => {
          if (progress.status === 'downloading') {
            statusEl.textContent = `Downloading ${Math.round(progress.progress * 100)}%`;
          } else if (progress.status === 'init') {
            statusEl.textContent = 'Initializing…';
          }
        }
      });
    } catch (pipeError) {
      // Fallback: try image-to-image pipeline
      console.warn('text-to-image pipeline failed, trying image-to-image:', pipeError.message);
      pipe = await pipeline('image-to-image', modelId, {
        device: 'webgpu',
        dtype: 'fp16',
        progress_callback: (progress) => {
          if (progress.status === 'downloading') {
            statusEl.textContent = `Downloading ${Math.round(progress.progress * 100)}%`;
          } else if (progress.status === 'init') {
            statusEl.textContent = 'Initializing…';
          }
        }
      });
    }
    state.localPipeline = pipe;
    
    // Warm up with a simple prompt
    await state.localPipeline('a simple test image', { num_inference_steps: 1, guidance_scale: 0.0 });
    
    statusEl.textContent = 'Local AI ready';
    statusEl.className = 'local-ai-badge running';
    dotEl.style.animation = 'pulse 2s infinite';
    noteEl.innerHTML = '<strong>Local AI is ready!</strong> Image generation runs on your GPU via WebGPU. No API key needed, completely free and private. First run downloaded model weights (~200-500MB); subsequent runs are instant.';
    
    // Add pulse animation
    const style = document.createElement('style');
    style.textContent = '@keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }';
    document.head.appendChild(style);
    
    return true;
  } catch (error) {
    console.error('Local AI init failed:', error);
    statusEl.textContent = 'Local AI unavailable';
    statusEl.className = 'local-ai-badge warn';
    noteEl.innerHTML = `<strong>Local AI couldn't start:</strong> ${escapeHtml(error.message)}. 
      <br><br><strong>Don't worry!</strong> You can use cloud AI providers instead:
      <button class="btn primary" style="margin-top:.5rem" onclick="document.getElementById('showCloudProviders').click()">
        Use Cloud AI (Gemini/OpenAI)
      </button>
      <details class="disclosure" style="margin-top:.8rem">
        <summary>Why did local AI fail?</summary>
        <p class="tiny dim">${escapeHtml(error.message)}</p>
      </details>`;
    // Auto-expand cloud providers box
    $('cloudProvidersBox').hidden = false;
    noteEl.hidden = true;
    return false;
  }
}

// Helper to create a blank white image for img2img pipeline
function createBlankImage(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, width, height);
  return canvas;
}

async function generateImageLocal(prompt, options = {}) {
  if (!state.localPipeline) {
    throw new Error('Local AI not initialized');
  }
  
  const steps = Number($('localStepsSelect').value) || 1;
  const guidance = steps === 1 ? 0.0 : 7.5;
  
  // For image-to-image pipeline, we need an initial image
  // Create a blank white image as starting point
  const initImage = options.initImage || createBlankImage(options.width || 512, options.height || 512);
  
  const pipelineOptions = {
    num_inference_steps: steps,
    guidance_scale: guidance,
    width: options.width || 512,
    height: options.height || 512,
  };
  
  // Check if pipeline is image-to-image (needs init image)
  const isImg2Img = state.localPipeline.task === 'image-to-image';
  
  const result = await state.localPipeline(isImg2Img ? initImage : prompt, pipelineOptions);
  
  // Transformers.js returns a canvas or image data
  const imageData = result.images[0];
  
  // Convert to Uint8Array RGBA
  const canvas = document.createElement('canvas');
  canvas.width = imageData.width;
  canvas.height = imageData.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(imageData, 0, 0);
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  
  return {
    mimeType: 'image/png',
    data: data.data
  };
}

/* --------------------------------------------------------- firmware load */

async function fetchWithProgress(url, onProgress, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    if (response.status === 429 || response.status === 503) {
      throw new BusyError('The firmware host is busy right now. Try again shortly.', { provider: 'firmware' });
    }
    throw new Error(`Could not download the firmware (HTTP ${response.status}).`);
  }
  const total = Number(response.headers.get('content-length')) || 0;
  if (!response.body) {
    const buffer = await response.arrayBuffer();
    onProgress?.(1, buffer.byteLength);
    return new Uint8Array(buffer);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    onProgress?.(total ? received / total : 0, received);
  }
  const out = new Uint8Array(received);
  let p = 0;
  for (const c of chunks) { out.set(c, p); p += c.length; }
  return out;
}

let downloadAbortController = null;

async function downloadFirmware() {
  const key = $('stockSelect').value;
  if (!key) {
    banner('info', 'Pick a firmware first', 'Choose one of the options in the list.');
    return;
  }
  const source = FIRMWARE_SOURCES[key];
  clearBanner();

  if (source.externalUrl) {
    banner('info', 'Download the firmware from Apple',
      'Apple\'s server does not allow browsers to read the file directly, so it was sent to your downloads folder. '
      + 'Upload it here once it has finished and you can theme it.');
    window.open(source.externalUrl, '_blank', 'noopener');
    $('ipswDrop').classList.add('over');
    $('ipswDrop').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }

  const btn = $('downloadBtn');
  const cancelBtn = $('cancelDownloadBtn');
  downloadAbortController = new AbortController();
  btn.disabled = true;
  cancelBtn.hidden = false;
  btn.innerHTML = '<span class="spinner"></span> Downloading…';
  try {
    const bytes = await fetchWithProgress(source.url, (fraction) => {
      setProgress('downloadProgress', fraction);
      if (fraction > 0) btn.innerHTML = `<span class="spinner"></span> Downloading ${Math.round(fraction * 100)}%`;
    }, downloadAbortController.signal);
    await loadFirmware(bytes, source);
  } catch (error) {
    if (error.name === 'AbortError') {
      banner('info', 'Download cancelled', 'The firmware download was cancelled.');
    } else {
      reportError(error);
    }
  } finally {
    btn.disabled = false;
    cancelBtn.hidden = true;
    btn.textContent = 'Download & unpack';
    setProgress('downloadProgress', 0);
    downloadAbortController = null;
  }
}

function cancelDownload() {
  if (downloadAbortController) {
    downloadAbortController.abort();
  }
}

async function loadFirmware(bytes, source) {
  const fw = new ThemeFirmware(bytes);

  const variant = source?.variant || (fw.device === 6 ? '6g' : '2015');
  applyVariant(fw, variant);
  state.variant = variant;

  state.firmware = fw;
  state.sourceKey = source?.label || 'uploaded firmware';
  state.selected = null;
  state.exported = null;

  const spec = DEVICE_SPECS[fw.device];
  $('fwStatus').textContent = `${fw.deviceLabel}${fw.build ? ` · ${fw.build}` : ''} · ${variantLabel(variant)}`;
  $('fwStatus').className = 'pill ok';

  const assets = categoriseBySize(fw.assets());
  state.assets = assets;
  state.filter = assets.some((a) => a.kind === 'wallpaper') ? 'wallpaper' : 'icon';

  renderAssetFilters();
  renderAssets();
  renderPreview();
  resetEditor();

  updateStepProgress(1, true); // Step 1 complete
  updateStepProgress(2); // Step 2 active

  banner('ok', 'Firmware ready',
    `${fw.assets().length} assets found in ${fw.deviceLabel}. Pick an asset below to theme it.`);
}

async function handleUpload(file) {
  if (!file) return;
  clearBanner();
  const btn = $('downloadBtn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Unpacking…';
  try {
    const buffer = await file.arrayBuffer();
    await loadFirmware(new Uint8Array(buffer), { label: file.name });
  } catch (error) {
    reportError(error);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Download & unpack';
  }
}

/* ------------------------------------------------------------ asset grid */

function renderAssetFilters() {
  const counts = new Map();
  for (const asset of state.assets) {
    counts.set(asset.kind, (counts.get(asset.kind) || 0) + 1);
  }
  const labels = { wallpaper: 'Wallpapers', preview: 'Previews', icon: 'Icons', other: 'Other' };
  const order = ['wallpaper', 'icon', 'preview', 'other'];
  $('assetFilters').innerHTML = order
    .filter((kind) => counts.has(kind))
    .map((kind) => `<button class="chip ${state.filter === kind ? 'active' : ''}" data-kind="${kind}">
      ${labels[kind]} <span class="dim">(${counts.get(kind)})</span></button>`)
    .join('');
}

function renderAssets() {
  const grid = $('assetGrid');
  const emptyState = $('assetEmptyState');
  const list = state.assets.filter((a) => a.kind === state.filter);
  grid.innerHTML = '';
  
  // Show/hide empty state based on whether we have a firmware loaded
  const hasFirmware = !!state.firmware;
  if (emptyState) {
    emptyState.hidden = hasFirmware;
  }
  
  if (!list.length) {
    if (hasFirmware) {
      grid.innerHTML = '<p class="dim tiny" style="grid-column: 1 / -1; text-align: center; padding: 2rem;">No assets of this kind in this firmware.</p>';
    }
    return;
  }

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      drawThumb(entry.target);
    }
  }, { root: grid, rootMargin: '200px' });

  for (const asset of list) {
    const figure = document.createElement('div');
    figure.className = 'asset';
    figure.dataset.id = asset.id;
    figure.tabIndex = 0; // Keyboard focusable
    figure.setAttribute('role', 'listitem');
    figure.setAttribute('aria-label', `${asset.label}, ${asset.width}×${asset.height}`);
    if (state.selected === asset.id) {
      figure.classList.add('selected');
      figure.setAttribute('aria-selected', 'true');
    }
    if (state.firmware?.db.hasOverride(asset.id)) figure.classList.add('modified');
    const canvas = document.createElement('canvas');
    canvas.width = 72;
    canvas.height = Math.max(1, Math.round((asset.height / asset.width) * 72));
    canvas.setAttribute('aria-hidden', 'true');
    figure.appendChild(canvas);
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = asset.label;
    figure.appendChild(name);
    const id = document.createElement('div');
    id.className = 'id';
    id.textContent = `${asset.id}`;
    figure.appendChild(id);
    
    const handleSelect = () => selectAsset(asset.id);
    figure.addEventListener('click', handleSelect);
    figure.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        handleSelect();
      }
    });
    
    grid.appendChild(figure);
    observer.observe(figure);
  }
}

function drawThumb(figure) {
  const canvas = figure.querySelector('canvas');
  const id = Number(figure.dataset.id);
  const asset = state.assets.find((a) => a.id === id);
  if (!asset || !state.firmware) return;
  try {
    const image = state.firmware.getImage(id);
    const scale = canvas.width / image.width;
    const ctx = canvas.getContext('2d');
    const imageData = ctx.createImageData(canvas.width, canvas.height);
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        const sx = Math.min(image.width - 1, Math.floor(x / scale));
        const sy = Math.min(image.height - 1, Math.floor(y / scale));
        const s = (sy * image.width + sx) * 4;
        const d = (y * canvas.width + x) * 4;
        imageData.data[d] = image.rgba[s];
        imageData.data[d + 1] = image.rgba[s + 1];
        imageData.data[d + 2] = image.rgba[s + 2];
        imageData.data[d + 3] = image.rgba[s + 3];
      }
    }
    ctx.putImageData(imageData, 0, 0);
  } catch (error) {
    console.warn('could not draw thumbnail', error);
  }
}

/* --------------------------------------------------------------- preview */

function wallpaperAssetId() {
  const changed = state.assets.find((a) => a.kind === 'wallpaper' && state.firmware?.db.hasOverride(a.id));
  if (changed) return changed.id;
  const first = state.assets.find((a) => a.kind === 'wallpaper');
  return first ? first.id : null;
}

function renderPreview() {
  const screen = $('ipodScreen');
  const page = $('ipodPage');
  const indicator = $('pageIndicator');
  if (!state.firmware) {
    screen.style.backgroundImage = '';
    page.innerHTML = '';
    indicator.innerHTML = '';
    return;
  }

  const wallpaperId = wallpaperAssetId();
  if (wallpaperId) {
    const image = state.firmware.getImage(wallpaperId);
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    const data = ctx.createImageData(image.width, image.height);
    data.data.set(image.rgba);
    ctx.putImageData(data, 0, 0);
    screen.style.backgroundImage = `url(${canvas.toDataURL('image/png')})`;
  }

  const iconIds = APP_ICONS
    .map((icon) => icon.id)
    .filter((id) => state.firmware.db.info(id));
  
  // Calculate pages (4 icons per page, 2 columns x 2 rows on nano 7, but we show all as swipeable)
  const iconsPerPage = 8; // 4 columns x 2 rows
  const numPages = Math.ceil(iconIds.length / iconsPerPage);
  
  page.innerHTML = '';
  indicator.innerHTML = '';
  
  // Make page swipeable if multiple pages
  if (numPages > 1) {
    page.classList.add('swipeable');
  } else {
    page.classList.remove('swipeable');
  }
  
  for (let pageIdx = 0; pageIdx < numPages; pageIdx++) {
    const pageIcons = iconIds.slice(pageIdx * iconsPerPage, (pageIdx + 1) * iconsPerPage);
    const pageDiv = document.createElement('div');
    pageDiv.className = 'ipod-page-content';
    pageDiv.style.cssText = 'display: flex; flex-direction: column; flex: 1;';
    
    // Two rows of 4
    for (let row = 0; row < 2; row++) {
      const rowDiv = document.createElement('div');
      rowDiv.style.cssText = 'display: flex; justify-content: center; gap: 8px; flex: 1;';
      for (let col = 0; col < 4; col++) {
        const idx = row * 4 + col;
        if (idx >= pageIcons.length) break;
        const id = pageIcons[idx];
        const icon = APP_ICONS.find((i) => i.id === id);
        const wrap = document.createElement('div');
        wrap.className = 'ipod-app';
        const canvas = document.createElement('canvas');
        const image = state.firmware.getImage(id);
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext('2d');
        const data = ctx.createImageData(image.width, image.height);
        data.data.set(image.rgba);
        ctx.putImageData(data, 0, 0);
        wrap.appendChild(canvas);
        const label = document.createElement('span');
        label.textContent = icon.name;
        wrap.appendChild(label);
        rowDiv.appendChild(wrap);
      }
      pageDiv.appendChild(rowDiv);
    }
    page.appendChild(pageDiv);
    
    // Page indicator dot
    const dot = document.createElement('div');
    dot.className = `page-dot ${pageIdx === 0 ? 'active' : ''}`;
    dot.dataset.page = pageIdx;
    dot.addEventListener('click', () => scrollToPage(pageIdx));
    indicator.appendChild(dot);
  }
  
  // Scroll listener for page indicator
  page.addEventListener('scroll', updatePageIndicator, { passive: true });
}

function scrollToPage(pageIdx) {
  const page = $('ipodPage');
  if (page.classList.contains('swipeable')) {
    const pageWidth = page.clientWidth;
    page.scrollTo({ left: pageIdx * pageWidth, behavior: 'smooth' });
  }
}

function updatePageIndicator() {
  const page = $('ipodPage');
  if (!page.classList.contains('swipeable')) return;
  const pageWidth = page.clientWidth;
  if (pageWidth === 0) return;
  const currentPage = Math.round(page.scrollLeft / pageWidth);
  document.querySelectorAll('.page-dot').forEach((dot, i) => {
    dot.classList.toggle('active', i === currentPage);
  });
}

/* ---------------------------------------------------------------- editor */

function selectAsset(id) {
  state.selected = id;
  const asset = state.assets.find((a) => a.id === id);
  if (!asset) return;
  document.querySelectorAll('.asset').forEach((el) => {
    el.classList.toggle('selected', Number(el.dataset.id) === id);
  });
  const info = state.firmware.db.info(id);
  $('editorBox').hidden = false;
  $('editorTitle').textContent = assetName(asset);
  $('editorMeta').textContent = `id ${id} · ${asset.width}×${asset.height} · format 0x${info.format.toString(16).padStart(4, '0')}`
    + (info.format === 0x0064 ? ' (max 255 colours)' : info.format === 0x0065 ? ' (max 65535 colours)' : '');

  const canvas = $('editorCanvas');
  const image = state.firmware.getImage(id);
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d');
  const data = ctx.createImageData(image.width, image.height);
  data.data.set(image.rgba);
  ctx.putImageData(data, 0, 0);
  canvas.style.maxWidth = '100%';
  canvas.style.height = 'auto';
  canvas.style.width = `${Math.min(280, image.width)}px`;

  if (state.plan?.assetPrompts?.[id]) {
    $('assetPrompt').value = state.plan.assetPrompts[id];
  }
  $('editorBox').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function assetName(asset) {
  const icon = APP_ICONS.find((i) => i.id === asset.id);
  if (icon) return `${icon.name} icon`;
  if (asset.kind === 'wallpaper') return 'Wallpaper';
  if (asset.kind === 'preview') return 'Wallpaper preview';
  return 'Asset';
}

function resetEditor() {
  $('editorBox').hidden = true;
  state.selected = null;
  $('assetPrompt').value = '';
  $('hueShift').value = 0;
  $('saturation').value = 1;
  $('lightness').value = 1;
}

/* ------------------------------------------------------------- AI: plan */

async function currentApiKey() {
  const typed = $('apiKeyInput').value.trim();
  return resolveApiKey(state.provider, typed);
}

async function createPlan() {
  const idea = $('ideaInput').value.trim();
  if (!idea) {
    banner('info', 'Describe your theme first', 'Tell the AI what the theme should look like.');
    $('ideaInput').focus();
    return;
  }
  clearBanner();
  setBusy(true, 'Thinking…');
  try {
    const key = await currentApiKey();
    const model = $('textModelSelect').value;
    const spec = DEVICE_SPECS[state.firmware?.device || 7];
    const prompt = buildPlanPrompt(idea, spec);
    const raw = await generateText({
      provider: state.provider,
      key,
      model,
      system: THEME_GUIDE,
      prompt,
      referenceImages: state.references,
    });
    const plan = parseJsonResponse(raw);
    state.plan = normalisePlan(plan, spec);
    renderPlan();
    banner('ok', 'Theme plan ready', 'Review the prompts, then generate the artwork for each asset.');
  } catch (error) {
    reportError(error);
  } finally {
    setBusy(false);
  }
}

function buildPlanPrompt(idea, spec) {
  const slots = Object.entries(WALLPAPERS_BY_COLOR).map(([color, patterns]) => ({
    color,
    patterns: Object.entries(patterns).map(([name, v]) => ({
      pattern: name,
      fullResId: v.id,
      previewId: v.previewId,
      format: `0x${v.format.toString(16)}`,
    })),
  }));
  const icons = APP_ICONS.map((i) => ({ id: i.id, name: i.name }));

  return `Create an iPod nano theme based on this idea:

"""
${idea}
"""

The device is a ${spec.label}. Its screen is ${spec.wallpaper.width} x ${spec.wallpaper.height} pixels.
Wallpaper assets available (full resolution id + the matching settings preview id):
${JSON.stringify(slots, null, 1)}

App icon assets available (all ${spec.icon.width} x ${spec.icon.height} pixels):
${JSON.stringify(icons)}

Answer with JSON only, using exactly this shape:

{
  "name": "short theme name",
  "summary": "one or two sentences describing the theme",
  "palette": {
    "background": "#rrggbb",
    "primary": "#rrggbb",
    "secondary": "#rrggbb",
    "accent": "#rrggbb"
  },
  "wallpaper": {
    "assetId": <one of the full resolution wallpaper ids above>,
    "previewId": <the matching preview id>,
    "prompt": "a detailed image prompt for the wallpaper, describing composition, palette, lighting and texture. No text, no logos."
  },
  "icons": [
    { "assetId": <one of the icon ids above>, "name": "<icon name>", "prompt": "a detailed image prompt for this icon. Simple, bold, readable at 112 x 112 pixels. No text." }
  ]
}

Pick the wallpaper slot and the icons that fit the idea best. Aim for three to six icons.`;
}

function normalisePlan(plan, spec) {
  const out = {
    name: plan.name || 'Untitled theme',
    summary: plan.summary || '',
    palette: plan.palette || {},
    wallpaper: plan.wallpaper || {},
    assetPrompts: {},
  };
  if (out.wallpaper.assetId && out.wallpaper.prompt) {
    out.assetPrompts[Number(out.wallpaper.assetId)] = out.wallpaper.prompt;
    if (out.wallpaper.previewId) {
      out.assetPrompts[Number(out.wallpaper.previewId)] =
        `${out.wallpaper.prompt} (the same artwork, shown smaller in the wallpaper picker)`;
    }
  }
  for (const icon of plan.icons || []) {
    if (icon.assetId && icon.prompt) out.assetPrompts[Number(icon.assetId)] = icon.prompt;
  }
  return out;
}

function renderPlan() {
  const plan = state.plan;
  $('planBox').hidden = false;
  $('planName').textContent = plan.name;
  $('planSummary').textContent = plan.summary;
  $('planPalette').innerHTML = Object.values(plan.palette)
    .filter((c) => /^#[0-9a-f]{6}$/i.test(c || ''))
    .map((c) => `<span class="swatch" style="background:${c}" title="${c}"></span>`)
    .join('');
  $('planWallpaperPrompt').textContent = plan.wallpaper.prompt || '—';
  $('planIconPrompts').innerHTML = Object.entries(plan.assetPrompts)
    .filter(([id]) => Number(id) !== Number(plan.wallpaper.assetId))
    .map(([id, prompt]) => {
      const asset = state.assets.find((a) => a.id === Number(id));
      const icon = APP_ICONS.find((i) => i.id === Number(id));
      return `<li><strong>${escapeHtml(icon?.name || asset?.label || id)}</strong> — ${escapeHtml(prompt)}</li>`;
    })
    .join('');
  $('planAgainBtn').hidden = false;

  const first = Object.keys(plan.assetPrompts)[0];
  if (first && !state.selected) selectAsset(Number(first));
  
  updateStepProgress(3, true); // Step 3 complete
  updateStepProgress(4); // Step 4 active
}

/* --------------------------------------------------------- AI: artwork */

async function generateTheme() {
  if (!state.firmware || !state.plan) {
    banner('info', 'Create a theme plan first', 'Describe your idea in step 3, then generate the artwork.');
    return;
  }
  const entries = Object.entries(state.plan.assetPrompts)
    .map(([id, prompt]) => ({ id: Number(id), prompt }))
    .filter(({ id }) => state.firmware.db.info(id));
  if (!entries.length) {
    banner('info', 'Nothing to generate', 'The plan did not name any assets. Try a different plan.');
    return;
  }

  clearBanner();
  const btn = $('generateThemeBtn');
  btn.disabled = true;
  setProgress('generateThemeProgress', 0);
  let done = 0;
  let lastId = null;
  try {
    for (const [index, item] of entries.entries()) {
      const info = state.firmware.db.info(item.id);
      if (!info) continue;
      btn.innerHTML = `<span class="spinner"></span> Generating ${index + 1} of ${entries.length}`;
      
      let result;
      if (state.provider === 'local') {
        // Generate at target size or slightly larger for quality
        const targetWidth = Math.max(info.width, 256);
        const targetHeight = Math.max(info.height, 256);
        result = await generateImageLocal(item.prompt, { width: targetWidth, height: targetHeight });
      } else {
        const key = await currentApiKey();
        const model = $('imageModelSelect').value;
        if (!model) throw new ApiError('This provider cannot generate images. Choose Gemini or OpenAI.', { provider: state.provider });
        result = await generateImage({
          provider: state.provider,
          key,
          model,
          prompt: item.prompt,
          referenceImages: state.references,
        });
      }
      
      const decoded = decodePNG(result.data);
      const scaled = resizeCover(decoded.rgba, decoded.width, decoded.height, info.width, info.height);
      state.firmware.setImage(item.id, scaled, info.width, info.height);
      afterAssetChanged(item.id);
      lastId = item.id;
      done++;
      setProgress('generateThemeProgress', done / entries.length);
    }

    banner('ok', 'Theme generated',
      `Drew ${done} pieces of artwork. Review them in step 4, tweak anything you like, then build the firmware.`);
  } catch (error) {
    if (done) {
      banner('error', 'Generation stopped', `${done} of ${entries.length} images were drawn: ${error.message}`);
      console.error(error);
    } else {
      reportError(error, 'image');
    }
  } finally {
    btn.disabled = false;
    btn.textContent = 'Generate all the artwork';
    if (lastId !== null) selectAsset(lastId);
  }
}

async function generateAsset() {
  if (!state.firmware || !state.selected) return;
  const asset = state.assets.find((a) => a.id === state.selected);
  const prompt = $('assetPrompt').value.trim();
  if (!prompt) {
    banner('info', 'Write a prompt first', 'Describe the artwork you want for this asset.');
    return;
  }
  clearBanner();
  const btn = $('assetGenerateBtn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Generating…';
  try {
    let result;
    if (state.provider === 'local') {
      const targetWidth = Math.max(asset.width, 256);
      const targetHeight = Math.max(asset.height, 256);
      result = await generateImageLocal(prompt, { width: targetWidth, height: targetHeight });
    } else {
      const key = await currentApiKey();
      const model = $('imageModelSelect').value;
      if (!model) throw new ApiError('This provider cannot generate images. Choose Gemini or OpenAI.', { provider: state.provider });
      result = await generateImage({
        provider: state.provider,
        key,
        model,
        prompt,
        referenceImages: state.references,
      });
    }
    const decoded = decodePNG(result.data);
    const scaled = resizeCover(decoded.rgba, decoded.width, decoded.height, asset.width, asset.height);
    state.firmware.setImage(asset.id, scaled, asset.width, asset.height);
    afterAssetChanged(asset.id);
    banner('ok', 'Artwork generated', `The ${assetName(asset).toLowerCase()} was replaced.`);
  } catch (error) {
    reportError(error, 'image');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Generate with AI';
  }
}

async function uploadAsset(file) {
  if (!file || !state.firmware || !state.selected) return;
  const asset = state.assets.find((a) => a.id === state.selected);
  try {
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const decoded = decodePNG(bytes);
    const scaled = resizeCover(decoded.rgba, decoded.width, decoded.height, asset.width, asset.height);
    state.firmware.setImage(asset.id, scaled, asset.width, asset.height);
    afterAssetChanged(asset.id);
    banner('ok', 'Image applied', `Your image was resized to ${asset.width}×${asset.height} and applied.`);
  } catch (error) {
    reportError(error);
  }
}

function afterAssetChanged(id) {
  const figure = document.querySelector(`.asset[data-id="${id}"]`);
  if (figure) {
    figure.classList.add('modified');
    drawThumb(figure);
  }
  updateModifiedCount();
  renderPreview();
  
  // Update step progress on first modification
  if (state.firmware?.modifiedCount === 1) {
    updateStepProgress(4, true); // Step 4 complete
    updateStepProgress(5); // Step 5 active
  }
  
  if (state.selected === id) {
    const canvas = $('editorCanvas');
    const image = state.firmware.getImage(id);
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    const data = ctx.createImageData(image.width, image.height);
    data.data.set(image.rgba);
    ctx.putImageData(data, 0, 0);
  }
}

function updateModifiedCount() {
  const count = state.firmware?.modifiedCount || 0;
  $('modifiedCount').textContent = `${count} changed`;
  $('modifiedCount').className = count ? 'pill ok' : 'pill';
}

/* -------------------------------------------------------------- recolour */

function renderPresets() {
  $('presetRow').innerHTML = PRESETS.map((p) => (
    `<button class="small" data-preset="${p.id}">${escapeHtml(p.label)}</button>`
  )).join('');
}

function applyPreset(id) {
  const preset = PRESETS.find((p) => p.id === id);
  if (!preset) return;
  $('hueShift').value = preset.options.hueShift || 0;
  $('saturation').value = preset.options.saturation ?? 1;
  $('lightness').value = preset.options.lightness ?? 1;
  applyRecolor(preset.options);
}

function applyRecolor(extra = {}) {
  if (!state.firmware || !state.selected) return;
  const options = {
    hueShift: Number($('hueShift').value),
    saturation: Number($('saturation').value),
    lightness: Number($('lightness').value),
    ...extra,
  };
  try {
    state.firmware.recolor(state.selected, options);
    afterAssetChanged(state.selected);
    banner('ok', 'Recolour applied', 'The asset was recoloured. Undo by reloading the firmware.');
  } catch (error) {
    reportError(error);
  }
}

/* ---------------------------------------------------------------- export */

async function exportFirmware() {
  if (!state.firmware) {
    banner('info', 'Load a firmware first', 'Choose or upload a firmware before building.');
    return;
  }
  clearBanner();
  const btn = $('exportBtn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Building…';
  setProgress('exportProgress', 0.1);
  await new Promise((r) => setTimeout(r, 30));
  try {
    const bytes = state.firmware.export();
    state.exported = bytes;
    state.exportedName = exportFileName();
    setProgress('exportProgress', 1);
    btn.hidden = true;
    $('downloadBtn2').hidden = false;
    $('publishBox').hidden = false;
    $('exportHint').textContent = 'Your themed firmware is ready.';
    updateStepProgress(5, true); // Step 5 complete
    banner('ok', 'Themed IPSW built', `${(bytes.length / 1048576).toFixed(1)} MB — download it or publish it below.`);
  } catch (error) {
    reportError(error);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Build themed IPSW';
  }
}

function exportFileName() {
  const device = state.firmware?.device === 6 ? '6' : '7';
  const slug = (state.plan?.name || 'theme').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'theme';
  if (device === '6') return `iPod_1.2_36B10147_${slug}_repack.ipsw`;
  const year = state.sourceKey?.includes('2012') ? '2012' : '2015';
  return `iPod_1.1.2_39A10023_${year}_${slug}_repack.ipsw`;
}

function downloadExported() {
  if (!state.exported) return;
  const blob = new Blob([state.exported], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = state.exportedName || 'theme.ipsw';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/* --------------------------------------------------------------- publish */

async function doPublish() {
  const token = $('githubToken').value.trim();
  const name = $('publishName').value.trim() || state.plan?.name || 'Untitled theme';
  const author = $('publishAuthor').value.trim() || 'anonymous';
  const status = $('publishStatus');
  status.className = 'banner show info';
  status.textContent = 'Publishing…';

  const assets = [...(state.firmware?.db.overrides || new Map())].map(([id, override]) => ({
    id,
    width: override.width,
    height: override.height,
    rgba: override.rgba,
  }));
  if (!assets.length) {
    status.className = 'banner show error';
    status.textContent = 'Nothing has been themed yet — change at least one asset before publishing.';
    return;
  }

  try {
    const preview = renderGalleryPreview();
    const result = await publishTheme({
      token,
      name,
      author,
      description: state.plan?.summary || '',
      palette: state.plan?.palette || {},
      assets,
      previewPng: preview,
      device: state.firmware?.device === 6 ? 6 : 7,
      variant: state.variant,
      fileName: state.exportedName || exportFileName(),
    });
    status.className = 'banner show ok';
    status.innerHTML = `Saved to the gallery: <a href="${result.galleryUrl}" target="_blank" rel="noopener">${escapeHtml(name)}</a>. `
      + 'The IPSW is being built by GitHub Actions and will appear on that page in a minute or two.';
    $('publishYes').disabled = true;
    $('publishNo').disabled = true;
  } catch (error) {
    status.className = 'banner show error';
    status.textContent = error.message || 'Publishing failed.';
  }
}

/* ------------------------------------------------------------ home gallery */

const LATEST_LIMIT = 8;

async function loadLatestThemes() {
  const grid = $('latestThemes');
  if (!grid) return;
  try {
    const manifest = await loadManifest();
    const themes = manifest
      .filter((theme) => theme.status !== 'failed' && theme.preview)
      .slice(0, LATEST_LIMIT);
    if (!themes.length) {
      grid.innerHTML = '<p class="dim tiny">No themes have been published yet — yours could be the first.</p>';
      return;
    }
    grid.innerHTML = '';
    for (const theme of themes) {
      const card = document.createElement('a');
      card.className = 'theme-card';
      card.href = `themes/#${encodeURIComponent(theme.id)}`;
      const ready = theme.status === 'ready';
      card.innerHTML = `
        <div class="shot"><img src="${escapeHtml(theme.preview)}" alt="${escapeHtml(theme.name)}" loading="lazy"></div>
        <div class="body">
          <h3>${escapeHtml(theme.name)}</h3>
          <div class="meta">by ${escapeHtml(theme.author || 'anonymous')} · ${escapeHtml(theme.device || 'nano 7')}</div>
          ${ready ? '' : '<span class="pill warn tiny">building…</span>'}
        </div>`;
      grid.appendChild(card);
    }
  } catch (error) {
    grid.innerHTML = `<p class="dim tiny">The gallery could not be loaded right now (${escapeHtml(error.message)}).</p>`;
  }
}

/** Render a picture of the theme for the gallery. */
function renderGalleryPreview() {
  const width = 240;
  const height = state.firmware?.device === 6 ? 240 : 432;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  const wallpaperId = wallpaperAssetId();
  if (wallpaperId) {
    const image = state.firmware.getImage(wallpaperId);
    const scaled = resizeCover(image.rgba, image.width, image.height, width, height);
    const data = ctx.createImageData(width, height);
    data.data.set(scaled);
    ctx.putImageData(data, 0, 0);
  } else {
    ctx.fillStyle = '#111';
    ctx.fillRect(0, 0, width, height);
  }

  const iconSize = state.firmware?.device === 6 ? 48 : 56;
  const cols = 4;
  const gap = 4;
  const top = height - 150;
  ctx.font = 'bold 10px sans-serif';
  ctx.textAlign = 'center';
  let index = 0;
  for (const icon of APP_ICONS) {
    if (!state.firmware?.db.info(icon.id)) continue;
    const col = index % cols;
    const row = Math.floor(index / cols);
    const x = col * (iconSize + gap) + gap;
    const y = top + row * (iconSize + gap + 12);
    if (y + iconSize > height) break;
    const image = state.firmware.getImage(icon.id);
    const scaled = resizeCover(image.rgba, image.width, image.height, iconSize, iconSize);
    const tmp = document.createElement('canvas');
    tmp.width = iconSize;
    tmp.height = iconSize;
    tmp.getContext('2d').putImageData(new ImageData(scaled, iconSize, iconSize), 0, 0);
    ctx.drawImage(tmp, x, y);
    ctx.fillStyle = 'rgba(0,0,0,.65)';
    ctx.fillText(icon.name, x + iconSize / 2, y + iconSize + 9);
    index++;
  }

  return encodePNG(width, height, ctx.getImageData(0, 0, width, height).data);
}

/* ------------------------------------------------------------ references */

function addReferences(files) {
  for (const file of files) {
    if (!file.type.startsWith('image/')) continue;
    const reader = new FileReader();
    reader.onload = async () => {
      const bytes = new Uint8Array(await new Blob([reader.result]).arrayBuffer());
      state.references.push({ name: file.name, mimeType: file.type || 'image/png', data: bytes });
      renderReferences();
    };
    reader.readAsDataURL(file);
  }
}

function renderReferences() {
  $('refGrid').innerHTML = state.references.map((ref, i) => `
    <figure>
      <img src="data:${ref.mimeType};base64,${bytesToB64(ref.data)}" alt="${escapeHtml(ref.name)}">
      <button type="button" data-index="${i}" title="Remove">×</button>
    </figure>`).join('');
}

/* ---------------------------------------------------------------- setup */

function updateProviderModels() {
  const provider = PROVIDERS[state.provider];
  if (!provider) return;
  $('textModelSelect').innerHTML = provider.textModels
    .map((m) => `<option value="${m}" ${m === provider.defaultTextModel ? 'selected' : ''}>${m}</option>`)
    .join('');
  $('imageModelSelect').innerHTML = provider.imageModels.length
    ? provider.imageModels.map((m) => `<option value="${m}" ${m === provider.defaultImageModel ? 'selected' : ''}>${m}</option>`).join('')
    : '<option value="">not supported by this provider</option>';
  $('imageModelSelect').disabled = !provider.imageModels.length;
}

function bytesToB64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

function setupDropZone(zone, input, handler) {
  zone.addEventListener('click', () => input.click());
  zone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); }
  });
  input.addEventListener('change', () => {
    handler([...input.files]);
    input.value = '';
  });
  ['dragenter', 'dragover'].forEach((type) => zone.addEventListener(type, (e) => {
    e.preventDefault();
    zone.classList.add('over');
  }));
  ['dragleave', 'drop'].forEach((type) => zone.addEventListener(type, (e) => {
    e.preventDefault();
    zone.classList.remove('over');
  }));
  zone.addEventListener('drop', (e) => {
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) handler(files);
  });
}

async function init() {
  initThemeToggle();
  renderPresets();
  
  // Initialize local AI
  const localReady = await initLocalAI();
  if (localReady) {
    state.provider = 'local';
  } else {
    // Fall back to cloud providers
    updateProviderModels();
  }

  // Cloud provider toggle
  $('showCloudProviders')?.addEventListener('click', (e) => {
    e.preventDefault();
    $('cloudProvidersBox').hidden = false;
    updateProviderModels();
  });

  // Provider + key handling for cloud
  $('providerSelect').addEventListener('change', async () => {
    state.provider = $('providerSelect').value;
    updateProviderModels();
    const stored = loadStoredKeys();
    $('apiKeyInput').value = stored[state.provider] || '';
    // Hide API key input for pollinations (no key needed)
    const apiKeyField = $('apiKeyInput').closest('.field');
    if (apiKeyField) {
      apiKeyField.style.display = state.provider === 'pollinations' ? 'none' : '';
    }
    await refreshKeyStatus();
  });

  $('rememberKey').addEventListener('change', () => {
    storeKey(state.provider, $('apiKeyInput').value.trim(), $('rememberKey').checked);
  });

  const stored = loadStoredKeys();
  if (stored.gemini) $('apiKeyInput').value = stored.gemini;
  if (stored.openai) $('apiKeyInput').value = stored.openai;
  if (stored.anthropic) $('apiKeyInput').value = stored.anthropic;
  $('rememberKey').checked = !!(stored[state.provider]);
  await refreshKeyStatus();

  // Hide API key field for pollinations initially
  const apiKeyField = $('apiKeyInput').closest('.field');
  if (apiKeyField) {
    apiKeyField.style.display = state.provider === 'pollinations' ? 'none' : '';
  }

  updateStepProgress(2, true); // Step 2 complete
  updateStepProgress(3); // Step 3 active

  // Firmware
  $('downloadBtn').addEventListener('click', downloadFirmware);
  $('cancelDownloadBtn')?.addEventListener('click', cancelDownload);
  $('generateThemeBtn')?.addEventListener('click', generateTheme);
  setupDropZone($('ipswDrop'), $('ipswInput'), (files) => handleUpload(files[0]));

  // Theme plan
  $('planBtn').addEventListener('click', createPlan);
  $('planAgainBtn').addEventListener('click', createPlan);
  setupDropZone($('refDrop'), $('refInput'), addReferences);
  $('refGrid').addEventListener('click', (e) => {
    const button = e.target.closest('button[data-index]');
    if (!button) return;
    state.references.splice(Number(button.dataset.index), 1);
    renderReferences();
  });

  // Asset editor
  $('assetFilters').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    state.filter = chip.dataset.kind;
    renderAssetFilters();
    renderAssets();
  });
  $('editorClose').addEventListener('click', resetEditor);
  $('assetGenerateBtn').addEventListener('click', generateAsset);
  $('assetUpload').addEventListener('change', (e) => {
    uploadAsset(e.target.files[0]);
    e.target.value = '';
  });
  $('presetRow').addEventListener('click', (e) => {
    const button = e.target.closest('button[data-preset]');
    if (button) applyPreset(button.dataset.preset);
  });
  $('recolorApplyBtn').addEventListener('click', () => applyRecolor());

  // Export + publish
  $('exportBtn').addEventListener('click', exportFirmware);
  $('downloadBtn2').addEventListener('click', downloadExported);
  $('publishYes').addEventListener('click', doPublish);
  $('publishNo').addEventListener('click', () => {
    $('publishBox').hidden = true;
  });

  // Local model change
  $('localModelSelect')?.addEventListener('change', async () => {
    state.localPipeline = null;
    const statusEl = $('localAiStatus');
    statusEl.textContent = 'Loading model…';
    statusEl.className = 'local-ai-badge';
    await initLocalAI();
  });

  // Keep the clock in the preview ticking
  const tick = () => {
    const now = new Date();
    let hours = now.getHours() % 12;
    if (!hours) hours = 12;
    $('ipodClock').textContent = `${hours}:${String(now.getMinutes()).padStart(2, '0')}`;
  };
  tick();
  setInterval(tick, 20000);

  // Latest published themes
  loadLatestThemes();
  
  // Initialize step progress (Step 1 active)
  updateStepProgress(1);
}

async function refreshKeyStatus() {
  const typed = $('apiKeyInput')?.value.trim();
  const statusEl = $('localAiStatus');
  if (!statusEl) return;
  
  if (state.provider === 'local') {
    statusEl.textContent = 'Local AI';
    statusEl.className = 'local-ai-badge running';
    return;
  }
  
  // Pollinations doesn't need an API key
  if (state.provider === 'pollinations') {
    statusEl.textContent = 'Free cloud AI (no key needed)';
    statusEl.className = 'local-ai-badge running';
    return;
  }
  
  if (typed) {
    statusEl.textContent = 'your own key';
    statusEl.className = 'pill ok';
    return;
  }
  if (state.provider === 'gemini') {
    try {
      await getDefaultGeminiKey();
      statusEl.textContent = 'default Gemini key';
      statusEl.className = 'pill ok';
    } catch {
      statusEl.textContent = 'default key unavailable';
      statusEl.className = 'pill warn';
    }
    return;
  }
  statusEl.textContent = 'your own key needed';
  statusEl.className = 'pill warn';
}

init();