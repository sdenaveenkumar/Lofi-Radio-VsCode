/**
 * @fileoverview Sidebar WebviewViewProvider for Lofi Radio.
 * Provides a sleek theme-adaptive player UI, zero-setup HTML5 `<audio>` playback
 * fallback, live station/favorite cards, Pomodoro status, and a 100% offline
 * procedural Web Audio API ambient sound mixer (Rain, Fireplace, Vinyl, Brown Noise).
 */

import { randomBytes } from 'node:crypto';

/**
 * Generates a cryptographic nonce for the Webview Content Security Policy.
 *
 * @returns {string}
 */
function createNonce() {
    return randomBytes(16).toString('base64');
}

/**
 * Provides the Lofi Radio Sidebar Webview and synchronizes state with the extension host.
 */
export class LofiSidebarProvider {
    /**
     * @param {Object} options
     * @param {() => Object} options.getState - Returns the latest full UI state payload.
     * @param {(message: any) => Promise<void> | void} options.onMessage - Handles user actions from the Webview.
     */
    constructor({ getState, onMessage }) {
        this._getState = getState;
        this._onMessage = onMessage;
        /** @type {import('vscode').WebviewView | undefined} */
        this._view = undefined;
    }

    /**
     * True when the sidebar webview is currently resolved and able to receive messages.
     *
     * @returns {boolean}
     */
    isReady() {
        return Boolean(this._view);
    }

    /**
     * Called by VS Code when the Lofi Radio sidebar view is first opened.
     *
     * @param {import('vscode').WebviewView} webviewView
     */
    resolveWebviewView(webviewView) {
        this._view = webviewView;
        webviewView.webview.options = {
            enableScripts: true,
        };

        webviewView.webview.html = this._buildHtml(webviewView.webview);

        webviewView.webview.onDidReceiveMessage((message) => {
            this._onMessage(message);
        });

        webviewView.onDidDispose(() => {
            this._view = undefined;
        });

        this.postState();
    }

    /**
     * Reveals the sidebar view if already created.
     */
    reveal() {
        this._view?.show?.(true);
    }

    /**
     * Pushes the latest extension state snapshot to the Webview.
     */
    postState() {
        if (!this._view) {
            return;
        }
        this._view.webview.postMessage({
            type: 'state',
            payload: this._getState(),
        });
    }

    /**
     * Sends a direct audio transport command to the Webview's HTML5 `<audio>` engine.
     *
     * @param {'play' | 'stop' | 'volume'} action
     * @param {Record<string, unknown>} [data={}]
     */
    postWebviewAudio(action, data = {}) {
        if (!this._view) {
            return;
        }
        this._view.webview.postMessage({
            type: 'webviewAudio',
            action,
            ...data,
        });
    }

    /**
     * Builds the self-contained, CSP-protected HTML document for the sidebar player.
     *
     * @param {import('vscode').Webview} webview
     * @returns {string}
     */
    _buildHtml(webview) {
        const nonce = createNonce();
        const csp = [
            "default-src 'none'",
            `style-src ${webview.cspSource} 'unsafe-inline'`,
            `script-src 'nonce-${nonce}'`,
            'media-src https: http:',
        ].join('; ');

        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Lofi Radio</title>
<style>
  :root {
    --card-bg: color-mix(in srgb, var(--vscode-editor-background) 78%, var(--vscode-sideBar-background));
    --card-border: color-mix(in srgb, var(--vscode-foreground) 12%, transparent);
    --muted: var(--vscode-descriptionForeground);
    --accent: var(--vscode-button-background, #7c5cff);
    --accent-fg: var(--vscode-button-foreground, #ffffff);
    --accent-hover: var(--vscode-button-hoverBackground, #6b4ce6);
    --radius: 10px;
  }

  * { box-sizing: border-box; }

  body {
    margin: 0;
    padding: 12px;
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--vscode-foreground);
    background: transparent;
    user-select: none;
  }

  .card {
    background: var(--card-bg);
    border: 1px solid var(--card-border);
    border-radius: var(--radius);
    padding: 12px;
    margin-bottom: 12px;
  }

  .hero-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 10px;
  }

  .title-wrap {
    min-width: 0;
    flex: 1;
  }

  .station-name {
    font-weight: 600;
    font-size: 13.5px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .track-sub {
    margin-top: 3px;
    font-size: 11.5px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .eq {
    display: flex;
    align-items: flex-end;
    gap: 2.5px;
    height: 18px;
    padding: 0 2px;
  }

  .eq span {
    width: 3px;
    height: 4px;
    border-radius: 2px;
    background: var(--accent);
    opacity: 0.4;
    transition: height 0.2s ease, opacity 0.2s ease;
  }

  .eq.playing span {
    opacity: 1;
    animation: bounce 0.9s ease-in-out infinite alternate;
  }

  .eq.playing span:nth-child(2) { animation-delay: 0.18s; }
  .eq.playing span:nth-child(3) { animation-delay: 0.36s; }
  .eq.playing span:nth-child(4) { animation-delay: 0.12s; }

  @keyframes bounce {
    0% { height: 4px; }
    100% { height: 17px; }
  }

  .controls-row {
    display: flex;
    gap: 8px;
    margin-bottom: 10px;
  }

  button {
    font-family: inherit;
    font-size: 12px;
    cursor: pointer;
    border: 1px solid var(--card-border);
    border-radius: 7px;
    padding: 6px 10px;
    background: transparent;
    color: var(--vscode-foreground);
    transition: background 0.15s ease, border-color 0.15s ease;
  }

  button:hover {
    background: color-mix(in srgb, var(--vscode-foreground) 8%, transparent);
  }

  button.primary {
    flex: 1;
    background: var(--accent);
    color: var(--accent-fg);
    border-color: transparent;
    font-weight: 600;
  }

  button.primary:hover {
    background: var(--accent-hover);
  }

  .slider-row {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 11.5px;
    color: var(--muted);
  }

  input[type="range"] {
    flex: 1;
    accent-color: var(--accent);
    cursor: pointer;
    height: 4px;
  }

  .meta-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 10px;
  }

  .pill {
    font-size: 11px;
    padding: 2px 7px;
    border-radius: 999px;
    border: 1px solid var(--card-border);
    color: var(--muted);
  }

  .pill.active {
    color: var(--vscode-foreground);
    border-color: var(--accent);
  }

  .section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--muted);
    margin: 0 0 8px 0;
  }

  .station-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .station-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 6px 8px;
    border-radius: 7px;
    border: 1px solid transparent;
    cursor: pointer;
  }

  .station-item:hover {
    background: color-mix(in srgb, var(--vscode-foreground) 6%, transparent);
  }

  .station-item.selected {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 12%, transparent);
  }

  .station-info {
    min-width: 0;
    flex: 1;
  }

  .station-info .s-name {
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .station-info .s-desc {
    font-size: 10.5px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .star-btn {
    border: none;
    padding: 2px 5px;
    font-size: 13px;
    line-height: 1;
    opacity: 0.55;
  }

  .star-btn.fav {
    opacity: 1;
    color: #f5b942;
  }

  .ambient-row {
    display: grid;
    grid-template-columns: 82px 1fr 32px;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
  }

  .ambient-row:last-child { margin-bottom: 0; }

  .ambient-toggle {
    text-align: left;
    padding: 4px 7px;
    font-size: 11.5px;
    white-space: nowrap;
  }

  .ambient-toggle.on {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 16%, transparent);
  }

  .pct {
    font-size: 11px;
    color: var(--muted);
    text-align: right;
  }

  .timer-actions {
    display: flex;
    gap: 6px;
  }

  .timer-actions button {
    flex: 1;
    font-size: 11.5px;
    padding: 5px 6px;
  }
</style>
</head>
<body>
  <audio id="radioAudio" preload="none"></audio>

  <div class="card">
    <div class="hero-top">
      <div class="title-wrap">
        <div class="station-name" id="stationName">Lofi Hip Hop</div>
        <div class="track-sub" id="trackSub">Ready to stream</div>
      </div>
      <div class="eq" id="eqBars" aria-hidden="true">
        <span></span><span></span><span></span><span></span>
      </div>
    </div>

    <div class="controls-row">
      <button class="primary" id="playBtn">Play</button>
      <button id="muteBtn" title="Toggle Mute">Mute</button>
    </div>

    <div class="slider-row">
      <span>Vol</span>
      <input type="range" id="volumeSlider" min="0" max="100" value="70" />
      <span id="volumePct">70%</span>
    </div>

    <div class="meta-pills">
      <span class="pill" id="enginePill">Engine: auto</span>
      <span class="pill" id="timerPill">Timer: Off</span>
      <span class="pill" id="statsPill">Today: 0</span>
    </div>
  </div>

  <div class="card">
    <div class="section-head">
      <span>Focus &amp; Pomodoro</span>
    </div>
    <div class="timer-actions">
      <button id="pomoBtn">Pomodoro</button>
      <button id="sleepBtn">Sleep Timer</button>
    </div>
  </div>

  <div class="card">
    <div class="section-head">
      <span>Ambient Mixer</span>
      <span id="ambientStatus">Off</span>
    </div>
    <div class="ambient-row">
      <button class="ambient-toggle" data-ambient="rain">Rain</button>
      <input type="range" data-ambient-vol="rain" min="0" max="100" value="35" />
      <span class="pct" data-ambient-pct="rain">35%</span>
    </div>
    <div class="ambient-row">
      <button class="ambient-toggle" data-ambient="fireplace">Fire</button>
      <input type="range" data-ambient-vol="fireplace" min="0" max="100" value="30" />
      <span class="pct" data-ambient-pct="fireplace">30%</span>
    </div>
    <div class="ambient-row">
      <button class="ambient-toggle" data-ambient="vinyl">Vinyl</button>
      <input type="range" data-ambient-vol="vinyl" min="0" max="100" value="25" />
      <span class="pct" data-ambient-pct="vinyl">25%</span>
    </div>
    <div class="ambient-row">
      <button class="ambient-toggle" data-ambient="brown">Brown</button>
      <input type="range" data-ambient-vol="brown" min="0" max="100" value="25" />
      <span class="pct" data-ambient-pct="brown">25%</span>
    </div>
  </div>

  <div class="card">
    <div class="section-head">
      <span>Stations</span>
      <span id="stationCount">0</span>
    </div>
    <div class="station-list" id="stationList"></div>
  </div>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const audioEl = document.getElementById('radioAudio');
  const stationNameEl = document.getElementById('stationName');
  const trackSubEl = document.getElementById('trackSub');
  const eqBarsEl = document.getElementById('eqBars');
  const playBtn = document.getElementById('playBtn');
  const muteBtn = document.getElementById('muteBtn');
  const volumeSlider = document.getElementById('volumeSlider');
  const volumePct = document.getElementById('volumePct');
  const enginePill = document.getElementById('enginePill');
  const timerPill = document.getElementById('timerPill');
  const statsPill = document.getElementById('statsPill');
  const stationListEl = document.getElementById('stationList');
  const stationCountEl = document.getElementById('stationCount');
  const ambientStatusEl = document.getElementById('ambientStatus');

  let currentState = null;

  // --- Procedural Web Audio API Ambient Sound Mixer (100% offline, zero broken URLs) ---
  let audioCtx = null;
  const ambientNodes = {};
  const ambientLevels = { rain: 35, fireplace: 30, vinyl: 25, brown: 25 };

  function ensureAudioContext() {
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      audioCtx = new Ctx();
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume();
    }
    return audioCtx;
  }

  function createNoiseBuffer(ctx, type) {
    const sampleRate = ctx.sampleRate;
    const length = sampleRate * 4;
    const buffer = ctx.createBuffer(2, length, sampleRate);

    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      let lastOut = 0;
      let b0 = 0, b1 = 0, b2 = 0;

      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        if (type === 'brown') {
          lastOut = (lastOut + 0.02 * white) / 1.02;
          data[i] = lastOut * 3.2;
        } else if (type === 'pink') {
          b0 = 0.99765 * b0 + white * 0.099046;
          b1 = 0.96300 * b1 + white * 0.2965164;
          b2 = 0.57000 * b2 + white * 1.0526913;
          data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.11;
        } else if (type === 'vinyl') {
          const dust = white * 0.015;
          const crackle = Math.random() < 0.0007 ? (Math.random() * 2 - 1) * 0.45 : 0;
          data[i] = dust + crackle;
        } else {
          // Fireplace rumble + soft sparks
          lastOut = (lastOut + 0.03 * white) / 1.03;
          const pop = Math.random() < 0.0009 ? (Math.random() * 2 - 1) * 0.55 : 0;
          data[i] = lastOut * 2.8 + pop;
        }
      }
    }
    return buffer;
  }

  function startAmbientLayer(kind) {
    const ctx = ensureAudioContext();
    const source = ctx.createBufferSource();
    source.buffer = createNoiseBuffer(ctx, kind === 'rain' ? 'pink' : kind);
    source.loop = true;

    const filter = ctx.createBiquadFilter();
    if (kind === 'rain') {
      filter.type = 'bandpass';
      filter.frequency.value = 1100;
      filter.Q.value = 0.6;
    } else if (kind === 'fireplace') {
      filter.type = 'lowpass';
      filter.frequency.value = 650;
    } else if (kind === 'vinyl') {
      filter.type = 'highpass';
      filter.frequency.value = 900;
    } else {
      filter.type = 'lowpass';
      filter.frequency.value = 320;
    }

    const gain = ctx.createGain();
    gain.gain.value = (ambientLevels[kind] / 100) * 0.45;

    source.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    source.start();

    ambientNodes[kind] = { source, gain };
    updateAmbientUI();
  }

  function stopAmbientLayer(kind) {
    const node = ambientNodes[kind];
    if (node) {
      try { node.source.stop(); } catch {}
      node.source.disconnect();
      node.gain.disconnect();
      delete ambientNodes[kind];
    }
    updateAmbientUI();
  }

  function updateAmbientUI() {
    const activeCount = Object.keys(ambientNodes).length;
    ambientStatusEl.textContent = activeCount > 0 ? activeCount + ' Active' : 'Off';
    document.querySelectorAll('[data-ambient]').forEach((btn) => {
      const kind = btn.getAttribute('data-ambient');
      btn.classList.toggle('on', Boolean(ambientNodes[kind]));
    });
  }

  document.querySelectorAll('[data-ambient]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const kind = btn.getAttribute('data-ambient');
      if (ambientNodes[kind]) {
        stopAmbientLayer(kind);
      } else {
        startAmbientLayer(kind);
      }
    });
  });

  document.querySelectorAll('[data-ambient-vol]').forEach((slider) => {
    slider.addEventListener('input', (e) => {
      const kind = slider.getAttribute('data-ambient-vol');
      const val = Number(e.target.value);
      ambientLevels[kind] = val;
      const pctEl = document.querySelector('[data-ambient-pct="' + kind + '"]');
      if (pctEl) pctEl.textContent = val + '%';
      if (ambientNodes[kind]) {
        ambientNodes[kind].gain.gain.value = (val / 100) * 0.45;
      }
    });
  });

  // --- HTML5 Audio Fallback Engine Events ---
  audioEl.addEventListener('playing', () => {
    vscode.postMessage({ type: 'webviewAudioState', state: 'playing' });
  });
  audioEl.addEventListener('error', () => {
    vscode.postMessage({ type: 'webviewAudioState', state: 'error' });
  });

  // --- UI Event Listeners ---
  playBtn.addEventListener('click', () => vscode.postMessage({ type: 'togglePlay' }));
  muteBtn.addEventListener('click', () => vscode.postMessage({ type: 'toggleMute' }));
  document.getElementById('pomoBtn').addEventListener('click', () => vscode.postMessage({ type: 'startPomodoro' }));
  document.getElementById('sleepBtn').addEventListener('click', () => vscode.postMessage({ type: 'setSleepTimer' }));

  let volDebounce = null;
  volumeSlider.addEventListener('input', (e) => {
    const val = Number(e.target.value);
    volumePct.textContent = val + '%';
    if (!audioEl.paused) {
      audioEl.volume = val / 100;
    }
    clearTimeout(volDebounce);
    volDebounce = setTimeout(() => {
      vscode.postMessage({ type: 'setVolume', volume: val });
    }, 120);
  });

  function render(state) {
    currentState = state;
    const { playback, timer, stations, selectedStationId, favoriteIds } = state;
    const favSet = new Set(favoriteIds || []);
    const activeStation = (stations || []).find((s) => s.id === selectedStationId) || (stations && stations[0]);

    stationNameEl.textContent = activeStation ? activeStation.name : 'Lofi Radio';

    if (playback.state === 'playing') {
      trackSubEl.textContent = playback.nowPlaying || (activeStation ? activeStation.description : 'Streaming...');
      playBtn.textContent = 'Stop';
      eqBarsEl.classList.add('playing');
    } else if (playback.state === 'starting') {
      trackSubEl.textContent = 'Connecting to stream...';
      playBtn.textContent = 'Stop';
      eqBarsEl.classList.remove('playing');
    } else if (playback.state === 'reconnecting') {
      trackSubEl.textContent = 'Reconnecting (' + playback.reconnectAttempt + '/3)...';
      playBtn.textContent = 'Stop';
      eqBarsEl.classList.remove('playing');
    } else {
      trackSubEl.textContent = timer && timer.phase === 'break'
        ? 'Pomodoro break — music paused'
        : (activeStation ? activeStation.description : 'Ready to stream');
      playBtn.textContent = 'Play';
      eqBarsEl.classList.remove('playing');
    }

    muteBtn.textContent = playback.isMuted ? 'Unmute' : 'Mute';
    volumeSlider.value = String(playback.volume);
    volumePct.textContent = playback.isMuted ? 'Muted' : playback.volume + '%';

    enginePill.textContent = 'Engine: ' + (playback.engineName || 'auto');
    enginePill.classList.toggle('active', playback.state === 'playing');

    if (timer && timer.remainingMs > 0) {
      const label = timer.phase === 'focus' ? 'Focus' : timer.phase === 'break' ? 'Break' : 'Sleep';
      timerPill.textContent = label + ': ' + timer.formattedRemaining;
      timerPill.classList.add('active');
    } else {
      timerPill.textContent = 'Timer: Off';
      timerPill.classList.remove('active');
    }

    statsPill.textContent = 'Today: ' + (timer ? timer.completedToday : 0) + ' sessions';
    statsPill.classList.toggle('active', Boolean(timer && timer.completedToday > 0));

    stationCountEl.textContent = String((stations || []).length);
    stationListEl.innerHTML = '';

    (stations || []).forEach((station) => {
      const row = document.createElement('div');
      row.className = 'station-item' + (station.id === selectedStationId ? ' selected' : '');

      const info = document.createElement('div');
      info.className = 'station-info';

      const nameDiv = document.createElement('div');
      nameDiv.className = 's-name';
      nameDiv.textContent = station.name;

      const descDiv = document.createElement('div');
      descDiv.className = 's-desc';
      descDiv.textContent = station.description;

      info.appendChild(nameDiv);
      info.appendChild(descDiv);

      const star = document.createElement('button');
      star.className = 'star-btn' + (favSet.has(station.id) ? ' fav' : '');
      star.textContent = favSet.has(station.id) ? '★' : '☆';
      star.title = favSet.has(station.id) ? 'Remove from favorites' : 'Pin to favorites';
      star.addEventListener('click', (e) => {
        e.stopPropagation();
        vscode.postMessage({ type: 'toggleFavorite', stationId: station.id });
      });

      row.addEventListener('click', () => {
        vscode.postMessage({ type: 'selectStation', stationId: station.id });
      });

      row.appendChild(info);
      row.appendChild(star);
      stationListEl.appendChild(row);
    });
  }

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg) return;

    if (msg.type === 'state') {
      render(msg.payload);
    } else if (msg.type === 'webviewAudio') {
      if (msg.action === 'play' && msg.url) {
        audioEl.src = msg.url;
        audioEl.volume = Math.max(0, Math.min(1, (msg.volume ?? 70) / 100));
        audioEl.play().catch(() => {
          vscode.postMessage({ type: 'webviewAudioState', state: 'error' });
        });
      } else if (msg.action === 'stop') {
        audioEl.pause();
        audioEl.removeAttribute('src');
        audioEl.load();
      } else if (msg.action === 'volume') {
        audioEl.volume = Math.max(0, Math.min(1, (msg.volume ?? 70) / 100));
      }
    }
  });

  vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
    }
}
