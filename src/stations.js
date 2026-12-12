/**
 * @fileoverview Curated radio station registry, favorite sorting, URL validation,
 * and lightweight stream health probing for Lofi Radio.
 */

/**
 * @typedef {Object} RadioStation
 * @property {string} id - Unique identifier for persistence.
 * @property {string} name - Human-readable station title shown in the UI.
 * @property {string} description - Short vibe/genre summary shown in QuickPick.
 * @property {string} url - Direct HTTP/HTTPS audio stream URL.
 * @property {boolean} [isCustom] - True when supplied by user settings.
 */

/** @type {readonly RadioStation[]} */
export const DEFAULT_STATIONS = Object.freeze([
    {
        id: 'lofi-hip-hop',
        name: 'Lofi Hip Hop',
        description: 'Chill beats to code & study to (Zeno.fm)',
        url: 'https://stream.zeno.fm/f3wvbbqmdg8uv',
    },
    {
        id: 'chillhop-beats',
        name: 'Chillhop & Study Beats',
        description: 'Warm instrumental hip-hop & jazzy grooves (Zeno.fm)',
        url: 'https://stream.zeno.fm/0r0xa792kwzuv',
    },
    {
        id: 'soma-fluid',
        name: 'Fluid',
        description: 'Instrumental hip-hop, future soul & liquid beats (SomaFM)',
        url: 'https://ice1.somafm.com/fluid-128-mp3',
    },
    {
        id: 'soma-groove-salad',
        name: 'Groove Salad',
        description: 'Downtempo ambient & chillout beats (SomaFM)',
        url: 'https://ice1.somafm.com/groovesalad-128-mp3',
    },
    {
        id: 'soma-lush',
        name: 'Lush',
        description: 'Mellow vocals with electronic & downtempo chill (SomaFM)',
        url: 'https://ice1.somafm.com/lush-128-mp3',
    },
    {
        id: 'soma-drone-zone',
        name: 'Drone Zone',
        description: 'Atmospheric ambient textures for deep focus (SomaFM)',
        url: 'https://ice1.somafm.com/dronezone-128-mp3',
    },
    {
        id: 'soma-deep-space-one',
        name: 'Deep Space One',
        description: 'Deep ambient electronic & space music (SomaFM)',
        url: 'https://ice1.somafm.com/deepspaceone-128-mp3',
    },
    {
        id: 'soma-space-station',
        name: 'Space Station Soma',
        description: 'Spaced-out mid-tempo electronica (SomaFM)',
        url: 'https://ice1.somafm.com/spacestation-128-mp3',
    },
    {
        id: 'soma-beat-blender',
        name: 'Beat Blender',
        description: 'Deep house & downtempo chill blend (SomaFM)',
        url: 'https://ice1.somafm.com/beatblender-128-mp3',
    },
    {
        id: 'soma-cliqhop',
        name: 'Cliqhop IDM',
        description: 'Blips, bleeps & intelligent dance music for coding (SomaFM)',
        url: 'https://ice1.somafm.com/cliqhop-128-mp3',
    },
    {
        id: 'soma-vaporwaves',
        name: 'Vaporwaves',
        description: 'Synthwave, chillwave & retro-futuristic vibes (SomaFM)',
        url: 'https://ice1.somafm.com/vaporwaves-128-mp3',
    },
    {
        id: 'soma-secret-agent',
        name: 'Secret Agent',
        description: 'Downtempo lounge & stylish spy-film grooves (SomaFM)',
        url: 'https://ice1.somafm.com/secretagent-128-mp3',
    },
    {
        id: 'soma-suburbs-of-goa',
        name: 'Suburbs of Goa',
        description: 'Desi-influenced Asian world beats & chillout (SomaFM)',
        url: 'https://ice1.somafm.com/suburbsofgoa-128-mp3',
    },
    {
        id: 'soma-defcon',
        name: 'DEF CON Radio',
        description: 'Electronic & hacking focus tracks (SomaFM)',
        url: 'https://ice1.somafm.com/defcon-128-mp3',
    },
]);

/**
 * Validates that a station URL uses HTTP or HTTPS to prevent local file or protocol abuse.
 *
 * @param {unknown} rawUrl - Candidate stream URL.
 * @returns {boolean} True when the URL is a valid http(s) URL.
 */
export function isValidStreamUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
        return false;
    }

    try {
        const parsed = new URL(rawUrl.trim());
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

/**
 * Merges built-in stations with sanitized user-configured custom stations.
 *
 * @param {unknown} customStations - Raw `lofiRadio.customStations` setting array.
 * @returns {RadioStation[]} Combined list of valid radio stations.
 */
export function getAllStations(customStations) {
    const stations = [...DEFAULT_STATIONS];

    if (!Array.isArray(customStations)) {
        return stations;
    }

    customStations.forEach((entry, index) => {
        if (!entry || typeof entry !== 'object') {
            return;
        }

        const name = typeof entry.name === 'string' ? entry.name.trim() : '';
        const url = typeof entry.url === 'string' ? entry.url.trim() : '';
        const description =
            typeof entry.description === 'string' && entry.description.trim().length > 0
                ? entry.description.trim()
                : 'Custom stream';

        if (!name || !isValidStreamUrl(url)) {
            return;
        }

        stations.push({
            id: `custom-${index}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
            name,
            description,
            url,
            isCustom: true,
        });
    });

    return stations;
}

/**
 * Resolves a station by ID, falling back to the first available station.
 *
 * @param {RadioStation[]} stations - Available stations list.
 * @param {string | undefined} stationId - Previously selected station ID.
 * @returns {RadioStation} Matching station or default first station.
 */
export function findStationById(stations, stationId) {
    if (stationId) {
        const match = stations.find((s) => s.id === stationId);
        if (match) {
            return match;
        }
    }
    return stations[0];
}

/**
 * Returns a new station array with favorited stations pinned to the top,
 * preserving relative order within each group.
 *
 * @param {RadioStation[]} stations - Full station list.
 * @param {string[]} favoriteIds - Persisted favorite station IDs.
 * @returns {RadioStation[]} Sorted station list.
 */
export function sortStationsWithFavorites(stations, favoriteIds) {
    const favSet = new Set(Array.isArray(favoriteIds) ? favoriteIds : []);
    const favorites = [];
    const others = [];

    for (const station of stations) {
        if (favSet.has(station.id)) {
            favorites.push(station);
        } else {
            others.push(station);
        }
    }

    return [...favorites, ...others];
}

/**
 * Toggles a station ID in the favorites list without mutating the original array.
 *
 * @param {string[]} favoriteIds - Current favorite IDs.
 * @param {string} stationId - Target station ID.
 * @returns {{ favoriteIds: string[], isFavorite: boolean }} Updated list and new state.
 */
export function toggleFavoriteId(favoriteIds, stationId) {
    const list = Array.isArray(favoriteIds) ? [...favoriteIds] : [];
    const idx = list.indexOf(stationId);
    if (idx >= 0) {
        list.splice(idx, 1);
        return { favoriteIds: list, isFavorite: false };
    }
    list.push(stationId);
    return { favoriteIds: list, isFavorite: true };
}

/**
 * Probes whether a radio stream URL responds with a healthy HTTP status,
 * aborting immediately after headers arrive so no audio body is downloaded.
 *
 * @param {string} url - Stream URL to probe.
 * @param {number} [timeoutMs=4500] - Maximum wait time in milliseconds.
 * @returns {Promise<boolean>} True if the stream endpoint is reachable and healthy.
 */
export async function probeStreamHealth(url, timeoutMs = 4500) {
    if (!isValidStreamUrl(url)) {
        return false;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetch(url, {
            method: 'GET',
            redirect: 'follow',
            signal: controller.signal,
            headers: { 'User-Agent': 'Lofi-Radio-VSCode/0.1' },
        });
        const healthy = response.ok;
        // Abort body immediately because radio streams are infinite HTTP responses.
        controller.abort();
        return healthy;
    } catch {
        return false;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Finds the first reachable fallback station (excluding the failed station),
 * checking favorited stations first.
 *
 * @param {RadioStation[]} stations - Candidate stations.
 * @param {string[]} favoriteIds - Favorite station IDs to prioritize.
 * @param {string} failedStationId - Station ID that just failed.
 * @param {(line: string) => void} [onLog] - Optional logger.
 * @returns {Promise<RadioStation | undefined>} Healthy fallback station or undefined.
 */
export async function findHealthyFallbackStation(
    stations,
    favoriteIds,
    failedStationId,
    onLog = () => {}
) {
    const ordered = sortStationsWithFavorites(stations, favoriteIds).filter(
        (station) => station.id !== failedStationId
    );

    for (const candidate of ordered) {
        onLog(`Probing fallback station: ${candidate.name}...`);
        if (await probeStreamHealth(candidate.url)) {
            onLog(`Fallback station healthy: ${candidate.name}`);
            return candidate;
        }
    }

    return undefined;
}
