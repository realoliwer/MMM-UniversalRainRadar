"use strict";

const zlib = require("node:zlib");
const { parseFiniteNumber } = require("./geo.js");

const ALERT_SEVERITY_RANK = { minor: 1, moderate: 2, severe: 3, extreme: 4 };
const MAX_ALERT_LEAD_MS = 2 * 60 * 60 * 1000;

// Official IEM N0Q / HRRR shared 0.5-dBZ RGB color table anchors (clutter < 5 dBZ -> 0 mm/h; 5..75 dBZ -> Marshall-Palmer mm/h)
const IEM_N0Q_CLUTTER_RGB = [
    [0, 0, 0], [133, 113, 143], [138, 123, 133], [143, 133, 124],
    [155, 151, 91], [176, 175, 126], [199, 202, 166], [192, 196, 180],
    [164, 171, 180], [144, 152, 180], [108, 125, 170]
];
const IEM_N0Q_WET_STOPS = [
    [103, 121, 169, 5], [87, 109, 164, 7], [67, 94, 159, 9], [72, 111, 170, 11],
    [81, 139, 187, 13], [94, 173, 207, 15], [103, 201, 224, 17], [89, 214, 179, 19],
    [60, 214, 109, 21], [16, 205, 23, 23], [15, 183, 20, 25], [13, 166, 18, 27],
    [12, 149, 16, 29], [10, 128, 14, 31], [9, 111, 12, 33], [9, 94, 9, 35],
    [111, 146, 7, 37], [193, 189, 5, 39], [255, 216, 0, 41], [255, 196, 0, 43],
    [255, 177, 0, 45], [255, 153, 0, 47], [255, 133, 0, 49], [241, 0, 0, 51],
    [205, 0, 0, 53], [177, 0, 0, 55], [148, 0, 0, 57], [113, 0, 0, 59],
    [255, 223, 255, 61], [255, 179, 255, 63], [252, 107, 253, 65], [240, 64, 241, 67],
    [225, 11, 227, 69], [155, 0, 244, 71], [121, 0, 226, 73], [5, 235, 240, 75]
];
const IEM_N0Q_PALETTE = [
    ...IEM_N0Q_CLUTTER_RGB.map(([r, g, b]) => ({ r, g, b, mmh: 0 })),
    ...IEM_N0Q_WET_STOPS.map(([r, g, b, dbz]) => ({ r, g, b, mmh: Math.pow(10, (dbz - 23.0103) / 16) }))
];

// Official JMA Bosai High-Resolution Precipitation Nowcast (hrpns) 8-color discrete RGB palette -> mm/h midpoints
const JMA_HRPNS_PALETTE = [
    { r: 242, g: 242, b: 255, mmh: 0.45 }, // < 1 mm/h
    { r: 160, g: 210, b: 255, mmh: 2.2 },  // 1 - 5 mm/h
    { r: 33, g: 140, b: 255, mmh: 7.0 },   // 5 - 10 mm/h
    { r: 0, g: 65, b: 255, mmh: 14.0 },    // 10 - 20 mm/h
    { r: 250, g: 245, b: 0, mmh: 24.0 },   // 20 - 30 mm/h
    { r: 255, g: 153, b: 0, mmh: 38.0 },   // 30 - 50 mm/h
    { r: 255, g: 40, b: 0, mmh: 60.0 },    // 50 - 80 mm/h
    { r: 180, g: 0, b: 104, mmh: 85.0 }    // >= 80 mm/h
];

// Official ECCC MSC GeoMet 1 km rain & snow radar WMS RGB ramp -> numeric mm/h (or cm/h snow eq.)
const ECCC_RADAR_PALETTE = [
    { r: 151, g: 203, b: 255, mmh: 0.15 },
    { r: 105, g: 188, b: 255, mmh: 0.35 },
    { r: 55, g: 171, b: 255, mmh: 0.65 },
    { r: 0, g: 157, b: 248, mmh: 1.0 },
    { r: 0, g: 202, b: 178, mmh: 1.5 },
    { r: 0, g: 248, b: 89, mmh: 2.0 },
    { r: 0, g: 193, b: 0, mmh: 4.0 },
    { r: 0, g: 138, b: 0, mmh: 8.0 },
    { r: 85, g: 152, b: 0, mmh: 12.0 },
    { r: 254, g: 233, b: 0, mmh: 16.0 },
    { r: 254, g: 176, b: 0, mmh: 24.0 },
    { r: 254, g: 121, b: 0, mmh: 32.0 },
    { r: 254, g: 30, b: 0, mmh: 50.0 },
    { r: 254, g: 1, b: 114, mmh: 64.0 },
    { r: 169, g: 43, b: 195, mmh: 100.0 },
    { r: 106, g: 4, b: 157, mmh: 125.0 },
    { r: 51, g: 0, b: 77, mmh: 200.0 }
];

// Official KNMI ADAGUC WMS (precip-smooth-white-to-purple/bilinear) RGB ramp -> numeric mm/h
const KNMI_RADAR_PALETTE = [
    { r: 254, g: 254, b: 254, mmh: 0 },
    { r: 236, g: 249, b: 255, mmh: 0.25 },
    { r: 172, g: 228, b: 255, mmh: 0.5 },
    { r: 94, g: 177, b: 250, mmh: 0.75 },
    { r: 37, g: 121, b: 242, mmh: 1.0 },
    { r: 24, g: 146, b: 195, mmh: 1.25 },
    { r: 16, g: 187, b: 135, mmh: 1.5 },
    { r: 44, g: 214, b: 85, mmh: 1.75 },
    { r: 131, g: 205, b: 60, mmh: 2.0 },
    { r: 240, g: 185, b: 27, mmh: 3.5 },
    { r: 248, g: 131, b: 11, mmh: 5.0 },
    { r: 254, g: 92, b: 0, mmh: 7.5 },
    { r: 227, g: 52, b: 15, mmh: 10.0 },
    { r: 203, g: 18, b: 29, mmh: 15.0 },
    { r: 176, g: 2, b: 88, mmh: 20.0 },
    { r: 161, g: 1, b: 144, mmh: 30.0 },
    { r: 141, g: 1, b: 218, mmh: 40.0 }
];

function decodeKnmiRadarRgbToMmH(r, g, b, alpha = 255) {
    if (alpha < 16) return 0;
    let bestDist = Infinity;
    let bestMmh = 0;
    for (let k = 0; k < KNMI_RADAR_PALETTE.length; k++) {
        const c = KNMI_RADAR_PALETTE[k];
        const dr = r - c.r;
        const dg = g - c.g;
        const db = b - c.b;
        const dist = dr * dr + dg * dg + db * db;
        if (dist < bestDist) {
            bestDist = dist;
            bestMmh = c.mmh;
            if (dist === 0) break;
        }
    }
    return bestDist <= 3600 ? bestMmh : 0;
}

function decodeEcccRadarRgbToMmH(r, g, b, alpha = 255) {
    if (alpha < 16) return 0;
    let bestDist = Infinity;
    let bestMmh = 0;
    for (let k = 0; k < ECCC_RADAR_PALETTE.length; k++) {
        const c = ECCC_RADAR_PALETTE[k];
        const dr = r - c.r;
        const dg = g - c.g;
        const db = b - c.b;
        const dist = dr * dr + dg * dg + db * db;
        if (dist < bestDist) {
            bestDist = dist;
            bestMmh = c.mmh;
            if (dist === 0) break;
        }
    }
    return bestDist <= 3600 ? bestMmh : 0;
}

function decodeJmaHrpnsRgbToMmH(r, g, b, alpha = 255) {
    if (alpha < 16) return 0;
    let bestDist = Infinity;
    let bestMmh = 0;
    for (let k = 0; k < JMA_HRPNS_PALETTE.length; k++) {
        const c = JMA_HRPNS_PALETTE[k];
        const dr = r - c.r;
        const dg = g - c.g;
        const db = b - c.b;
        const dist = dr * dr + dg * dg + db * db;
        if (dist < bestDist) {
            bestDist = dist;
            bestMmh = c.mmh;
            if (dist === 0) break;
        }
    }
    return bestDist <= 2200 ? bestMmh : 0;
}

function decodeIemN0qRgbToMmH(r, g, b, alpha = 255) {
    if (alpha < 16) return 0;
    let bestDist = Infinity;
    let bestMmh = 0;
    for (let k = 0; k < IEM_N0Q_PALETTE.length; k++) {
        const c = IEM_N0Q_PALETTE[k];
        const dr = r - c.r;
        const dg = g - c.g;
        const db = b - c.b;
        const dist = dr * dr + dg * dg + db * db;
        if (dist < bestDist) {
            bestDist = dist;
            bestMmh = c.mmh;
            if (dist === 0) break;
        }
    }
    return bestDist <= 2200 ? bestMmh : 0;
}

function stripControlChars(str) {
    const input = String(str ?? "");
    let out = "";
    let inControlRun = false;
    for (let i = 0; i < input.length; i++) {
        const code = input.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f) {
            if (!inControlRun) {
                out += " ";
                inControlRun = true;
            }
        } else {
            out += input[i];
            inControlRun = false;
        }
    }
    return out;
}

function cleanAlertText(text, maxLen = 64) {
    if (typeof text !== "string") return "";
    return stripControlChars(
        text
            .replace(/&amp;/g, "&")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&quot;/g, "\"")
            .replace(/&#39;|&apos;/g, "'")
    )
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, maxLen);
}

/**
 * Shared alert deduplicator, severity ranker, and payload builder used by both DWD and all external alert feeds.
 */
function rankAndDedupeAlerts(candidates, maxItems = 8) {
    if (!Array.isArray(candidates) || candidates.length === 0) return null;
    const deduped = new Map();
    for (const c of candidates) {
        if (!c || typeof c !== "object") continue;
        const eventEn = cleanAlertText(c.eventEn || c.eventDe || "");
        const eventDe = cleanAlertText(c.eventDe || c.eventEn || "");
        if (!eventEn && !eventDe) continue;
        const severity = Object.prototype.hasOwnProperty.call(ALERT_SEVERITY_RANK, c.severity) ? c.severity : "minor";
        const rank = Number.isFinite(c.rank) ? c.rank : (ALERT_SEVERITY_RANK[severity] || 1);
        const onsetMs = Number.isFinite(c.onsetMs) ? c.onsetMs : 0;
        const normalized = {
            severity,
            rank,
            onsetMs,
            eventDe: eventDe || eventEn,
            eventEn: eventEn || eventDe,
            eventByLang: c.eventByLang,
            source: c.source || null,
            onset: typeof c.onset === "string" ? c.onset : null,
            expires: typeof c.expires === "string" ? c.expires : null
        };
        const key = `${severity}|${normalized.eventEn.toLowerCase()}`;
        const prev = deduped.get(key);
        if (!prev || onsetMs < prev.onsetMs) deduped.set(key, normalized);
    }
    if (deduped.size === 0) return null;
    const unique = [...deduped.values()].sort((a, b) => (b.rank - a.rank) || (a.onsetMs - b.onsetMs));
    const top = unique[0];

    const items = unique.slice(0, maxItems).map(entry => {
        const item = { severity: entry.severity, eventDe: entry.eventDe, eventEn: entry.eventEn };
        if (entry.eventByLang && typeof entry.eventByLang === "object") {
            const cleaned = {};
            for (const [k, v] of Object.entries(entry.eventByLang)) {
                const val = cleanAlertText(v);
                if (val) cleaned[k] = val;
            }
            if (Object.keys(cleaned).length > 0) item.eventByLang = cleaned;
        }
        return item;
    });

    const out = {
        severity: items[0].severity,
        eventDe: items[0].eventDe,
        eventEn: items[0].eventEn,
        source: top.source,
        onset: top.onset,
        expires: top.expires,
        count: items.length,
        items
    };
    if (items[0].eventByLang) out.eventByLang = items[0].eventByLang;
    return out;
}

/**
 * Pure Node.js (zero-dep) PNG 3x3 center-pixel sampler supporting color types 0, 2, 3, 4, 6.
 */
function samplePngCenter3x3(buf, px, py, pixelToMmH) {
    if (!Buffer.isBuffer(buf) || buf.length < 33 || typeof pixelToMmH !== "function") return 0;
    try {
        if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return 0;
        const w = buf.readUInt32BE(16);
        const h = buf.readUInt32BE(20);
        const bitDepth = buf[24];
        const colorType = buf[25];
        if (w <= 0 || h <= 0 || w > 1024 || h > 1024 || bitDepth !== 8 || buf[28] !== 0 || ![0, 2, 3, 4, 6].includes(colorType)) {
            return 0;
        }

        let pos = 8;
        const idats = [];
        let plte = null, trns = null;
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
        let sumMmh = 0, count = 0;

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
                    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
                    val = (rawB + ((pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c))) & 255;
                }
                curr[x] = val;
            }

            if (y >= minRow) {
                for (let x = minCol; x <= maxCol; x++) {
                    const off = x * bpp;
                    let r = 0, g = 0, bVal = 0, alpha = 255;
                    if (colorType === 3) {
                        const idx = curr[off];
                        alpha = trns && idx < trns.length ? trns[idx] : 255;
                        if (plte && idx * 3 + 2 < plte.length) {
                            r = plte[idx * 3]; g = plte[idx * 3 + 1]; bVal = plte[idx * 3 + 2];
                        }
                    } else if (colorType === 6) {
                        r = curr[off]; g = curr[off + 1]; bVal = curr[off + 2]; alpha = curr[off + 3];
                    } else if (colorType === 2) {
                        r = curr[off]; g = curr[off + 1]; bVal = curr[off + 2];
                    } else if (colorType === 4) {
                        r = g = bVal = curr[off]; alpha = curr[off + 1];
                    } else {
                        r = g = bVal = curr[off]; alpha = r > 0 ? 255 : 0;
                    }
                    const mmh = pixelToMmH(r, g, bVal, alpha);
                    if (Number.isFinite(mmh) && mmh > 0) sumMmh += mmh;
                    count++;
                }
            }
            if (y < maxRow) [prev, curr] = [curr, prev];
        }
        return count > 0 ? Number((sumMmh / count).toFixed(2)) : 0;
    } catch {
        return 0;
    }
}

/**
 * Unified precipitation timeline analyzer used by DWD, GeoSphere, LibreWXR, MET Norway, and Open-Meteo.
 * Evaluates Auto-Hide trigger, start/duration countdown, nearby-only search radius, and sparkline slots.
 */
function buildRadarAnalysisFromTimeline(timeline, minPrecipitation = 0.1, showIfRainWithin = 120, {
    nowMs = null,
    slotMinutes = null,
    maxDryGapSlots = 0,
    includeTimestampInTimeline = true
} = {}) {
    if (!Array.isArray(timeline) || timeline.length === 0) return null;
    const thresholdMmH = Math.max(0, Number(minPrecipitation) || 0);
    const maxTriggerMin = parseFiniteNumber(showIfRainWithin, 120, 5, 120);
    const triggerLimitMs = Number.isFinite(nowMs) ? nowMs + maxTriggerMin * 60000 : null;
    const isWet = (rate) => rate > 0 && (thresholdMmH === 0 ? true : rate >= thresholdMmH);
    const inTriggerWindow = (pt) => (
        triggerLimitMs !== null && Number.isFinite(pt.timestampMs)
            ? pt.timestampMs <= triggerLimitMs
            : pt.mins <= maxTriggerMin
    );

    const firstCenterWetIdx = timeline.findIndex(pt => isWet(pt.rateMmH) && inTriggerWindow(pt));
    const firstAreaWetIdx = timeline.findIndex(pt => isWet(pt.areaRateMmH ?? pt.rateMmH) && inTriggerWindow(pt));
    let centerPeakMmH = 0;
    let areaPeakMmH = 0;
    for (const pt of timeline) {
        if (!inTriggerWindow(pt)) continue;
        if (pt.rateMmH > centerPeakMmH) centerPeakMmH = pt.rateMmH;
        const area = pt.areaRateMmH ?? pt.rateMmH;
        if (area > areaPeakMmH) areaPeakMmH = area;
    }
    const cleanTimeline = timeline.map(pt => (
        includeTimestampInTimeline
            ? { mins: pt.mins, rateMmH: pt.rateMmH, timestampMs: pt.timestampMs }
            : { mins: pt.mins, rateMmH: pt.rateMmH }
    ));
    const maxHorizonMin = timeline[timeline.length - 1]?.mins ?? 0;

    if (firstAreaWetIdx === -1) {
        return {
            hasPrecipitation: false,
            rainSummary: null,
            rainTimeline: cleanTimeline,
            maxHorizonMin,
            stats: { centerPeakMmH, areaPeakMmH }
        };
    }

    const computeStartsIn = (pt) => {
        const rawMins = Number.isFinite(nowMs) && Number.isFinite(pt.timestampMs)
            ? Math.round((pt.timestampMs - nowMs) / 60000)
            : pt.mins;
        const isOngoing = (Number.isFinite(nowMs) && Number.isFinite(pt.timestampMs) && pt.timestampMs <= nowMs) || rawMins <= 0;
        return { isOngoing, startsInMin: isOngoing ? 0 : Math.max(5, Math.round(rawMins / 5) * 5) };
    };

    if (firstCenterWetIdx === -1) {
        const firstAreaWet = timeline[firstAreaWetIdx];
        const { isOngoing, startsInMin } = computeStartsIn(firstAreaWet);
        const firstTimestampMs = Number.isFinite(firstAreaWet.timestampMs) ? firstAreaWet.timestampMs : null;
        return {
            hasPrecipitation: true,
            rainSummary: {
                isNearbyOnly: true,
                isOngoing,
                startsInMin,
                durationMin: 0,
                continuesBeyondForecast: false,
                peakRateMmH: areaPeakMmH,
                firstTimestampMs,
                firstTimestamp: firstTimestampMs !== null ? new Date(firstTimestampMs).toISOString() : null
            },
            rainTimeline: cleanTimeline,
            maxHorizonMin,
            firstWetSlot: firstAreaWet,
            stats: { centerPeakMmH, areaPeakMmH }
        };
    }

    const firstWet = timeline[firstCenterWetIdx];
    const { isOngoing, startsInMin } = computeStartsIn(firstWet);

    let nominalStepMin = Number.isFinite(slotMinutes) && slotMinutes > 0 ? slotMinutes : null;
    if (!nominalStepMin) {
        const deltas = [];
        for (let i = 1; i < timeline.length; i++) {
            const d = Math.round(timeline[i].mins - timeline[i - 1].mins);
            if (d > 0) deltas.push(d);
        }
        deltas.sort((a, b) => a - b);
        nominalStepMin = deltas.length > 0 ? Math.max(5, deltas[Math.floor(deltas.length / 2)]) : 10;
    }

    let lastWetIdx = firstCenterWetIdx;
    let peakRateMmH = firstWet.rateMmH;
    let dryStreak = 0;
    for (let i = firstCenterWetIdx + 1; i < timeline.length; i++) {
        if (isWet(timeline[i].rateMmH)) {
            lastWetIdx = i;
            dryStreak = 0;
            if (timeline[i].rateMmH > peakRateMmH) peakRateMmH = timeline[i].rateMmH;
        } else {
            dryStreak++;
            if (dryStreak > maxDryGapSlots) break;
        }
    }

    const durationMin = Number.isFinite(slotMinutes) && slotMinutes > 0
        ? ((lastWetIdx - firstCenterWetIdx) + 1) * slotMinutes
        : Math.max(0, Math.round(timeline[lastWetIdx].mins - firstWet.mins)) + nominalStepMin;

    const firstTimestampMs = Number.isFinite(firstWet.timestampMs) ? firstWet.timestampMs : null;
    return {
        hasPrecipitation: true,
        rainSummary: {
            isNearbyOnly: false,
            isOngoing,
            startsInMin,
            durationMin,
            continuesBeyondForecast: lastWetIdx === timeline.length - 1,
            peakRateMmH,
            firstTimestampMs,
            firstTimestamp: firstTimestampMs !== null ? new Date(firstTimestampMs).toISOString() : null
        },
        rainTimeline: cleanTimeline,
        maxHorizonMin,
        firstWetSlot: firstWet,
        stats: { centerPeakMmH, areaPeakMmH }
    };
}

module.exports = {
    ALERT_SEVERITY_RANK,
    MAX_ALERT_LEAD_MS,
    stripControlChars,
    cleanAlertText,
    rankAndDedupeAlerts,
    decodeIemN0qRgbToMmH,
    decodeJmaHrpnsRgbToMmH,
    decodeEcccRadarRgbToMmH,
    decodeKnmiRadarRgbToMmH,
    samplePngCenter3x3,
    buildRadarAnalysisFromTimeline
};
