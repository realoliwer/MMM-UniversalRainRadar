"use strict";

const zlib = require("node:zlib");
const { fetchSafeJson, parseFiniteNumber, parsePixelDimension } = require("./base.js");
const {
    DWD_GRID_MAX_ROW,
    DWD_GRID_MAX_COL,
    MAX_GRID_ROWS: MAX_DWD_ROWS,
    MAX_GRID_COLS: MAX_DWD_COLS,
    QUANT_MAX_MMH,
    lonLatToDwdPixel,
    isValidDwdBbox
} = require("../radarRenderer.js");

const BRIGHTSKY_RADAR_URL = "https://api.brightsky.dev/radar";
const BRIGHTSKY_WEATHER_URL = "https://api.brightsky.dev/weather";
const BRIGHTSKY_ALERTS_URL = "https://api.brightsky.dev/alerts";
const RADAR_SLOT_MINUTES = 5;
const SPARKLINE_HORIZON_MINUTES = 120;
const MAX_SEARCH_RADIUS_KM = 50;
const MAX_DISTANCE_PARAM_METERS = 200000;
const MIN_MAP_DISTANCE_METERS = 20000;
const MAX_OUTPUT_GRID_DIM = 220;
const MAX_RADAR_FRAMES = 120;
const MAX_RADAR_RESPONSE_BYTES = 10 * 1024 * 1024;
const MAX_WEATHER_RESPONSE_BYTES = 1 * 1024 * 1024;
const MAX_ALERTS_RESPONSE_BYTES = 2 * 1024 * 1024;
const DWD_RADAR_CACHE_TTL_MS = 4 * 60 * 1000;
const DWD_WEATHER_CACHE_TTL_MS = 20 * 60 * 1000;
const DWD_ALERTS_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_ALERT_LEAD_MS = 2 * 60 * 60 * 1000;
const VALID_PRECIP_CONDITIONS = new Set(["rain", "snow", "sleet", "hail"]);
const ALERT_SEVERITY_RANK = { minor: 1, moderate: 2, severe: 3, extreme: 4 };

function dedupeSortedByTimestamp(items) {
    const byTs = new Map();
    for (const item of items) {
        byTs.set(item.timestampMs, item);
    }
    return [...byTs.values()].sort((a, b) => a.timestampMs - b.timestampMs);
}

function isAvailable(lat, lon) {
    const px = lonLatToDwdPixel(lon, lat);
    return Number.isFinite(px.row) && Number.isFinite(px.col)
        && px.row >= 0 && px.row <= DWD_GRID_MAX_ROW
        && px.col >= 0 && px.col <= DWD_GRID_MAX_COL;
}

function isAutoRouteDwd(lat, lon) {
    const px = lonLatToDwdPixel(lon, lat);
    // Keep a 35 km interior margin in auto mode so border cities don't get sliced maps
    return Number.isFinite(px.row) && Number.isFinite(px.col)
        && px.row >= 35 && px.row <= DWD_GRID_MAX_ROW - 35
        && px.col >= 35 && px.col <= DWD_GRID_MAX_COL - 35;
}

function computeViewportQuery(config, lat, lon) {
    const zoom = parseFiniteNumber(config.zoomLevel, 9, 1, 18);
    const widthPx = parsePixelDimension(config.width, 350);
    const heightPx = parsePixelDimension(config.height, 350);
    const radiusKm = Math.max(0, Math.min(Number(config.rainSearchRadius) || 0, MAX_SEARCH_RADIUS_KM));

    const cosLat = Math.max(Math.abs(Math.cos((lat * Math.PI) / 180)), 0.1);
    const metersPerPixel = (156543.03392 * cosLat) / (2 ** zoom);
    const halfDiagonalPx = Math.hypot(widthPx, heightPx) / 2;
    const viewportMeters = Math.ceil(halfDiagonalPx * metersPerPixel * 1.25);

    const neededMeters = Math.max(MIN_MAP_DISTANCE_METERS, Math.round(radiusKm * 1000), viewportMeters);
    if (neededMeters <= MAX_DISTANCE_PARAM_METERS) {
        return { mode: "distance", distanceMeters: neededMeters };
    }

    const halfSpanKm = Math.min(MAX_DWD_ROWS, Math.ceil(neededMeters / 1000));
    const center = lonLatToDwdPixel(lon, lat);
    const top = Math.max(0, Math.min(DWD_GRID_MAX_ROW, Math.floor(center.row - halfSpanKm)));
    const left = Math.max(0, Math.min(DWD_GRID_MAX_COL, Math.floor(center.col - halfSpanKm)));
    const bottom = Math.max(top, Math.min(DWD_GRID_MAX_ROW, Math.ceil(center.row + halfSpanKm)));
    const right = Math.max(left, Math.min(DWD_GRID_MAX_COL, Math.ceil(center.col + halfSpanKm)));

    return {
        mode: "bbox",
        bbox: [top, left, bottom, right],
        latlonPosition: { x: center.col - left, y: center.row - top }
    };
}

function decodePrecipitationGrid(precipField, rows, cols) {
    const safeRows = Math.max(1, Math.min(Math.trunc(Number(rows) || 1), MAX_DWD_ROWS));
    const safeCols = Math.max(1, Math.min(Math.trunc(Number(cols) || 1), MAX_DWD_COLS));
    const expectedLen = safeRows * safeCols;
    if (typeof precipField === "string") {
        const maxOutputLength = Math.max(1024, expectedLen * 2);
        if (precipField.length > maxOutputLength * 2) {
            throw new Error("Compressed radar grid exceeds maximum allowed size");
        }
        const rawBuf = zlib.inflateSync(Buffer.from(precipField, "base64"), { maxOutputLength });
        const values = new Uint16Array(expectedLen);
        const count = Math.min(expectedLen, Math.floor(rawBuf.length / 2));
        for (let i = 0; i < count; i++) {
            values[i] = rawBuf.readUInt16LE(i * 2);
        }
        return values;
    }

    const values = new Uint16Array(expectedLen);
    if (Array.isArray(precipField)) {
        let idx = 0;
        for (let r = 0; r < safeRows; r++) {
            const row = precipField[r];
            if (!Array.isArray(row)) {
                idx += safeCols;
                continue;
            }
            for (let c = 0; c < safeCols; c++) {
                const v = row[c];
                values[idx++] = typeof v === "number" && v > 0 ? Math.min(65535, Math.round(v)) : 0;
            }
        }
    }
    return values;
}

function downsampleGrid(values, rows, cols, scale) {
    const safeScale = Number.isFinite(Number(scale)) ? Math.floor(Number(scale)) : 1;
    if (safeScale <= 1) return { values, rows, cols };

    const outRows = Math.ceil(rows / safeScale);
    const outCols = Math.ceil(cols / safeScale);
    const out = new Uint16Array(outRows * outCols);

    for (let or = 0; or < outRows; or++) {
        const rStart = or * safeScale;
        const rEnd = Math.min(rows, rStart + safeScale);
        for (let oc = 0; oc < outCols; oc++) {
            const cStart = oc * safeScale;
            const cEnd = Math.min(cols, cStart + safeScale);
            let sum = 0;
            let max = 0;
            let count = 0;
            for (let r = rStart; r < rEnd; r++) {
                const rowOff = r * cols;
                for (let c = cStart; c < cEnd; c++) {
                    const v = values[rowOff + c];
                    sum += v;
                    if (v > max) max = v;
                    count++;
                }
            }
            const avg = count > 0 ? sum / count : 0;
            out[or * outCols + oc] = Math.round(avg * 0.65 + max * 0.35);
        }
    }
    return { values: out, rows: outRows, cols: outCols };
}

function quantizeAndByteRleEncode(values) {
    const bytes = [];
    let zeroRun = 0;
    const flushZeros = () => {
        while (zeroRun > 0) {
            const chunk = Math.min(255, zeroRun);
            bytes.push(0, chunk);
            zeroRun -= chunk;
        }
    };
    for (let i = 0; i < values.length; i++) {
        const raw = values[i];
        if (raw === 0) {
            zeroRun++;
        } else {
            flushZeros();
            const mmh = raw * 0.12;
            const q = Math.max(1, Math.min(255, Math.round(Math.sqrt(Math.min(mmh, QUANT_MAX_MMH) / QUANT_MAX_MMH) * 255)));
            bytes.push(q);
        }
    }
    flushZeros();
    return Buffer.from(bytes).toString("base64");
}

function getCenterIndices(rows, cols, latlonPosition) {
    const fallbackRow = Math.floor(rows / 2);
    const fallbackCol = Math.floor(cols / 2);
    const rawRow = typeof latlonPosition?.y === "number" && Number.isFinite(latlonPosition.y)
        ? Math.round(latlonPosition.y)
        : fallbackRow;
    const rawCol = typeof latlonPosition?.x === "number" && Number.isFinite(latlonPosition.x)
        ? Math.round(latlonPosition.x)
        : fallbackCol;
    return {
        row: Math.max(0, Math.min(rawRow, rows - 1)),
        col: Math.max(0, Math.min(rawCol, cols - 1))
    };
}

function getMaxValueInRadius(values, rows, cols, centerRow, centerCol, radiusKm) {
    const rCells = Math.max(0, Math.min(Math.round(Number(radiusKm) || 0), MAX_SEARCH_RADIUS_KM));
    const rCellsSq = rCells * rCells;
    const rMin = Math.max(0, centerRow - rCells);
    const rMax = Math.min(rows - 1, centerRow + rCells);
    const cMin = Math.max(0, centerCol - rCells);
    const cMax = Math.min(cols - 1, centerCol + rCells);

    let maxVal = 0;
    for (let r = rMin; r <= rMax; r++) {
        const dr = r - centerRow;
        const drSq = dr * dr;
        const rowOffset = r * cols;
        for (let c = cMin; c <= cMax; c++) {
            const dc = c - centerCol;
            if (drSq + dc * dc > rCellsSq) continue;
            const val = values[rowOffset + c];
            if (val > maxVal) maxVal = val;
        }
    }
    return maxVal;
}

function analyzeRadarFrames(radarData, nowMs, showIfRainWithin, minPrecipitation, rainSearchRadius = 0) {
    const { frames, rows, cols, latlonPosition } = radarData;
    const thresholdMmH = Math.max(0, Number(minPrecipitation) || 0);
    const baseNowMs = Math.floor(nowMs / (RADAR_SLOT_MINUTES * 60000)) * (RADAR_SLOT_MINUTES * 60000);
    const triggerLimitMs = nowMs + showIfRainWithin * 60000;
    const activeStartMs = nowMs - RADAR_SLOT_MINUTES * 60000;
    const sparklineEndMs = baseNowMs + SPARKLINE_HORIZON_MINUTES * 60000;
    const center = getCenterIndices(rows, cols, latlonPosition);
    const centerIndex = center.row * cols + center.col;

    const isAboveThreshold = (raw, rateMmH) => raw > 0 && (thresholdMmH === 0 ? true : rateMmH >= thresholdMmH);

    const slots = dedupeSortedByTimestamp(frames
        .map(frame => {
            const timestampMs = new Date(frame.timestamp).getTime();
            const centerRaw = frame.values[centerIndex] || 0;
            const areaRaw = getMaxValueInRadius(frame.values, rows, cols, center.row, center.col, rainSearchRadius);
            const centerRateMmH = Number((centerRaw * 0.12).toFixed(2));
            const areaRateMmH = Number((areaRaw * 0.12).toFixed(2));
            return {
                timestamp: frame.timestamp,
                timestampMs,
                minsFromNow: Math.round((timestampMs - nowMs) / 60000),
                centerRateMmH,
                areaRateMmH,
                isCenterWet: isAboveThreshold(centerRaw, centerRateMmH),
                isAreaWet: isAboveThreshold(areaRaw, areaRateMmH)
            };
        })
        .filter(slot => Number.isFinite(slot.timestampMs) && slot.timestampMs > activeStartMs));

    const rainTimeline = slots
        .filter(slot => slot.timestampMs >= baseNowMs && slot.timestampMs <= sparklineEndMs)
        .map(slot => ({
            mins: Math.round((slot.timestampMs - baseNowMs) / 60000),
            rateMmH: slot.centerRateMmH
        }));

    let centerPeakMmH = 0;
    let areaPeakMmH = 0;
    for (const slot of slots) {
        if (slot.timestampMs <= triggerLimitMs) {
            if (slot.centerRateMmH > centerPeakMmH) centerPeakMmH = slot.centerRateMmH;
            if (slot.areaRateMmH > areaPeakMmH) areaPeakMmH = slot.areaRateMmH;
        }
    }
    const stats = { centerPeakMmH, areaPeakMmH };

    const firstCenterWetIndex = slots.findIndex(slot => slot.isCenterWet && slot.timestampMs <= triggerLimitMs);
    const firstAreaWetIndex = slots.findIndex(slot => slot.isAreaWet && slot.timestampMs <= triggerLimitMs);

    if (firstAreaWetIndex === -1) {
        return { hasPrecipitation: false, rainSummary: null, rainTimeline, stats };
    }

    if (firstCenterWetIndex === -1) {
        const firstAreaWet = slots[firstAreaWetIndex];
        const peakAreaRateMmH = slots
            .filter(slot => slot.isAreaWet && slot.timestampMs <= triggerLimitMs)
            .reduce((max, slot) => Math.max(max, slot.areaRateMmH), firstAreaWet.areaRateMmH);
        return {
            hasPrecipitation: true,
            rainSummary: {
                isNearbyOnly: true,
                isOngoing: firstAreaWet.timestampMs <= nowMs || firstAreaWet.minsFromNow <= 0,
                startsInMin: Math.max(0, Math.round(firstAreaWet.minsFromNow / 5) * 5),
                durationMin: 0,
                continuesBeyondForecast: false,
                peakRateMmH: peakAreaRateMmH,
                firstTimestampMs: firstAreaWet.timestampMs,
                firstTimestamp: new Date(firstAreaWet.timestampMs).toISOString()
            },
            rainTimeline,
            stats
        };
    }

    const firstWet = slots[firstCenterWetIndex];
    const isOngoing = firstWet.timestampMs <= nowMs || firstWet.minsFromNow <= 0;
    const startsInMin = isOngoing ? 0 : Math.max(5, Math.round(firstWet.minsFromNow / 5) * 5);
    let lastWetIndex = firstCenterWetIndex;
    let peakRateMmH = firstWet.centerRateMmH;
    let dryStreak = 0;

    for (let i = firstCenterWetIndex + 1; i < slots.length; i++) {
        if (slots[i].isCenterWet) {
            lastWetIndex = i;
            dryStreak = 0;
            if (slots[i].centerRateMmH > peakRateMmH) peakRateMmH = slots[i].centerRateMmH;
        } else {
            dryStreak++;
            if (dryStreak > 1) break;
        }
    }

    return {
        hasPrecipitation: true,
        rainSummary: {
            isNearbyOnly: false,
            isOngoing,
            startsInMin,
            durationMin: ((lastWetIndex - firstCenterWetIndex) + 1) * RADAR_SLOT_MINUTES,
            continuesBeyondForecast: lastWetIndex === slots.length - 1,
            peakRateMmH,
            firstTimestampMs: firstWet.timestampMs,
            firstTimestamp: new Date(firstWet.timestampMs).toISOString()
        },
        rainTimeline,
        stats
    };
}

function buildRadarGridPayload(radarData, nowMs, timePast, timeFuture) {
    const clampedPast = parseFiniteNumber(timePast, 0, 0, 120);
    const clampedFuture = parseFiniteNumber(timeFuture, 0, 0, 120);
    const baseNowMs = Math.floor(nowMs / (RADAR_SLOT_MINUTES * 60000)) * (RADAR_SLOT_MINUTES * 60000);
    const startMs = baseNowMs - clampedPast * 60000;
    const endMs = baseNowMs + clampedFuture * 60000;

    const scale = Math.max(1, Math.ceil(Math.max(radarData.rows, radarData.cols) / MAX_OUTPUT_GRID_DIM));
    let outRows = radarData.rows;
    let outCols = radarData.cols;

    const frames = dedupeSortedByTimestamp(radarData.frames
        .map(frame => ({
            timestamp: frame.timestamp,
            timestampMs: new Date(frame.timestamp).getTime(),
            values: frame.values
        }))
        .filter(f => Number.isFinite(f.timestampMs) && f.timestampMs >= startMs && f.timestampMs <= endMs))
        .map(f => {
            const ds = downsampleGrid(f.values, radarData.rows, radarData.cols, scale);
            outRows = ds.rows;
            outCols = ds.cols;
            return {
                timestamp: new Date(f.timestampMs).toISOString(),
                mins: Math.round((f.timestampMs - baseNowMs) / 60000),
                b64: quantizeAndByteRleEncode(ds.values)
            };
        });

    return { bbox: radarData.bbox, rows: outRows, cols: outCols, scale, frames };
}

async function fetchBrightSkyRadar(lat, lon, query, startIso, endIso, log, metadataCache = null, baseNowMs = 0) {
    const queryKey = query.mode === "bbox"
        ? `bbox:${query.bbox.join(",")}`
        : `dist:${(Math.round(Number(lat) * 50) / 50).toFixed(2)},${(Math.round(Number(lon) * 50) / 50).toFixed(2)}:${Math.max(0, Math.min(Math.round(query.distanceMeters), MAX_DISTANCE_PARAM_METERS))}`;
    const cacheKey = `dwd:radar:${baseNowMs}:${startIso}:${endIso}:${queryKey}`;

    const fetcher = async () => {
        const params = new URLSearchParams({ format: "compressed", date: startIso, last_date: endIso });
        if (query.mode === "bbox") {
            params.set("bbox", query.bbox.join(","));
        } else {
            params.set("lat", String(lat));
            params.set("lon", String(lon));
            params.set("distance", String(Math.max(0, Math.min(Math.round(query.distanceMeters), MAX_DISTANCE_PARAM_METERS))));
        }
        const url = `${BRIGHTSKY_RADAR_URL}?${params.toString()}`;
        log("DEBUG", `[DWD] Radar URL: ${url}`);

        const data = await fetchSafeJson(url, MAX_RADAR_RESPONSE_BYTES, "DWD Radar API");
        const bbox = isValidDwdBbox(data.bbox)
            ? data.bbox
            : (query.mode === "bbox" && isValidDwdBbox(query.bbox) ? query.bbox : null);
        const rawFrames = Array.isArray(data.radar)
            ? data.radar.slice(0, MAX_RADAR_FRAMES).filter(f => f && typeof f === "object")
            : [];
        let rows = 1;
        let cols = 1;
        if (bbox) {
            rows = Math.max(1, Math.min(Math.trunc(bbox[2] - bbox[0] + 1), MAX_DWD_ROWS));
            cols = Math.max(1, Math.min(Math.trunc(bbox[3] - bbox[1] + 1), MAX_DWD_COLS));
        } else if (rawFrames.length > 0 && Array.isArray(rawFrames[0].precipitation_5)) {
            rows = Math.max(1, Math.min(rawFrames[0].precipitation_5.length, MAX_DWD_ROWS));
            cols = Math.max(1, Math.min(Array.isArray(rawFrames[0].precipitation_5[0]) ? rawFrames[0].precipitation_5[0].length : 1, MAX_DWD_COLS));
        }

        const frames = rawFrames.map(frame => ({
            timestamp: frame.timestamp,
            values: decodePrecipitationGrid(frame.precipitation_5, rows, cols)
        }));
        return { frames, bbox, rows, cols, rawLatlonPosition: data.latlon_position || null };
    };

    const cached = metadataCache && typeof metadataCache.getOrFetch === "function"
        ? await metadataCache.getOrFetch(cacheKey, DWD_RADAR_CACHE_TTL_MS, fetcher)
        : await fetcher();

    let latlonPosition;
    if (cached.bbox) {
        const center = lonLatToDwdPixel(lon, lat);
        latlonPosition = { x: center.col - cached.bbox[1], y: center.row - cached.bbox[0] };
    } else {
        latlonPosition = cached.rawLatlonPosition || query.latlonPosition || null;
    }
    return { frames: cached.frames, bbox: cached.bbox, rows: cached.rows, cols: cached.cols, latlonPosition };
}

async function fetchPrecipitationType(lat, lon, targetTimestampMs, log, metadataCache = null) {
    const rLat = (Math.round(Number(lat) * 50) / 50).toFixed(2);
    const rLon = (Math.round(Number(lon) * 50) / 50).toFixed(2);
    const hourBucket = Math.floor(targetTimestampMs / 3600000);
    const cacheKey = `dwd:weather:${rLat},${rLon}:${hourBucket}`;

    const fetcher = async () => {
        const params = new URLSearchParams({
            lat: String(lat),
            lon: String(lon),
            date: new Date(targetTimestampMs - 60 * 60000).toISOString(),
            last_date: new Date(targetTimestampMs + 60 * 60000).toISOString()
        });
        const url = `${BRIGHTSKY_WEATHER_URL}?${params.toString()}`;
        log("DEBUG", `[DWD] Weather URL: ${url}`);
        const data = await fetchSafeJson(url, MAX_WEATHER_RESPONSE_BYTES, "DWD Weather API");
        const records = Array.isArray(data.weather) ? data.weather : [];
        let bestMatch = null;
        let bestDelta = Infinity;
        for (const rec of records) {
            if (!rec || typeof rec !== "object" || !VALID_PRECIP_CONDITIONS.has(rec.condition)) continue;
            const delta = Math.abs(new Date(rec.timestamp).getTime() - targetTimestampMs);
            if (delta < bestDelta) {
                bestDelta = delta;
                bestMatch = rec.condition;
            }
        }
        return bestMatch || "rain";
    };

    try {
        if (metadataCache && typeof metadataCache.getOrFetch === "function") {
            return await metadataCache.getOrFetch(cacheKey, DWD_WEATHER_CACHE_TTL_MS, fetcher);
        }
        return await fetcher();
    } catch (error) {
        log("INFO", `[DWD] Precipitation type lookup failed (${error.message}). Falling back to 'rain'.`);
        return "rain";
    }
}

async function fetchActiveAlert(lat, lon, nowMs, log, metadataCache = null) {
    const rLat = (Math.round(Number(lat) * 50) / 50).toFixed(2);
    const rLon = (Math.round(Number(lon) * 50) / 50).toFixed(2);
    const cacheKey = `dwd:alerts:${rLat},${rLon}`;

    const fetcher = async () => {
        const params = new URLSearchParams({ lat: String(lat), lon: String(lon) });
        const url = `${BRIGHTSKY_ALERTS_URL}?${params.toString()}`;
        log("DEBUG", `[DWD] Alerts URL: ${url}`);
        const data = await fetchSafeJson(url, MAX_ALERTS_RESPONSE_BYTES, "DWD Alerts API");
        const records = Array.isArray(data.alerts) ? data.alerts : [];
        const active = [];
        for (const rec of records) {
            if (!rec || typeof rec !== "object") continue;
            if (typeof rec.status === "string" && rec.status.toLowerCase() !== "actual") continue;
            const expiresMs = rec.expires ? new Date(rec.expires).getTime() : NaN;
            if (Number.isFinite(expiresMs) && expiresMs <= nowMs) continue;
            const sevKey = typeof rec.severity === "string" ? rec.severity.toLowerCase() : "minor";
            const rank = Object.prototype.hasOwnProperty.call(ALERT_SEVERITY_RANK, sevKey) ? ALERT_SEVERITY_RANK[sevKey] : 1;
            const eventDe = typeof rec.event_de === "string" ? rec.event_de.trim().slice(0, 64) : "";
            const eventEn = typeof rec.event_en === "string" ? rec.event_en.trim().slice(0, 64) : "";
            if (!eventDe && !eventEn) continue;
            const onsetMs = rec.onset ? new Date(rec.onset).getTime() : nowMs;
            if (Number.isFinite(onsetMs) && onsetMs > nowMs + MAX_ALERT_LEAD_MS) continue;
            active.push({
                severity: Object.prototype.hasOwnProperty.call(ALERT_SEVERITY_RANK, sevKey) ? sevKey : "minor",
                rank,
                onsetMs: Number.isFinite(onsetMs) ? onsetMs : nowMs,
                eventDe: eventDe || eventEn,
                eventEn: eventEn || eventDe,
                onset: typeof rec.onset === "string" ? rec.onset : null,
                expires: typeof rec.expires === "string" ? rec.expires : null
            });
        }
        if (active.length === 0) return { alert: null };
        const deduped = new Map();
        for (const item of active) {
            const key = `${item.severity}|${(item.eventDe || item.eventEn).toLowerCase()}`;
            const prev = deduped.get(key);
            if (!prev || item.onsetMs < prev.onsetMs) {
                deduped.set(key, item);
            }
        }
        const unique = [...deduped.values()];
        unique.sort((a, b) => (b.rank - a.rank) || (a.onsetMs - b.onsetMs));
        const top = unique[0];
        const items = unique.slice(0, 8).map(u => ({
            severity: u.severity,
            eventDe: u.eventDe,
            eventEn: u.eventEn
        }));
        return {
            alert: {
                severity: top.severity,
                eventDe: top.eventDe,
                eventEn: top.eventEn,
                onset: top.onset,
                expires: top.expires,
                count: items.length,
                items
            }
        };
    };

    try {
        const res = metadataCache && typeof metadataCache.getOrFetch === "function"
            ? await metadataCache.getOrFetch(cacheKey, DWD_ALERTS_CACHE_TTL_MS, fetcher, nowMs)
            : await fetcher();
        const alert = res?.alert || null;
        if (alert?.expires) {
            const expiresMs = new Date(alert.expires).getTime();
            if (Number.isFinite(expiresMs) && expiresMs <= nowMs) return null;
        }
        if (alert?.onset) {
            const onsetMs = new Date(alert.onset).getTime();
            if (Number.isFinite(onsetMs) && onsetMs > nowMs + MAX_ALERT_LEAD_MS) return null;
        }
        return alert;
    } catch (error) {
        const level = typeof error?.message === "string" && error.message.includes("status 404") ? "DEBUG" : "INFO";
        log(level, `[DWD] Alert lookup failed (${error.message}).`);
        return null;
    }
}

async function fetchData({ lat, lon, config, nowMs, isChartOnly, shouldPrefetchFull, metadataCache = null, log = () => {} }) {
    const baseNowMs = Math.floor(nowMs / (RADAR_SLOT_MINUTES * 60000)) * (RADAR_SLOT_MINUTES * 60000);
    const clampedShowWithin = parseFiniteNumber(config.showIfRainWithin, 120, 5, 120);
    const clampedPast = parseFiniteNumber(config.timePast, 30, 0, 120);
    const clampedFuture = parseFiniteNumber(config.timeFuture, 120, 0, 120);
    const clampedSearchRadius = parseFiniteNumber(config.rainSearchRadius, 0, 0, MAX_SEARCH_RADIUS_KM);
    const minPrecipitation = config.minPrecipitation ?? 0.1;
    const viewportQuery = isChartOnly ? null : computeViewportQuery(config, lat, lon);
    const forecastHorizon = Math.max(clampedShowWithin, SPARKLINE_HORIZON_MINUTES, clampedFuture);
    const fullStartMs = Math.min(baseNowMs - clampedPast * 60000, nowMs - RADAR_SLOT_MINUTES * 60000);

    const fetchFull = async () => {
        const startIso = new Date(fullStartMs).toISOString();
        const endIso = new Date(baseNowMs + forecastHorizon * 60000).toISOString();
        const data = await fetchBrightSkyRadar(lat, lon, viewportQuery, startIso, endIso, log, metadataCache, baseNowMs);
        return { data, analysis: analyzeRadarFrames(data, nowMs, clampedShowWithin, minPrecipitation, clampedSearchRadius) };
    };

    let radarData;
    let analysis;
    if (!isChartOnly && shouldPrefetchFull) {
        ({ data: radarData, analysis } = await fetchFull());
    } else {
        const startIso = new Date(baseNowMs - RADAR_SLOT_MINUTES * 60000).toISOString();
        const endIso = new Date(baseNowMs + Math.max(clampedShowWithin, SPARKLINE_HORIZON_MINUTES) * 60000).toISOString();
        const probeQuery = { mode: "distance", distanceMeters: Math.round(clampedSearchRadius * 1000) };
        const probeData = await fetchBrightSkyRadar(lat, lon, probeQuery, startIso, endIso, log, metadataCache, baseNowMs);
        analysis = analyzeRadarFrames(probeData, nowMs, clampedShowWithin, minPrecipitation, clampedSearchRadius);
        if (!isChartOnly && analysis.hasPrecipitation) {
            ({ data: radarData, analysis } = await fetchFull());
        } else {
            radarData = probeData;
        }
    }

    if (radarData.frames.length === 0) {
        const err = new Error("No radar frames returned by Bright Sky");
        err.errorCode = "NO_DATA";
        throw err;
    }

    const shouldShow = Boolean(config.alwaysVisible) || analysis.hasPrecipitation;
    const wantsAlerts = shouldShow && config.showAlerts !== false;
    const [precipType, activeAlert] = await Promise.all([
        analysis.hasPrecipitation
            ? fetchPrecipitationType(lat, lon, analysis.rainSummary.firstTimestampMs, log, metadataCache)
            : Promise.resolve(null),
        wantsAlerts
            ? fetchActiveAlert(lat, lon, nowMs, log, metadataCache)
            : Promise.resolve(null)
    ]);

    const radarGrid = (shouldShow && !isChartOnly)
        ? buildRadarGridPayload(radarData, nowMs, clampedPast, clampedFuture)
        : null;

    if (shouldShow && !isChartOnly && (!radarGrid || !isValidDwdBbox(radarGrid.bbox))) {
        const err = new Error("Bright Sky radar response did not include a valid DWD bounding box");
        err.errorCode = "INVALID_RESPONSE";
        throw err;
    }

    if (analysis.rainTimeline.length === 0 || (shouldShow && !isChartOnly && radarGrid.frames.length === 0)) {
        const err = new Error("No radar frames matched the active time window");
        err.errorCode = "STALE_DATA";
        throw err;
    }

    return {
        renderMode: "grid",
        radarGrid,
        analysis,
        precipType,
        activeAlert
    };
}

module.exports = {
    id: "dwd",
    name: "DWD (Bright Sky)",
    attribution: "DWD",
    attributionUrl: "https://brightsky.dev/",
    renderMode: "grid",
    supportsForecast: true,
    supportsAlerts: true,
    nativePrecipitationData: true,
    maxZoom: 18,
    maxPastMin: 120,
    maxFutureMin: 120,
    nativeStepMin: 5,
    minVisiblePollIntervalMs: 5 * 60 * 1000,
    legendGradient: {
        dark: "linear-gradient(to right, #00e5ff, #00ff55, #ffee00, #ff8800, #ff1744, #ff00ff)",
        light: "linear-gradient(to right, #0077ff, #00b844, #e6b800, #f06400, #d50032, #a300c4)"
    },
    isAvailable,
    isAutoRouteDwd,
    computeViewportQuery,
    decodePrecipitationGrid,
    downsampleGrid,
    quantizeAndByteRleEncode,
    analyzeRadarFrames,
    buildRadarGridPayload,
    fetchData
};
