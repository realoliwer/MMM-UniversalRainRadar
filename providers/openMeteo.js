"use strict";

const {
    fetchSafeJson,
    fetchWithMetaCache,
    createRateLimiter,
    buildRadarAnalysisFromTimeline
} = require("./base.js");

const OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast";
const MAX_OPEN_METEO_BYTES = 512 * 1024;
const SLOT_MINUTES = 15;
const SPARKLINE_HORIZON_MINUTES = 120;
const OPEN_METEO_CACHE_TTL_MS = 12 * 60 * 1000;
const OPEN_METEO_RATE_LIMIT_COOLDOWN_MS = 60 * 1000;
const OPEN_METEO_RATE_LIMIT_KEY = "openmeteo:ratelimited";

const openMeteoLimiter = createRateLimiter(350);

function classifyOpenMeteoPrecipType(weatherCode, rainMm, snowCm) {
    const code = Number(weatherCode);
    if (code === 96 || code === 99) return "hail";
    if (code === 66 || code === 67 || code === 56 || code === 57) return "sleet";
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
        return (Number(rainMm) > 0 && Number(snowCm) > 0) ? "sleet" : "snow";
    }
    const hasSnow = Number(snowCm) > 0;
    const hasRain = Number(rainMm) > 0;
    return (hasSnow && hasRain) ? "sleet" : (hasSnow ? "snow" : "rain");
}

function parseUtcTimestampMs(isoTime) {
    if (typeof isoTime !== "string" || isoTime.length === 0) return NaN;
    return Date.parse(isoTime.endsWith("Z") || /[+-]\d{2}:?\d{2}$/.test(isoTime) ? isoTime : `${isoTime}Z`);
}

function extractSlotsFromOpenMeteo(data, nowMs) {
    const baseNowMs = Math.floor(nowMs / (SLOT_MINUTES * 60000)) * (SLOT_MINUTES * 60000);
    const activeStartMs = baseNowMs - SLOT_MINUTES * 60000;
    const endMs = baseNowMs + SPARKLINE_HORIZON_MINUTES * 60000;

    const m15 = data?.minutely_15;
    if (m15 && Array.isArray(m15.time) && Array.isArray(m15.precipitation)) {
        const slots = [];
        for (let i = 0; i < m15.time.length; i++) {
            const ts = parseUtcTimestampMs(m15.time[i]);
            const rawPrecip = m15.precipitation[i];
            if (!Number.isFinite(ts) || rawPrecip === null || rawPrecip === undefined) continue;
            const precipMm15 = Number(rawPrecip);
            if (!Number.isFinite(precipMm15) || ts < activeStartMs || ts > endMs) continue;
            slots.push({
                timestampMs: ts,
                rateMmH: Number((Math.max(0, precipMm15) * 4).toFixed(2)),
                rainMm: Number(m15.rain?.[i]) || 0,
                snowCm: Number(m15.snowfall?.[i]) || 0,
                weatherCode: Number(m15.weather_code?.[i]) || 0
            });
        }
        if (slots.length >= 4) {
            return { slots: slots.sort((a, b) => a.timestampMs - b.timestampMs), baseNowMs, slotMinutes: SLOT_MINUTES };
        }
    }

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
                if (ts >= activeStartMs && ts <= endMs) {
                    hourlySlots.push({ timestampMs: ts, rateMmH, rainMm, snowCm, weatherCode });
                }
            }
        }
        return { slots: hourlySlots.sort((a, b) => a.timestampMs - b.timestampMs), baseNowMs, slotMinutes: SLOT_MINUTES };
    }

    return { slots: [], baseNowMs, slotMinutes: SLOT_MINUTES };
}

function analyzeOpenMeteoData(data, nowMs, showIfRainWithin = 120, minPrecipitation = 0.1) {
    const { slots, baseNowMs, slotMinutes } = extractSlotsFromOpenMeteo(data, nowMs);
    const sparklineEndMs = baseNowMs + SPARKLINE_HORIZON_MINUTES * 60000;
    const futureSlots = slots
        .filter(s => s.timestampMs >= baseNowMs && s.timestampMs <= sparklineEndMs)
        .map(s => Object.assign({ mins: Math.round((s.timestampMs - baseNowMs) / 60000) }, s));

    const result = buildRadarAnalysisFromTimeline(futureSlots, minPrecipitation, showIfRainWithin, {
        nowMs,
        slotMinutes,
        includeTimestampInTimeline: false
    });
    if (!result) {
        return { hasPrecipitation: false, rainSummary: null, rainTimeline: [], precipType: null, stats: { centerPeakMmH: 0, areaPeakMmH: 0 } };
    }
    const fw = result.firstWetSlot;
    return {
        hasPrecipitation: result.hasPrecipitation,
        rainSummary: result.rainSummary,
        rainTimeline: result.rainTimeline,
        precipType: result.hasPrecipitation && fw ? classifyOpenMeteoPrecipType(fw.weatherCode, fw.rainMm, fw.snowCm) : null,
        stats: result.stats
    };
}

async function fetchOpenMeteoForecast(lat, lon, nowMs, config, log = () => {}, metadataCache = null, cacheTtlMs = OPEN_METEO_CACHE_TTL_MS) {
    const rLat = (Math.round(Number(lat) * 50) / 50).toFixed(2);
    const rLon = (Math.round(Number(lon) * 50) / 50).toFixed(2);
    const cacheKey = `openmeteo:${rLat},${rLon}`;
    const effectiveTtlMs = Number.isFinite(cacheTtlMs) && cacheTtlMs > 0 ? cacheTtlMs : OPEN_METEO_CACHE_TTL_MS;
    const wasCached = metadataCache ? metadataCache.get(cacheKey, nowMs) !== null : false;
    if (!wasCached && metadataCache) {
        const blocked = metadataCache.get(OPEN_METEO_RATE_LIMIT_KEY, nowMs);
        if (blocked?.rateLimited) {
            const err = new Error(blocked.message || "Open-Meteo API status 429");
            err.httpStatus = 429;
            err.errorCode = "RATE_LIMIT";
            throw err;
        }
    }

    const data = await fetchWithMetaCache(metadataCache, cacheKey, effectiveTtlMs, async () => {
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
        try {
            return await openMeteoLimiter(() => fetchSafeJson(url, MAX_OPEN_METEO_BYTES, "Open-Meteo API"));
        } catch (error) {
            if (error?.httpStatus === 429 && metadataCache) {
                metadataCache.set(OPEN_METEO_RATE_LIMIT_KEY, { rateLimited: true, message: error.message }, OPEN_METEO_RATE_LIMIT_COOLDOWN_MS, nowMs);
            }
            throw error;
        }
    }, nowMs);

    if (wasCached) log("DEBUG", `[Open-Meteo] Serving cached point forecast (${cacheKey})`);
    return analyzeOpenMeteoData(data, nowMs, config.showIfRainWithin ?? 120, config.minPrecipitation ?? 0.1);
}

module.exports = {
    OPEN_METEO_URL,
    classifyOpenMeteoPrecipType,
    extractSlotsFromOpenMeteo,
    analyzeOpenMeteoData,
    fetchOpenMeteoForecast
};
