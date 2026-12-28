"use strict";

const {
    createRateLimiter,
    fetchSafeText,
    fetchWithMetaCache,
    fetchCachedImageUrl,
    formatWmsTimeIso,
    parseWmsLayerDimensions,
    selectFrameTimestamps,
    parseFiniteNumber,
    samplePngCenter3x3,
    decodeKnmiRadarRgbToMmH,
    buildRadarAnalysisFromTimeline
} = require("./base.js");

const KNMI_WMS_BASE = "https://anonymous.api.dataplatform.knmi.nl/wms/adaguc-server";
const KNMI_RATE_LIMIT_MS = 1100; // Strict 1 req/s anonymous IP limit
const KNMI_MAX_FRAMES = 14;
const KNMI_STYLE = "precip-smooth-white-to-purple/bilinear";

function sampleKnmiPngMmH(buf, px, py) {
    return samplePngCenter3x3(buf, px, py, decodeKnmiRadarRgbToMmH);
}

// Shared singleton rate limiter across all instances to honor KNMI's 1 req/s per-IP policy
const knmiLimiter = createRateLimiter(KNMI_RATE_LIMIT_MS);

function isAvailable(lat, lon) {
    return lat >= 48.9 && lat <= 55.97 && lon >= 0.0 && lon <= 10.85;
}

function buildKnmiGetMapUrl({ dataset, layer, timeIso, referenceTimeIso, viewport }) {
    const params = new URLSearchParams({
        DATASET: dataset,
        SERVICE: "WMS",
        VERSION: "1.3.0",
        REQUEST: "GetMap",
        LAYERS: layer,
        STYLES: KNMI_STYLE,
        CRS: "EPSG:3857",
        BBOX: viewport.bboxStr,
        WIDTH: String(viewport.wmsW),
        HEIGHT: String(viewport.wmsH),
        FORMAT: "image/png",
        TRANSPARENT: "TRUE",
        TIME: timeIso
    });
    if (referenceTimeIso) {
        params.set("DIM_REFERENCE_TIME", referenceTimeIso);
    }
    return `${KNMI_WMS_BASE}?${params.toString()}`;
}

async function fetchCapabilities(metadataCache, log) {
    const cacheKey = "knmi:radar_forecast:caps";
    const existing = metadataCache ? metadataCache.get(cacheKey) : null;
    if (existing?.rateLimited) {
        const err = new Error(existing.message || "KNMI anonymous quota temporarily exhausted");
        err.errorCode = "RATE_LIMIT";
        err.httpStatus = existing.httpStatus || 403;
        throw err;
    }

    const fetcher = async () => {
        const url = `${KNMI_WMS_BASE}?DATASET=radar_forecast&SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities`;
        log("DEBUG", `[KNMI] Fetching capabilities: ${url}`);
        let xml;
        try {
            xml = await knmiLimiter(() => fetchSafeText(url, 512 * 1024, "KNMI Capabilities"));
        } catch (error) {
            if (error?.httpStatus === 403 || error?.httpStatus === 429) {
                error.errorCode = "RATE_LIMIT";
                if (metadataCache) {
                    metadataCache.set(cacheKey, {
                        rateLimited: true,
                        httpStatus: error.httpStatus,
                        message: error.message
                    }, 2 * 60 * 1000);
                }
            }
            throw error;
        }
        const dims = parseWmsLayerDimensions(xml, "precipitationfc");
        if (!dims || !Number.isFinite(dims.referenceTimeDefaultMs)) {
            const err = new Error("KNMI capabilities missing reference_time dimension");
            err.errorCode = "INVALID_RESPONSE";
            throw err;
        }

        const lastParsedMs = dims.timestampsMs.length > 0 ? dims.timestampsMs[dims.timestampsMs.length - 1] : 0;
        const maxForecastMs = Math.max(lastParsedMs, dims.timeDefaultMs || 0) || (dims.referenceTimeDefaultMs + 120 * 60000);
        return {
            referenceTimeMs: dims.referenceTimeDefaultMs,
            referenceTimeIso: formatWmsTimeIso(dims.referenceTimeDefaultMs),
            maxForecastMs
        };
    };
    return fetchWithMetaCache(metadataCache, cacheKey, 9 * 60 * 1000, fetcher);
}

async function fetchData({ config, nowMs, viewport, frameCache, metadataCache, log = () => {} }) {
    const caps = await fetchCapabilities(metadataCache, log);
    const refMs = caps.referenceTimeMs;
    const clampedPast = parseFiniteNumber(config.timePast, 30, 0, 120);
    const clampedFuture = parseFiniteNumber(config.timeFuture, 120, 0, 120);
    const configuredStep = parseFiniteNumber(config.frameStep, 10, 5, 60);
    // Respect KNMI 1 req/s rate limit: widen step automatically to >= 10-15 min
    const effectiveStep = Math.max(configuredStep, clampedPast + clampedFuture > 140 ? 15 : 10);

    const availableMs = [];
    const pastStart = refMs - clampedPast * 60000;
    const futureEnd = Math.min(caps.maxForecastMs, refMs + clampedFuture * 60000);
    for (let t = pastStart; t <= futureEnd; t += 5 * 60000) {
        availableMs.push(t);
    }

    const selected = selectFrameTimestamps({
        availableMs,
        nowMs: refMs,
        timePast: clampedPast,
        timeFuture: clampedFuture,
        stepMin: effectiveStep,
        maxFrames: KNMI_MAX_FRAMES
    });

    if (selected.length === 0) {
        const err = new Error("No KNMI radar frames available in requested time window");
        err.errorCode = "NO_DATA";
        throw err;
    }

    const uncachedCount = selected.filter(ts => {
        const timeIso = formatWmsTimeIso(ts);
        const isForecast = ts >= refMs;
        const dataset = isForecast ? "radar_forecast" : "radar_reflectivity_composites";
        const layer = isForecast ? "precipitationfc" : "precipitation";
        const refParam = isForecast ? caps.referenceTimeIso : null;
        const cacheKey = `knmi|${dataset}|${layer}|${timeIso}|${refParam || ""}|${viewport.bboxStr}|${viewport.wmsW}x${viewport.wmsH}`;
        return !frameCache.getCachedUrl(cacheKey);
    }).length;
    if (uncachedCount >= 5) {
        const stepNote = effectiveStep > configuredStep ? ` (frameStep widened ${configuredStep} -> ${effectiveStep} min)` : "";
        log("INFO", `[knmi] Cold-start fetching ${uncachedCount} uncached WMS frames at 1.1s pacing (~${Math.ceil(uncachedCount * 1.1)}s due to KNMI 1 req/s limit${stepNote}; subsequent polls reuse cache).`);
    }

    const centerPx = Math.max(0, Math.min(viewport.wmsW - 1, Math.floor(viewport.wmsW / 2)));
    const centerPy = Math.max(0, Math.min(viewport.wmsH - 1, Math.floor(viewport.wmsH / 2)));

    const frames = [];
    // Sequential rate-limited loading (cached frames return immediately with 0ms wait)
    for (const ts of selected) {
        const timeIso = formatWmsTimeIso(ts);
        const isForecast = ts >= refMs;
        const dataset = isForecast ? "radar_forecast" : "radar_reflectivity_composites";
        const layer = isForecast ? "precipitationfc" : "precipitation";
        const refParam = isForecast ? caps.referenceTimeIso : null;

        const url = buildKnmiGetMapUrl({
            dataset,
            layer,
            timeIso,
            referenceTimeIso: refParam,
            viewport
        });
        const cacheKey = `knmi|${dataset}|${layer}|${timeIso}|${refParam || ""}|${viewport.bboxStr}|${viewport.wmsW}x${viewport.wmsH}`;
        try {
            const frameUrl = await fetchCachedImageUrl({
                cacheKey,
                url,
                label: "KNMI WMS",
                frameCache,
                rateLimiter: knmiLimiter,
                ttlMs: isForecast ? 20 * 60 * 1000 : 60 * 60 * 1000
            });
            if (frameUrl) {
                let centerRateMmH = null;
                const token = frameUrl.split("/").pop();
                const cachedEntry = frameCache?.getByToken ? frameCache.getByToken(token) : null;
                if (cachedEntry?.buffer) {
                    centerRateMmH = sampleKnmiPngMmH(cachedEntry.buffer, centerPx, centerPy);
                }
                frames.push({
                    timestamp: timeIso,
                    timestampMs: ts,
                    mins: Math.round((ts - refMs) / 60000),
                    centerRateMmH,
                    frameUrl
                });
            }
        } catch (error) {
            if (error?.httpStatus === 403 || error?.httpStatus === 429) {
                error.errorCode = "RATE_LIMIT";
                if (metadataCache) {
                    metadataCache.set("knmi:radar_forecast:caps", {
                        rateLimited: true,
                        httpStatus: error.httpStatus,
                        message: error.message
                    }, 2 * 60 * 1000);
                }
                throw error;
            }
            log("DEBUG", `[KNMI] Skipping frame ${timeIso} (${dataset}): ${error.message}`);
        }
    }

    if (frames.length === 0) {
        const err = new Error("All KNMI WMS frame requests failed");
        err.errorCode = "NO_DATA";
        throw err;
    }

    const futurePoints = frames
        .filter(f => f.mins >= 0 && typeof f.centerRateMmH === "number")
        .map(f => ({ mins: f.mins, rateMmH: f.centerRateMmH, timestampMs: f.timestampMs }));
    const radarAnalysis = futurePoints.length >= 2
        ? buildRadarAnalysisFromTimeline(futurePoints, config.minPrecipitation ?? 0.1, config.showIfRainWithin ?? 120, { nowMs: nowMs || refMs })
        : null;

    return {
        renderMode: "wms",
        tilePixelMode: "knmi-radar",
        bbox3857: viewport.bbox3857,
        radarAnalysis,
        frames: frames.map(({ timestamp, mins, frameUrl }) => ({ timestamp, mins, frameUrl }))
    };
}

module.exports = {
    id: "knmi",
    name: "KNMI (Netherlands / Benelux)",
    attribution: "KNMI",
    attributionUrl: "https://dataplatform.knmi.nl/",
    renderMode: "wms",
    tilePixelMode: "knmi-radar",
    supportsForecast: true,
    supportsAlerts: false,
    nativePrecipitationData: false,
    maxZoom: 18,
    maxPastMin: 120,
    maxFutureMin: 120,
    nativeStepMin: 5,
    minVisiblePollIntervalMs: 10 * 60 * 1000,
    hasRadarAnalysis: true,
    rateLimitMs: KNMI_RATE_LIMIT_MS,
    legendGradient: {
        dark: "linear-gradient(to right, #00e5ff, #00ff55, #ffee00, #ff8800, #ff1744, #ff00ff)",
        light: "linear-gradient(to right, #0077ff, #00b844, #e6b800, #f06400, #d50032, #a300c4)"
    },
    isAvailable,
    buildKnmiGetMapUrl,
    sampleKnmiPngMmH,
    fetchData
};
