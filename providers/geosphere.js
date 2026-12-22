"use strict";

const {
    MERCATOR_HALF_WORLD,
    EARTH_RADIUS,
    fetchSafeJson,
    parseFiniteNumber,
    createRateLimiter,
    buildRadarAnalysisFromTimeline
} = require("./base.js");
const { QUANT_MAX_MMH } = require("../radarRenderer.js");

const GEOSPHERE_BASE_URL = "https://dataset.api.hub.geosphere.at/v1/grid/forecast/nowcast-v1-15min-1km";
const GEOSPHERE_META_URL = `${GEOSPHERE_BASE_URL}/metadata`;
const GEOSPHERE_MIN_LAT = 45.51;
const GEOSPHERE_MAX_LAT = 49.47;
const GEOSPHERE_MIN_LON = 8.10;
const GEOSPHERE_MAX_LON = 17.74;
const MAX_QUERY_LAT_SPAN = 1.4;
const MAX_QUERY_LON_SPAN = 2.0;
const MAX_GRID_DIM = 120;
const MAX_GEOSPHERE_BYTES = 10 * 1024 * 1024;
const SLOT_MINUTES = 15;

// Official GeoSphere Austria limit: 5 req/s, 240 req/h -> enforce <= 4 req/s + metadata caching
const rateLimit = createRateLimiter(250);

function isAvailable(lat, lon) {
    return lat >= GEOSPHERE_MIN_LAT && lat <= GEOSPHERE_MAX_LAT
        && lon >= GEOSPHERE_MIN_LON && lon <= GEOSPHERE_MAX_LON;
}

/**
 * Piecewise northern border keeping Germany & Switzerland on DWD (5-min + DWD alerts),
 * while auto-routing Austria, Slovenia, Western Slovakia (Bratislava), Northern Croatia (Zagreb),
 * Western Hungary, and Northern Italy (South Tyrol / Veneto / Friuli) to GeoSphere Austria INCA.
 */
function isAutoRouteAlpine(lat, lon) {
    if (lat < 45.55 || lat > 49.02 || lon < 9.55 || lon > 17.70) {
        return false;
    }
    if (lon <= 10.15) return lat <= 47.52;
    if (lon <= 12.15) return lat <= 47.45;
    if (lon <= 13.05) return lat <= 47.82;
    if (lon <= 13.85) return lat <= 48.52;
    return lat <= 49.02;
}

function mercatorToLonLat(x, y) {
    const lon = (x / MERCATOR_HALF_WORLD) * 180;
    const lat = (2 * Math.atan(Math.exp(y / EARTH_RADIUS)) - Math.PI / 2) * (180 / Math.PI);
    return { lon, lat };
}

function computeGeoSphereBbox(viewport) {
    const [minX, minY, maxX, maxY] = viewport.bbox3857;
    const sw = mercatorToLonLat(minX, minY);
    const ne = mercatorToLonLat(maxX, maxY);

    let minLat = sw.lat;
    let maxLat = ne.lat;
    let minLon = sw.lon;
    let maxLon = ne.lon;

    // Cap query span to stay well below GeoSphere's 1,000,000 datapoint limit
    if (maxLat - minLat > MAX_QUERY_LAT_SPAN) {
        minLat = viewport.lat - MAX_QUERY_LAT_SPAN / 2;
        maxLat = viewport.lat + MAX_QUERY_LAT_SPAN / 2;
    }
    if (maxLon - minLon > MAX_QUERY_LON_SPAN) {
        minLon = viewport.lon - MAX_QUERY_LON_SPAN / 2;
        maxLon = viewport.lon + MAX_QUERY_LON_SPAN / 2;
    }

    minLat = Math.max(GEOSPHERE_MIN_LAT, Math.min(GEOSPHERE_MAX_LAT - 0.15, minLat));
    maxLat = Math.min(GEOSPHERE_MAX_LAT, Math.max(minLat + 0.15, maxLat));
    minLon = Math.max(GEOSPHERE_MIN_LON, Math.min(GEOSPHERE_MAX_LON - 0.2, minLon));
    maxLon = Math.min(GEOSPHERE_MAX_LON, Math.max(minLon + 0.2, maxLon));

    // Round to 0.05 deg for clean cache reuse across tiny config variations
    const rDown = (v) => Math.floor(v * 20) / 20;
    const rUp = (v) => Math.ceil(v * 20) / 20;
    return [
        Math.max(GEOSPHERE_MIN_LAT, Number(rDown(minLat).toFixed(3))),
        Math.max(GEOSPHERE_MIN_LON, Number(rDown(minLon).toFixed(3))),
        Math.min(GEOSPHERE_MAX_LAT, Number(rUp(maxLat).toFixed(3))),
        Math.min(GEOSPHERE_MAX_LON, Number(rUp(maxLon).toFixed(3)))
    ];
}

function quantizeMmHAndRleEncode(mmhGrid) {
    const bytes = [];
    let zeroRun = 0;
    const flushZeros = () => {
        while (zeroRun > 0) {
            const chunk = Math.min(255, zeroRun);
            bytes.push(0, chunk);
            zeroRun -= chunk;
        }
    };
    for (let i = 0; i < mmhGrid.length; i++) {
        const mmh = mmhGrid[i];
        if (!Number.isFinite(mmh) || mmh <= 0.04) {
            zeroRun++;
        } else {
            flushZeros();
            const q = Math.max(1, Math.min(255, Math.round(Math.sqrt(Math.min(mmh, QUANT_MAX_MMH) / QUANT_MAX_MMH) * 255)));
            bytes.push(q);
        }
    }
    flushZeros();
    return Buffer.from(bytes).toString("base64");
}

function rasterizeGeoJsonFrames(responses, bbox) {
    const [minLat, minLon, maxLat, maxLon] = bbox;
    const midLatRad = (((minLat + maxLat) / 2) * Math.PI) / 180;
    const kmLat = Math.max(1, (maxLat - minLat) * 111.32);
    const kmLon = Math.max(1, (maxLon - minLon) * 111.32 * Math.max(0.2, Math.cos(midLatRad)));
    const rows = Math.max(16, Math.min(MAX_GRID_DIM, Math.round(kmLat)));
    const cols = Math.max(16, Math.min(MAX_GRID_DIM, Math.round(kmLon)));
    const latSpan = Math.max(1e-6, maxLat - minLat);
    const lonSpan = Math.max(1e-6, maxLon - minLon);
    const cellCount = rows * cols;

    // Collect frames keyed by epoch ms (latest run overwrites older runs on overlapping timestamps)
    const framesByTs = new Map();

    for (const resp of responses) {
        if (!resp || !Array.isArray(resp.timestamps) || !Array.isArray(resp.features) || resp.features.length === 0) {
            continue;
        }
        const tsList = resp.timestamps.map(t => Date.parse(t));
        const validSteps = [];
        for (let t = 0; t < tsList.length; t++) {
            if (Number.isFinite(tsList[t])) validSteps.push(t);
        }
        if (validSteps.length === 0) continue;

        const sums = validSteps.map(() => new Float32Array(cellCount));
        const counts = new Uint16Array(cellCount);

        for (let fIdx = 0; fIdx < resp.features.length; fIdx++) {
            const feat = resp.features[fIdx];
            const coords = feat?.geometry?.coordinates;
            const rrArr = feat?.properties?.parameters?.rr?.data;
            if (!Array.isArray(coords) || coords.length < 2 || !Array.isArray(rrArr)) continue;
            const lon = Number(coords[0]);
            const lat = Number(coords[1]);
            if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;

            const c = Math.max(0, Math.min(cols - 1, Math.round(((lon - minLon) / lonSpan) * (cols - 1))));
            const r = Math.max(0, Math.min(rows - 1, Math.round(((maxLat - lat) / latSpan) * (rows - 1))));
            const cell = r * cols + c;
            counts[cell]++;

            for (let s = 0; s < validSteps.length; s++) {
                const rawVal = rrArr[validSteps[s]];
                if (typeof rawVal === "number" && Number.isFinite(rawVal) && rawVal > 0) {
                    // kg/m^2 (= mm) per 15 min -> * 4 = mm/h
                    sums[s][cell] += rawVal * 4;
                }
            }
        }

        for (let s = 0; s < validSteps.length; s++) {
            const ts = tsList[validSteps[s]];
            const grid = new Float32Array(cellCount);
            const sumArr = sums[s];
            for (let i = 0; i < cellCount; i++) {
                if (counts[i] > 0) {
                    grid[i] = sumArr[i] / counts[i];
                }
            }
            // Fill isolated Lambert-to-LatLon rotation pinholes from immediate populated neighbors
            for (let r = 0; r < rows; r++) {
                const rowOff = r * cols;
                for (let c = 0; c < cols; c++) {
                    const idx = rowOff + c;
                    if (counts[idx] > 0) continue;
                    let nSum = 0;
                    let nCnt = 0;
                    if (c > 0 && counts[idx - 1] > 0) { nSum += grid[idx - 1]; nCnt++; }
                    if (c + 1 < cols && counts[idx + 1] > 0) { nSum += grid[idx + 1]; nCnt++; }
                    if (r > 0 && counts[idx - cols] > 0) { nSum += grid[idx - cols]; nCnt++; }
                    if (r + 1 < rows && counts[idx + cols] > 0) { nSum += grid[idx + cols]; nCnt++; }
                    if (nCnt > 0) grid[idx] = nSum / nCnt;
                }
            }
            framesByTs.set(ts, grid);
        }
    }

    return { rows, cols, framesByTs };
}

async function fetchMetadata(metadataCache, log) {
    const cacheKey = "geosphere:nowcast:meta";
    const fetcher = async () => {
        log("DEBUG", `[GeoSphere] Fetching nowcast metadata: ${GEOSPHERE_META_URL}`);
        const data = await rateLimit(() => fetchSafeJson(GEOSPHERE_META_URL, 512 * 1024, "GeoSphere Metadata"));
        const reftimes = Array.isArray(data.available_forecast_reftimes)
            ? data.available_forecast_reftimes
                .filter(s => typeof s === "string" && Number.isFinite(Date.parse(s)))
                .sort((a, b) => Date.parse(b) - Date.parse(a))
            : [];
        return { reftimes };
    };
    if (metadataCache && typeof metadataCache.getOrFetch === "function") {
        return metadataCache.getOrFetch(cacheKey, 14 * 60 * 1000, fetcher);
    }
    const cached = metadataCache ? metadataCache.get(cacheKey) : null;
    if (cached) return cached;
    const result = await fetcher();
    if (metadataCache) metadataCache.set(cacheKey, result, 14 * 60 * 1000);
    return result;
}

async function fetchGeoJsonSafe(url, label) {
    try {
        return await rateLimit(() => fetchSafeJson(url, MAX_GEOSPHERE_BYTES, label));
    } catch (error) {
        if (error?.httpStatus === 429) {
            error.errorCode = "RATE_LIMIT";
        }
        throw error;
    }
}

function sampleIncaGridAtLocation(grid, rows, cols, bbox, lat, lon, searchRadiusKm = 0) {
    const [minLat, minLon, maxLat, maxLon] = bbox;
    const latSpan = Math.max(1e-6, maxLat - minLat);
    const lonSpan = Math.max(1e-6, maxLon - minLon);
    const centerC = Math.max(0, Math.min(cols - 1, Math.round(((lon - minLon) / lonSpan) * (cols - 1))));
    const centerR = Math.max(0, Math.min(rows - 1, Math.round(((maxLat - lat) / latSpan) * (rows - 1))));
    const centerRateMmH = Number((grid[centerR * cols + centerC] || 0).toFixed(2));

    const radiusKm = Math.max(0, Math.min(50, Number(searchRadiusKm) || 0));
    if (radiusKm <= 0) {
        return { centerRateMmH, areaRateMmH: centerRateMmH };
    }

    const midLatRad = (((minLat + maxLat) / 2) * Math.PI) / 180;
    const kmPerRow = Math.max(0.25, ((maxLat - minLat) * 111.32) / Math.max(1, rows - 1));
    const kmPerCol = Math.max(0.25, ((maxLon - minLon) * 111.32 * Math.max(0.2, Math.cos(midLatRad))) / Math.max(1, cols - 1));
    const rSteps = Math.ceil(radiusKm / kmPerRow);
    const cSteps = Math.ceil(radiusKm / kmPerCol);
    const rMin = Math.max(0, centerR - rSteps);
    const rMax = Math.min(rows - 1, centerR + rSteps);
    const cMin = Math.max(0, centerC - cSteps);
    const cMax = Math.min(cols - 1, centerC + cSteps);
    const rSq = radiusKm * radiusKm;

    let maxArea = centerRateMmH;
    for (let r = rMin; r <= rMax; r++) {
        const dyKm = (r - centerR) * kmPerRow;
        const rowOff = r * cols;
        for (let c = cMin; c <= cMax; c++) {
            const dxKm = (c - centerC) * kmPerCol;
            if (dxKm * dxKm + dyKm * dyKm > rSq) continue;
            const v = grid[rowOff + c] || 0;
            if (v > maxArea) maxArea = v;
        }
    }
    return { centerRateMmH, areaRateMmH: Number(maxArea.toFixed(2)) };
}

async function fetchData({ lat, lon, config, nowMs, viewport, metadataCache, log = () => {} }) {
    const clampedPast = parseFiniteNumber(config.timePast, 30, 0, 75);
    const clampedFuture = parseFiniteNumber(config.timeFuture, 120, 0, 180);
    const searchRadiusKm = parseFiniteNumber(config.rainSearchRadius, 0, 0, 50);
    const bbox = computeGeoSphereBbox(viewport);
    const bboxStr = bbox.join(",");
    const baseNowMs = Math.floor(nowMs / (SLOT_MINUTES * 60000)) * (SLOT_MINUTES * 60000);
    const targetLat = Number.isFinite(Number(lat)) ? Number(lat) : viewport.lat;
    const targetLon = Number.isFinite(Number(lon)) ? Number(lon) : viewport.lon;

    // Cache rasterized INCA grid by bbox + 15-min slot (independent of exact lat/lon/searchRadiusKm)
    // so nearby instances share 1 download and 5-min/resume checks reuse the current 15-min run.
    const payloadCacheKey = `geosphere:grid:${bboxStr}:${baseNowMs}:${clampedPast}:${clampedFuture}`;
    const loadGridBundle = async () => {
        const meta = await fetchMetadata(metadataCache, log);
        if (meta.reftimes.length === 0) {
            const err = new Error("GeoSphere Austria returned no available forecast reftimes");
            err.errorCode = "NO_DATA";
            throw err;
        }

        const latestRef = meta.reftimes[0];
        const latestRefMs = Date.parse(latestRef);
        const futureEndMs = Math.max(latestRefMs, baseNowMs + clampedFuture * 60000);
        const futureEndIso = new Date(futureEndMs).toISOString().replace(/\.\d{3}Z$/, "Z");
        const latestUrl = `${GEOSPHERE_BASE_URL}?parameters=rr&bbox=${encodeURIComponent(bboxStr)}&start=${encodeURIComponent(latestRef)}&end=${encodeURIComponent(futureEndIso)}&output_format=geojson`;

        const requests = [];
        if (clampedPast >= SLOT_MINUTES && meta.reftimes.length > 1) {
            const targetPastStartMs = baseNowMs - clampedPast * 60000;
            let offsetIdx = 1;
            for (let i = 1; i < meta.reftimes.length; i++) {
                offsetIdx = i;
                if (Date.parse(meta.reftimes[i]) <= targetPastStartMs) break;
            }
            const olderRef = meta.reftimes[offsetIdx];
            const pastStartIso = new Date(Math.max(Date.parse(olderRef), targetPastStartMs)).toISOString().replace(/\.\d{3}Z$/, "Z");
            const pastEndIso = new Date(latestRefMs - SLOT_MINUTES * 60000).toISOString().replace(/\.\d{3}Z$/, "Z");
            if (Date.parse(pastStartIso) <= Date.parse(pastEndIso)) {
                const pastUrl = `${GEOSPHERE_BASE_URL}?parameters=rr&bbox=${encodeURIComponent(bboxStr)}&forecast_offset=${offsetIdx}&start=${encodeURIComponent(pastStartIso)}&end=${encodeURIComponent(pastEndIso)}&output_format=geojson`;
                log("DEBUG", `[GeoSphere] Past URL (offset=${offsetIdx}): ${pastUrl}`);
                requests.push(fetchGeoJsonSafe(pastUrl, "GeoSphere Past Grid").catch(err => {
                    log("INFO", `[GeoSphere] Past offset fetch failed (${err.message}); continuing with live+forecast frames.`);
                    return null;
                }));
            }
        }

        log("DEBUG", `[GeoSphere] Forecast URL: ${latestUrl}`);
        requests.push(fetchGeoJsonSafe(latestUrl, "GeoSphere Forecast Grid"));

        const responses = (await Promise.all(requests)).filter(Boolean);
        const { rows, cols, framesByTs } = rasterizeGeoJsonFrames(responses, bbox);
        const minKeepMs = baseNowMs - clampedPast * 60000;
        const maxKeepMs = baseNowMs + clampedFuture * 60000;
        const sortedTs = [...framesByTs.keys()]
            .filter(ts => ts >= minKeepMs && ts <= maxKeepMs)
            .sort((a, b) => a - b);

        if (sortedTs.length === 0) {
            const err = new Error("GeoSphere Austria returned no valid radar grid frames");
            err.errorCode = "NO_DATA";
            throw err;
        }

        const futureGrids = [];
        const frames = sortedTs.map(ts => {
            const grid = framesByTs.get(ts);
            const mins = Math.round((ts - baseNowMs) / 60000);
            if (mins >= 0) {
                futureGrids.push({ mins, timestampMs: ts, grid });
            }
            return {
                timestamp: new Date(ts).toISOString(),
                mins,
                b64: quantizeMmHAndRleEncode(grid)
            };
        });

        const basePayload = {
            renderMode: "grid",
            projection: "latlon",
            bbox,
            rows,
            cols,
            scale: 1,
            frames
        };
        return { basePayload, rows, cols, futureGrids };
    };

    const wasCached = metadataCache ? metadataCache.get(payloadCacheKey) !== null : false;
    const bundle = metadataCache && typeof metadataCache.getOrFetch === "function"
        ? await metadataCache.getOrFetch(payloadCacheKey, 15 * 60 * 1000, loadGridBundle)
        : await loadGridBundle();
    if (wasCached) {
        log("DEBUG", `[GeoSphere] Serving cached INCA nowcast grid (${bboxStr})`);
    }

    const futurePoints = bundle.futureGrids.map(item => {
        const sampled = sampleIncaGridAtLocation(item.grid, bundle.rows, bundle.cols, bbox, targetLat, targetLon, searchRadiusKm);
        return {
            mins: item.mins,
            timestampMs: item.timestampMs,
            rateMmH: sampled.centerRateMmH,
            areaRateMmH: sampled.areaRateMmH
        };
    });
    const radarAnalysis = futurePoints.length >= 2
        ? buildRadarAnalysisFromTimeline(futurePoints, config.minPrecipitation ?? 0.1, config.showIfRainWithin ?? 120)
        : null;

    return Object.assign({}, bundle.basePayload, { radarAnalysis });
}

module.exports = {
    id: "geosphere",
    name: "GeoSphere Austria (INCA Nowcast)",
    attribution: "GeoSphere Austria",
    attributionUrl: "https://data.hub.geosphere.at/",
    renderMode: "grid",
    supportsForecast: true,
    supportsAlerts: false,
    nativePrecipitationData: false,
    maxZoom: 18,
    maxPastMin: 75,
    maxFutureMin: 180,
    nativeStepMin: 15,
    minVisiblePollIntervalMs: 15 * 60 * 1000,
    hasRadarAnalysis: true,
    legendGradient: {
        dark: "linear-gradient(to right, #00e5ff, #00ff55, #ffee00, #ff8800, #ff1744, #ff00ff)",
        light: "linear-gradient(to right, #0077ff, #00b844, #e6b800, #f06400, #d50032, #a300c4)"
    },
    isAvailable,
    isAutoRouteAlpine,
    computeGeoSphereBbox,
    quantizeMmHAndRleEncode,
    rasterizeGeoJsonFrames,
    fetchData
};
