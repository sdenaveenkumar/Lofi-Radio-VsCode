/**
 * @fileoverview Process lifecycle, state machine, live IPC volume & metadata polling,
 * multi-window coordination, and auto-reconnect manager.
 */

import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { unlink } from 'node:fs/promises';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { clampVolume, resolvePlayer } from './playerResolver.js';
import { WindowGuard } from './windowGuard.js';

/**
 * @typedef {'stopped' | 'starting' | 'playing' | 'reconnecting'} PlaybackState
 */

/**
 * @typedef {Object} PlayerStateSnapshot
 * @property {PlaybackState} state - Current lifecycle state.
 * @property {import('./stations.js').RadioStation | undefined} station - Active or last station.
 * @property {number} volume - Effective volume (0–100).
 * @property {boolean} isMuted - Whether audio is currently muted.
 * @property {string | undefined} engineName - Active audio backend name.
 * @property {number} reconnectAttempt - Current reconnect attempt counter.
 * @property {string | undefined} nowPlaying - Live ICY/stream track title when available.
 */

const MAX_RECONNECT_ATTEMPTS = 3;
const RECONNECT_BASE_DELAY_MS = 1500;
const KILL_ESCALATION_MS = 1500;
const MAX_STDERR_CHARS = 2000;
const METADATA_INITIAL_DELAY_MS = 2500;
const METADATA_POLL_INTERVAL_MS = 8000;

/**
 * Filters out raw URLs or meaningless stream placeholders from `mpv` media-title output.
 *
 * @param {unknown} rawTitle - Value returned by `mpv` `get_property media-title`.
 * @param {string | undefined} streamUrl - Current stream URL for comparison.
 * @returns {string | undefined} Clean track title or undefined.
 */
function sanitizeTrackTitle(rawTitle, streamUrl) {
    if (typeof rawTitle !== 'string') {
        return undefined;
    }
    const trimmed = rawTitle.trim();
    if (!trimmed || trimmed === streamUrl || /^https?:\/\//i.test(trimmed)) {
        return undefined;
    }
    return trimmed;
}

/**
 * Manages the headless audio child process with race-free state transitions,
 * live `mpv` IPC volume/metadata support, multi-window handoff, and auto-reconnect.
 */
export class PlayerManager {
    /**
     * @param {Object} options
     * @param {(snapshot: PlayerStateSnapshot) => void} options.onStateChange - Called whenever UI state changes.
     * @param {(message: string) => void} [options.onError] - Called for user-facing error notifications.
     * @param {(line: string) => void} [options.onLog] - Called for diagnostic OutputChannel logging.
     * @param {(failedStation: import('./stations.js').RadioStation) => Promise<boolean> | boolean} [options.onStreamExhausted] - Optional fallback handler invoked when retries are exhausted; return true if handled.
     * @param {number} [options.initialVolume=70] - Starting volume (0–100).
     * @param {boolean} [options.autoReconnect=true] - Reconnect automatically on unexpected drops.
     * @param {import('./playerResolver.js').PreferredPlayer} [options.preferredPlayer='auto'] - Preferred audio engine.
     */
    constructor({
        onStateChange,
        onError = () => {},
        onLog = () => {},
        onStreamExhausted,
        initialVolume = 70,
        autoReconnect = true,
        preferredPlayer = 'auto',
    }) {
        this._onStateChange = onStateChange;
        this._onError = onError;
        this._onLog = onLog;
        this._onStreamExhausted = onStreamExhausted;

        /** @type {PlaybackState} */
        this._state = 'stopped';
        /** @type {import('./stations.js').RadioStation | undefined} */
        this._station = undefined;
        this._volume = clampVolume(initialVolume);
        this._isMuted = false;
        this._autoReconnect = autoReconnect;
        this._preferredPlayer = preferredPlayer;
        /** @type {string | undefined} */
        this._nowPlaying = undefined;

        /** @type {import('./playerResolver.js').ResolvedPlayer | undefined} */
        this._cachedPlayer = undefined;
        /** @type {import('node:child_process').ChildProcess | undefined} */
        this._process = undefined;
        /** @type {string | undefined} */
        this._ipcPath = undefined;
        /** @type {NodeJS.Timeout | undefined} */
        this._reconnectTimer = undefined;
        /** @type {NodeJS.Timeout | undefined} */
        this._metadataInitialTimer = undefined;
        /** @type {NodeJS.Timeout | undefined} */
        this._metadataPollTimer = undefined;
        this._reconnectAttempt = 0;

        // Monotonic token incremented on every start/stop so stale async callbacks are ignored.
        this._sessionToken = 0;

        this._windowGuard = new WindowGuard({
            onLog: this._onLog,
            onYield: () => {
                // Another VS Code window started streaming; stop cleanly without error toast.
                this.stop();
            },
        });
    }

    /**
     * Returns an immutable snapshot of the current player state.
     *
     * @returns {PlayerStateSnapshot}
     */
    getSnapshot() {
        return {
            state: this._state,
            station: this._station,
            volume: this._volume,
            isMuted: this._isMuted,
            engineName: this._cachedPlayer?.name,
            reconnectAttempt: this._reconnectAttempt,
            nowPlaying: this._nowPlaying,
        };
    }

    /**
     * True when playback is active, starting, or reconnecting.
     *
     * @returns {boolean}
     */
    isActive() {
        return this._state !== 'stopped';
    }

    /**
     * Updates runtime preferences (e.g. from workspace configuration changes).
     *
     * @param {{ autoReconnect?: boolean, preferredPlayer?: import('./playerResolver.js').PreferredPlayer }} prefs
     */
    updatePreferences({ autoReconnect, preferredPlayer }) {
        if (typeof autoReconnect === 'boolean') {
            this._autoReconnect = autoReconnect;
        }
        if (preferredPlayer && preferredPlayer !== this._preferredPlayer) {
            this._preferredPlayer = preferredPlayer;
            this._cachedPlayer = undefined;
        }
    }

    /**
     * Starts streaming the specified radio station. Safe against rapid repeated calls.
     *
     * @param {import('./stations.js').RadioStation} station - Station to stream.
     * @returns {Promise<void>}
     */
    async start(station) {
        if (!station) {
            return;
        }

        // Invalidate any in-flight start or reconnect and tear down any existing process first.
        const token = ++this._sessionToken;
        this._clearReconnectTimer();
        this._stopMetadataPolling();
        await this._terminateProcess();

        if (token !== this._sessionToken) {
            return;
        }

        this._station = station;
        this._nowPlaying = undefined;
        this._reconnectAttempt = 0;
        this._setState('starting');

        await this._windowGuard.claim();
        if (token !== this._sessionToken) {
            return;
        }

        await this._launchStream(token);
    }

    /**
     * Stops playback immediately and cancels any pending startup or reconnect.
     *
     * @returns {Promise<void>}
     */
    async stop() {
        this._sessionToken++;
        this._clearReconnectTimer();
        this._stopMetadataPolling();
        this._reconnectAttempt = 0;
        this._nowPlaying = undefined;
        await this._windowGuard.release();
        await this._terminateProcess();
        this._setState('stopped');
    }

    /**
     * Updates playback volume. Uses live IPC on `mpv` without interrupting audio;
     * restarts the stream smoothly on `ffplay` and `cvlc`.
     *
     * @param {number} newVolume - Target volume percentage (0–100).
     * @returns {Promise<number>} The clamped volume applied.
     */
    async setVolume(newVolume) {
        const clamped = clampVolume(newVolume);
        this._volume = clamped;
        if (clamped > 0) {
            this._isMuted = false;
        }

        await this._applyLiveVolumeOrRestart();
        this._emitState();
        return clamped;
    }

    /**
     * Adjusts volume relative to the current level (e.g. +10 or -10).
     *
     * @param {number} delta - Signed volume delta.
     * @returns {Promise<number>} The new clamped volume.
     */
    async stepVolume(delta) {
        const base = this._isMuted ? 0 : this._volume;
        return this.setVolume(base + delta);
    }

    /**
     * Toggles mute state on or off.
     *
     * @returns {Promise<void>}
     */
    async toggleMute() {
        this._isMuted = !this._isMuted;
        await this._applyLiveVolumeOrRestart();
        this._emitState();
    }

    /**
     * Synchronous best-effort cleanup for VS Code `deactivate()`.
     */
    dispose() {
        this._sessionToken++;
        this._clearReconnectTimer();
        this._stopMetadataPolling();
        this._windowGuard.dispose();
        if (this._process && !this._process.killed) {
            try {
                this._process.kill(platform() === 'win32' ? undefined : 'SIGTERM');
            } catch {
                // Process may have already exited.
            }
        }
        this._process = undefined;
        this._cleanupIpcSocket();
        this._nowPlaying = undefined;
        this._state = 'stopped';
    }

    /**
     * Resolves the audio engine (cached) and spawns the streaming child process.
     *
     * @param {number} token - Session token for race-condition guarding.
     * @returns {Promise<void>}
     */
    async _launchStream(token) {
        if (!this._cachedPlayer) {
            this._cachedPlayer = await resolvePlayer(this._preferredPlayer);
        }

        // Guard against Stop or a newer Start happening while player detection was awaiting.
        if (token !== this._sessionToken) {
            return;
        }

        const player = this._cachedPlayer;
        if (!player) {
            await this._windowGuard.release();
            this._setState('stopped');
            this._onLog('No supported headless audio player found (mpv, ffplay, or cvlc).');
            this._onError(
                'No headless audio player found. Install mpv (recommended), ffmpeg (ffplay), or VLC (cvlc).'
            );
            return;
        }

        const effectiveVolume = this._isMuted ? 0 : this._volume;
        const ipcPath = player.supportsIpc ? this._buildIpcPath(token) : undefined;
        this._ipcPath = ipcPath;

        const args = player.buildArgs(this._station.url, effectiveVolume, { ipcPath });
        this._onLog(`Launching ${player.name} (${player.command}) -> ${this._station.name} [vol=${effectiveVolume}%]`);

        let child;
        try {
            child = spawn(player.command, args, {
                stdio: ['ignore', 'ignore', 'pipe'],
                windowsHide: true,
            });
        } catch (err) {
            this._onLog(`Failed to spawn ${player.name}: ${err.message}`);
            await this._windowGuard.release();
            this._setState('stopped');
            this._onError(`Unable to start ${player.name}: ${err.message}`);
            return;
        }

        this._process = child;
        let stderrBuffer = '';

        if (child.stderr) {
            child.stderr.setEncoding('utf8');
            child.stderr.on('data', (chunk) => {
                if (stderrBuffer.length < MAX_STDERR_CHARS) {
                    stderrBuffer += chunk.slice(0, MAX_STDERR_CHARS - stderrBuffer.length);
                }
            });
        }

        child.once('spawn', () => {
            if (token !== this._sessionToken) {
                return;
            }
            this._reconnectAttempt = 0;
            this._setState('playing');
            if (player.supportsIpc) {
                this._startMetadataPolling(token);
            }
        });

        child.once('error', (err) => {
            if (token !== this._sessionToken) {
                return;
            }
            this._onLog(`Player process error: ${err.message}`);
            this._process = undefined;
            this._cachedPlayer = undefined;
            this._stopMetadataPolling();
            this._cleanupIpcSocket();
            this._windowGuard.release();
            this._setState('stopped');
            this._onError(`Unable to start ${player.name}. Ensure it is installed and executable.`);
        });

        child.once('close', (code, signal) => {
            if (this._process === child) {
                this._process = undefined;
            }
            this._stopMetadataPolling();
            this._cleanupIpcSocket();

            // Ignore exits triggered by our own stop/restart call.
            if (token !== this._sessionToken) {
                return;
            }

            if (stderrBuffer.trim()) {
                this._onLog(`${player.name} stderr: ${stderrBuffer.trim()}`);
            }
            this._onLog(`${player.name} exited unexpectedly (code=${code}, signal=${signal}).`);

            if (this._autoReconnect && this._reconnectAttempt < MAX_RECONNECT_ATTEMPTS && this._station) {
                this._scheduleReconnect(token);
            } else {
                const failedStation = this._station;
                this._nowPlaying = undefined;
                this._windowGuard.release();
                this._setState('stopped');

                if (failedStation && this._onStreamExhausted) {
                    Promise.resolve(this._onStreamExhausted(failedStation)).then((handled) => {
                        if (!handled && token === this._sessionToken) {
                            this._onError(
                                `Stream "${failedStation.name}" disconnected and no fallback station was reachable.`
                            );
                        }
                    });
                } else {
                    this._onError(
                        `Stream "${failedStation?.name ?? 'Lofi Radio'}" disconnected. Check your connection or try another station.`
                    );
                }
            }
        });
    }

    /**
     * Polls `mpv` over IPC for live ICY `media-title` metadata while streaming.
     *
     * @param {number} token - Active session token.
     */
    _startMetadataPolling(token) {
        this._stopMetadataPolling();

        const poll = async () => {
            if (token !== this._sessionToken || this._state !== 'playing') {
                return;
            }
            const response = await this._requestMpvIpc(['get_property', 'media-title']);
            if (token !== this._sessionToken) {
                return;
            }
            const nextTitle = sanitizeTrackTitle(response?.data, this._station?.url);
            if (nextTitle !== this._nowPlaying) {
                this._nowPlaying = nextTitle;
                if (nextTitle) {
                    this._onLog(`Now playing: ${nextTitle}`);
                }
                this._emitState();
            }
        };

        this._metadataInitialTimer = setTimeout(() => {
            this._metadataInitialTimer = undefined;
            poll();
            this._metadataPollTimer = setInterval(poll, METADATA_POLL_INTERVAL_MS);
        }, METADATA_INITIAL_DELAY_MS);
    }

    /**
     * Clears any active metadata polling timers.
     */
    _stopMetadataPolling() {
        if (this._metadataInitialTimer) {
            clearTimeout(this._metadataInitialTimer);
            this._metadataInitialTimer = undefined;
        }
        if (this._metadataPollTimer) {
            clearInterval(this._metadataPollTimer);
            this._metadataPollTimer = undefined;
        }
    }

    /**
     * Schedules an exponential-backoff reconnect attempt for the active session.
     *
     * @param {number} token - Active session token.
     */
    _scheduleReconnect(token) {
        this._reconnectAttempt++;
        const delayMs = RECONNECT_BASE_DELAY_MS * Math.pow(2, this._reconnectAttempt - 1);
        this._onLog(
            `Reconnecting to ${this._station.name} (attempt ${this._reconnectAttempt}/${MAX_RECONNECT_ATTEMPTS}) in ${delayMs}ms...`
        );
        this._setState('reconnecting');

        this._reconnectTimer = setTimeout(() => {
            this._reconnectTimer = undefined;
            if (token !== this._sessionToken) {
                return;
            }
            this._launchStream(token);
        }, delayMs);
    }

    /**
     * Sends a live volume command over `mpv` IPC when available, or restarts playback
     * cleanly for engines without IPC (`ffplay`, `cvlc`).
     *
     * @returns {Promise<void>}
     */
    async _applyLiveVolumeOrRestart() {
        if (this._state !== 'playing' || !this._process) {
            return;
        }

        const effectiveVolume = this._isMuted ? 0 : this._volume;

        if (this._cachedPlayer?.supportsIpc && this._ipcPath) {
            const response = await this._requestMpvIpc(['set_property', 'volume', effectiveVolume]);
            if (response && response.error === 'success') {
                this._onLog(`Adjusted mpv volume via IPC to ${effectiveVolume}%.`);
                return;
            }
        }

        // Fallback for ffplay/cvlc (or if mpv IPC socket wasn't ready yet).
        if (this._station) {
            await this.start(this._station);
        }
    }

    /**
     * Sends a JSON IPC request to `mpv` and resolves with the parsed response object.
     *
     * @param {Array<string | number | boolean>} command - mpv IPC command array.
     * @returns {Promise<{ error?: string, data?: unknown } | undefined>}
     */
    _requestMpvIpc(command) {
        if (!this._ipcPath) {
            return Promise.resolve(undefined);
        }

        return new Promise((resolve) => {
            const socket = createConnection(this._ipcPath);
            let settled = false;
            let buffer = '';

            const finish = (result) => {
                if (!settled) {
                    settled = true;
                    socket.destroy();
                    resolve(result);
                }
            };

            socket.setTimeout(1200, () => finish(undefined));
            socket.once('error', () => finish(undefined));
            socket.on('data', (chunk) => {
                buffer += chunk.toString('utf8');
                const lines = buffer.split('\n');
                buffer = lines.pop() ?? '';
                for (const line of lines) {
                    if (!line.trim()) {
                        continue;
                    }
                    try {
                        const parsed = JSON.parse(line);
                        // Ignore asynchronous mpv event notifications; wait for our command response.
                        if (typeof parsed.error === 'string') {
                            finish(parsed);
                            return;
                        }
                    } catch {
                        // Continue reading if line was incomplete.
                    }
                }
            });
            socket.once('connect', () => {
                socket.write(`${JSON.stringify({ command })}\n`);
            });
        });
    }

    /**
     * Terminates the current child process gracefully with a SIGKILL escalation fallback.
     *
     * @returns {Promise<void>}
     */
    async _terminateProcess() {
        const proc = this._process;
        this._process = undefined;
        this._cleanupIpcSocket();

        if (!proc || proc.killed || proc.exitCode !== null) {
            return;
        }

        await new Promise((resolve) => {
            let done = false;
            const finish = () => {
                if (!done) {
                    done = true;
                    clearTimeout(escalationTimer);
                    resolve();
                }
            };

            proc.once('exit', finish);
            proc.once('close', finish);

            try {
                proc.kill(platform() === 'win32' ? undefined : 'SIGTERM');
            } catch {
                finish();
                return;
            }

            const escalationTimer = setTimeout(() => {
                if (!done && proc.exitCode === null) {
                    try {
                        proc.kill('SIGKILL');
                    } catch {
                        // Ignore if already gone.
                    }
                }
                finish();
            }, KILL_ESCALATION_MS);
        });
    }

    /**
     * Builds a unique IPC socket/pipe path for `mpv`.
     *
     * @param {number} token - Session token.
     * @returns {string} Platform-appropriate socket or named pipe path.
     */
    _buildIpcPath(token) {
        const suffix = `lofi-radio-${process.pid}-${token}`;
        if (platform() === 'win32') {
            return `\\\\.\\pipe\\${suffix}`;
        }
        return join(tmpdir(), `${suffix}.sock`);
    }

    /**
     * Removes any temporary Unix domain socket left behind by `mpv`.
     */
    _cleanupIpcSocket() {
        const socketPath = this._ipcPath;
        this._ipcPath = undefined;
        if (socketPath && platform() !== 'win32') {
            unlink(socketPath).catch(() => {});
        }
    }

    /**
     * Clears any pending reconnect timer.
     */
    _clearReconnectTimer() {
        if (this._reconnectTimer) {
            clearTimeout(this._reconnectTimer);
            this._reconnectTimer = undefined;
        }
    }

    /**
     * Updates internal state and notifies listeners.
     *
     * @param {PlaybackState} nextState
     */
    _setState(nextState) {
        this._state = nextState;
        this._emitState();
    }

    /**
     * Emits the current state snapshot to the subscriber.
     */
    _emitState() {
        this._onStateChange(this.getSnapshot());
    }
}
