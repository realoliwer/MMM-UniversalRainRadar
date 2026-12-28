"use strict";

const {
    fetchSafeJson,
    fetchWithMetaCache,
    fetchCachedImageUrl,
    computeVisibleTiles,
    computeCenterTilePixel,
    isAutoRouteJapan,
    selectFrameTimestamps,
    parseFiniteNumber,
    samplePngCenter3x3,
    decodeJmaHrpnsRgbToMmH,
    buildRadarAnalysisFromTimeline,
    mapWithConcurrency
} = require("./base.js");

const JMA_N1_URL = "https://www.jma.go.jp/bosai/jmatile/data/nowc/targetTimes_N1.json";
const JMA_N2_URL = "https://www.jma.go.jp/bosai/jmatile/data/nowc/targetTimes_N2.json";
const JMA_TILE_BASE = "https://www.jma.go.jp/bosai/jmatile/data/nowc";
const JMA_MAX_ZOOM = 10;
const JMA_ALLOWED_ZOOMS = [4, 6, 8, 10]; // JMA hrpns only populates even zoom levels (odd zooms serve blank 334-byte PNGs)
const JMA_MAX_FRAMES = 25;
const JMA_MAX_PAST_MIN = 60;
const JMA_MAX_FUTURE_MIN = 60;
// Minimal valid 1x1 transparent PNG (67 bytes) cached when JMA returns HTTP 404 for completely dry tiles
const EMPTY_PNG_1X1 = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=",
    "base64"
);

function isAvailable(lat, lon) {
    return lat >= 20.0 && lat <= 48.0 && lon >= 120.0 && lon <= 154.0;
}

function sampleJmaPngMmH(buf, px, py) {
    if (!buf || buf.length <= EMPTY_PNG_1X1.length) return 0;
    return samplePngCenter3x3(buf, px, py, decodeJmaHrpnsRgbToMmH);
}

function parseJmaTimestampMs(str) {
    if (typeof str !== "string" || !/^\d{14}$/.test(str)) return NaN;
    const year = Number(str.slice(0, 4));
    const month = Number(str.slice(4, 6)) - 1;
    const day = Number(str.slice(6, 8));
    const hour = Number(str.slice(8, 10));
    const min = Number(str.slice(10, 12));
    const sec = Number(str.slice(12, 14));
    return Date.UTC(year, month, day, hour, min, sec);
}

async function fetchMetadata(metadataCache, log) {
    const cacheKey = "jma:nowc:meta";
    const fetcher = async () => {
        log("DEBUG", `[JMA] Fetching N1 (observed) & N2 (forecast) timestamps`);
        const [n1, n2] = await Promise.all([
            fetchSafeJson(JMA_N1_URL, 256 * 1024, "JMA N1 Metadata"),
            fetchSafeJson(JMA_N2_URL, 256 * 1024, "JMA N2 Metadata").catch(() => [])
        ]);

        const byTs = new Map();
        let latestObsMs = 0;

        if (Array.isArray(n1)) {
            for (const item of n1) {
                const ts = parseJmaTimestampMs(item?.validtime);
                if (Number.isFinite(ts) && typeof item?.basetime === "string" && /^\d{14}$/.test(item.basetime)) {
                    if (ts > latestObsMs) latestObsMs = ts;
                    byTs.set(ts, { ts, basetime: item.basetime, validtime: item.validtime, isForecast: false });
                }
            }
        }
        if (Array.isArray(n2)) {
            for (const item of n2) {
                const ts = parseJmaTimestampMs(item?.validtime);
                if (Number.isFinite(ts) && typeof item?.basetime === "string" && /^\d{14}$/.test(item.basetime) && !byTs.has(ts)) {
                    byTs.set(ts, { ts, basetime: item.basetime, validtime: item.validtime, isForecast: true });
                }
            }
        }

        const entries = [...byTs.values()].sort((a, b) => a.ts - b.ts);
        const hasForecast = entries.some(e => e.isForecast);
        if (!hasForecast) {
            log("INFO", "[jma] N2 forecast metadata temporarily empty; retrying in 30s.");
        }
        return { entries, latestObsMs: latestObsMs || (entries[0]?.ts ?? 0), hasForecast };
    };

    return fetchWithMetaCache(metadataCache, cacheKey, (val) => (val?.hasForecast ? 4.5 * 60 * 1000 : 30 * 1000), fetcher);
}

async function fetchData({ config, nowMs, viewport, frameCache, metadataCache, log = () => {} }) {
    const meta = await fetchMetadata(metadataCache, log);
    if (meta.entries.length === 0) {
        const err = new Error("JMA returned no nowcast timestamps");
        err.errorCode = "NO_DATA";
        throw err;
    }

    const anchorMs = meta.latestObsMs || nowMs;
    const clampedPast = parseFiniteNumber(config.timePast, 30, 0, JMA_MAX_PAST_MIN);
    const clampedFuture = parseFiniteNumber(config.timeFuture, JMA_MAX_FUTURE_MIN, 0, JMA_MAX_FUTURE_MIN);
    const configuredStep = parseFiniteNumber(config.frameStep, 10, 5, 60);
    // Respect configured frameStep (default 10 min; smooth advection interpolates cleanly while cutting tile requests ~47%)
    const effectiveStep = configuredStep;

    const byTs = new Map(meta.entries.map(e => [e.ts, e]));
    const selectedTs = selectFrameTimestamps({
        availableMs: meta.entries.map(e => e.ts),
        nowMs: anchorMs,
        timePast: clampedPast,
        timeFuture: clampedFuture,
        stepMin: effectiveStep,
        maxFrames: JMA_MAX_FRAMES
    });

    if (selectedTs.length === 0) {
        const err = new Error("No JMA nowcast frames matched the active time window");
        err.errorCode = "STALE_DATA";
        throw err;
    }

    const { tileZoom, tiles } = computeVisibleTiles(viewport, JMA_MAX_ZOOM, 4, JMA_ALLOWED_ZOOMS);
    const { centerTileX, centerTileY, centerPx, centerPy } = computeCenterTilePixel(viewport, tileZoom);

    let dry404Tiles = 0;
    const frames = await mapWithConcurrency(selectedTs, 3, async (ts) => {
        const entry = byTs.get(ts);
        let centerRateMmH = null;
        const settled = await Promise.all(tiles.map(async (tile) => {
            const tileUrl = `${JMA_TILE_BASE}/${entry.basetime}/none/${entry.validtime}/surf/hrpns/${tile.z}/${tile.x}/${tile.y}.png`;
            const cacheKey = `jma|${entry.basetime}|${entry.validtime}|${tile.z}/${tile.x}/${tile.y}`;
            const isCenter = tile.x === centerTileX && tile.y === centerTileY;
            try {
                const proxiedUrl = await fetchCachedImageUrl({
                    cacheKey,
                    url: tileUrl,
                    label: "JMA Tile",
                    frameCache,
                    ttlMs: 60 * 60 * 1000
                });
                if (proxiedUrl && isCenter) {
                    const token = proxiedUrl.split("/").pop();
                    const cachedEntry = frameCache?.getByToken ? frameCache.getByToken(token) : null;
                    if (cachedEntry?.buffer) {
                        centerRateMmH = sampleJmaPngMmH(cachedEntry.buffer, centerPx, centerPy);
                    }
                }
                return proxiedUrl ? { z: tile.z, x: tile.x, y: tile.y, tx: tile.tx, url: proxiedUrl } : null;
            } catch (error) {
                // JMA intentionally serves HTTP 404 for empty/dry radar tiles; cache a 1x1 transparent PNG to avoid repeated 404 refetches
                if (error?.httpStatus === 404) {
                    dry404Tiles++;
                    if (isCenter) centerRateMmH = 0;
                    const emptyUrl = frameCache.put(cacheKey, EMPTY_PNG_1X1, "image/png", 60 * 60 * 1000);
                    return emptyUrl ? { z: tile.z, x: tile.x, y: tile.y, tx: tile.tx, url: emptyUrl } : null;
                }
                log("DEBUG", `[JMA] Tile failed (${tile.z}/${tile.x}/${tile.y}): ${error.message}`);
                return null;
            }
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

    if (dry404Tiles > 0) {
        log("DEBUG", `[JMA] Cached ${dry404Tiles} dry/empty tile(s) (HTTP 404 -> transparent placeholder).`);
    }

    const validFrames = frames.filter(Boolean);
    if (validFrames.length === 0) {
        const err = new Error("All JMA tile requests failed");
        err.errorCode = "NO_DATA";
        throw err;
    }

    const futurePoints = validFrames
        .filter(f => f.mins >= 0 && typeof f.centerRateMmH === "number")
        .map(f => ({ mins: f.mins, rateMmH: f.centerRateMmH, timestampMs: f.timestampMs }));
    const radarAnalysis = futurePoints.length >= 2
        ? buildRadarAnalysisFromTimeline(futurePoints, config.minPrecipitation ?? 0.1, config.showIfRainWithin ?? 120, { nowMs })
        : null;

    return {
        renderMode: "tiles",
        tilePixelMode: "jma-hrpns",
        tileZoom,
        maxZoom: JMA_MAX_ZOOM,
        radarAnalysis,
        frames: validFrames.map(({ timestamp, mins, tiles: frameTiles }) => ({ timestamp, mins, tiles: frameTiles }))
    };
}

module.exports = {
    id: "jma",
    name: "JMA High-Res Nowcast (Japan)",
    attribution: "JMA",
    attributionUrl: "https://www.jma.go.jp/",
    renderMode: "tiles",
    tilePixelMode: "jma-hrpns",
    supportsForecast: true,
    supportsAlerts: false,
    nativePrecipitationData: false,
    maxZoom: JMA_MAX_ZOOM,
    maxPastMin: JMA_MAX_PAST_MIN,
    maxFutureMin: JMA_MAX_FUTURE_MIN,
    nativeStepMin: 5,
    minVisiblePollIntervalMs: 5 * 60 * 1000,
    hasRadarAnalysis: true,
    legendGradient: {
        dark: "linear-gradient(to right, #00e5ff, #00ff55, #ffee00, #ff8800, #ff1744, #ff00ff)",
        light: "linear-gradient(to right, #0077ff, #00b844, #e6b800, #f06400, #d50032, #a300c4)"
    },
    isAvailable,
    isAutoRouteJapan,
    parseJmaTimestampMs,
    sampleJmaPngMmH,
    fetchData
};
