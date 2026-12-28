"use strict";

const {
    createRateLimiter,
    fetchSafeJson,
    fetchWithMetaCache,
    fetchCachedImageUrl,
    computeVisibleTiles,
    computeCenterTilePixel,
    selectFrameTimestamps,
    sanitizeHttpsUrl,
    parseFiniteNumber,
    isInsideUsConus,
    samplePngCenter3x3,
    buildRadarAnalysisFromTimeline,
    mapWithConcurrency
} = require("./base.js");
const { fetchHrrrExtensionFrames } = require("./iem.js");

const DEFAULT_LIBREWXR_URL = "https://api.librewxr.net/public/weather-maps.json";
const LIBREWXR_MAX_ZOOM = 9;
const LIBREWXR_MAX_FRAMES = 14;
const LIBREWXR_MAX_PAST_MIN = 120;
const LIBREWXR_MAX_FUTURE_MIN = 60;
const LIBREWXR_COLOR_SCHEME = 0; // Raw dBZ grayscale (R = dBZ + 32): 6x smaller & enables DWD-grade smooth advection + exact center mm/h
const LIBREWXR_TILE_OPTIONS = "0_0"; // Unsmoothed raw dBZ without snow-bit offset so Marshall-Palmer decoding is exact

// Gentle fair-use rate limiter for the community LibreWXR server
const librewxrLimiter = createRateLimiter(120);

function isAvailable(lat, lon) {
    return lat >= -85.0511 && lat <= 85.0511 && lon >= -180 && lon <= 180;
}

function getEffectiveApiUrl(config) {
    const custom = sanitizeHttpsUrl(config?.customApiUrl);
    return custom || DEFAULT_LIBREWXR_URL;
}

/**
 * Pure Node.js (zero-dep) PNG center-pixel sampler for raw dBZ scheme=0 tiles.
 * Averages a 3x3 neighborhood around (px, py) to avoid single-pixel radar speckle.
 */
function sampleDbzPngMmH(buf, px, py) {
    return samplePngCenter3x3(buf, px, py, (r, _g, _b, alpha) => {
        if (alpha < 16 || r <= 36) return 0;
        const dbz = r - 32;
        return Math.pow(10, (dbz - 23.0103) / 16);
    });
}

async function fetchMetadata(apiUrl, metadataCache, log) {
    const cacheKey = `librewxr:meta:${apiUrl}`;
    const fetcher = async () => {
        log("DEBUG", `[LibreWXR] Fetching index: ${apiUrl}`);
        const data = await fetchSafeJson(apiUrl, 256 * 1024, "LibreWXR API");
        const isDefaultApi = apiUrl === DEFAULT_LIBREWXR_URL;
        let host = sanitizeHttpsUrl(data?.host, { allowPrivateLan: false })?.replace(/\/$/, "") || null;
        if (!host && !isDefaultApi) {
            // For self-hosted customApiUrl, allow a private-LAN tile host ONLY if it shares the exact configured origin
            const candidate = sanitizeHttpsUrl(data?.host, { allowPrivateLan: true });
            if (candidate) {
                try {
                    if (new URL(candidate).origin === new URL(apiUrl).origin) {
                        host = candidate.replace(/\/$/, "");
                    }
                } catch {
                    host = null;
                }
            }
        }
        if (!host) {
            const err = new Error("LibreWXR response missing valid public HTTPS host");
            err.errorCode = "INVALID_RESPONSE";
            throw err;
        }

        const past = Array.isArray(data?.radar?.past) ? data.radar.past : [];
        const nowcast = Array.isArray(data?.radar?.nowcast) ? data.radar.nowcast : [];
        const byTs = new Map();
        let latestPastMs = 0;

        const isSafePath = (p) => typeof p === "string" && /^\/[a-zA-Z0-9/_.-]+$/.test(p) && !p.startsWith("//") && !p.includes("..");

        for (const item of past) {
            const ts = Number(item?.time) * 1000;
            if (Number.isFinite(ts) && isSafePath(item?.path)) {
                if (ts > latestPastMs) latestPastMs = ts;
                byTs.set(ts, { ts, path: item.path, isForecast: false });
            }
        }
        for (const item of nowcast) {
            const ts = Number(item?.time) * 1000;
            if (Number.isFinite(ts) && isSafePath(item?.path) && !byTs.has(ts)) {
                byTs.set(ts, { ts, path: item.path, isForecast: true });
            }
        }

        const entries = [...byTs.values()].sort((a, b) => a.ts - b.ts);
        return { host, entries, latestPastMs };
    };

    return fetchWithMetaCache(metadataCache, cacheKey, 9 * 60 * 1000, fetcher);
}

/**
 * Resamples a mixed-cadence timeline (e.g. 10-min LibreWXR + 15-min HRRR) onto uniform slots
 * matching the radar animation step so each forecast frame aligns 1:1 with a sparkline bar.
 */
function resampleTimelineToStep(points, maxHorizonMin, anchorMs, stepMin = 10) {
    if (!Array.isArray(points) || points.length === 0) return [];
    const step = Math.max(5, Math.min(60, Math.round(stepMin)));
    const sorted = [...points].sort((a, b) => a.mins - b.mins);
    const maxSlot = Math.min(120, Math.max(step, Math.floor(maxHorizonMin / step) * step));
    const resampled = [];
    for (let m = 0; m <= maxSlot; m += step) {
        let rate = null;
        for (let i = 0; i < sorted.length; i++) {
            const p = sorted[i];
            if (Math.abs(p.mins - m) <= 2) {
                rate = p.rateMmH;
                break;
            }
            if (p.mins > m) {
                if (i > 0) {
                    const prev = sorted[i - 1];
                    const span = Math.max(1, p.mins - prev.mins);
                    const t = (m - prev.mins) / span;
                    rate = Number((prev.rateMmH + t * (p.rateMmH - prev.rateMmH)).toFixed(2));
                } else if (p.mins - m <= step) {
                    rate = p.rateMmH;
                }
                break;
            }
        }
        if (rate === null) {
            const last = sorted[sorted.length - 1];
            if (Math.abs(m - last.mins) <= step) rate = last.rateMmH;
        }
        if (rate !== null) {
            resampled.push({ mins: m, rateMmH: rate, timestampMs: anchorMs + m * 60000 });
        }
    }
    return resampled;
}

async function fetchData({ config, nowMs, viewport, frameCache, metadataCache, log = () => {} }) {
    const apiUrl = getEffectiveApiUrl(config);
    const meta = await fetchMetadata(apiUrl, metadataCache, log);
    if (meta.entries.length === 0) {
        const err = new Error("LibreWXR returned no radar frames");
        err.errorCode = "NO_DATA";
        throw err;
    }

    const anchorMs = meta.latestPastMs || nowMs;
    const clampedPast = parseFiniteNumber(config.timePast, 30, 0, LIBREWXR_MAX_PAST_MIN);
    const requestedFuture = parseFiniteNumber(config.timeFuture, 120, 0, 120);
    const clampedFuture = Math.min(requestedFuture, LIBREWXR_MAX_FUTURE_MIN);
    const configuredStep = parseFiniteNumber(config.frameStep, 10, 10, 60);

    const byTs = new Map(meta.entries.map(e => [e.ts, e]));
    const selectedTs = selectFrameTimestamps({
        availableMs: meta.entries.map(e => e.ts),
        nowMs: anchorMs,
        timePast: clampedPast,
        timeFuture: clampedFuture,
        stepMin: configuredStep,
        maxFrames: LIBREWXR_MAX_FRAMES
    });

    if (selectedTs.length === 0) {
        const err = new Error("No LibreWXR frames matched the requested time window");
        err.errorCode = "STALE_DATA";
        throw err;
    }

    const { tileZoom, tiles } = computeVisibleTiles(viewport, LIBREWXR_MAX_ZOOM, 1);
    const { centerTileX, centerTileY, centerPx, centerPy } = computeCenterTilePixel(viewport, tileZoom);

    // In US CONUS, seamlessly extend Hour 2 (+65/+75..+120 min) in parallel with IEM HRRR WMS frames
    const lastSelectedLibreMin = Math.max(0, Math.round((selectedTs[selectedTs.length - 1] - anchorMs) / 60000));
    const wantsUsHrrrExt = apiUrl === DEFAULT_LIBREWXR_URL
        && isInsideUsConus(viewport.lat, viewport.lon)
        && requestedFuture > lastSelectedLibreMin;
    const hrrrExtPromise = wantsUsHrrrExt
        ? fetchHrrrExtensionFrames({
            anchorMs,
            startAfterMin: lastSelectedLibreMin,
            maxFutureMin: requestedFuture,
            stepMin: Math.max(15, configuredStep),
            viewport,
            frameCache,
            metadataCache,
            log
        }).catch((err) => {
            log("DEBUG", `[LibreWXR+HRRR] Optional US 2h HRRR extension skipped: ${err.message}`);
            return [];
        })
        : Promise.resolve([]);

    const [frames, rawHrrrFrames] = await Promise.all([
        mapWithConcurrency(selectedTs, 4, async (ts) => {
            const entry = byTs.get(ts);
            let centerRateMmH = null;
            const settled = await Promise.all(tiles.map(async (tile) => {
                const tileUrl = `${meta.host}${entry.path}/256/${tile.z}/${tile.x}/${tile.y}/${LIBREWXR_COLOR_SCHEME}/${LIBREWXR_TILE_OPTIONS}.png`;
                const cacheKey = `librewxr|${tileUrl}`;
                try {
                    const proxiedUrl = await fetchCachedImageUrl({
                        cacheKey,
                        url: tileUrl,
                        label: "LibreWXR Tile",
                        frameCache,
                        rateLimiter: librewxrLimiter,
                        ttlMs: entry.isForecast ? 30 * 60 * 1000 : 60 * 60 * 1000
                    });
                    if (proxiedUrl) {
                        if (tile.x === centerTileX && tile.y === centerTileY) {
                            const token = proxiedUrl.split("/").pop();
                            const cachedEntry = frameCache.getByToken(token);
                            if (cachedEntry?.buffer) {
                                centerRateMmH = sampleDbzPngMmH(cachedEntry.buffer, centerPx, centerPy);
                            }
                        }
                        return { z: tile.z, x: tile.x, y: tile.y, tx: tile.tx, url: proxiedUrl };
                    }
                } catch (error) {
                    log("DEBUG", `[LibreWXR] Tile failed (${tile.z}/${tile.x}/${tile.y}): ${error.message}`);
                }
                return null;
            }));
            const frameTiles = settled.filter(Boolean);
            return frameTiles.length > 0
                ? {
                    timestamp: new Date(ts).toISOString(),
                    timestampMs: ts,
                    mins: Math.round((ts - anchorMs) / 60000),
                    sourceKind: "tiles",
                    pixelMode: "dbz-raw",
                    isModelForecast: false,
                    centerRateMmH,
                    tiles: frameTiles
                }
                : null;
        }),
        hrrrExtPromise
    ]);

    const validLibreFrames = frames.filter(Boolean);
    if (validLibreFrames.length === 0) {
        const err = new Error("All LibreWXR tile requests failed");
        err.errorCode = "NO_DATA";
        throw err;
    }

    const lastLibreMin = validLibreFrames.reduce((m, f) => Math.max(m, f.mins), 0);
    const hrrrFrames = Array.isArray(rawHrrrFrames)
        ? rawHrrrFrames.filter(f => f && f.mins > lastLibreMin)
        : [];
    const extendedByHrrr = hrrrFrames.length > 0;
    const combinedFrames = extendedByHrrr
        ? [...validLibreFrames, ...hrrrFrames].sort((a, b) => a.timestampMs - b.timestampMs)
        : validLibreFrames;

    if (extendedByHrrr) {
        log(
            "DEBUG",
            `[LibreWXR+HRRR] Extended US forecast with ${hrrrFrames.length} IEM HRRR frames (+${hrrrFrames[0].mins}..+${hrrrFrames[hrrrFrames.length - 1].mins} min).`
        );
    }

    const rawFuturePoints = combinedFrames
        .filter(f => f.mins >= 0 && typeof f.centerRateMmH === "number")
        .map(f => ({ mins: f.mins, rateMmH: f.centerRateMmH, timestampMs: f.timestampMs }));
    let sparklineStepMin = configuredStep;
    if (validLibreFrames.length >= 2) {
        const deltas = [];
        for (let i = 1; i < validLibreFrames.length; i++) {
            const d = Math.round(validLibreFrames[i].mins - validLibreFrames[i - 1].mins);
            if (d > 0) deltas.push(d);
        }
        if (deltas.length > 0) {
            deltas.sort((a, b) => a - b);
            sparklineStepMin = Math.max(5, Math.min(60, deltas[Math.floor(deltas.length / 2)]));
        }
    }
    const maxSparklineHorizon = extendedByHrrr
        ? Math.min(requestedFuture, hrrrFrames[hrrrFrames.length - 1].mins)
        : lastLibreMin;
    const timelinePoints = extendedByHrrr && rawFuturePoints.length >= 2
        ? resampleTimelineToStep(rawFuturePoints, maxSparklineHorizon, anchorMs, sparklineStepMin)
        : rawFuturePoints;
    const radarAnalysis = timelinePoints.length >= 2
        ? buildRadarAnalysisFromTimeline(
            timelinePoints,
            config.minPrecipitation ?? 0.1,
            config.showIfRainWithin ?? 120,
            extendedByHrrr ? { nowMs, slotMinutes: sparklineStepMin } : { nowMs }
        )
        : null;

    const payload = {
        renderMode: "tiles",
        tilePixelMode: "dbz-raw",
        tileZoom,
        maxZoom: LIBREWXR_MAX_ZOOM,
        radarAnalysis,
        frames: combinedFrames.map((f) => (
            f.sourceKind === "wms"
                ? {
                    timestamp: f.timestamp,
                    mins: f.mins,
                    sourceKind: "wms",
                    pixelMode: f.pixelMode || "iem-n0q",
                    isModelForecast: true,
                    frameUrl: f.frameUrl
                }
                : {
                    timestamp: f.timestamp,
                    mins: f.mins,
                    tiles: f.tiles
                }
        ))
    };

    if (extendedByHrrr) {
        payload.bbox3857 = viewport.bbox3857;
        payload.extendedByHrrr = true;
    }

    return payload;
}

module.exports = {
    id: "librewxr",
    name: "LibreWXR (Global)",
    attribution: "LibreWXR",
    attributionUrl: "https://librewxr.net/",
    renderMode: "tiles",
    tilePixelMode: "dbz-raw",
    supportsForecast: true,
    supportsAlerts: false,
    nativePrecipitationData: false,
    maxZoom: LIBREWXR_MAX_ZOOM,
    maxPastMin: LIBREWXR_MAX_PAST_MIN,
    maxFutureMin: LIBREWXR_MAX_FUTURE_MIN,
    nativeStepMin: 10,
    minVisiblePollIntervalMs: 10 * 60 * 1000,
    hasRadarAnalysis: true,
    legendGradient: {
        dark: "linear-gradient(to right, #00e5ff, #00ff55, #ffee00, #ff8800, #ff1744, #ff00ff)",
        light: "linear-gradient(to right, #0077ff, #00b844, #e6b800, #f06400, #d50032, #a300c4)"
    },
    DEFAULT_LIBREWXR_URL,
    isAvailable,
    getEffectiveApiUrl,
    sampleDbzPngMmH,
    resampleTimelineToStep,
    buildRadarAnalysisFromTimeline,
    fetchData
};
