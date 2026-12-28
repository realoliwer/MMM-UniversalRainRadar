"use strict";

const {
    fetchSafeText,
    fetchWithMetaCache,
    fetchCachedImageUrl,
    formatWmsTimeIso,
    parseWmsLayerDimensions,
    selectFrameTimestamps,
    parseFiniteNumber,
    isInsideCanada,
    samplePngCenter3x3,
    decodeEcccRadarRgbToMmH,
    buildRadarAnalysisFromTimeline,
    mapWithConcurrency
} = require("./base.js");

const ECCC_WMS_BASE = "https://geo.weather.gc.ca/geomet";
const ECCC_MAX_FRAMES = 24;

function sampleEcccPngMmH(buf, px, py) {
    return samplePngCenter3x3(buf, px, py, decodeEcccRadarRgbToMmH);
}

function isAvailable(lat, lon) {
    return lat >= 20.0 && lat <= 70.0 && lon >= -165.0 && lon <= -50.0;
}

function buildEcccGetMapUrl({ layer, timeIso, referenceTimeIso, viewport }) {
    const params = new URLSearchParams({
        SERVICE: "WMS",
        VERSION: "1.3.0",
        REQUEST: "GetMap",
        LAYERS: layer,
        STYLES: "",
        CRS: "EPSG:3857",
        BBOX: viewport.bboxStr,
        WIDTH: String(viewport.wmsW),
        HEIGHT: String(viewport.wmsH),
        FORMAT: "image/png",
        TRANSPARENT: "true",
        TIME: timeIso
    });
    if (referenceTimeIso) {
        params.set("DIM_REFERENCE_TIME", referenceTimeIso);
    }
    return `${ECCC_WMS_BASE}?${params.toString()}`;
}

async function fetchLayerCaps(layer, metadataCache, log) {
    const cacheKey = `eccc:caps:${layer}`;
    const fetcher = async () => {
        const url = `${ECCC_WMS_BASE}?service=WMS&version=1.3.0&request=GetCapabilities&layer=${encodeURIComponent(layer)}`;
        log("DEBUG", `[ECCC] Fetching capabilities for ${layer}`);
        const xml = await fetchSafeText(url, 512 * 1024, `ECCC ${layer} Capabilities`);
        const dims = parseWmsLayerDimensions(xml, layer);
        if (!dims || dims.timestampsMs.length === 0) {
            return null;
        }
        return dims;
    };
    return fetchWithMetaCache(metadataCache, cacheKey, 5.5 * 60 * 1000, fetcher);
}

async function fetchData({ config, nowMs, viewport, precipType, frameCache, metadataCache, log = () => {} }) {
    const useSnow = precipType === "snow";
    let obsLayer = useSnow ? "RADAR_1KM_RSNO" : "RADAR_1KM_RRAI";
    let extrapLayer = useSnow
        ? "Radar_1km_SnowPrecipRate-Extrapolation"
        : "Radar_1km_RainPrecipRate-Extrapolation";
    if (useSnow) {
        log("INFO", `[eccc] Snow detected — switching to snow radar (${obsLayer}) & snow extrapolation layers.`);
    }

    let [obsCaps, extrapCaps] = await Promise.all([
        fetchLayerCaps(obsLayer, metadataCache, log).catch(() => null),
        fetchLayerCaps(extrapLayer, metadataCache, log).catch(() => null)
    ]);

    if (useSnow && (!obsCaps || obsCaps.timestampsMs.length === 0) && (!extrapCaps || extrapCaps.timestampsMs.length === 0)) {
        log("INFO", "[eccc] Snow radar layers unavailable; falling back to rain radar layers (RADAR_1KM_RRAI).");
        obsLayer = "RADAR_1KM_RRAI";
        extrapLayer = "Radar_1km_RainPrecipRate-Extrapolation";
        [obsCaps, extrapCaps] = await Promise.all([
            fetchLayerCaps(obsLayer, metadataCache, log).catch(() => null),
            fetchLayerCaps(extrapLayer, metadataCache, log).catch(() => null)
        ]);
    }

    const obsTs = obsCaps?.timestampsMs || [];
    const extrapTs = extrapCaps?.timestampsMs || [];

    if (obsTs.length === 0 && extrapTs.length === 0) {
        const err = new Error("ECCC GeoMet returned no radar or extrapolation timestamps");
        err.errorCode = "NO_DATA";
        throw err;
    }

    const fallbackNowMs = Math.floor(nowMs / (6 * 60000)) * (6 * 60000);
    const latestObsMs = obsTs.length > 0 ? obsTs[obsTs.length - 1] : (extrapCaps?.referenceTimeDefaultMs || fallbackNowMs);
    const clampedPast = parseFiniteNumber(config.timePast, 30, 0, 120);
    const clampedFuture = parseFiniteNumber(config.timeFuture, 72, 0, 120);
    const configuredStep = parseFiniteNumber(config.frameStep, 12, 6, 60);
    // Align configured frameStep to native 6-min ECCC scan multiples (default 10 -> 12 min cuts WMS requests ~44%)
    const effectiveStep = Math.max(6, Math.round(configuredStep / 6) * 6);

    // Combine past observations (<= latestObsMs) and future extrapolation (> latestObsMs).
    // If extrapolation GetCapabilities timed out, synthesize the standard 6-min +6..+72m grid directly.
    const entryByTs = new Map();
    for (const ts of obsTs) {
        entryByTs.set(ts, { ts, layer: obsLayer, refIso: null, isForecast: false });
    }
    const forecastTimestamps = extrapTs.length > 0
        ? extrapTs
        : Array.from({ length: 12 }, (_, idx) => latestObsMs + (idx + 1) * 6 * 60000);
    if (extrapTs.length === 0 && clampedFuture > 0) {
        log("INFO", `[eccc] Extrapolation GetCapabilities unavailable; synthesizing official 6-min (+6..+72 min) forecast slots.`);
    }
    for (const ts of forecastTimestamps) {
        if (ts > latestObsMs || !entryByTs.has(ts)) {
            entryByTs.set(ts, { ts, layer: extrapLayer, refIso: null, isForecast: ts > latestObsMs });
        }
    }

    const selectedTs = selectFrameTimestamps({
        availableMs: [...entryByTs.keys()],
        nowMs: latestObsMs,
        timePast: clampedPast,
        timeFuture: clampedFuture,
        stepMin: effectiveStep,
        maxFrames: ECCC_MAX_FRAMES
    });

    if (selectedTs.length === 0) {
        const err = new Error("No ECCC frames matched the requested time window");
        err.errorCode = "STALE_DATA";
        throw err;
    }

    const centerPx = Math.max(0, Math.min(viewport.wmsW - 1, Math.floor(viewport.wmsW / 2)));
    const centerPy = Math.max(0, Math.min(viewport.wmsH - 1, Math.floor(viewport.wmsH / 2)));

    const frames = await mapWithConcurrency(selectedTs, 4, async (ts) => {
        const meta = entryByTs.get(ts);
        const timeIso = formatWmsTimeIso(ts);
        const url = buildEcccGetMapUrl({
            layer: meta.layer,
            timeIso,
            referenceTimeIso: meta.refIso,
            viewport
        });
        const cacheKey = `eccc|${meta.layer}|${timeIso}|${meta.refIso || ""}|${viewport.bboxStr}|${viewport.wmsW}x${viewport.wmsH}`;
        try {
            const frameUrl = await fetchCachedImageUrl({
                cacheKey,
                url,
                label: "ECCC WMS",
                frameCache,
                ttlMs: meta.isForecast ? 15 * 60 * 1000 : 45 * 60 * 1000
            });
            if (!frameUrl) return null;
            let centerRateMmH = null;
            const token = frameUrl.split("/").pop();
            const cachedEntry = frameCache?.getByToken ? frameCache.getByToken(token) : null;
            if (cachedEntry?.buffer) {
                centerRateMmH = sampleEcccPngMmH(cachedEntry.buffer, centerPx, centerPy);
            }
            return {
                timestamp: timeIso,
                timestampMs: ts,
                mins: Math.round((ts - latestObsMs) / 60000),
                centerRateMmH,
                frameUrl
            };
        } catch (error) {
            log("DEBUG", `[ECCC] Skipping frame ${timeIso} (${meta.layer}): ${error.message}`);
            return null;
        }
    });

    const validFrames = frames.filter(Boolean);
    if (validFrames.length === 0) {
        const err = new Error("All ECCC WMS frame requests failed");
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
        renderMode: "wms",
        tilePixelMode: "eccc-radar",
        bbox3857: viewport.bbox3857,
        radarAnalysis,
        frames: validFrames.map(({ timestamp, mins, frameUrl }) => ({ timestamp, mins, frameUrl }))
    };
}

module.exports = {
    id: "eccc",
    name: "ECCC MSC GeoMet (Canada)",
    attribution: "ECCC GeoMet",
    attributionUrl: "https://eccc-msc.github.io/open-data/msc-geomet/readme_en/",
    renderMode: "wms",
    tilePixelMode: "eccc-radar",
    supportsForecast: true,
    supportsAlerts: false,
    nativePrecipitationData: false,
    maxZoom: 18,
    maxPastMin: 120,
    maxFutureMin: 72,
    nativeStepMin: 6,
    minVisiblePollIntervalMs: 6 * 60 * 1000,
    hasRadarAnalysis: true,
    legendGradient: {
        dark: "linear-gradient(to right, #00e5ff, #00ff55, #ffee00, #ff8800, #ff1744, #ff00ff)",
        light: "linear-gradient(to right, #0077ff, #00b844, #e6b800, #f06400, #d50032, #a300c4)"
    },
    isAvailable,
    isAutoRouteCanada: isInsideCanada,
    buildEcccGetMapUrl,
    sampleEcccPngMmH,
    fetchData
};
