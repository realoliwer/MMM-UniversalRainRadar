"use strict";

const zlib = require("node:zlib");
const { parseFiniteNumber } = require("./geo.js");

const ALERT_SEVERITY_RANK = { minor: 1, moderate: 2, severe: 3, extreme: 4 };
const MAX_ALERT_LEAD_MS = 2 * 60 * 60 * 1000;

function cleanAlertText(text, maxLen = 64) {
    if (typeof text !== "string") return "";
    return text
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, "\"")
        .replace(/&#39;|&apos;/g, "'")
        .replace(/[\x00-\x1f\x7f]+/g, " ") // eslint-disable-line no-control-regex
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
    cleanAlertText,
    rankAndDedupeAlerts,
    samplePngCenter3x3,
    buildRadarAnalysisFromTimeline
};
