/**
 * @fileoverview Cross-window playback coordinator using a lightweight lockfile in the OS temp directory.
 * Ensures only one VS Code window streams audio at a time.
 */

import { randomUUID } from 'node:crypto';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const LOCK_FILE_PATH = join(tmpdir(), 'vscode-lofi-radio-owner.json');
const POLL_INTERVAL_MS = 2000;

/**
 * Coordinates single-active-window audio playback across multiple VS Code windows.
 */
export class WindowGuard {
    /**
     * @param {Object} options
     * @param {() => void} options.onYield - Invoked when another VS Code window claims playback.
     * @param {(line: string) => void} [options.onLog] - Optional logger callback.
     */
    constructor({ onYield, onLog = () => {} }) {
        this._ownerId = `${process.pid}-${randomUUID()}`;
        this._onYield = onYield;
        this._onLog = onLog;
        this._isOwner = false;
        /** @type {NodeJS.Timeout | undefined} */
        this._pollTimer = undefined;
    }

    /**
     * Claims global playback ownership for this VS Code window and starts watching
     * for handoffs to other windows.
     *
     * @returns {Promise<void>}
     */
    async claim() {
        this._isOwner = true;
        const payload = JSON.stringify({
            ownerId: this._ownerId,
            pid: process.pid,
            updatedAt: Date.now(),
        });

        try {
            await writeFile(LOCK_FILE_PATH, payload, 'utf8');
        } catch (err) {
            this._onLog(`WindowGuard: unable to write lockfile (${err.message}).`);
        }

        this._startPolling();
    }

    /**
     * Releases ownership when this window stops playback or deactivates.
     *
     * @returns {Promise<void>}
     */
    async release() {
        this._isOwner = false;
        this._stopPolling();

        try {
            const raw = await readFile(LOCK_FILE_PATH, 'utf8');
            const parsed = JSON.parse(raw);
            if (parsed?.ownerId === this._ownerId) {
                await unlink(LOCK_FILE_PATH);
            }
        } catch {
            // Lockfile missing, already overwritten by another window, or unreadable.
        }
    }

    /**
     * Stops polling synchronously during extension teardown.
     */
    dispose() {
        this._isOwner = false;
        this._stopPolling();
    }

    /**
     * Polls the lockfile while playing so another window can take over cleanly.
     */
    _startPolling() {
        this._stopPolling();
        this._pollTimer = setInterval(async () => {
            if (!this._isOwner) {
                return;
            }
            try {
                const raw = await readFile(LOCK_FILE_PATH, 'utf8');
                const parsed = JSON.parse(raw);
                if (parsed?.ownerId && parsed.ownerId !== this._ownerId) {
                    this._isOwner = false;
                    this._stopPolling();
                    this._onLog('Another VS Code window started playback; yielding audio.');
                    this._onYield();
                }
            } catch {
                // Ignore transient read/parse races while another window writes the file.
            }
        }, POLL_INTERVAL_MS);
    }

    /**
     * Clears the ownership poll interval.
     */
    _stopPolling() {
        if (this._pollTimer) {
            clearInterval(this._pollTimer);
            this._pollTimer = undefined;
        }
    }
}
