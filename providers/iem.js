"use strict";

const {
    fetchSafeJson,
    fetchWithMetaCache,
    fetchCachedImageUrl,
    formatWmsTimeIso,
    parseFiniteNumber,
    isInsideUsConus,
    mapWithConcurrency
} = require("./base.js");

const IEM_NEXRAD_META_URL = "https://mesonet.agron.iastate.edu/data/gis/images/4326/USCOMP/n0q_0.json";
const IEM_NEXRAD_WMST_URL = "https://mesonet.agron.iastate.edu/cgi-bin/wms/nexrad/n0q-t.cgi";
const IEM_HRRR_META_URL = "https://mesonet.agron.iastate.edu/data/gis/images/4326/hrrr/refd_0000.json";
const IEM_HRRR_WMS_URL = "https://mesonet.agron.iastate.edu/cgi-bin/wms/hrrr/refd.cgi";
const IEM_MAX_PAST_FRAMES = 9;
const IEM_MAX_FUTURE_FRAMES = 8;
const HRRR_MAX_SUBHOURLY_MIN = 1080;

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

async function fetchMetadata(metadataCache, log) {
    const n0qKey = "iem:meta:n0q";
    const hrrrKey = "iem:meta:hrrr";

    const loadN0q = async () => {
        log("DEBUG", `[IEM] Fetching NEXRAD metadata`);
        let n0qMeta;
        try {
            n0qMeta = await fetchSafeJson(IEM_NEXRAD_META_URL, 64 * 1024, "IEM NEXRAD Meta", 8000);
        } catch (error) {
            if (metadataCache) {
                metadataCache.set(n0qKey, {
                    unavailable: true,
                    message: error.message,
                    errorCode: error.errorCode || (error.httpStatus === 429 ? "RATE_LIMIT" : (error.httpStatus ? "API_HTTP" : "TIMEOUT")),
                    httpStatus: Number.isInteger(error.httpStatus) ? error.httpStatus : null
                }, 90 * 1000);
            }
            throw error;
        }
        const validMs = Date.parse(n0qMeta?.meta?.valid);
        if (!Number.isFinite(validMs)) {
            const err = new Error("IEM NEXRAD metadata missing valid timestamp");
            err.errorCode = "INVALID_RESPONSE";
            throw err;
        }
        return { validMs };
    };

    const loadHrrr = async () => {
        log("DEBUG", `[IEM] Fetching HRRR metadata`);
        const hrrrMeta = await fetchSafeJson(IEM_HRRR_META_URL, 64 * 1024, "IEM HRRR Meta", 8000).catch(() => null);
        const hrrrInitMs = Date.parse(hrrrMeta?.model_init_utc);
        const valid = Number.isFinite(hrrrInitMs) ? hrrrInitMs : null;
        if (!valid) {
            log("INFO", "[iem] HRRR forecast metadata temporarily unavailable; showing NEXRAD observations only (retrying in 30s).");
        }
        return { hrrrInitMs: valid };
    };

    const [n0qRes, hrrrRes] = await Promise.all([
        fetchWithMetaCache(metadataCache, n0qKey, 4.5 * 60 * 1000, loadN0q),
        fetchWithMetaCache(metadataCache, hrrrKey, (val) => (val?.hrrrInitMs ? 15 * 60 * 1000 : 30 * 1000), loadHrrr)
    ]);

    if (n0qRes?.unavailable) {
        const err = new Error(n0qRes.message || "IEM temporarily unavailable");
        err.errorCode = n0qRes.errorCode || "TIMEOUT";
        if (Number.isInteger(n0qRes.httpStatus)) err.httpStatus = n0qRes.httpStatus;
        throw err;
    }

    return {
        validMs: n0qRes.validMs,
        hrrrInitMs: hrrrRes?.hrrrInitMs ?? null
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

    // Build future HRRR 15-min forecast frames aligned to model_init_utc
    const futureTargets = [];
    if (clampedFuture > 0 && Number.isFinite(meta.hrrrInitMs)) {
        const futureStep = Math.max(15, Math.round(configuredStep / 15) * 15);
        const usedOffsets = new Set();
        for (let m = futureStep; m <= clampedFuture && futureTargets.length < IEM_MAX_FUTURE_FRAMES; m += futureStep) {
            const targetMs = anchorMs + m * 60000;
            const offsetMin = computeHrrrOffsetMinutes(targetMs, meta.hrrrInitMs);
            if (offsetMin !== null && !usedOffsets.has(offsetMin)) {
                usedOffsets.add(offsetMin);
                const actualValidMs = meta.hrrrInitMs + offsetMin * 60000;
                if (actualValidMs > anchorMs) {
                    futureTargets.push({ validMs: actualValidMs, offsetMin });
                }
            }
        }
    }

    const jobs = [
        ...cappedPast.map(ts => ({ kind: "nexrad", ts })),
        ...futureTargets.map(item => ({ kind: "hrrr", ts: item.validMs, offsetMin: item.offsetMin }))
    ];

    const frames = await mapWithConcurrency(jobs, 4, async (job) => {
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
                    ttlMs: 60 * 60 * 1000
                });
                return frameUrl ? { timestamp: timeIso, mins: Math.round((job.ts - anchorMs) / 60000), frameUrl } : null;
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
                ttlMs: 75 * 60 * 1000
            });
            return frameUrl ? { timestamp: timeIso, mins: Math.round((job.ts - anchorMs) / 60000), frameUrl } : null;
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
    supportsForecast: true,
    supportsAlerts: false,
    nativePrecipitationData: false,
    maxZoom: 18,
    maxPastMin: 120,
    maxFutureMin: 120,
    nativeStepMin: 15,
    minVisiblePollIntervalMs: 5 * 60 * 1000,
    legendGradient: {
        dark: "linear-gradient(to right, #00e5ff, #00ff55, #ffee00, #ff8800, #ff1744, #d500f9)",
        light: "linear-gradient(to right, #0284c7, #16a34a, #ca8a04, #ea580c, #dc2626, #9333ea)"
    },
    isAvailable,
    isAutoRouteUs: isInsideUsConus,
    computeHrrrOffsetMinutes,
    buildNexradWmstUrl,
    buildHrrrWmsUrl,
    fetchData
};
