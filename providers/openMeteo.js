"use strict";

const { fetchSafeJson, parseFiniteNumber, createRateLimiter } = require("./base.js");

const OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast";
const MAX_OPEN_METEO_BYTES = 512 * 1024;
const SLOT_MINUTES = 15;
const SPARKLINE_HORIZON_MINUTES = 120;
const OPEN_METEO_CACHE_TTL_MS = 12 * 60 * 1000;

// Pace upstream Open-Meteo calls (~2.8 req/s max) to prevent burst HTTP 429 in multi-instance setups
const openMeteoLimiter = createRateLimiter(350);

/**
 * Maps WMO weather codes + rain/snowfall amounts to our canonical precipType.
 */
function classifyOpenMeteoPrecipType(weatherCode, rainMm, snowCm) {
    const code = Number(weatherCode);
    if (code === 96 || code === 99) return "hail";
    if (code === 66 || code === 67 || code === 56 || code === 57) return "sleet";
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
        if (Number(rainMm) > 0 && Number(snowCm) > 0) return "sleet";
        return "snow";
    }
    const hasSnow = Number(snowCm) > 0;
    const hasRain = Number(rainMm) > 0;
    if (hasSnow && hasRain) return "sleet";
    if (hasSnow) return "snow";
    return "rain";
}

function parseUtcTimestampMs(isoTime) {
    if (typeof isoTime !== "string" || isoTime.length === 0) return NaN;
    const normalized = isoTime.endsWith("Z") || /[+-]\d{2}:?\d{2}$/.test(isoTime)
        ? isoTime
        : `${isoTime}Z`;
    return Date.parse(normalized);
}

/**
 * Extracts normalized 15-minute precipitation slots (mm/h) from Open-Meteo response,
 * seamlessly falling back to hourly data if minutely_15 contains nulls or is unavailable.
 */
function extractSlotsFromOpenMeteo(data, nowMs) {
    const baseNowMs = Math.floor(nowMs / (SLOT_MINUTES * 60000)) * (SLOT_MINUTES * 60000);
    const activeStartMs = baseNowMs - SLOT_MINUTES * 60000;
    const endMs = baseNowMs + SPARKLINE_HORIZON_MINUTES * 60000;

    const m15 = data?.minutely_15;
    const slots = [];

    if (m15 && Array.isArray(m15.time) && Array.isArray(m15.precipitation)) {
        for (let i = 0; i < m15.time.length; i++) {
            const ts = parseUtcTimestampMs(m15.time[i]);
            const rawPrecip = m15.precipitation[i];
            if (!Number.isFinite(ts) || rawPrecip === null || rawPrecip === undefined) continue;
            const precipMm15 = Number(rawPrecip);
            if (!Number.isFinite(precipMm15)) continue;
            if (ts < activeStartMs || ts > endMs) continue;
            // Open-Meteo minutely_15 precipitation is mm per 15 min -> * 4 gives mm/h
            const rateMmH = Number((Math.max(0, precipMm15) * 4).toFixed(2));
            slots.push({
                timestampMs: ts,
                rateMmH,
                rainMm: Number(m15.rain?.[i]) || 0,
                snowCm: Number(m15.snowfall?.[i]) || 0,
                weatherCode: Number(m15.weather_code?.[i]) || 0
            });
        }
        if (slots.length >= 4) {
            return { slots: slots.sort((a, b) => a.timestampMs - b.timestampMs), baseNowMs, slotMinutes: SLOT_MINUTES };
        }
    }

    // Fallback: expand hourly forecast into 15-min slots for uniform sparkline & countdown rendering
    const hr = data?.hourly;
    if (hr && Array.isArray(hr.time) && Array.isArray(hr.precipitation)) {
        const hourlySlots = [];
        for (let i = 0; i < hr.time.length; i++) {
            const hourTs = parseUtcTimestampMs(hr.time[i]);
            const rawPrecip = hr.precipitation[i];
            if (!Number.isFinite(hourTs) || rawPrecip === null || rawPrecip === undefined) continue;
            const rateMmH = Number(Math.max(0, Number(rawPrecip) || 0).toFixed(2));
            const rainMm = Number(hr.rain?.[i]) || 0;
            const snowCm = Number(hr.snowfall?.[i]) || 0;
            const weatherCode = Number(hr.weather_code?.[i]) || 0;
            for (let q = 0; q < 4; q++) {
                const ts = hourTs + q * SLOT_MINUTES * 60000;
                if (ts < activeStartMs || ts > endMs) continue;
                hourlySlots.push({ timestampMs: ts, rateMmH, rainMm, snowCm, weatherCode });
            }
        }
        return { slots: hourlySlots.sort((a, b) => a.timestampMs - b.timestampMs), baseNowMs, slotMinutes: SLOT_MINUTES };
    }

    return { slots: [], baseNowMs, slotMinutes: SLOT_MINUTES };
}

/**
 * Evaluates Open-Meteo slots into the canonical { hasPrecipitation, rainSummary, rainTimeline, precipType, stats } structure.
 */
function analyzeOpenMeteoData(data, nowMs, showIfRainWithin = 120, minPrecipitation = 0.1) {
    const thresholdMmH = Math.max(0, Number(minPrecipitation) || 0);
    const clampedShowWithin = parseFiniteNumber(showIfRainWithin, 120, 5, 120);
    const { slots, baseNowMs, slotMinutes } = extractSlotsFromOpenMeteo(data, nowMs);
    const triggerLimitMs = nowMs + clampedShowWithin * 60000;
    const sparklineEndMs = baseNowMs + SPARKLINE_HORIZON_MINUTES * 60000;

    const isWet = (rate) => rate > 0 && (thresholdMmH === 0 ? true : rate >= thresholdMmH);

    const rainTimeline = slots
        .filter(s => s.timestampMs >= baseNowMs && s.timestampMs <= sparklineEndMs)
        .map(s => ({
            mins: Math.round((s.timestampMs - baseNowMs) / 60000),
            rateMmH: s.rateMmH
        }));

    let centerPeakMmH = 0;
    for (const s of slots) {
        if (s.timestampMs >= baseNowMs && s.timestampMs <= triggerLimitMs && s.rateMmH > centerPeakMmH) {
            centerPeakMmH = s.rateMmH;
        }
    }

    const firstWetIdx = slots.findIndex(
        s => isWet(s.rateMmH) && s.timestampMs >= baseNowMs && s.timestampMs <= triggerLimitMs
    );

    if (firstWetIdx === -1) {
        return {
            hasPrecipitation: false,
            rainSummary: null,
            rainTimeline,
            precipType: null,
            stats: { centerPeakMmH, areaPeakMmH: centerPeakMmH }
        };
    }

    const firstWet = slots[firstWetIdx];
    const minsFromNow = Math.round((firstWet.timestampMs - nowMs) / 60000);
    const isOngoing = firstWet.timestampMs <= nowMs || minsFromNow <= 0;
    const startsInMin = isOngoing ? 0 : Math.max(5, Math.round(minsFromNow / 5) * 5);

    let lastWetIdx = firstWetIdx;
    let peakRateMmH = firstWet.rateMmH;
    for (let i = firstWetIdx + 1; i < slots.length; i++) {
        if (isWet(slots[i].rateMmH)) {
            lastWetIdx = i;
            if (slots[i].rateMmH > peakRateMmH) peakRateMmH = slots[i].rateMmH;
        } else {
            break;
        }
    }

    const durationMin = ((lastWetIdx - firstWetIdx) + 1) * slotMinutes;
    const continuesBeyondForecast = lastWetIdx === slots.length - 1;
    const precipType = classifyOpenMeteoPrecipType(firstWet.weatherCode, firstWet.rainMm, firstWet.snowCm);

    return {
        hasPrecipitation: true,
        rainSummary: {
            isNearbyOnly: false,
            isOngoing,
            startsInMin,
            durationMin,
            continuesBeyondForecast,
            peakRateMmH,
            firstTimestampMs: firstWet.timestampMs,
            firstTimestamp: new Date(firstWet.timestampMs).toISOString()
        },
        rainTimeline,
        precipType,
        stats: { centerPeakMmH, areaPeakMmH: centerPeakMmH }
    };
}

async function fetchOpenMeteoForecast(lat, lon, nowMs, config, log = () => {}, metadataCache = null, cacheTtlMs = OPEN_METEO_CACHE_TTL_MS) {
    // Round cache key to 0.02 deg (~2 km, finer than NWP grid cells) so nearby instances share one upstream request
    const rLat = (Math.round(Number(lat) * 50) / 50).toFixed(2);
    const rLon = (Math.round(Number(lon) * 50) / 50).toFixed(2);
    const cacheKey = `openmeteo:${rLat},${rLon}`;
    const effectiveTtlMs = Number.isFinite(cacheTtlMs) && cacheTtlMs > 0 ? cacheTtlMs : OPEN_METEO_CACHE_TTL_MS;

    const fetcher = async () => {
        const params = new URLSearchParams({
            latitude: String(lat),
            longitude: String(lon),
            minutely_15: "precipitation,rain,snowfall,weather_code",
            hourly: "precipitation,rain,snowfall,weather_code",
            forecast_minutely_15: "12",
            forecast_hours: "4",
            timezone: "UTC"
        });
        const url = `${OPEN_METEO_URL}?${params.toString()}`;
        log("DEBUG", `[Open-Meteo] URL: ${url}`);
        return openMeteoLimiter(() => fetchSafeJson(url, MAX_OPEN_METEO_BYTES, "Open-Meteo API"));
    };

    let data;
    if (metadataCache && typeof metadataCache.getOrFetch === "function") {
        const wasCached = metadataCache.get(cacheKey, nowMs) !== null;
        data = await metadataCache.getOrFetch(cacheKey, effectiveTtlMs, fetcher, nowMs);
        if (wasCached) {
            log("DEBUG", `[Open-Meteo] Serving cached point forecast (${cacheKey})`);
        }
    } else if (metadataCache) {
        data = metadataCache.get(cacheKey, nowMs);
        if (data) {
            log("DEBUG", `[Open-Meteo] Serving cached point forecast (${cacheKey})`);
        } else {
            data = await fetcher();
            metadataCache.set(cacheKey, data, effectiveTtlMs, nowMs);
        }
    } else {
        data = await fetcher();
    }

    return analyzeOpenMeteoData(
        data,
        nowMs,
        config.showIfRainWithin ?? 120,
        config.minPrecipitation ?? 0.1
    );
}

module.exports = {
    OPEN_METEO_URL,
    classifyOpenMeteoPrecipType,
    extractSlotsFromOpenMeteo,
    analyzeOpenMeteoData,
    fetchOpenMeteoForecast
};
