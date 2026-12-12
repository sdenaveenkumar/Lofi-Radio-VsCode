/**
 * @fileoverview VS Code extension entry point for Lofi Radio.
 * Wires the Status Bar UI, Sidebar Webview Player & Ambient Mixer, Command Palette,
 * Pomodoro & Sleep Timers, favorite pinning, smart fallback, configuration reactivity,
 * and persistent user preferences to `PlayerManager`, `FocusTimer`, and `LofiSidebarProvider`.
 */

import * as vscode from 'vscode';
import { FocusTimer, normalizeFocusStats } from './src/focusTimer.js';
import { PlayerManager } from './src/playerManager.js';
import { clampVolume, resolvePlayer } from './src/playerResolver.js';
import { LofiSidebarProvider } from './src/sidebarProvider.js';
import {
    findHealthyFallbackStation,
    findStationById,
    getAllStations,
    sortStationsWithFavorites,
    toggleFavoriteId,
} from './src/stations.js';

const { window, commands, StatusBarAlignment, workspace, MarkdownString, ThemeIcon } = vscode;

const STATE_KEY_STATION_ID = 'lofiRadio.lastStationId';
const STATE_KEY_VOLUME = 'lofiRadio.lastVolume';
const STATE_KEY_FAVORITES = 'lofiRadio.favoriteStationIds';
const STATE_KEY_FOCUS_STATS = 'lofiRadio.focusStats';

/** @type {PlayerManager | undefined} */
let playerManager;
/** @type {FocusTimer | undefined} */
let focusTimer;
/** @type {LofiSidebarProvider | undefined} */
let sidebarProvider;
/** @type {import('vscode').StatusBarItem | undefined} */
let playStatusBarItem;
/** @type {import('vscode').StatusBarItem | undefined} */
let menuStatusBarItem;
/** @type {import('vscode').OutputChannel | undefined} */
let outputChannel;

/** @type {import('./src/stations.js').RadioStation[]} */
let availableStations = [];
/** @type {import('./src/stations.js').RadioStation} */
let selectedStation;

/**
 * Tracks zero-setup HTML5 Webview audio fallback state when running in `webview` mode
 * or when no local CLI engine (`mpv`/`ffplay`/`cvlc`) is installed.
 */
let webviewPlayback = {
    active: false,
    state: 'stopped',
    volume: 70,
    isMuted: false,
    station: undefined,
};

/**
 * Truncates a string cleanly with an ellipsis when it exceeds `maxLength`.
 *
 * @param {string} value
 * @param {number} maxLength
 * @returns {string}
 */
function truncateLabel(value, maxLength) {
    if (value.length <= maxLength) {
        return value;
    }
    return `${value.slice(0, maxLength - 1).trimEnd()}…`;
}

/**
 * Returns the unified playback snapshot across CLI and Webview audio modes.
 *
 * @returns {import('./src/playerManager.js').PlayerStateSnapshot}
 */
function getUnifiedPlaybackSnapshot() {
    if (webviewPlayback.active) {
        return {
            state: /** @type {any} */ (webviewPlayback.state),
            station: webviewPlayback.station ?? selectedStation,
            volume: webviewPlayback.volume,
            isMuted: webviewPlayback.isMuted,
            engineName: 'webview',
            reconnectAttempt: 0,
            nowPlaying: undefined,
        };
    }
    return playerManager.getSnapshot();
}

/**
 * True when either CLI or Webview audio playback is active.
 *
 * @returns {boolean}
 */
function isAnyPlaybackActive() {
    return webviewPlayback.active || playerManager.isActive();
}

/**
 * Starts playback using CLI or Webview fallback according to `lofiRadio.playbackMode`.
 *
 * @param {import('./src/stations.js').RadioStation} station
 */
async function startPlayback(station) {
    const config = workspace.getConfiguration('lofiRadio');
    const mode = config.get('playbackMode', 'auto');
    const preferred = config.get('preferredPlayer', 'auto');

    let useWebview = mode === 'webview';
    if (mode === 'auto') {
        const cliPlayer = await resolvePlayer(preferred);
        if (!cliPlayer) {
            useWebview = true;
        }
    }

    if (useWebview) {
        if (playerManager.isActive()) {
            await playerManager.stop();
        }
        if (!sidebarProvider?.isReady()) {
            await commands.executeCommand('workbench.view.extension.lofi-radio');
            // Give VS Code a brief tick to resolve the sidebar webview before sending play.
            await new Promise((resolve) => setTimeout(resolve, 350));
        }

        const baseSnap = playerManager.getSnapshot();
        webviewPlayback = {
            active: true,
            state: 'starting',
            volume: baseSnap.volume,
            isMuted: baseSnap.isMuted,
            station,
        };
        const effectiveVol = webviewPlayback.isMuted ? 0 : webviewPlayback.volume;
        sidebarProvider?.postWebviewAudio('play', { url: station.url, volume: effectiveVol });
        syncUI();
        return;
    }

    if (webviewPlayback.active) {
        webviewPlayback.active = false;
        webviewPlayback.state = 'stopped';
        sidebarProvider?.postWebviewAudio('stop');
    }

    await playerManager.start(station);
}

/**
 * Stops playback cleanly across whichever backend (CLI or Webview) is currently active.
 */
async function stopPlayback() {
    if (webviewPlayback.active) {
        webviewPlayback.active = false;
        webviewPlayback.state = 'stopped';
        sidebarProvider?.postWebviewAudio('stop');
    }
    if (playerManager.isActive()) {
        await playerManager.stop();
    }
    syncUI();
}

/**
 * Sets volume across both CLI and Webview audio backends.
 *
 * @param {number} targetVolume
 * @param {import('vscode').ExtensionContext} context
 * @returns {Promise<number>}
 */
async function setPlaybackVolume(targetVolume, context) {
    const clamped = clampVolume(targetVolume);
    await context.globalState.update(STATE_KEY_VOLUME, clamped);
    webviewPlayback.volume = clamped;
    if (clamped > 0) {
        webviewPlayback.isMuted = false;
    }
    if (webviewPlayback.active) {
        sidebarProvider?.postWebviewAudio('volume', { volume: clamped });
    }
    await playerManager.setVolume(clamped);
    syncUI();
    return clamped;
}

/**
 * Toggles mute state across both CLI and Webview audio backends.
 */
async function togglePlaybackMute() {
    if (webviewPlayback.active) {
        webviewPlayback.isMuted = !webviewPlayback.isMuted;
        sidebarProvider?.postWebviewAudio('volume', {
            volume: webviewPlayback.isMuted ? 0 : webviewPlayback.volume,
        });
    }
    await playerManager.toggleMute();
    syncUI();
}

/**
 * Pushes updated state to both the Status Bar and Sidebar Webview.
 *
 * @param {import('vscode').ExtensionContext} [context]
 */
function syncUI() {
    if (!playerManager) {
        return;
    }
    const snapshot = getUnifiedPlaybackSnapshot();
    renderStatusBar(snapshot);
    sidebarProvider?.postState();
}

/**
 * Refreshes both Status Bar items based on the latest player snapshot and focus timer.
 *
 * @param {import('./src/playerManager.js').PlayerStateSnapshot} snapshot
 */
function renderStatusBar(snapshot) {
    if (!playStatusBarItem || !menuStatusBarItem) {
        return;
    }

    const config = workspace.getConfiguration('lofiRadio');
    const showTrackInline = config.get('showTrackInStatusBar', false);
    const station = snapshot.station ?? selectedStation;
    const volumeLabel = snapshot.isMuted ? 'Muted' : `${snapshot.volume}%`;
    const timer = focusTimer?.getSnapshot();

    let timerBadge = '';
    if (timer && timer.remainingMs > 0) {
        if (timer.phase === 'focus') {
            timerBadge = ` · $(flame) ${timer.formattedRemaining}`;
        } else if (timer.phase === 'break') {
            timerBadge = ` · $(coffee) Break ${timer.formattedRemaining}`;
        } else if (timer.phase === 'sleep') {
            timerBadge = ` · $(watch) ${timer.formattedRemaining}`;
        }
    }

    if (snapshot.state === 'starting') {
        playStatusBarItem.text = `$(loading~spin) Connecting...`;
    } else if (snapshot.state === 'reconnecting') {
        playStatusBarItem.text = `$(sync~spin) Reconnecting (${snapshot.reconnectAttempt}/3)...`;
    } else if (snapshot.state === 'playing') {
        const icon = snapshot.isMuted ? '$(mute)' : '$(debug-pause)';
        const label = showTrackInline && snapshot.nowPlaying
            ? truncateLabel(snapshot.nowPlaying, 30)
            : station.name;
        playStatusBarItem.text = `${icon} ${label}${timerBadge}`;
    } else if (timer?.phase === 'break') {
        playStatusBarItem.text = `$(coffee) Break ${timer.formattedRemaining}`;
    } else {
        playStatusBarItem.text = `$(play) Lofi Radio`;
    }

    const tooltip = new MarkdownString('', true);
    tooltip.supportThemeIcons = true;
    tooltip.appendMarkdown(`**Lofi Radio** — ${station.name}\n\n`);
    if (snapshot.nowPlaying) {
        tooltip.appendMarkdown(`- **Now Playing:** ${snapshot.nowPlaying}\n`);
    }
    tooltip.appendMarkdown(`- **Status:** ${snapshot.state}\n`);
    tooltip.appendMarkdown(`- **Volume:** ${volumeLabel}\n`);
    if (snapshot.engineName) {
        tooltip.appendMarkdown(`- **Engine:** \`${snapshot.engineName}\`\n`);
    }
    if (timer && timer.remainingMs > 0) {
        const phaseLabel =
            timer.phase === 'focus'
                ? 'Pomodoro Focus'
                : timer.phase === 'break'
                    ? 'Pomodoro Break'
                    : 'Sleep Timer';
        tooltip.appendMarkdown(`- **${phaseLabel}:** ${timer.formattedRemaining} remaining\n`);
    }
    if (timer && timer.completedToday > 0) {
        tooltip.appendMarkdown(
            `- **Focus Today:** ${timer.completedToday} session${timer.completedToday === 1 ? '' : 's'} (${timer.focusMinutesToday} min)\n`
        );
    }
    tooltip.appendMarkdown(`\nClick to ${snapshot.state === 'stopped' ? 'play' : 'stop'} (\`Ctrl+Alt+L\` / \`Cmd+Alt+L\`)`);

    playStatusBarItem.tooltip = tooltip;
    menuStatusBarItem.tooltip = `Lofi Radio Controls · ${station.name} (${volumeLabel})`;
}

/**
 * Loads stations from defaults + user settings and resolves the active station.
 *
 * @param {import('vscode').ExtensionContext} context
 */
function refreshStations(context) {
    const config = workspace.getConfiguration('lofiRadio');
    availableStations = getAllStations(config.get('customStations', []));

    const savedId = selectedStation?.id ?? context.globalState.get(STATE_KEY_STATION_ID);
    selectedStation = findStationById(availableStations, savedId);
}

/**
 * Returns persisted favorite station IDs from globalState.
 *
 * @param {import('vscode').ExtensionContext} context
 * @returns {string[]}
 */
function getFavoriteIds(context) {
    const stored = context.globalState.get(STATE_KEY_FAVORITES, []);
    return Array.isArray(stored) ? stored : [];
}

/**
 * Toggles favorite status for a station (defaults to the currently selected station).
 *
 * @param {import('vscode').ExtensionContext} context
 * @param {string} [stationId]
 */
async function handleToggleFavorite(context, stationId = selectedStation.id) {
    const target = availableStations.find((s) => s.id === stationId) ?? selectedStation;
    const { favoriteIds, isFavorite } = toggleFavoriteId(getFavoriteIds(context), target.id);
    await context.globalState.update(STATE_KEY_FAVORITES, favoriteIds);
    syncUI();
    window.setStatusBarMessage(
        isFavorite
            ? `Lofi Radio: ★ Starred ${target.name}`
            : `Lofi Radio: Removed ${target.name} from favorites`,
        2500
    );
}

/**
 * Prompts the user to pick a radio station with inline favorite pinning.
 *
 * @param {import('vscode').ExtensionContext} context
 */
async function handleSelectStation(context) {
    const quickPick = window.createQuickPick();
    quickPick.title = 'Lofi Radio: Select Station';
    quickPick.placeholder = 'Choose a station to stream (click ★ on the right to pin favorites)';
    quickPick.matchOnDescription = true;
    quickPick.matchOnDetail = true;

    const buildItems = () => {
        const favIds = getFavoriteIds(context);
        const favSet = new Set(favIds);
        const ordered = sortStationsWithFavorites(availableStations, favIds);

        return ordered.map((station) => {
            const isFav = favSet.has(station.id);
            const isCurrent = station.id === selectedStation.id;
            const prefix = isCurrent ? '$(check) ' : isFav ? '$(star-full) ' : '';
            const tags = [isFav ? 'Favorite' : '', station.isCustom ? 'Custom' : ''].filter(Boolean).join(' · ');

            return {
                label: `${prefix}${station.name}`,
                description: tags,
                detail: station.description,
                station,
                buttons: [
                    {
                        iconPath: new ThemeIcon(isFav ? 'star-full' : 'star-empty'),
                        tooltip: isFav ? 'Remove from favorites' : 'Pin to favorites',
                    },
                ],
            };
        });
    };

    quickPick.items = buildItems();

    quickPick.onDidTriggerItemButton(async ({ item }) => {
        const { favoriteIds } = toggleFavoriteId(getFavoriteIds(context), item.station.id);
        await context.globalState.update(STATE_KEY_FAVORITES, favoriteIds);
        quickPick.items = buildItems();
        sidebarProvider?.postState();
    });

    quickPick.onDidAccept(async () => {
        const picked = quickPick.selectedItems[0];
        quickPick.hide();
        if (!picked) {
            return;
        }
        selectedStation = picked.station;
        await context.globalState.update(STATE_KEY_STATION_ID, selectedStation.id);
        await startPlayback(selectedStation);
    });

    quickPick.onDidHide(() => quickPick.dispose());
    quickPick.show();
}

/**
 * Prompts the user to pick a preset volume or enter a custom value (0–100).
 *
 * @param {import('vscode').ExtensionContext} context
 */
async function handleSetVolume(context) {
    const snapshot = getUnifiedPlaybackSnapshot();
    const presets = [
        { label: '$(mute) Mute (0%)', volume: 0 },
        { label: '$(unmute) Quiet (25%)', volume: 25 },
        { label: '$(unmute) Focus (50%)', volume: 50 },
        { label: '$(unmute) Default (70%)', volume: 70 },
        { label: '$(unmute) Loud (90%)', volume: 90 },
        { label: '$(unmute) Max (100%)', volume: 100 },
        { label: '$(edit) Custom Volume...', volume: -1 },
    ];

    const picked = await window.showQuickPick(presets, {
        title: `Lofi Radio: Set Volume (Current: ${snapshot.isMuted ? 'Muted' : `${snapshot.volume}%`})`,
        placeHolder: 'Select a volume preset or enter a custom number',
    });

    if (!picked) {
        return;
    }

    let targetVolume = picked.volume;
    if (targetVolume === -1) {
        const input = await window.showInputBox({
            title: 'Lofi Radio: Custom Volume',
            prompt: 'Enter a volume level between 0 and 100',
            value: String(snapshot.volume),
            validateInput: (val) => {
                const n = Number(val);
                if (!val.trim() || !Number.isFinite(n) || n < 0 || n > 100) {
                    return 'Please enter a number between 0 and 100.';
                }
                return undefined;
            },
        });

        if (input === undefined) {
            return;
        }
        targetVolume = clampVolume(Number(input));
    }

    await setPlaybackVolume(targetVolume, context);
}

/**
 * Configures or cancels a one-shot sleep timer that automatically stops playback.
 */
async function handleSetSleepTimer() {
    const timer = focusTimer.getSnapshot();
    const options = [
        { label: '$(watch) 15 minutes', minutes: 15 },
        { label: '$(watch) 25 minutes', minutes: 25 },
        { label: '$(watch) 45 minutes', minutes: 45 },
        { label: '$(watch) 60 minutes', minutes: 60 },
        { label: '$(edit) Custom minutes...', minutes: -1 },
    ];

    if (timer.mode !== 'idle') {
        options.unshift({ label: '$(close) Cancel Active Timer', minutes: 0 });
    }

    const picked = await window.showQuickPick(options, {
        title: 'Lofi Radio: Sleep Timer',
        placeHolder: 'Automatically stop music after a set duration',
    });

    if (!picked) {
        return;
    }

    if (picked.minutes === 0) {
        focusTimer.stop();
        window.showInformationMessage('Lofi Radio: Timer cancelled.');
        return;
    }

    let minutes = picked.minutes;
    if (minutes === -1) {
        const input = await window.showInputBox({
            title: 'Lofi Radio: Custom Sleep Timer',
            prompt: 'Enter duration in minutes (1–480)',
            value: '30',
            validateInput: (val) => {
                const n = Number(val);
                if (!val.trim() || !Number.isInteger(n) || n < 1 || n > 480) {
                    return 'Enter a whole number between 1 and 480 minutes.';
                }
                return undefined;
            },
        });

        if (input === undefined) {
            return;
        }
        minutes = Number(input);
    }

    if (!isAnyPlaybackActive()) {
        await startPlayback(selectedStation);
    }

    focusTimer.startSleep(minutes);
    window.showInformationMessage(`Lofi Radio: Sleep timer set for ${minutes} minutes.`);
}

/**
 * Starts, skips break, or stops a repeating Pomodoro work/break focus loop.
 */
async function handleStartPomodoro() {
    const timer = focusTimer.getSnapshot();
    const options = [
        { label: '$(flame) Classic Pomodoro (25m Focus / 5m Break)', work: 25, rest: 5 },
        { label: '$(flame) Deep Work (50m Focus / 10m Break)', work: 50, rest: 10 },
        { label: '$(flame) Sprint (15m Focus / 3m Break)', work: 15, rest: 3 },
        { label: '$(edit) Custom Focus / Break...', work: -1, rest: -1 },
    ];

    if (timer.mode === 'pomodoro' && timer.phase === 'break') {
        options.unshift({ label: '$(debug-continue) Skip Break & Resume Focus', work: -2, rest: -2 });
    }
    if (timer.mode !== 'idle') {
        options.unshift({ label: '$(close) Stop Active Timer', work: 0, rest: 0 });
    }

    const statsSummary = timer.completedToday > 0
        ? `Today: ${timer.completedToday} session${timer.completedToday === 1 ? '' : 's'} (${timer.focusMinutesToday} min)`
        : 'Music plays during focus and pauses automatically during breaks';

    const picked = await window.showQuickPick(options, {
        title: 'Lofi Radio: Pomodoro Focus Loop',
        placeHolder: statsSummary,
    });

    if (!picked) {
        return;
    }

    if (picked.work === 0) {
        focusTimer.stop();
        window.showInformationMessage('Lofi Radio: Pomodoro stopped.');
        return;
    }

    if (picked.work === -2) {
        focusTimer.skipBreak();
        return;
    }

    let workMinutes = picked.work;
    let breakMinutes = picked.rest;

    if (workMinutes === -1) {
        const workInput = await window.showInputBox({
            title: 'Pomodoro Focus Duration',
            prompt: 'Focus duration in minutes (5–180)',
            value: '25',
            validateInput: (val) => {
                const n = Number(val);
                if (!val.trim() || !Number.isInteger(n) || n < 5 || n > 180) {
                    return 'Enter a whole number between 5 and 180.';
                }
                return undefined;
            },
        });
        if (workInput === undefined) {
            return;
        }

        const breakInput = await window.showInputBox({
            title: 'Pomodoro Break Duration',
            prompt: 'Break duration in minutes (1–60)',
            value: '5',
            validateInput: (val) => {
                const n = Number(val);
                if (!val.trim() || !Number.isInteger(n) || n < 1 || n > 60) {
                    return 'Enter a whole number between 1 and 60.';
                }
                return undefined;
            },
        });
        if (breakInput === undefined) {
            return;
        }

        workMinutes = Number(workInput);
        breakMinutes = Number(breakInput);
    }

    if (!isAnyPlaybackActive()) {
        await startPlayback(selectedStation);
    }

    focusTimer.startPomodoro(workMinutes, breakMinutes);
    window.showInformationMessage(
        `Lofi Radio: Pomodoro started (${workMinutes}m focus / ${breakMinutes}m break).`
    );
}

/**
 * Opens a unified QuickPick control hub for playback, sidebar, stations, volume, Pomodoro, timer, and logs.
 *
 * @param {import('vscode').ExtensionContext} context
 */
async function handleShowMenu(context) {
    const snapshot = getUnifiedPlaybackSnapshot();
    const timer = focusTimer.getSnapshot();
    const isActive = isAnyPlaybackActive();
    const volumeLabel = snapshot.isMuted ? 'Muted' : `${snapshot.volume}%`;
    const pomodoroDesc = timer.mode === 'pomodoro'
        ? `${timer.phase === 'break' ? 'Break' : 'Focus'} · ${timer.formattedRemaining} left`
        : timer.completedToday > 0
            ? `${timer.completedToday} done today`
            : 'Off';
    const sleepDesc = timer.mode === 'sleep' ? `${timer.formattedRemaining} left` : 'Off';

    const items = [
        {
            label: isActive ? '$(debug-stop) Stop Playback' : '$(play) Start Playback',
            description: selectedStation.name,
            action: 'toggle',
        },
        {
            label: '$(layout-sidebar-left) Open Sidebar Player & Ambient Mixer',
            description: 'Rain · Fireplace · Vinyl · Visualizer',
            action: 'sidebar',
        },
        {
            label: '$(radio-tower) Switch Station',
            description: selectedStation.name,
            action: 'station',
        },
        {
            label: getFavoriteIds(context).includes(selectedStation.id)
                ? '$(star-full) Unstar Current Station'
                : '$(star-empty) Star Current Station',
            description: selectedStation.name,
            action: 'favorite',
        },
        {
            label: '$(unmute) Set Volume',
            description: volumeLabel,
            action: 'volume',
        },
        {
            label: snapshot.isMuted ? '$(unmute) Unmute' : '$(mute) Mute',
            description: snapshot.isMuted ? 'Restore volume' : 'Silence stream',
            action: 'mute',
        },
        {
            label: '$(flame) Pomodoro Focus Loop',
            description: pomodoroDesc,
            action: 'pomodoro',
        },
        {
            label: '$(watch) Sleep Timer',
            description: sleepDesc,
            action: 'timer',
        },
        {
            label: '$(output) Show Diagnostic Logs',
            description: 'Open Lofi Radio Output channel',
            action: 'logs',
        },
    ];

    const picked = await window.showQuickPick(items, {
        title: 'Lofi Radio Controls',
        placeHolder: `${selectedStation.name} · ${volumeLabel}`,
    });

    if (!picked) {
        return;
    }

    switch (picked.action) {
        case 'toggle':
            if (isActive) {
                focusTimer.stop();
                await stopPlayback();
            } else {
                await startPlayback(selectedStation);
            }
            break;
        case 'sidebar':
            await commands.executeCommand('workbench.view.extension.lofi-radio');
            break;
        case 'station':
            await handleSelectStation(context);
            break;
        case 'favorite':
            await handleToggleFavorite(context);
            break;
        case 'volume':
            await handleSetVolume(context);
            break;
        case 'mute':
            await togglePlaybackMute();
            break;
        case 'pomodoro':
            await handleStartPomodoro();
            break;
        case 'timer':
            await handleSetSleepTimer();
            break;
        case 'logs':
            outputChannel?.show(true);
            break;
    }
}

/**
 * Activates the Lofi Radio extension.
 *
 * @param {import('vscode').ExtensionContext} context - VS Code extension context.
 */
export function activate(context) {
    outputChannel = window.createOutputChannel('Lofi Radio');
    context.subscriptions.push(outputChannel);

    const config = workspace.getConfiguration('lofiRadio');
    const savedVolume = context.globalState.get(STATE_KEY_VOLUME);
    const initialVolume =
        typeof savedVolume === 'number'
            ? clampVolume(savedVolume)
            : clampVolume(config.get('defaultVolume', 70));

    webviewPlayback.volume = initialVolume;
    refreshStations(context);

    playStatusBarItem = window.createStatusBarItem('lofi-radio.play', StatusBarAlignment.Right, 100);
    playStatusBarItem.name = 'Lofi Radio';
    playStatusBarItem.command = 'lofi-radio.togglePlay';
    playStatusBarItem.text = '$(play) Lofi Radio';
    playStatusBarItem.show();

    menuStatusBarItem = window.createStatusBarItem('lofi-radio.menu', StatusBarAlignment.Right, 99);
    menuStatusBarItem.name = 'Lofi Radio Controls';
    menuStatusBarItem.command = 'lofi-radio.showMenu';
    menuStatusBarItem.text = '$(settings-gear)';
    menuStatusBarItem.show();

    context.subscriptions.push(playStatusBarItem, menuStatusBarItem);

    focusTimer = new FocusTimer({
        initialStats: normalizeFocusStats(context.globalState.get(STATE_KEY_FOCUS_STATS)),
        onTick: () => syncUI(),
        onStatsChange: (stats) => {
            context.globalState.update(STATE_KEY_FOCUS_STATS, stats);
        },
        onSleepComplete: async (minutes) => {
            await stopPlayback();
            window.showInformationMessage(`Lofi Radio: ${minutes}-minute sleep timer complete. Playback stopped.`);
        },
        onFocusComplete: async (stats, breakMinutes) => {
            await stopPlayback();
            const choice = await window.showInformationMessage(
                `Lofi Radio: Focus block #${stats.completedSessions} complete! Taking a ${breakMinutes}-minute break.`,
                'Skip Break',
                'Stop Pomodoro'
            );
            if (choice === 'Skip Break') {
                focusTimer.skipBreak();
            } else if (choice === 'Stop Pomodoro') {
                focusTimer.stop();
            }
        },
        onBreakComplete: async (workMinutes) => {
            await startPlayback(selectedStation);
            const choice = await window.showInformationMessage(
                `Lofi Radio: Break over! Starting ${workMinutes}-minute focus block.`,
                'Stop Pomodoro'
            );
            if (choice === 'Stop Pomodoro') {
                focusTimer.stop();
                await stopPlayback();
            }
        },
    });

    playerManager = new PlayerManager({
        initialVolume,
        autoReconnect: config.get('autoReconnect', true),
        preferredPlayer: config.get('preferredPlayer', 'auto'),
        onStateChange: (snapshot) => {
            if (snapshot.state === 'stopped' && focusTimer?.getSnapshot().mode === 'sleep') {
                focusTimer.stop();
            }
            syncUI();
        },
        onError: (message) => {
            window.showErrorMessage(message, 'Show Logs').then((choice) => {
                if (choice === 'Show Logs') {
                    outputChannel?.show(true);
                }
            });
        },
        onLog: (line) => {
            const timestamp = new Date().toISOString();
            outputChannel?.appendLine(`[${timestamp}] ${line}`);
        },
        onStreamExhausted: async (failedStation) => {
            const fallback = await findHealthyFallbackStation(
                availableStations,
                getFavoriteIds(context),
                failedStation.id,
                (line) => outputChannel?.appendLine(`[${new Date().toISOString()}] ${line}`)
            );
            if (!fallback) {
                return false;
            }
            selectedStation = fallback;
            await context.globalState.update(STATE_KEY_STATION_ID, fallback.id);
            window.showInformationMessage(
                `Lofi Radio: "${failedStation.name}" is unavailable. Switched to "${fallback.name}".`
            );
            await startPlayback(fallback);
            return true;
        },
    });

    sidebarProvider = new LofiSidebarProvider({
        getState: () => {
            const favIds = getFavoriteIds(context);
            return {
                playback: getUnifiedPlaybackSnapshot(),
                timer: focusTimer.getSnapshot(),
                stations: sortStationsWithFavorites(availableStations, favIds),
                selectedStationId: selectedStation.id,
                favoriteIds: favIds,
            };
        },
        onMessage: async (msg) => {
            if (!msg || typeof msg !== 'object') {
                return;
            }
            switch (msg.type) {
                case 'ready':
                    sidebarProvider?.postState();
                    break;
                case 'togglePlay':
                    if (isAnyPlaybackActive()) {
                        focusTimer.stop();
                        await stopPlayback();
                    } else {
                        await startPlayback(selectedStation);
                    }
                    break;
                case 'toggleMute':
                    await togglePlaybackMute();
                    break;
                case 'setVolume':
                    await setPlaybackVolume(Number(msg.volume), context);
                    break;
                case 'selectStation': {
                    const nextStation = availableStations.find((s) => s.id === msg.stationId);
                    if (nextStation) {
                        selectedStation = nextStation;
                        await context.globalState.update(STATE_KEY_STATION_ID, nextStation.id);
                        await startPlayback(nextStation);
                    }
                    break;
                }
                case 'toggleFavorite':
                    await handleToggleFavorite(context, msg.stationId);
                    break;
                case 'startPomodoro':
                    await handleStartPomodoro();
                    break;
                case 'setSleepTimer':
                    await handleSetSleepTimer();
                    break;
                case 'webviewAudioState':
                    if (webviewPlayback.active) {
                        if (msg.state === 'playing') {
                            webviewPlayback.state = 'playing';
                            syncUI();
                        } else if (msg.state === 'error') {
                            webviewPlayback.active = false;
                            webviewPlayback.state = 'stopped';
                            syncUI();
                            window.showErrorMessage(
                                `Webview audio failed to load "${selectedStation.name}". Try another station or install mpv.`
                            );
                        }
                    }
                    break;
            }
        },
    });

    context.subscriptions.push(
        window.registerWebviewViewProvider('lofiRadio.playerView', sidebarProvider, {
            webviewOptions: { retainContextWhenHidden: true },
        })
    );

    syncUI();

    context.subscriptions.push(
        commands.registerCommand('lofi-radio.togglePlay', async () => {
            if (isAnyPlaybackActive()) {
                focusTimer.stop();
                await stopPlayback();
            } else {
                await startPlayback(selectedStation);
            }
        }),
        commands.registerCommand('lofi-radio.openSidebar', () =>
            commands.executeCommand('workbench.view.extension.lofi-radio')
        ),
        commands.registerCommand('lofi-radio.selectStation', () => handleSelectStation(context)),
        commands.registerCommand('lofi-radio.toggleFavorite', () => handleToggleFavorite(context)),
        commands.registerCommand('lofi-radio.setVolume', () => handleSetVolume(context)),
        commands.registerCommand('lofi-radio.volumeUp', async () => {
            const snap = getUnifiedPlaybackSnapshot();
            const next = await setPlaybackVolume((snap.isMuted ? 0 : snap.volume) + 10, context);
            window.setStatusBarMessage(`Lofi Radio: Volume ${next}%`, 2000);
        }),
        commands.registerCommand('lofi-radio.volumeDown', async () => {
            const snap = getUnifiedPlaybackSnapshot();
            const next = await setPlaybackVolume((snap.isMuted ? 0 : snap.volume) - 10, context);
            window.setStatusBarMessage(`Lofi Radio: Volume ${next}%`, 2000);
        }),
        commands.registerCommand('lofi-radio.toggleMute', () => togglePlaybackMute()),
        commands.registerCommand('lofi-radio.setSleepTimer', () => handleSetSleepTimer()),
        commands.registerCommand('lofi-radio.startPomodoro', () => handleStartPomodoro()),
        commands.registerCommand('lofi-radio.showMenu', () => handleShowMenu(context)),
        workspace.onDidChangeConfiguration(async (event) => {
            if (!event.affectsConfiguration('lofiRadio')) {
                return;
            }
            const updatedConfig = workspace.getConfiguration('lofiRadio');

            if (
                event.affectsConfiguration('lofiRadio.customStations') ||
                event.affectsConfiguration('lofiRadio.showTrackInStatusBar')
            ) {
                refreshStations(context);
                syncUI();
            }

            if (event.affectsConfiguration('lofiRadio.defaultVolume')) {
                const nextVolume = clampVolume(updatedConfig.get('defaultVolume', 70));
                await setPlaybackVolume(nextVolume, context);
            }

            if (
                event.affectsConfiguration('lofiRadio.autoReconnect') ||
                event.affectsConfiguration('lofiRadio.preferredPlayer')
            ) {
                playerManager.updatePreferences({
                    autoReconnect: updatedConfig.get('autoReconnect', true),
                    preferredPlayer: updatedConfig.get('preferredPlayer', 'auto'),
                });
            }
        })
    );
}

/**
 * Cleans up timers and terminates any active audio player process on extension shutdown.
 */
export function deactivate() {
    focusTimer?.dispose();
    playerManager?.dispose();
}
