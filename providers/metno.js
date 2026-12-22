"use strict";

const {
    fetchSafeJson,
    fetchCachedImageUrl,
    computeVisibleTiles,
    selectFrameTimestamps,
    sanitizeHttpsUrl,
    parseFiniteNumber,
    mapWithConcurrency
} = require("./base.js");

const YR_OBS_META_URL = "https://tiles.yr.no/api/precipitation-observations/available.json";
const YR_NOWCAST_META_URL = "https://tiles.yr.no/api/precipitation-nowcast/available.json";
const METNO_MAX_ZOOM = 6;
const METNO_MAX_FRAMES = 36;

function isAvailable(lat, lon) {
    return lat >= 53.152 && lat <= 74.0 && lon >= -7.981 && lon <= 40.611;
}

function isAutoRouteNordics(lat, lon) {
    // Official MET Norway precipitation-nowcast covers Norway, Sweden, Finland, and Denmark
    if (lat < 54.85 || lat > 72.5 || lon < 4.5 || lon > 32.0) {
        return false;
    }
    // Keep German North Sea islands (Sylt, Amrum) on DWD (with official DWD alerts)
    if (lat < 55.06 && lon < 8.65) {
        return false;
    }
    // Exclude Baltic states (Estonia, Latvia, Lithuania) south of the Gulf of Finland
    if (lat < 59.75 && lon > 20.5) {
        return false;
    }
    // Exclude NW Russia (St. Petersburg / Karelia) east of the Finnish border
    if (lat < 60.5 && lon > 28.9) {
        return false;
    }
    return true;
}

async function fetchMetadata(metadataCache, log) {
    const cacheKey = "metno:nordics:meta";
    const cached = metadataCache.get(cacheKey);
    if (cached) return cached;

    log("DEBUG", `[MET Norway] Fetching observations & nowcast metadata`);
    const [obs, nowcast] = await Promise.all([
        fetchSafeJson(YR_OBS_META_URL, 512 * 1024, "MET Norway Observations").catch(() => null),
        fetchSafeJson(YR_NOWCAST_META_URL, 512 * 1024, "MET Norway Nowcast")
    ]);

    const isSafeYrTemplate = (u) => {
        if (typeof u !== "string") return false;
        const probe = sanitizeHttpsUrl(u.replaceAll("{z}", "1").replaceAll("{x}", "0").replaceAll("{y}", "0"));
        return Boolean(probe && probe.startsWith("https://tiles.yr.no/"));
    };

    const byTime = new Map();
    if (obs && Array.isArray(obs.times)) {
        for (const item of obs.times) {
            const ts = Date.parse(item?.time);
            const pngUrl = item?.tiles?.png;
            if (Number.isFinite(ts) && isSafeYrTemplate(pngUrl)) {
                byTime.set(ts, { ts, timeIso: item.time, template: pngUrl, isForecast: false });
            }
        }
    }
    if (nowcast && Array.isArray(nowcast.times)) {
        for (const item of nowcast.times) {
            const ts = Date.parse(item?.time);
            const pngUrl = item?.tiles?.png;
            if (Number.isFinite(ts) && isSafeYrTemplate(pngUrl)) {
                byTime.set(ts, { ts, timeIso: item.time, template: pngUrl, isForecast: true });
            }
        }
    }

    const entries = [...byTime.values()].sort((a, b) => a.ts - b.ts);
    const maxZoom = Number.isInteger(nowcast?.maxzoom) ? nowcast.maxzoom : METNO_MAX_ZOOM;
    const result = { entries, maxZoom };
    metadataCache.set(cacheKey, result, 3 * 60 * 1000);
    return result;
}

async function fetchData({ config, nowMs, viewport, frameCache, metadataCache, log = () => {} }) {
    const meta = await fetchMetadata(metadataCache, log);
    if (meta.entries.length === 0) {
        const err = new Error("MET Norway returned no precipitation frames");
        err.errorCode = "NO_DATA";
        throw err;
    }

    const clampedPast = parseFiniteNumber(config.timePast, 30, 0, 90);
    const clampedFuture = parseFiniteNumber(config.timeFuture, 115, 0, 120);
    const configuredStep = parseFiniteNumber(config.frameStep, 10, 5, 60);
    // When smoothAnimation is enabled, use native 5-min frames (just like DWD) for fluid advection
    const effectiveStep = config.smoothAnimation === false ? configuredStep : 5;

    const byTs = new Map(meta.entries.map(e => [e.ts, e]));
    const selectedTs = selectFrameTimestamps({
        availableMs: meta.entries.map(e => e.ts),
        nowMs,
        timePast: clampedPast,
        timeFuture: clampedFuture,
        stepMin: effectiveStep,
        maxFrames: METNO_MAX_FRAMES
    });

    if (selectedTs.length === 0) {
        const err = new Error("No MET Norway frames matched the requested time window");
        err.errorCode = "STALE_DATA";
        throw err;
    }

    const { tileZoom, tiles } = computeVisibleTiles(viewport, meta.maxZoom, 0);
    const baseNowMs = Math.floor(nowMs / (5 * 60000)) * (5 * 60000);

    const frames = await mapWithConcurrency(selectedTs, 4, async (ts) => {
        const entry = byTs.get(ts);
        const frameTiles = [];
        for (const tile of tiles) {
            const tileUrl = entry.template
                .replaceAll("{z}", String(tile.z))
                .replaceAll("{x}", String(tile.x))
                .replaceAll("{y}", String(tile.y));
            const cacheKey = `metno|${tileUrl}`;
            try {
                const proxiedUrl = await fetchCachedImageUrl({
                    cacheKey,
                    url: tileUrl,
                    label: "MET Norway Tile",
                    frameCache,
                    ttlMs: 45 * 60 * 1000
                });
                if (proxiedUrl) {
                    frameTiles.push({ z: tile.z, x: tile.x, y: tile.y, tx: tile.tx, url: proxiedUrl });
                }
            } catch (error) {
                log("DEBUG", `[MET Norway] Tile failed (${tile.z}/${tile.x}/${tile.y}): ${error.message}`);
            }
        }
        return frameTiles.length > 0
            ? {
                timestamp: new Date(ts).toISOString(),
                mins: Math.round((ts - baseNowMs) / 60000),
                tiles: frameTiles
            }
            : null;
    });

    const validFrames = frames.filter(Boolean);
    if (validFrames.length === 0) {
        const err = new Error("All MET Norway tile requests failed");
        err.errorCode = "NO_DATA";
        throw err;
    }

    return {
        renderMode: "tiles",
        tilePixelMode: "yr-chroma",
        tileZoom,
        maxZoom: meta.maxZoom,
        frames: validFrames
    };
}

module.exports = {
    id: "metno",
    name: "MET Norway / Yr (Nordics)",
    attribution: "MET Norway (Yr)",
    attributionUrl: "https://tiles.yr.no/",
    renderMode: "tiles",
    tilePixelMode: "yr-chroma",
    supportsForecast: true,
    supportsAlerts: false,
    nativePrecipitationData: false,
    maxZoom: METNO_MAX_ZOOM,
    maxPastMin: 90,
    maxFutureMin: 115,
    nativeStepMin: 5,
    legendGradient: {
        dark: "linear-gradient(to right, #00e5ff, #00ff55, #ffee00, #ff8800, #ff1744, #ff00ff)",
        light: "linear-gradient(to right, #0077ff, #00b844, #e6b800, #f06400, #d50032, #a300c4)"
    },
    isAvailable,
    isAutoRouteNordics,
    fetchData
};
