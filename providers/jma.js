"use strict";

const {
    fetchSafeJson,
    fetchCachedImageUrl,
    computeVisibleTiles,
    selectFrameTimestamps,
    parseFiniteNumber,
    mapWithConcurrency
} = require("./base.js");

const JMA_N1_URL = "https://www.jma.go.jp/bosai/jmatile/data/nowc/targetTimes_N1.json";
const JMA_N2_URL = "https://www.jma.go.jp/bosai/jmatile/data/nowc/targetTimes_N2.json";
const JMA_TILE_BASE = "https://www.jma.go.jp/bosai/jmatile/data/nowc";
const JMA_MAX_ZOOM = 10;
const JMA_MAX_FRAMES = 25;
const JMA_MAX_PAST_MIN = 60;
const JMA_MAX_FUTURE_MIN = 60;

function isAvailable(lat, lon) {
    return lat >= 20.0 && lat <= 48.0 && lon >= 120.0 && lon <= 154.0;
}

function isAutoRouteJapan(lat, lon) {
    // Ryukyu / Okinawa archipelago (south of 30N, east of Taiwan)
    if (lat >= 24.0 && lat < 30.0 && lon >= 122.5 && lon <= 132.0) {
        return true;
    }
    // Japanese main islands (Kyushu, Shikoku, Honshu, Hokkaido) — exclude Korea, China & Primorsky Krai
    if (lat < 30.0 || lat > 46.0 || lon < 128.5 || lon > 149.0) {
        return false;
    }
    if (lat >= 34.5 && lon < 129.4) return false; // Excludes Busan (35.18N, 129.08E) & South/North Korea
    if (lat >= 38.5 && lon < 136.0) return false; // Excludes North Korea & Vladivostok
    return true;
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

    const ttlFn = (val) => (val?.hasForecast ? 4.5 * 60 * 1000 : 30 * 1000);
    if (metadataCache && typeof metadataCache.getOrFetch === "function") {
        return metadataCache.getOrFetch(cacheKey, ttlFn, fetcher);
    }
    const cached = metadataCache ? metadataCache.get(cacheKey) : null;
    if (cached) return cached;
    const result = await fetcher();
    if (metadataCache) metadataCache.set(cacheKey, result, ttlFn(result));
    return result;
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

    const { tileZoom, tiles } = computeVisibleTiles(viewport, JMA_MAX_ZOOM, 4);

    const frames = await mapWithConcurrency(selectedTs, 3, async (ts) => {
        const entry = byTs.get(ts);
        const frameTiles = [];
        for (const tile of tiles) {
            const tileUrl = `${JMA_TILE_BASE}/${entry.basetime}/none/${entry.validtime}/surf/hrpns/${tile.z}/${tile.x}/${tile.y}.png`;
            const cacheKey = `jma|${entry.basetime}|${entry.validtime}|${tile.z}/${tile.x}/${tile.y}`;
            try {
                const proxiedUrl = await fetchCachedImageUrl({
                    cacheKey,
                    url: tileUrl,
                    label: "JMA Tile",
                    frameCache,
                    ttlMs: 60 * 60 * 1000
                });
                if (proxiedUrl) {
                    frameTiles.push({ z: tile.z, x: tile.x, y: tile.y, tx: tile.tx, url: proxiedUrl });
                }
            } catch (error) {
                log("DEBUG", `[JMA] Tile failed (${tile.z}/${tile.x}/${tile.y}): ${error.message}`);
            }
        }
        return frameTiles.length > 0
            ? {
                timestamp: new Date(ts).toISOString(),
                mins: Math.round((ts - anchorMs) / 60000),
                tiles: frameTiles
            }
            : null;
    });

    const validFrames = frames.filter(Boolean);
    if (validFrames.length === 0) {
        const err = new Error("All JMA tile requests failed");
        err.errorCode = "NO_DATA";
        throw err;
    }

    return {
        renderMode: "tiles",
        tilePixelMode: "rgba",
        tileZoom,
        maxZoom: JMA_MAX_ZOOM,
        frames: validFrames
    };
}

module.exports = {
    id: "jma",
    name: "JMA High-Res Nowcast (Japan)",
    attribution: "JMA",
    attributionUrl: "https://www.jma.go.jp/",
    renderMode: "tiles",
    tilePixelMode: "rgba",
    supportsForecast: true,
    supportsAlerts: false,
    nativePrecipitationData: false,
    maxZoom: JMA_MAX_ZOOM,
    maxPastMin: JMA_MAX_PAST_MIN,
    maxFutureMin: JMA_MAX_FUTURE_MIN,
    nativeStepMin: 5,
    minVisiblePollIntervalMs: 5 * 60 * 1000,
    legendGradient: {
        dark: "linear-gradient(to right, #a0d2ff, #218cff, #0041ff, #faf500, #ff9900, #ff2800, #b40068)",
        light: "linear-gradient(to right, #60a5fa, #218cff, #0041ff, #eab308, #f97316, #dc2626, #9d174d)"
    },
    isAvailable,
    isAutoRouteJapan,
    parseJmaTimestampMs,
    fetchData
};
