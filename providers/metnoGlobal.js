"use strict";

const {
    fetchSafeJson,
    fetchCachedImageUrl,
    computeVisibleTiles,
    sanitizeHttpsUrl,
    parseFiniteNumber,
    mapWithConcurrency
} = require("./base.js");

const YR_GLOBAL_PRECIP_URL = "https://tiles.yr.no/api/precipitation-amount/available.json";
const METNO_GLOBAL_MAX_ZOOM = 5;
const METNO_GLOBAL_MAX_FRAMES = 8;

function isAvailable(lat, lon) {
    return lat >= -85.0511 && lat <= 85.0511 && lon >= -180 && lon <= 180;
}

async function fetchMetadata(metadataCache, log) {
    const cacheKey = "metno:global:meta";
    const fetcher = async () => {
        log("DEBUG", `[MET Norway Global] Fetching global precipitation-amount metadata`);
        const data = await fetchSafeJson(YR_GLOBAL_PRECIP_URL, 512 * 1024, "MET Norway Global");
        const isSafeYrTemplate = (u) => {
            if (typeof u !== "string") return false;
            const probe = sanitizeHttpsUrl(u.replaceAll("{z}", "1").replaceAll("{x}", "0").replaceAll("{y}", "0"));
            return Boolean(probe && probe.startsWith("https://tiles.yr.no/"));
        };
        const entries = [];
        if (data && Array.isArray(data.times)) {
            for (const item of data.times) {
                const ts = Date.parse(item?.time);
                const pngUrl = item?.tiles?.png;
                if (Number.isFinite(ts) && isSafeYrTemplate(pngUrl)) {
                    entries.push({ ts, timeIso: item.time, template: pngUrl });
                }
            }
        }
        entries.sort((a, b) => a.ts - b.ts);
        const maxZoom = Number.isInteger(data?.maxzoom) ? data.maxzoom : METNO_GLOBAL_MAX_ZOOM;
        return { entries, maxZoom };
    };

    if (metadataCache && typeof metadataCache.getOrFetch === "function") {
        return metadataCache.getOrFetch(cacheKey, 25 * 60 * 1000, fetcher);
    }
    const cached = metadataCache ? metadataCache.get(cacheKey) : null;
    if (cached) return cached;
    const result = await fetcher();
    if (metadataCache) metadataCache.set(cacheKey, result, 25 * 60 * 1000);
    return result;
}

async function fetchData({ config, nowMs, viewport, frameCache, metadataCache, log = () => {} }) {
    const meta = await fetchMetadata(metadataCache, log);
    if (meta.entries.length === 0) {
        const err = new Error("MET Norway Global returned no precipitation frames");
        err.errorCode = "NO_DATA";
        throw err;
    }

    const clampedPast = parseFiniteNumber(config.timePast, 30, 0, 120);
    const clampedFuture = parseFiniteNumber(config.timeFuture, 120, 0, 120);
    const startMs = nowMs - Math.max(60, clampedPast) * 60000;
    const endMs = nowMs + Math.max(180, clampedFuture + 60) * 60000;

    let selected = meta.entries.filter(e => e.ts >= startMs && e.ts <= endMs);
    if (selected.length === 0) {
        selected = meta.entries.slice(0, METNO_GLOBAL_MAX_FRAMES);
    } else if (selected.length > METNO_GLOBAL_MAX_FRAMES) {
        selected = selected.slice(0, METNO_GLOBAL_MAX_FRAMES);
    }

    const baseHourMs = Math.floor(nowMs / 3600000) * 3600000;
    const { tileZoom, tiles } = computeVisibleTiles(viewport, meta.maxZoom, 0);

    const frames = await mapWithConcurrency(selected, 4, async (entry) => {
        const frameTiles = [];
        for (const tile of tiles) {
            const tileUrl = entry.template
                .replaceAll("{z}", String(tile.z))
                .replaceAll("{x}", String(tile.x))
                .replaceAll("{y}", String(tile.y));
            const cacheKey = `metnoglobal|${tileUrl}`;
            try {
                const proxiedUrl = await fetchCachedImageUrl({
                    cacheKey,
                    url: tileUrl,
                    label: "MET Norway Global Tile",
                    frameCache,
                    ttlMs: 60 * 60 * 1000
                });
                if (proxiedUrl) {
                    frameTiles.push({ z: tile.z, x: tile.x, y: tile.y, tx: tile.tx, url: proxiedUrl });
                }
            } catch (error) {
                log("DEBUG", `[MET Norway Global] Tile failed (${tile.z}/${tile.x}/${tile.y}): ${error.message}`);
            }
        }
        return frameTiles.length > 0
            ? {
                timestamp: new Date(entry.ts).toISOString(),
                mins: Math.round((entry.ts - baseHourMs) / 60000),
                tiles: frameTiles
            }
            : null;
    });

    const validFrames = frames.filter(Boolean);
    if (validFrames.length === 0) {
        const err = new Error("All MET Norway Global tile requests failed");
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
    id: "metno-global",
    name: "MET Norway Global Forecast",
    attribution: "MET Norway (Yr)",
    attributionUrl: "https://tiles.yr.no/",
    renderMode: "tiles",
    tilePixelMode: "yr-chroma",
    supportsForecast: true,
    supportsAlerts: false,
    nativePrecipitationData: false,
    maxZoom: METNO_GLOBAL_MAX_ZOOM,
    maxPastMin: 60,
    maxFutureMin: 360,
    nativeStepMin: 60,
    minVisiblePollIntervalMs: 30 * 60 * 1000,
    legendGradient: {
        dark: "linear-gradient(to right, #00e5ff, #00ff55, #ffee00, #ff8800, #ff1744, #ff00ff)",
        light: "linear-gradient(to right, #0077ff, #00b844, #e6b800, #f06400, #d50032, #a300c4)"
    },
    isAvailable,
    fetchData
};
