"use strict";

const {
    createRateLimiter,
    fetchSafeJson,
    fetchWithMetaCache,
    fetchCachedImageUrl,
    formatWmsTimeIso,
    parseFiniteNumber,
    isInsideUsConus,
    samplePngCenter3x3,
    decodeIemN0qRgbToMmH,
    mapWithConcurrency
} = require("./base.js");

const IEM_NEXRAD_META_URL = "https://mesonet.agron.iastate.edu/data/gis/images/4326/USCOMP/n0q_0.json";
const IEM_NEXRAD_WMST_URL = "https://mesonet.agron.iastate.edu/cgi-bin/wms/nexrad/n0q-t.cgi";
const IEM_HRRR_META_URL = "https://mesonet.agron.iastate.edu/data/gis/images/4326/hrrr/refd_0000.json";
const IEM_HRRR_WMS_URL = "https://mesonet.agron.iastate.edu/cgi-bin/wms/hrrr/refd.cgi";
const IEM_MAX_PAST_FRAMES = 9;
const IEM_MAX_FUTURE_FRAMES = 9;
const HRRR_MAX_SUBHOURLY_MIN = 1080;

// Gentle global pacing prevents multi-instance cold starts from saturating IEM's CGI WMS backend
const iemLimiter = createRateLimiter(250);

function isAvailable(lat, lon) {
    return lat >= 24.0 && lat <= 50.0 && lon >= -126.0 && lon <= -66.0;
}

function buildNexradWmstUrl(timeIso, viewport) {
    const params = new URLSearchParams({
        service: "WMS",
        version: "1.3.0",
        request: "GetMap",
        layers: "nexrad-n0q-wmst",
        styles: "",
        crs: "EPSG:3857",
        bbox: viewport.bboxStr,
        width: String(viewport.wmsW),
        height: String(viewport.wmsH),
        format: "image/png",
        transparent: "true",
        time: timeIso
    });
    return `${IEM_NEXRAD_WMST_URL}?${params.toString()}`;
}

function buildHrrrWmsUrl(offsetMin, viewport) {
    const layer = `refd_${String(offsetMin).padStart(4, "0")}`;
    const params = new URLSearchParams({
        service: "WMS",
        version: "1.3.0",
        request: "GetMap",
        layers: layer,
        styles: "",
        crs: "EPSG:3857",
        bbox: viewport.bboxStr,
        width: String(viewport.wmsW),
        height: String(viewport.wmsH),
        format: "image/png",
        transparent: "true"
    });
    return { layer, url: `${IEM_HRRR_WMS_URL}?${params.toString()}` };
}

/**
 * Computes HRRR forecast layer offset in minutes (multiple of 15, within 0..1080)
 * relative to model_init_utc so forecast frames align accurately to real wall-clock time.
 */
function computeHrrrOffsetMinutes(targetMs, modelInitMs) {
    if (!Number.isFinite(targetMs) || !Number.isFinite(modelInitMs)) return null;
    const rawDiffMin = (targetMs - modelInitMs) / 60000;
    const rounded = Math.round(rawDiffMin / 15) * 15;
    if (rounded < 0 || rounded > HRRR_MAX_SUBHOURLY_MIN) return null;
    return rounded;
}

/**
 * Pure Node.js (zero-dep) PNG 3x3 center-pixel sampler for IEM N0Q / HRRR WMS frames.
 */
function sampleIemPngMmH(buf, px, py) {
    return samplePngCenter3x3(buf, px, py, decodeIemN0qRgbToMmH);
}

async function fetchHrrrMetadata(metadataCache, log = () => {}) {
    const hrrrKey = "iem:meta:hrrr";
    const lastGoodKey = "iem:meta:hrrr:lastGood";
    const loadHrrr = async () => {
        log("DEBUG", `[IEM] Fetching HRRR metadata`);
        let hrrrMeta = null;
        let lastErr = null;
        for (let attempt = 1; attempt <= 2; attempt++) {
            try {
                hrrrMeta = await fetchSafeJson(IEM_HRRR_META_URL, 64 * 1024, "IEM HRRR Meta", 10000);
                break;
            } catch (err) {
                lastErr = err;
                if (attempt === 1) {
                    await new Promise(resolve => setTimeout(resolve, 400));
                }
            }
        }
        const hrrrInitMs = Date.parse(hrrrMeta?.model_init_utc);
        if (Number.isFinite(hrrrInitMs)) {
            if (metadataCache) metadataCache.set(lastGoodKey, hrrrInitMs, 3 * 60 * 60 * 1000);
            return { hrrrInitMs };
        }
        const fallbackInitMs = metadataCache ? metadataCache.get(lastGoodKey) : null;
        if (Number.isFinite(fallbackInitMs)) {
            log("DEBUG", `[iem] HRRR metadata fetch failed (${lastErr?.message || "invalid response"}); reusing previous model_init_utc.`);
            return { hrrrInitMs: fallbackInitMs };
        }
        log("INFO", `[iem] HRRR forecast metadata temporarily unavailable (${lastErr?.message || "invalid response"}); showing live radar only (retrying in 30s).`);
        return { hrrrInitMs: null };
    };
    const hrrrRes = await fetchWithMetaCache(
        metadataCache,
        hrrrKey,
        (val) => (val?.hrrrInitMs ? 15 * 60 * 1000 : 30 * 1000),
        loadHrrr
    );
    return hrrrRes?.hrrrInitMs ?? null;
}

/**
 * Fetches IEM HRRR 15-min model forecast frames strictly after `startAfterMin` (e.g. +75..+120 min)
 * for seamless Hour-2 extension of US CONUS LibreWXR radar timelines.
 */
async function fetchHrrrExtensionFrames({
    anchorMs,
    startAfterMin = 60,
    maxFutureMin = 120,
    viewport,
    frameCache,
    metadataCache,
    log = () => {}
}) {
    if (!Number.isFinite(anchorMs) || !viewport || maxFutureMin <= startAfterMin) return [];
    const hrrrInitMs = await fetchHrrrMetadata(metadataCache, log);
    if (!Number.isFinite(hrrrInitMs)) return [];

    const futureStep = 15;
    const minValidMs = anchorMs + (startAfterMin + 4) * 60000;
    const targetEndMs = anchorMs + maxFutureMin * 60000;
    const usedOffsets = new Set();
    const targets = [];

    for (let m = startAfterMin + 5; m <= maxFutureMin + 20 && targets.length < IEM_MAX_FUTURE_FRAMES; m += futureStep) {
        const targetMs = anchorMs + m * 60000;
        const offsetMin = computeHrrrOffsetMinutes(targetMs, hrrrInitMs);
        if (offsetMin !== null && !usedOffsets.has(offsetMin)) {
            usedOffsets.add(offsetMin);
            const actualValidMs = hrrrInitMs + offsetMin * 60000;
            if (actualValidMs >= minValidMs && actualValidMs <= targetEndMs + 15 * 60000) {
                targets.push({ validMs: actualValidMs, offsetMin });
                if (actualValidMs >= targetEndMs) break;
            }
        }
    }
    if (targets.length === 0) return [];

    const centerPx = Math.max(0, Math.min(viewport.wmsW - 1, Math.floor(viewport.wmsW / 2)));
    const centerPy = Math.max(0, Math.min(viewport.wmsH - 1, Math.floor(viewport.wmsH / 2)));

    const frames = await mapWithConcurrency(targets, 2, async (item) => {
        const timeIso = formatWmsTimeIso(item.validMs);
        const { layer, url } = buildHrrrWmsUrl(item.offsetMin, viewport);
        const cacheKey = `iem|hrrr|${hrrrInitMs}|${layer}|${viewport.bboxStr}|${viewport.wmsW}x${viewport.wmsH}`;
        try {
            const frameUrl = await fetchCachedImageUrl({
                cacheKey,
                url,
                label: "IEM HRRR WMS",
                frameCache,
                rateLimiter: iemLimiter,
                ttlMs: 75 * 60 * 1000
            });
            if (!frameUrl) return null;
            let centerRateMmH = null;
            const token = frameUrl.split("/").pop();
            const cachedEntry = frameCache?.getByToken ? frameCache.getByToken(token) : null;
            if (cachedEntry?.buffer) {
                centerRateMmH = sampleIemPngMmH(cachedEntry.buffer, centerPx, centerPy);
            }
            return {
                timestamp: timeIso,
                timestampMs: item.validMs,
                mins: Math.round((item.validMs - anchorMs) / 60000),
                frameUrl,
                sourceKind: "wms",
                pixelMode: "iem-n0q",
                isModelForecast: true,
                centerRateMmH
            };
        } catch (error) {
            log("DEBUG", `[IEM] Skipping HRRR extension frame ${layer}: ${error.message}`);
            return null;
        }
    });

    return frames.filter(Boolean).sort((a, b) => a.timestampMs - b.timestampMs);
}

async function fetchMetadata(metadataCache, log) {
    const n0qKey = "iem:meta:n0q";

    const loadN0q = async () => {
        log("DEBUG", `[IEM] Fetching NEXRAD metadata`);
        let n0qMeta;
        let lastErr;
        for (let attempt = 1; attempt <= 2; attempt++) {
            try {
                n0qMeta = await fetchSafeJson(IEM_NEXRAD_META_URL, 64 * 1024, "IEM NEXRAD Meta", 10000);
                lastErr = null;
                break;
            } catch (error) {
                lastErr = error;
                if (attempt === 1) {
                    await new Promise(resolve => setTimeout(resolve, 400));
                }
            }
        }
        if (lastErr) {
            if (metadataCache) {
                metadataCache.set(n0qKey, {
                    unavailable: true,
                    message: lastErr.message,
                    errorCode: lastErr.errorCode || (lastErr.httpStatus === 429 ? "RATE_LIMIT" : (lastErr.httpStatus ? "API_HTTP" : "TIMEOUT")),
                    httpStatus: Number.isInteger(lastErr.httpStatus) ? lastErr.httpStatus : null
                }, 45 * 1000);
            }
            throw lastErr;
        }
        const validMs = Date.parse(n0qMeta?.meta?.valid);
        if (!Number.isFinite(validMs)) {
            const err = new Error("IEM NEXRAD metadata missing valid timestamp");
            err.errorCode = "INVALID_RESPONSE";
            throw err;
        }
        return { validMs };
    };

    const [n0qRes, hrrrInitMs] = await Promise.all([
        fetchWithMetaCache(metadataCache, n0qKey, 4.5 * 60 * 1000, loadN0q),
        fetchHrrrMetadata(metadataCache, log)
    ]);

    if (n0qRes?.unavailable) {
        const err = new Error(n0qRes.message || "IEM temporarily unavailable");
        err.errorCode = n0qRes.errorCode || "TIMEOUT";
        if (Number.isInteger(n0qRes.httpStatus)) err.httpStatus = n0qRes.httpStatus;
        throw err;
    }

    return {
        validMs: n0qRes.validMs,
        hrrrInitMs
    };
}

async function fetchData({ config, viewport, frameCache, metadataCache, log = () => {} }) {
    const meta = await fetchMetadata(metadataCache, log);
    const anchorMs = meta.validMs;
    const clampedPast = parseFiniteNumber(config.timePast, 30, 0, 120);
    const clampedFuture = parseFiniteNumber(config.timeFuture, 120, 0, 120);
    const configuredStep = parseFiniteNumber(config.frameStep, 10, 5, 60);

    // Build past + now NEXRAD frames
    const pastStep = Math.max(5, Math.round(configuredStep / 5) * 5);
    const pastTargets = [];
    for (let m = -clampedPast; m <= 0; m += pastStep) {
        pastTargets.push(anchorMs + m * 60000);
    }
    if (pastTargets.length === 0 || pastTargets[pastTargets.length - 1] !== anchorMs) {
        pastTargets.push(anchorMs);
    }
    const cappedPast = pastTargets.length > IEM_MAX_PAST_FRAMES
        ? pastTargets.filter((_, i) => i === 0 || i === pastTargets.length - 1 || i % Math.ceil(pastTargets.length / IEM_MAX_PAST_FRAMES) === 0)
        : pastTargets;

    // Build future HRRR 15-min forecast frames aligned to model_init_utc (stops once >= clampedFuture)
    const futureTargets = [];
    if (clampedFuture > 0 && Number.isFinite(meta.hrrrInitMs)) {
        const targetEndMs = anchorMs + clampedFuture * 60000;
        const usedOffsets = new Set();
        for (let m = 15; m <= clampedFuture + 15 && futureTargets.length < IEM_MAX_FUTURE_FRAMES; m += 15) {
            const targetMs = anchorMs + m * 60000;
            const offsetMin = computeHrrrOffsetMinutes(targetMs, meta.hrrrInitMs);
            if (offsetMin !== null && !usedOffsets.has(offsetMin)) {
                usedOffsets.add(offsetMin);
                const actualValidMs = meta.hrrrInitMs + offsetMin * 60000;
                if (actualValidMs > anchorMs && actualValidMs <= targetEndMs + 15 * 60000) {
                    futureTargets.push({ validMs: actualValidMs, offsetMin });
                    if (actualValidMs >= targetEndMs) break;
                }
            }
        }
    }

    const jobs = [
        ...cappedPast.map(ts => ({ kind: "nexrad", ts })),
        ...futureTargets.map(item => ({ kind: "hrrr", ts: item.validMs, offsetMin: item.offsetMin }))
    ];

    const frames = await mapWithConcurrency(jobs, 2, async (job) => {
        const timeIso = formatWmsTimeIso(job.ts);
        if (job.kind === "nexrad") {
            const url = buildNexradWmstUrl(timeIso, viewport);
            const cacheKey = `iem|n0q|${timeIso}|${viewport.bboxStr}|${viewport.wmsW}x${viewport.wmsH}`;
            try {
                const frameUrl = await fetchCachedImageUrl({
                    cacheKey,
                    url,
                    label: "IEM NEXRAD WMS",
                    frameCache,
                    rateLimiter: iemLimiter,
                    ttlMs: 60 * 60 * 1000
                });
                return frameUrl
                    ? {
                        timestamp: timeIso,
                        mins: Math.round((job.ts - anchorMs) / 60000),
                        frameUrl,
                        sourceKind: "wms",
                        pixelMode: "iem-n0q",
                        isModelForecast: false
                    }
                    : null;
            } catch (error) {
                log("DEBUG", `[IEM] Skipping NEXRAD frame ${timeIso}: ${error.message}`);
                return null;
            }
        }

        const { layer, url } = buildHrrrWmsUrl(job.offsetMin, viewport);
        const cacheKey = `iem|hrrr|${meta.hrrrInitMs}|${layer}|${viewport.bboxStr}|${viewport.wmsW}x${viewport.wmsH}`;
        try {
            const frameUrl = await fetchCachedImageUrl({
                cacheKey,
                url,
                label: "IEM HRRR WMS",
                frameCache,
                rateLimiter: iemLimiter,
                ttlMs: 75 * 60 * 1000
            });
            return frameUrl
                ? {
                    timestamp: timeIso,
                    mins: Math.round((job.ts - anchorMs) / 60000),
                    frameUrl,
                    sourceKind: "wms",
                    pixelMode: "iem-n0q",
                    isModelForecast: true
                }
                : null;
        } catch (error) {
            log("DEBUG", `[IEM] Skipping HRRR frame ${layer}: ${error.message}`);
            return null;
        }
    });

    const validFrames = frames.filter(Boolean).sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    if (validFrames.length === 0) {
        const err = new Error("All IEM WMS frame requests failed");
        err.errorCode = "NO_DATA";
        throw err;
    }

    return {
        renderMode: "wms",
        tilePixelMode: "iem-n0q",
        bbox3857: viewport.bbox3857,
        frames: validFrames
    };
}

module.exports = {
    id: "iem",
    name: "IEM NEXRAD + HRRR (USA)",
    attribution: "IEM / NOAA NEXRAD & HRRR",
    attributionUrl: "https://mesonet.agron.iastate.edu/ogc/",
    renderMode: "wms",
    tilePixelMode: "iem-n0q",
    supportsForecast: true,
    supportsAlerts: false,
    nativePrecipitationData: false,
    maxZoom: 18,
    maxPastMin: 120,
    maxFutureMin: 120,
    nativeStepMin: 15,
    minVisiblePollIntervalMs: 5 * 60 * 1000,
    legendGradient: {
        dark: "linear-gradient(to right, #00e5ff, #00ff55, #ffee00, #ff8800, #ff1744, #ff00ff)",
        light: "linear-gradient(to right, #0077ff, #00b844, #e6b800, #f06400, #d50032, #a300c4)"
    },
    isAvailable,
    isAutoRouteUs: isInsideUsConus,
    computeHrrrOffsetMinutes,
    buildNexradWmstUrl,
    buildHrrrWmsUrl,
    sampleIemPngMmH,
    fetchHrrrMetadata,
    fetchHrrrExtensionFrames,
    fetchData
};
