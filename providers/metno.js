"use strict";

const {
    fetchSafeJson,
    fetchCachedImageUrl,
    computeVisibleTiles,
    selectFrameTimestamps,
    sanitizeHttpsUrl,
    parseFiniteNumber,
    samplePngCenter3x3,
    buildRadarAnalysisFromTimeline,
    mapWithConcurrency
} = require("./base.js");

const YR_OBS_META_URL = "https://tiles.yr.no/api/precipitation-observations/available.json";
const YR_NOWCAST_META_URL = "https://tiles.yr.no/api/precipitation-nowcast/available.json";
const METNO_MAX_ZOOM = 6;
const METNO_MAX_FRAMES = 36;

// Official MET Norway / Yr precipitation RGB palette -> numeric mm/h values
const YR_PALETTE = [
    { r: 0, g: 0, b: 0, mmh: 0 },
    { r: 255, g: 255, b: 255, mmh: 0 },
    { r: 145, g: 228, b: 255, mmh: 0.09 },
    { r: 94, g: 215, b: 255, mmh: 0.20 },
    { r: 0, g: 170, b: 255, mmh: 0.65 },
    { r: 0, g: 128, b: 255, mmh: 2.50 },
    { r: 0, g: 85, b: 255, mmh: 9.00 },
    { r: 122, g: 0, b: 135, mmh: 22.0 }
];

function sampleYrPngMmH(buf, px, py) {
    return samplePngCenter3x3(buf, px, py, (r, g, b, alpha) => {
        if (alpha < 16 || (r < 12 && g < 12 && b < 12) || (r > 246 && g > 246 && b > 246)) {
            return 0;
        }
        let bestDist = Infinity;
        let bestMmh = 0;
        for (let k = 0; k < YR_PALETTE.length; k++) {
            const c = YR_PALETTE[k];
            const dr = r - c.r;
            const dg = g - c.g;
            const db = b - c.b;
            const dist = dr * dr + dg * dg + db * db;
            if (dist < bestDist) {
                bestDist = dist;
                bestMmh = c.mmh;
            }
        }
        return bestMmh;
    });
}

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
    const fetcher = async () => {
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
        return { entries, maxZoom };
    };

    if (metadataCache && typeof metadataCache.getOrFetch === "function") {
        return metadataCache.getOrFetch(cacheKey, 4.5 * 60 * 1000, fetcher);
    }
    const cached = metadataCache ? metadataCache.get(cacheKey) : null;
    if (cached) return cached;
    const result = await fetcher();
    if (metadataCache) metadataCache.set(cacheKey, result, 4.5 * 60 * 1000);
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
    // Respect configured frameStep (default 10 min; smooth advection interpolates cleanly while cutting tile requests ~47%)
    const effectiveStep = configuredStep;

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

    // Exact center tile & pixel coordinate for 1:1 radar-synced footer sparkline
    const numTiles = 2 ** tileZoom;
    const exactTileX = ((viewport.lon + 180) / 360) * numTiles;
    const latRad = (viewport.lat * Math.PI) / 180;
    const exactTileY = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * numTiles;
    const centerTileX = ((Math.floor(exactTileX) % numTiles) + numTiles) % numTiles;
    const centerTileY = Math.max(0, Math.min(numTiles - 1, Math.floor(exactTileY)));
    const centerPx = Math.max(0, Math.min(255, Math.floor((exactTileX - Math.floor(exactTileX)) * 256)));
    const centerPy = Math.max(0, Math.min(255, Math.floor((exactTileY - Math.floor(exactTileY)) * 256)));

    const frames = await mapWithConcurrency(selectedTs, 4, async (ts) => {
        const entry = byTs.get(ts);
        let centerRateMmH = null;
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
                    if (tile.x === centerTileX && tile.y === centerTileY) {
                        const token = proxiedUrl.split("/").pop();
                        const cachedEntry = frameCache.getByToken(token);
                        if (cachedEntry?.buffer) {
                            centerRateMmH = sampleYrPngMmH(cachedEntry.buffer, centerPx, centerPy);
                        }
                    }
                    frameTiles.push({ z: tile.z, x: tile.x, y: tile.y, tx: tile.tx, url: proxiedUrl });
                }
            } catch (error) {
                log("DEBUG", `[MET Norway] Tile failed (${tile.z}/${tile.x}/${tile.y}): ${error.message}`);
            }
        }
        return frameTiles.length > 0
            ? {
                timestamp: new Date(ts).toISOString(),
                timestampMs: ts,
                mins: Math.round((ts - baseNowMs) / 60000),
                centerRateMmH,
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

    const futurePoints = validFrames
        .filter(f => f.mins >= 0 && typeof f.centerRateMmH === "number")
        .map(f => ({ mins: f.mins, rateMmH: f.centerRateMmH, timestampMs: f.timestampMs }));
    const radarAnalysis = futurePoints.length >= 2
        ? buildRadarAnalysisFromTimeline(futurePoints, config.minPrecipitation ?? 0.1, config.showIfRainWithin ?? 120)
        : null;

    return {
        renderMode: "tiles",
        tilePixelMode: "yr-chroma",
        tileZoom,
        maxZoom: meta.maxZoom,
        radarAnalysis,
        frames: validFrames.map(({ timestamp, mins, tiles: frameTiles }) => ({
            timestamp,
            mins,
            tiles: frameTiles
        }))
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
    minVisiblePollIntervalMs: 5 * 60 * 1000,
    hasRadarAnalysis: true,
    legendGradient: {
        dark: "linear-gradient(to right, #00e5ff, #00ff55, #ffee00, #ff8800, #ff1744, #ff00ff)",
        light: "linear-gradient(to right, #0077ff, #00b844, #e6b800, #f06400, #d50032, #a300c4)"
    },
    isAvailable,
    isAutoRouteNordics,
    fetchData
};
