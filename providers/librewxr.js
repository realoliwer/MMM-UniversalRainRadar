"use strict";

const zlib = require("node:zlib");
const {
    createRateLimiter,
    fetchSafeJson,
    fetchCachedImageUrl,
    computeVisibleTiles,
    selectFrameTimestamps,
    sanitizeHttpsUrl,
    parseFiniteNumber,
    mapWithConcurrency
} = require("./base.js");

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
    if (!Buffer.isBuffer(buf) || buf.length < 33) return 0;
    try {
        // Verify PNG signature & IHDR chunk
        if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return 0;
        const w = buf.readUInt32BE(16);
        const h = buf.readUInt32BE(20);
        const bitDepth = buf[24];
        const colorType = buf[25];
        const interlaceMethod = buf[28];
        if (
            w <= 0 || h <= 0 || w > 1024 || h > 1024
            || bitDepth !== 8
            || interlaceMethod !== 0
            || ![0, 2, 3, 4, 6].includes(colorType)
        ) {
            return 0;
        }

        let pos = 8;
        const idats = [];
        let plte = null;
        let trns = null;
        while (pos + 12 <= buf.length) {
            const len = buf.readUInt32BE(pos);
            const type = buf.toString("ascii", pos + 4, pos + 8);
            const dataEnd = pos + 8 + len;
            if (dataEnd > buf.length) break;
            const data = buf.subarray(pos + 8, dataEnd);
            if (type === "IDAT") idats.push(data);
            else if (type === "PLTE") plte = data;
            else if (type === "tRNS") trns = data;
            else if (type === "IEND") break;
            pos += 12 + len;
        }
        if (idats.length === 0) return 0;

        const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
        const stride = w * bpp;
        const raw = zlib.inflateSync(Buffer.concat(idats), { maxOutputLength: (stride + 1) * h + 64 });
        const maxRow = Math.min(h - 1, Math.max(0, py + 1));
        const minRow = Math.max(0, py - 1);
        const minCol = Math.max(0, px - 1);
        const maxCol = Math.min(w - 1, px + 1);

        let prev = Buffer.alloc(stride);
        let curr = Buffer.alloc(stride);
        let sumMmh = 0;
        let count = 0;

        for (let y = 0; y <= maxRow; y++) {
            const rowStart = y * (stride + 1);
            if (rowStart + stride >= raw.length) break;
            const f = raw[rowStart];
            const srcOff = rowStart + 1;
            for (let x = 0; x < stride; x++) {
                const rawB = raw[srcOff + x];
                const a = x >= bpp ? curr[x - bpp] : 0;
                const b = prev[x];
                const c = x >= bpp ? prev[x - bpp] : 0;
                let val = rawB;
                if (f === 1) val = (rawB + a) & 255;
                else if (f === 2) val = (rawB + b) & 255;
                else if (f === 3) val = (rawB + ((a + b) >> 1)) & 255;
                else if (f === 4) {
                    const p = a + b - c;
                    const pa = Math.abs(p - a);
                    const pb = Math.abs(p - b);
                    const pc = Math.abs(p - c);
                    const pr = (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
                    val = (rawB + pr) & 255;
                }
                curr[x] = val;
            }

            if (y >= minRow) {
                for (let x = minCol; x <= maxCol; x++) {
                    const off = x * bpp;
                    let r = 0;
                    let alpha = 0;
                    if (colorType === 3) {
                        const idx = curr[off];
                        alpha = trns && idx < trns.length ? trns[idx] : 255;
                        r = plte && idx * 3 + 2 < plte.length ? plte[idx * 3] : 0;
                    } else if (colorType === 6) {
                        r = curr[off];
                        alpha = curr[off + 3];
                    } else if (colorType === 4) {
                        r = curr[off];
                        alpha = curr[off + 1];
                    } else {
                        r = curr[off];
                        alpha = r > 0 ? 255 : 0;
                    }
                    if (alpha >= 16 && r > 36) {
                        const dbz = r - 32;
                        sumMmh += Math.pow(10, (dbz - 23.0103) / 16);
                    }
                    count++;
                }
            }

            if (y < maxRow) {
                const tmp = prev;
                prev = curr;
                curr = tmp;
            }
        }
        return count > 0 ? Number((sumMmh / count).toFixed(2)) : 0;
    } catch {
        return 0;
    }
}

function buildRadarAnalysisFromTimeline(timeline, minPrecipitation = 0.1, showIfRainWithin = 120) {
    if (!Array.isArray(timeline) || timeline.length === 0) return null;
    const thresholdMmH = Math.max(0, Number(minPrecipitation) || 0);
    const maxTriggerMin = parseFiniteNumber(showIfRainWithin, 120, 5, 120);
    const isWet = (rate) => rate > 0 && (thresholdMmH === 0 ? true : rate >= thresholdMmH);

    const firstWetIdx = timeline.findIndex(pt => isWet(pt.rateMmH) && pt.mins <= maxTriggerMin);
    const centerPeakMmH = timeline.reduce(
        (max, pt) => (pt.mins <= maxTriggerMin ? Math.max(max, pt.rateMmH) : max),
        0
    );

    if (firstWetIdx === -1) {
        return {
            hasPrecipitation: false,
            rainSummary: null,
            rainTimeline: timeline,
            stats: { centerPeakMmH, areaPeakMmH: centerPeakMmH }
        };
    }

    const firstWet = timeline[firstWetIdx];
    const isOngoing = firstWet.mins <= 0;
    const startsInMin = isOngoing ? 0 : Math.max(5, Math.round(firstWet.mins / 5) * 5);

    const deltas = [];
    for (let i = 1; i < timeline.length; i++) {
        const d = Math.round(timeline[i].mins - timeline[i - 1].mins);
        if (d > 0) deltas.push(d);
    }
    deltas.sort((a, b) => a - b);
    const nominalStepMin = deltas.length > 0 ? Math.max(5, deltas[Math.floor(deltas.length / 2)]) : 10;

    let lastWetIdx = firstWetIdx;
    let peakRateMmH = firstWet.rateMmH;
    for (let i = firstWetIdx + 1; i < timeline.length; i++) {
        if (isWet(timeline[i].rateMmH)) {
            lastWetIdx = i;
            if (timeline[i].rateMmH > peakRateMmH) peakRateMmH = timeline[i].rateMmH;
        } else {
            break;
        }
    }

    const spanMin = Math.max(0, Math.round(timeline[lastWetIdx].mins - firstWet.mins));
    return {
        hasPrecipitation: true,
        rainSummary: {
            isNearbyOnly: false,
            isOngoing,
            startsInMin,
            durationMin: spanMin + nominalStepMin,
            continuesBeyondForecast: lastWetIdx === timeline.length - 1,
            peakRateMmH,
            firstTimestampMs: firstWet.timestampMs,
            firstTimestamp: new Date(firstWet.timestampMs).toISOString()
        },
        rainTimeline: timeline,
        stats: { centerPeakMmH, areaPeakMmH: centerPeakMmH }
    };
}

async function fetchMetadata(apiUrl, metadataCache, log) {
    const cacheKey = `librewxr:meta:${apiUrl}`;
    const cached = metadataCache.get(cacheKey);
    if (cached) return cached;

    log("DEBUG", `[LibreWXR] Fetching index: ${apiUrl}`);
    const data = await fetchSafeJson(apiUrl, 256 * 1024, "LibreWXR API");
    const host = sanitizeHttpsUrl(data?.host)?.replace(/\/$/, "");
    if (!host) {
        const err = new Error("LibreWXR response missing valid HTTPS host");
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
    const result = { host, entries, latestPastMs };
    metadataCache.set(cacheKey, result, 4 * 60 * 1000);
    return result;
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
    const clampedFuture = parseFiniteNumber(config.timeFuture, LIBREWXR_MAX_FUTURE_MIN, 0, LIBREWXR_MAX_FUTURE_MIN);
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

    // Exact center tile & pixel coordinate for radar-synced footer sparkline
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
                    ttlMs: 30 * 60 * 1000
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
                centerRateMmH,
                tiles: frameTiles
            }
            : null;
    });

    const validFrames = frames.filter(Boolean);
    if (validFrames.length === 0) {
        const err = new Error("All LibreWXR tile requests failed");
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
        tilePixelMode: "dbz-raw",
        tileZoom,
        maxZoom: LIBREWXR_MAX_ZOOM,
        radarAnalysis,
        frames: validFrames.map(({ timestamp, mins, tiles: frameTiles }) => ({
            timestamp,
            mins,
            tiles: frameTiles
        }))
    };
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
    legendGradient: {
        dark: "linear-gradient(to right, #00e5ff, #00ff55, #ffee00, #ff8800, #ff1744, #ff00ff)",
        light: "linear-gradient(to right, #0077ff, #00b844, #e6b800, #f06400, #d50032, #a300c4)"
    },
    DEFAULT_LIBREWXR_URL,
    isAvailable,
    getEffectiveApiUrl,
    sampleDbzPngMmH,
    buildRadarAnalysisFromTimeline,
    fetchData
};
