/**
 * @fileoverview Safe, shell-free headless audio player detection and argument builders.
 */

import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { platform } from 'node:os';

/**
 * @typedef {'auto' | 'mpv' | 'ffplay' | 'cvlc'} PreferredPlayer
 */

/**
 * @typedef {Object} ResolvedPlayer
 * @property {'mpv' | 'ffplay' | 'cvlc'} name - Canonical engine identifier.
 * @property {string} command - Executable name or absolute path.
 * @property {boolean} supportsIpc - True if live volume/mute IPC is supported.
 * @property {(url: string, volume: number, options?: { ipcPath?: string }) => string[]} buildArgs - CLI argument builder.
 */

/**
 * Common fallback install paths for GUI-launched VS Code instances whose PATH
 * omits Homebrew, MacPorts, or app bundles.
 *
 * @type {Record<string, Record<string, string[]>>}
 */
const FALLBACK_PATHS = {
    darwin: {
        mpv: ['/opt/homebrew/bin/mpv', '/usr/local/bin/mpv'],
        ffplay: ['/opt/homebrew/bin/ffplay', '/usr/local/bin/ffplay'],
        cvlc: [
            '/opt/homebrew/bin/cvlc',
            '/usr/local/bin/cvlc',
            '/Applications/VLC.app/Contents/MacOS/VLC',
        ],
    },
    win32: {
        mpv: ['C:\\Program Files\\mpv\\mpv.exe', 'C:\\ProgramData\\chocolatey\\bin\\mpv.exe'],
        ffplay: ['C:\\Program Files\\ffmpeg\\bin\\ffplay.exe', 'C:\\ProgramData\\chocolatey\\bin\\ffplay.exe'],
        cvlc: ['C:\\Program Files\\VideoLAN\\VLC\\vlc.exe', 'C:\\Program Files (x86)\\VideoLAN\\VLC\\vlc.exe'],
    },
    linux: {
        mpv: ['/usr/bin/mpv', '/usr/local/bin/mpv', '/snap/bin/mpv'],
        ffplay: ['/usr/bin/ffplay', '/usr/local/bin/ffplay'],
        cvlc: ['/usr/bin/cvlc', '/usr/local/bin/cvlc'],
    },
};

/**
 * Clamps a numeric volume value to the inclusive 0–100 range.
 *
 * @param {number} volume - Desired volume percentage.
 * @returns {number} Integer volume in [0, 100].
 */
export function clampVolume(volume) {
    const numeric = Number(volume);
    if (!Number.isFinite(numeric)) {
        return 70;
    }
    return Math.min(100, Math.max(0, Math.round(numeric)));
}

/**
 * Checks whether an executable file exists and can be executed at an absolute path.
 *
 * @param {string} filePath - Absolute candidate binary path.
 * @returns {Promise<boolean>} True if executable.
 */
async function isExecutable(filePath) {
    try {
        await access(filePath, fsConstants.X_OK);
        return true;
    } catch {
        return false;
    }
}

/**
 * Resolves a command on the system PATH without invoking a shell (prevents injection
 * and avoids slow login-shell profile loading).
 *
 * @param {string} command - Binary name to locate (e.g. 'mpv').
 * @returns {Promise<string | undefined>} Resolved path or command name if found.
 */
export async function locateExecutable(command) {
    const currentPlatform = platform();
    const lookupTool = currentPlatform === 'win32' ? 'where.exe' : 'which';

    const fromPath = await new Promise((resolve) => {
        execFile(lookupTool, [command], { windowsHide: true, timeout: 3000 }, (error, stdout) => {
            if (error || !stdout) {
                resolve(undefined);
                return;
            }
            const firstLine = stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
            resolve(firstLine || command);
        });
    });

    if (fromPath) {
        return fromPath;
    }

    const candidates = FALLBACK_PATHS[currentPlatform]?.[command] ?? [];
    for (const candidate of candidates) {
        if (await isExecutable(candidate)) {
            return candidate;
        }
    }

    return undefined;
}

/**
 * Builds a player descriptor for a given engine name and resolved executable path.
 *
 * @param {'mpv' | 'ffplay' | 'cvlc'} name - Engine identifier.
 * @param {string} command - Resolved executable path.
 * @returns {ResolvedPlayer} Player descriptor.
 */
export function createPlayerDescriptor(name, command) {
    if (name === 'mpv') {
        return {
            name: 'mpv',
            command,
            supportsIpc: true,
            buildArgs: (url, volume, options = {}) => {
                const safeVolume = clampVolume(volume);
                const args = [
                    '--no-video',
                    '--force-window=no',
                    '--really-quiet',
                    '--idle=no',
                    '--no-terminal',
                    `--volume=${safeVolume}`,
                ];
                if (options.ipcPath) {
                    args.push(`--input-ipc-server=${options.ipcPath}`);
                }
                args.push(url);
                return args;
            },
        };
    }

    if (name === 'ffplay') {
        return {
            name: 'ffplay',
            command,
            supportsIpc: false,
            buildArgs: (url, volume) => {
                const safeVolume = clampVolume(volume);
                return [
                    '-nodisp',
                    '-autoexit',
                    '-loglevel',
                    'error',
                    '-volume',
                    String(safeVolume),
                    url,
                ];
            },
        };
    }

    return {
        name: 'cvlc',
        command,
        supportsIpc: false,
        buildArgs: (url, volume) => {
            const safeVolume = clampVolume(volume);
            // VLC's --gain expects a float multiplier; 0 mutes cleanly.
            const gain = safeVolume === 0 ? '0' : (safeVolume / 100).toFixed(2);
            return [
                '--intf',
                'dummy',
                '--no-video',
                '--play-and-exit',
                '--quiet',
                `--gain=${gain}`,
                url,
            ];
        },
    };
}

/**
 * Resolves the best available headless audio player on the host system.
 *
 * @param {PreferredPlayer} [preferred='auto'] - Optional user-preferred engine.
 * @returns {Promise<ResolvedPlayer | undefined>} Resolved player or undefined if none installed.
 */
export async function resolvePlayer(preferred = 'auto') {
    /** @type {Array<'mpv' | 'ffplay' | 'cvlc'>} */
    const defaultOrder = ['mpv', 'ffplay', 'cvlc'];
    const searchOrder =
        preferred !== 'auto' && defaultOrder.includes(preferred)
            ? [preferred, ...defaultOrder.filter((item) => item !== preferred)]
            : defaultOrder;

    for (const engine of searchOrder) {
        const executable = await locateExecutable(engine);
        if (executable) {
            return createPlayerDescriptor(engine, executable);
        }
    }

    return undefined;
}
