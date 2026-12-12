/**
 * @fileoverview Focus & Sleep timer engine supporting one-shot sleep timers,
 * repeating Pomodoro work/break loops, and daily completed-session tracking.
 */

/**
 * @typedef {'idle' | 'sleep' | 'pomodoro'} TimerMode
 */

/**
 * @typedef {'idle' | 'focus' | 'break' | 'sleep'} TimerPhase
 */

/**
 * @typedef {Object} FocusStats
 * @property {string} dateKey - Local YYYY-MM-DD date string.
 * @property {number} completedSessions - Number of focus blocks finished on `dateKey`.
 * @property {number} totalFocusMinutes - Total focus minutes completed on `dateKey`.
 */

/**
 * @typedef {Object} TimerSnapshot
 * @property {TimerMode} mode - Active timer mode.
 * @property {TimerPhase} phase - Current phase within the mode.
 * @property {number} remainingMs - Milliseconds remaining in the current phase.
 * @property {string} formattedRemaining - Concise MM:SS or Xh Ym countdown string.
 * @property {number} workMinutes - Configured focus block length in minutes.
 * @property {number} breakMinutes - Configured break length in minutes.
 * @property {number} completedToday - Completed Pomodoro focus sessions today.
 * @property {number} focusMinutesToday - Total Pomodoro focus minutes completed today.
 */

const TICK_INTERVAL_MS = 10000;

/**
 * Returns the local calendar date key (`YYYY-MM-DD`) for daily session rollovers.
 *
 * @param {Date} [now=new Date()]
 * @returns {string}
 */
export function getTodayDateKey(now = new Date()) {
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

/**
 * Normalizes persisted focus stats, resetting counts automatically on a new day.
 *
 * @param {unknown} rawStats - Raw value loaded from `globalState`.
 * @param {string} [todayKey=getTodayDateKey()] - Current local date key.
 * @returns {FocusStats}
 */
export function normalizeFocusStats(rawStats, todayKey = getTodayDateKey()) {
    if (
        rawStats &&
        typeof rawStats === 'object' &&
        rawStats.dateKey === todayKey &&
        Number.isFinite(rawStats.completedSessions) &&
        Number.isFinite(rawStats.totalFocusMinutes)
    ) {
        return {
            dateKey: todayKey,
            completedSessions: Math.max(0, Math.floor(rawStats.completedSessions)),
            totalFocusMinutes: Math.max(0, Math.floor(rawStats.totalFocusMinutes)),
        };
    }

    return {
        dateKey: todayKey,
        completedSessions: 0,
        totalFocusMinutes: 0,
    };
}

/**
 * Formats remaining milliseconds into a concise `MM:SS` or `Xh Ym` label.
 *
 * @param {number} remainingMs
 * @returns {string}
 */
export function formatRemainingTime(remainingMs) {
    const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    if (minutes >= 60) {
        const hours = Math.floor(minutes / 60);
        const remMins = minutes % 60;
        return `${hours}h ${remMins}m`;
    }
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Manages one-shot sleep timers and repeating Pomodoro focus/break cycles.
 */
export class FocusTimer {
    /**
     * @param {Object} options
     * @param {FocusStats} options.initialStats - Normalized daily focus stats.
     * @param {(snapshot: TimerSnapshot) => void} options.onTick - Called when timer state or countdown changes.
     * @param {(minutes: number) => void} options.onSleepComplete - Called when a sleep timer finishes.
     * @param {(stats: FocusStats, breakMinutes: number) => void} options.onFocusComplete - Called when a Pomodoro focus block finishes.
     * @param {(workMinutes: number) => void} options.onBreakComplete - Called when a Pomodoro break finishes.
     * @param {(stats: FocusStats) => void} options.onStatsChange - Called to persist updated daily stats.
     */
    constructor({
        initialStats,
        onTick,
        onSleepComplete,
        onFocusComplete,
        onBreakComplete,
        onStatsChange,
    }) {
        this._stats = normalizeFocusStats(initialStats);
        this._onTick = onTick;
        this._onSleepComplete = onSleepComplete;
        this._onFocusComplete = onFocusComplete;
        this._onBreakComplete = onBreakComplete;
        this._onStatsChange = onStatsChange;

        /** @type {TimerMode} */
        this._mode = 'idle';
        /** @type {TimerPhase} */
        this._phase = 'idle';
        this._workMinutes = 25;
        this._breakMinutes = 5;
        /** @type {number | undefined} */
        this._phaseEndTime = undefined;
        /** @type {NodeJS.Timeout | undefined} */
        this._phaseTimeout = undefined;
        /** @type {NodeJS.Timeout | undefined} */
        this._tickInterval = undefined;
    }

    /**
     * True when any sleep or Pomodoro timer is active.
     *
     * @returns {boolean}
     */
    isActive() {
        return this._mode !== 'idle';
    }

    /**
     * Returns an immutable snapshot of the current timer and today's stats.
     *
     * @returns {TimerSnapshot}
     */
    getSnapshot() {
        this._rolloverDayIfNeeded();
        const remainingMs = this._phaseEndTime ? Math.max(0, this._phaseEndTime - Date.now()) : 0;
        return {
            mode: this._mode,
            phase: this._phase,
            remainingMs,
            formattedRemaining: remainingMs > 0 ? formatRemainingTime(remainingMs) : '',
            workMinutes: this._workMinutes,
            breakMinutes: this._breakMinutes,
            completedToday: this._stats.completedSessions,
            focusMinutesToday: this._stats.totalFocusMinutes,
        };
    }

    /**
     * Starts a one-shot sleep timer that stops playback when finished.
     *
     * @param {number} minutes - Duration in minutes.
     */
    startSleep(minutes) {
        this._clearTimers();
        this._mode = 'sleep';
        this._phase = 'sleep';
        this._workMinutes = minutes;

        const durationMs = minutes * 60 * 1000;
        this._schedulePhase(durationMs, () => {
            this.stop();
            this._onSleepComplete(minutes);
        });
    }

    /**
     * Starts a repeating Pomodoro work/break loop.
     *
     * @param {number} [workMinutes=25] - Focus block duration in minutes.
     * @param {number} [breakMinutes=5] - Break duration in minutes.
     */
    startPomodoro(workMinutes = 25, breakMinutes = 5) {
        this._clearTimers();
        this._mode = 'pomodoro';
        this._workMinutes = workMinutes;
        this._breakMinutes = breakMinutes;
        this._beginFocusPhase();
    }

    /**
     * Skips an active Pomodoro break and immediately starts the next focus block.
     */
    skipBreak() {
        if (this._mode === 'pomodoro' && this._phase === 'break') {
            this._beginFocusPhase();
            this._onBreakComplete(this._workMinutes);
        }
    }

    /**
     * Cancels any active sleep or Pomodoro timer cleanly.
     */
    stop() {
        this._clearTimers();
        this._mode = 'idle';
        this._phase = 'idle';
        this._phaseEndTime = undefined;
        this._onTick(this.getSnapshot());
    }

    /**
     * Alias for `stop()` during extension shutdown.
     */
    dispose() {
        this._clearTimers();
        this._mode = 'idle';
        this._phase = 'idle';
        this._phaseEndTime = undefined;
    }

    /**
     * Starts a Pomodoro focus block.
     */
    _beginFocusPhase() {
        this._phase = 'focus';
        const durationMs = this._workMinutes * 60 * 1000;
        this._schedulePhase(durationMs, () => {
            this._rolloverDayIfNeeded();
            this._stats = {
                dateKey: this._stats.dateKey,
                completedSessions: this._stats.completedSessions + 1,
                totalFocusMinutes: this._stats.totalFocusMinutes + this._workMinutes,
            };
            this._onStatsChange({ ...this._stats });
            this._beginBreakPhase();
            this._onFocusComplete({ ...this._stats }, this._breakMinutes);
        });
    }

    /**
     * Starts a Pomodoro break block.
     */
    _beginBreakPhase() {
        this._phase = 'break';
        const durationMs = this._breakMinutes * 60 * 1000;
        this._schedulePhase(durationMs, () => {
            this._beginFocusPhase();
            this._onBreakComplete(this._workMinutes);
        });
    }

    /**
     * Schedules the active phase timeout and periodic UI tick interval.
     *
     * @param {number} durationMs
     * @param {() => void} onComplete
     */
    _schedulePhase(durationMs, onComplete) {
        this._clearTimers();
        this._phaseEndTime = Date.now() + durationMs;
        this._onTick(this.getSnapshot());

        this._phaseTimeout = setTimeout(() => {
            this._phaseTimeout = undefined;
            onComplete();
        }, durationMs);

        this._tickInterval = setInterval(() => {
            this._onTick(this.getSnapshot());
        }, TICK_INTERVAL_MS);
    }

    /**
     * Resets daily stats if the local calendar date has rolled over since last check.
     */
    _rolloverDayIfNeeded() {
        const todayKey = getTodayDateKey();
        if (this._stats.dateKey !== todayKey) {
            this._stats = normalizeFocusStats(undefined, todayKey);
            this._onStatsChange({ ...this._stats });
        }
    }

    /**
     * Clears pending timeout and interval handles.
     */
    _clearTimers() {
        if (this._phaseTimeout) {
            clearTimeout(this._phaseTimeout);
            this._phaseTimeout = undefined;
        }
        if (this._tickInterval) {
            clearInterval(this._tickInterval);
            this._tickInterval = undefined;
        }
    }
}
