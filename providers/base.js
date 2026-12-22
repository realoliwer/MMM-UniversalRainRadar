"use strict";

const crypto = require("node:crypto");
const zlib = require("node:zlib");
const { version: MODULE_VERSION } = require("../package.json");

const USER_AGENT = `MMM-UniversalRainRadar/${MODULE_VERSION} (+https://github.com/realoliwer/MMM-UniversalRainRadar)`;
const REQUEST_TIMEOUT_MS = 15000;
const MERCATOR_HALF_WORLD = 20037508.342789244;
const MERCATOR_RES_Z0 = 156543.03392804097;
const EARTH_RADIUS = 6378137.0;
const TILE_SIZE = 256;
const MAX_WMS_DIM = 300;
const MAX_RADAR_TILE_CANVAS_DIM = 220;
const MAX_TILES_PER_FRAME = 16;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_XML_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES = 1024 * 1024;
const MAX_CACHE_ENTRIES = 1800;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const DEFAULT_CACHE_TTL_MS = 45 * 60 * 1000;

function parseValidCoordinate(value, min, max) {
    if (value === null || value === undefined || typeof value === "boolean") return null;
    if (typeof value === "string" && value.trim() === "") return null;
    const num = Number(value);
    return Number.isFinite(num) && num >= min && num <= max ? num : null;
}

function parseFiniteNumber(value, fallback, min, max) {
    if (value === null || value === undefined || typeof value === "boolean") return fallback;
    if (typeof value === "string" && value.trim() === "") return fallback;
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(min, Math.min(max, num));
}

function parsePixelDimension(value, fallback = 350, maxDim = 4096) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
        return Math.min(value, maxDim);
    }
    if (typeof value === "string") {
        const match = value.trim().match(/^(\d+(?:\.\d+)?)\s*px$/i);
        if (match) {
            const parsed = Number(match[1]);
            if (Number.isFinite(parsed) && parsed > 0) return Math.min(parsed, maxDim);
        }
    }
    return fallback;
}

function lonLatToMercator(lon, lat) {
    const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
    const x = (lon / 180) * MERCATOR_HALF_WORLD;
    const y = Math.log(Math.tan(((90 + clampedLat) * Math.PI) / 360)) * EARTH_RADIUS;
    return { x, y };
}

/**
 * Computes the Web Mercator (EPSG:3857) viewport bounding box matching the native OSM basemap.
 */
function computeViewportSpec(config) {
    const lat = parseValidCoordinate(config.lat, -85.0511, 85.0511) ?? 53.5511;
    const lon = parseValidCoordinate(config.lon, -180, 180) ?? 9.9937;
    const zoom = parseFiniteNumber(config.zoomLevel, 9, 1, 18);
    const cssW = Math.max(64, Math.round(parsePixelDimension(config.width, 350)));
    const cssH = Math.max(64, Math.round(parsePixelDimension(config.height, 350)));

    // Use a slightly padded extent (1.06x) so minor layout changes (footer/header) never expose edges
    const pad = 1.06;
    const resCss = MERCATOR_RES_Z0 / (2 ** zoom);
    const { x: cx, y: cy } = lonLatToMercator(lon, lat);
    const halfW = (cssW / 2) * resCss * pad;
    const halfH = (cssH / 2) * resCss * pad;

    const minX = Math.max(-MERCATOR_HALF_WORLD, cx - halfW);
    const maxX = Math.min(MERCATOR_HALF_WORLD, cx + halfW);
    const minY = Math.max(-MERCATOR_HALF_WORLD, cy - halfH);
    const maxY = Math.min(MERCATOR_HALF_WORLD, cy + halfH);

    const scale = Math.min(1, MAX_WMS_DIM / Math.max(cssW, cssH));
    const wmsW = Math.max(64, Math.round(cssW * scale));
    const wmsH = Math.max(64, Math.round(cssH * scale));

    const bbox3857 = [
        Number(minX.toFixed(2)),
        Number(minY.toFixed(2)),
        Number(maxX.toFixed(2)),
        Number(maxY.toFixed(2))
    ];

    return {
        lat,
        lon,
        zoom,
        cssW,
        cssH,
        wmsW,
        wmsH,
        bbox3857,
        bboxStr: bbox3857.join(",")
    };
}

/**
 * Computes visible Web Mercator XYZ tiles for a given viewport and provider maxZoom.
 * Automatically aligns tileZoom with the client radar canvas resolution (220px) so large
 * viewports never fetch 4-9x more tile pixels than the canvas can actually display.
 */
function computeVisibleTiles(viewport, maxZoom = 18, minZoom = 0) {
    const maxCssDim = Math.max(viewport.cssW || 350, viewport.cssH || 350);
    const zoomOffset = maxCssDim > MAX_RADAR_TILE_CANVAS_DIM
        ? Math.log2(maxCssDim / MAX_RADAR_TILE_CANVAS_DIM)
        : 0;
    const targetZoom = Math.round(viewport.zoom - zoomOffset);
    const tileZoom = Math.max(minZoom, Math.min(maxZoom, targetZoom));
    const scale = 2 ** (viewport.zoom - tileZoom);
    const scaledTileSize = TILE_SIZE * scale;
    const numTiles = 2 ** tileZoom;

    const latRad = (viewport.lat * Math.PI) / 180;
    const centerTileX = ((viewport.lon + 180) / 360) * numTiles;
    const centerTileY = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * numTiles;

    const halfTilesX = (viewport.cssW / 2) / scaledTileSize;
    const halfTilesY = (viewport.cssH / 2) / scaledTileSize;

    const minX = Math.floor(centerTileX - halfTilesX);
    const maxX = Math.floor(centerTileX + halfTilesX);
    const minY = Math.max(0, Math.floor(centerTileY - halfTilesY));
    const maxY = Math.min(numTiles - 1, Math.floor(centerTileY + halfTilesY));

    const tiles = [];
    for (let ty = minY; ty <= maxY && tiles.length < MAX_TILES_PER_FRAME; ty++) {
        for (let tx = minX; tx <= maxX && tiles.length < MAX_TILES_PER_FRAME; tx++) {
            const wrappedX = ((tx % numTiles) + numTiles) % numTiles;
            tiles.push({ z: tileZoom, x: wrappedX, y: ty, tx });
        }
    }

    return { tileZoom, tiles };
}

/**
 * Piecewise US-Canada border latitude approximation (lon in [-141, -52]).
 * Accurately separates major Canadian cities (Toronto, Ottawa, Montreal, Vancouver, Halifax)
 * from US CONUS cities (Seattle, Minneapolis, Chicago, Detroit, Buffalo, New York, Boston).
 */
function getUsCanadaBorderLat(lon) {
    if (lon <= -95.15) return 49.0;
    if (lon <= -89.5) return 48.0;
    if (lon <= -84.8) return 46.5;
    if (lon <= -83.5) return 45.8;
    if (lon <= -82.95) return 42.36;
    if (lon <= -82.4) return 42.3;
    if (lon <= -79.0) return 42.8;
    if (lon <= -76.2) return 43.9;
    if (lon <= -74.7) return 45.0;
    if (lon <= -71.5) return 45.0;
    if (lon <= -69.2) return 47.4;
    if (lon <= -67.8) return 47.2;
    return 45.1;
}

/**
 * Piecewise US southern border approximation separating US CONUS (San Diego, Phoenix, El Paso,
 * Brownsville, Miami, Key West) from northern Mexico (Tijuana, Hermosillo, Chihuahua, Monterrey)
 * and the Bahamas (Nassau), where NEXRAD has no radar coverage.
 */
function getUsSouthernBorderLat(lon) {
    if (lon <= -114.7) return 32.53; // California / Baja California
    if (lon <= -111.0) return 31.33; // Arizona / Sonora
    if (lon <= -106.5) return 31.74; // New Mexico / Chihuahua (El Paso)
    if (lon <= -103.0) return 29.0;  // West Texas / Big Bend
    if (lon <= -99.5) return 27.5;   // South-West Texas / Coahuila / Nuevo Leon
    if (lon <= -97.0) return 25.85;  // Rio Grande Valley (Brownsville)
    if (lon <= -83.0) return 24.5;   // Gulf Coast
    if (lon <= -79.5) return 24.4;   // Florida & Florida Keys (Key West 24.55N, Miami 25.76N)
    return 27.0;                     // Exclude Bahamas east of Florida Straits
}

function isInsideCanada(lat, lon) {
    if (lon < -141.0 || lon > -52.0 || lat < 41.6 || lat > 70.0) {
        return false;
    }
    return lat >= getUsCanadaBorderLat(lon);
}

function isInsideUsConus(lat, lon) {
    if (lat < 24.0 || lat > 49.5 || lon < -125.5 || lon > -66.5) {
        return false;
    }
    if (lat < getUsSouthernBorderLat(lon)) {
        return false;
    }
    return !isInsideCanada(lat, lon);
}

function isInsideBeneluxKnmi(lat, lon) {
    return lat >= 49.5 && lat <= 53.8 && lon >= 0.5 && lon <= 6.0;
}

function parseIsoDurationMs(isoStr) {
    if (typeof isoStr !== "string") return null;
    const m = isoStr.trim().match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
    if (!m) return null;
    const hours = Number(m[1] || 0);
    const mins = Number(m[2] || 0);
    const secs = Number(m[3] || 0);
    const total = (hours * 3600 + mins * 60 + secs) * 1000;
    return total > 0 ? total : null;
}

/**
 * Formats an epoch timestamp as strict WMS 1.3.0 ISO8601 UTC without milliseconds (YYYY-MM-DDTHH:mm:ssZ).
 */
function formatWmsTimeIso(ms) {
    return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Extracts time & reference_time dimensions from a WMS GetCapabilities XML document for a layer.
 */
function parseWmsLayerDimensions(xml, layerName) {
    if (typeof xml !== "string" || xml.length === 0) return null;

    let targetChunk = xml;
    if (layerName) {
        const escaped = layerName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const layerMatch = xml.match(new RegExp(`<Name>\\s*${escaped}\\s*</Name>([\\s\\S]*?)</Layer>`, "i"));
        if (layerMatch) {
            targetChunk = layerMatch[1];
        }
    }

    const result = {
        timeDefaultMs: null,
        referenceTimeDefaultMs: null,
        timestampsMs: [],
        stepMs: null
    };

    const dimRe = /<Dimension\b([^>]*)>([\s\S]*?)<\/Dimension>/gi;
    let match;
    while ((match = dimRe.exec(targetChunk)) !== null) {
        const attrs = match[1] || "";
        const body = (match[2] || "").trim();
        const nameMatch = attrs.match(/\bname=["']([^"']+)["']/i);
        const dimName = nameMatch ? nameMatch[1].toLowerCase() : "";
        const defMatch = attrs.match(/\bdefault=["']([^"']+)["']/i);
        const defMs = defMatch ? Date.parse(defMatch[1]) : NaN;

        if (dimName === "reference_time") {
            if (Number.isFinite(defMs)) result.referenceTimeDefaultMs = defMs;
            continue;
        }
        if (dimName !== "time") continue;

        if (Number.isFinite(defMs)) result.timeDefaultMs = defMs;

        const intervals = body.split(",").map(s => s.trim()).filter(Boolean);
        const expanded = [];
        for (const token of intervals) {
            if (token.includes("/")) {
                const [startStr, endStr, periodStr] = token.split("/");
                const startMs = Date.parse(startStr);
                const endMs = Date.parse(endStr);
                const stepMs = parseIsoDurationMs(periodStr);
                if (Number.isFinite(startMs) && Number.isFinite(endMs) && stepMs) {
                    result.stepMs = stepMs;
                    // Only expand the recent/future window (at most 12h back, 6h forward) to avoid huge loops
                    const minKeep = endMs - 12 * 3600000;
                    const clampedStart = Math.max(startMs, endMs - Math.floor((endMs - minKeep) / stepMs) * stepMs);
                    for (let t = clampedStart; t <= endMs; t += stepMs) {
                        expanded.push(t);
                    }
                }
            } else {
                const ts = Date.parse(token);
                if (Number.isFinite(ts)) expanded.push(ts);
            }
        }
        result.timestampsMs = [...new Set(expanded)].sort((a, b) => a - b);
    }

    return result;
}

/**
 * Selects evenly spaced past/now/future timestamps from available candidates, respecting
 * user timeframe settings and provider rate-limit frame budgets.
 */
function selectFrameTimestamps({
    availableMs,
    nowMs,
    timePast = 60,
    timeFuture = 120,
    stepMin = 10,
    maxFrames = 24
}) {
    if (!Array.isArray(availableMs) || availableMs.length === 0) return [];
    const sorted = [...new Set(availableMs.filter(Number.isFinite))].sort((a, b) => a - b);
    if (sorted.length === 0) return [];

    // Anchor "now" to the closest available timestamp at or just before nowMs (or closest overall)
    let anchorMs = sorted[0];
    let bestDiff = Infinity;
    for (const ts of sorted) {
        const diff = Math.abs(ts - nowMs);
        if (ts <= nowMs + 60000 && diff <= bestDiff) {
            bestDiff = diff;
            anchorMs = ts;
        }
    }
    if (bestDiff === Infinity) {
        anchorMs = sorted[0];
    }

    const startMs = anchorMs - Math.max(0, timePast) * 60000;
    const endMs = anchorMs + Math.max(0, timeFuture) * 60000;
    const inWindow = sorted.filter(ts => ts >= startMs - 60000 && ts <= endMs + 60000);
    if (inWindow.length === 0) return [];

    const desiredStepMs = Math.max(5, stepMin) * 60000;
    const picked = [];
    const pickWithStep = (list, stepMs) => {
        const out = [];
        let lastTs = -Infinity;
        for (let i = 0; i < list.length; i++) {
            const ts = list[i];
            const isBoundary = i === 0 || i === list.length - 1 || ts === anchorMs;
            if (isBoundary || ts - lastTs >= stepMs - 30000) {
                out.push(ts);
                lastTs = ts;
            }
        }
        return out;
    };

    let stepMs = desiredStepMs;
    let candidate = pickWithStep(inWindow, stepMs);
    while (candidate.length > maxFrames && stepMs < 60 * 60000) {
        stepMs += 5 * 60000;
        candidate = pickWithStep(inWindow, stepMs);
    }

    if (candidate.length > maxFrames) {
        // Uniformly thin while strictly honoring maxFrames and preserving first, anchor, and last
        const mustKeep = new Set([candidate[0], candidate[candidate.length - 1]]);
        if (inWindow.includes(anchorMs)) mustKeep.add(anchorMs);
        const kept = [...mustKeep].sort((a, b) => a - b);
        if (kept.length >= maxFrames) {
            return kept.slice(0, maxFrames);
        }
        const remainingSlots = maxFrames - kept.length;
        const pool = candidate.filter(ts => !mustKeep.has(ts));
        const stride = pool.length / remainingSlots;
        for (let i = 0; i < remainingSlots && i < pool.length; i++) {
            picked.push(pool[Math.min(pool.length - 1, Math.floor(i * stride))]);
        }
        return [...new Set([...kept, ...picked])].sort((a, b) => a - b);
    }

    return candidate;
}

function getMonotonicNowMs() {
    if (typeof performance !== "undefined" && typeof performance.now === "function") {
        return performance.now();
    }
    return Number(process.hrtime.bigint() / 1000000n);
}

/**
 * Per-provider async rate limiter ensuring minimum start-to-start spacing between uncached upstream requests.
 * Uses a strictly monotonic clock so NTP clock jumps on Raspberry Pi never stall requests.
 */
function createRateLimiter(minIntervalMs = 0) {
    let nextAvailableMs = 0;

    return function schedule(fn) {
        if (minIntervalMs <= 0) {
            return Promise.resolve().then(fn);
        }
        const now = getMonotonicNowMs();
        const scheduledMs = Math.max(now, nextAvailableMs);
        nextAvailableMs = scheduledMs + minIntervalMs;
        const waitMs = scheduledMs - now;
        if (waitMs <= 0) {
            return Promise.resolve().then(fn);
        }
        return new Promise(resolve => setTimeout(resolve, waitMs)).then(fn);
    };
}

function isPngBuffer(buf) {
    return Buffer.isBuffer(buf)
        && buf.length >= 8
        && buf[0] === 0x89
        && buf[1] === 0x50
        && buf[2] === 0x4e
        && buf[3] === 0x47
        && buf[4] === 0x0d
        && buf[5] === 0x0a
        && buf[6] === 0x1a
        && buf[7] === 0x0a;
}

function isWebpBuffer(buf) {
    return Buffer.isBuffer(buf)
        && buf.length >= 12
        && buf.toString("ascii", 0, 4) === "RIFF"
        && buf.toString("ascii", 8, 12) === "WEBP";
}

function isPrivateOrInternalHost(hostname, { allowPrivateLan = false } = {}) {
    if (typeof hostname !== "string" || hostname.length === 0) return true;
    const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
    if (!h) return true;

    // Always block link-local / cloud metadata / unspecified addresses
    if (
        h === "0.0.0.0"
        || h === "::"
        || h === "::0"
        || h.startsWith("169.254.")
        || /^fe[89ab][0-9a-f]:/i.test(h)
        || /^::ffff:169\.254\./i.test(h)
        || /^::ffff:0\.0\.0\.0$/i.test(h)
    ) {
        return true;
    }

    if (allowPrivateLan) {
        return false;
    }

    // Block loopback, RFC1918 private LAN, ULA IPv6, and mDNS .local hostnames
    if (
        h === "localhost"
        || h.endsWith(".localhost")
        || h.endsWith(".local")
        || h === "::1"
        || h.startsWith("127.")
        || h.startsWith("10.")
        || h.startsWith("192.168.")
        || /^172\.(1[6-9]|2\d|3[0-1])\./.test(h)
        || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)
        || /^f[cd][0-9a-f]{2}:/i.test(h)
        || /^::ffff:(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.)/i.test(h)
    ) {
        return true;
    }
    return false;
}

function sanitizeHttpsUrl(url, { allowPrivateLan = true } = {}) {
    if (typeof url !== "string") return null;
    const trimmed = url.trim();
    if (!/^https:\/\//i.test(trimmed)) return null;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "https:") return null;
        if (parsed.username || parsed.password) return null;
        if (isPrivateOrInternalHost(parsed.hostname, { allowPrivateLan })) return null;
        return parsed.toString();
    } catch {
        return null;
    }
}

async function fetchSafeBuffer(url, {
    maxBytes = MAX_IMAGE_BYTES,
    label = "API",
    accept = "*/*",
    expectedContentType = null,
    timeoutMs = REQUEST_TIMEOUT_MS
} = {}) {
    const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, Accept: accept },
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs)
    });

    const cancelBody = async () => {
        try {
            if (res.body && typeof res.body.cancel === "function") {
                await res.body.cancel();
            }
        } catch {
            // Ignore cleanup errors
        }
    };

    if (!res.ok) {
        await cancelBody();
        const err = new Error(`${label} status ${res.status}`);
        err.httpStatus = res.status;
        throw err;
    }

    const headers = res.headers;
    let contentType = "";
    if (headers && typeof headers.get === "function") {
        contentType = String(headers.get("content-type") || "").toLowerCase();
        if (expectedContentType && contentType && !contentType.includes(expectedContentType)) {
            await cancelBody();
            throw new Error(`${label} unexpected content-type`);
        }
        const contentLength = Number(headers.get("content-length"));
        if (Number.isFinite(contentLength) && contentLength > maxBytes) {
            await cancelBody();
            throw new Error(`${label} response exceeds size limit`);
        }
    }

    let buffer;
    if (res.body && typeof res.body.getReader === "function") {
        const reader = res.body.getReader();
        const chunks = [];
        let totalBytes = 0;
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value || !value.byteLength) continue;
                totalBytes += value.byteLength;
                if (totalBytes > maxBytes) {
                    await reader.cancel();
                    throw new Error(`${label} response exceeds size limit`);
                }
                chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
            }
        } finally {
            if (typeof reader.releaseLock === "function") {
                reader.releaseLock();
            }
        }
        buffer = Buffer.concat(chunks, totalBytes);
    } else if (typeof res.arrayBuffer === "function") {
        const ab = await res.arrayBuffer();
        if (ab.byteLength > maxBytes) {
            throw new Error(`${label} response exceeds size limit`);
        }
        buffer = Buffer.from(ab);
    } else if (typeof res.text === "function") {
        const str = await res.text();
        buffer = Buffer.from(str, "utf8");
    } else {
        throw new Error(`${label} unreadable response body`);
    }

    return { buffer, contentType };
}

async function fetchSafeJson(url, maxBytes = MAX_JSON_BYTES, label = "JSON API", timeoutMs = REQUEST_TIMEOUT_MS) {
    const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs)
    });
    const cancelBody = async () => {
        try {
            if (res.body && typeof res.body.cancel === "function") {
                await res.body.cancel();
            }
        } catch {
            // Ignore stream cleanup errors
        }
    };
    if (!res.ok) {
        await cancelBody();
        const err = new Error(`${label} status ${res.status}`);
        err.httpStatus = res.status;
        throw err;
    }

    const headers = res.headers;
    if (headers && typeof headers.get === "function") {
        const contentType = headers.get("content-type");
        if (contentType && !contentType.toLowerCase().includes("json")) {
            await cancelBody();
            throw new Error(`${label} unexpected content-type`);
        }
        const contentLength = Number(headers.get("content-length"));
        if (Number.isFinite(contentLength) && contentLength > maxBytes) {
            await cancelBody();
            throw new Error(`${label} response exceeds size limit`);
        }
    }

    let data;
    if (res.body && typeof res.body.getReader === "function") {
        const reader = res.body.getReader();
        const chunks = [];
        let totalBytes = 0;
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value || !value.byteLength) continue;
                totalBytes += value.byteLength;
                if (totalBytes > maxBytes) {
                    await reader.cancel();
                    throw new Error(`${label} response exceeds size limit`);
                }
                chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
            }
        } finally {
            if (typeof reader.releaseLock === "function") {
                reader.releaseLock();
            }
        }
        data = JSON.parse(Buffer.concat(chunks, totalBytes).toString("utf8"));
    } else {
        data = await res.json();
    }

    if (data === null || typeof data !== "object") {
        throw new Error(`${label} invalid JSON payload`);
    }
    return data;
}

async function fetchSafeText(url, maxBytes = MAX_XML_BYTES, label = "XML API") {
    const { buffer } = await fetchSafeBuffer(url, {
        maxBytes,
        label,
        accept: "application/xml, text/xml, text/plain, */*"
    });
    return buffer.toString("utf8");
}

async function fetchSafeImage(url, label = "Radar Image", maxBytes = MAX_IMAGE_BYTES) {
    const { buffer, contentType } = await fetchSafeBuffer(url, {
        maxBytes,
        label,
        accept: "image/png, image/webp, image/*"
    });
    if (isPngBuffer(buffer)) {
        return { buffer, contentType: "image/png" };
    }
    if (isWebpBuffer(buffer)) {
        return { buffer, contentType: "image/webp" };
    }
    if (contentType && contentType.includes("image/")) {
        throw new Error(`${label} invalid image signature`);
    }
    throw new Error(`${label} unexpected non-image response`);
}

/**
 * Bounded LRU in-memory frame cache keyed by deterministic request key -> opaque token.
 * Express serves ONLY tokens registered here (zero SSRF surface).
 */
class FrameCache {
    constructor({
        maxEntries = MAX_CACHE_ENTRIES,
        maxBytes = MAX_CACHE_BYTES,
        ttlMs = DEFAULT_CACHE_TTL_MS,
        routePrefix = "/MMM-UniversalRainRadar/frame"
    } = {}) {
        this.maxEntries = maxEntries;
        this.maxBytes = maxBytes;
        this.ttlMs = ttlMs;
        this.routePrefix = routePrefix;
        this.byToken = new Map();
        this.keyToToken = new Map();
        this.inFlight = new Map();
        this.totalBytes = 0;
    }

    computeToken(cacheKey) {
        return crypto.createHash("sha256").update(String(cacheKey)).digest("hex").slice(0, 24);
    }

    isExpired(entry, nowMs) {
        return nowMs > entry.expiresAt || (Number.isFinite(entry.createdAt) && nowMs < entry.createdAt - 60000);
    }

    getCachedUrl(cacheKey, nowMs = Date.now()) {
        const token = this.keyToToken.get(cacheKey);
        if (!token) return null;
        const entry = this.byToken.get(token);
        if (!entry) {
            this.keyToToken.delete(cacheKey);
            return null;
        }
        if (this.isExpired(entry, nowMs)) {
            this.deleteToken(token);
            return null;
        }
        // Touch LRU order
        this.byToken.delete(token);
        this.byToken.set(token, entry);
        return `${this.routePrefix}/${token}`;
    }

    put(cacheKey, buffer, contentType = "image/png", ttlMs = this.ttlMs, nowMs = Date.now()) {
        if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
            return null;
        }
        const token = this.computeToken(cacheKey);
        if (this.byToken.has(token)) {
            this.deleteToken(token);
        }

        const entry = {
            token,
            cacheKey,
            buffer,
            contentType,
            bytes: buffer.length,
            createdAt: nowMs,
            expiresAt: nowMs + Math.max(10000, ttlMs)
        };
        this.byToken.set(token, entry);
        this.keyToToken.set(cacheKey, token);
        this.totalBytes += entry.bytes;
        this.evictIfNeeded(nowMs);
        return `${this.routePrefix}/${token}`;
    }

    getByToken(token, nowMs = Date.now()) {
        if (typeof token !== "string" || !/^[a-f0-9]{24}$/.test(token)) {
            return null;
        }
        const entry = this.byToken.get(token);
        if (!entry) return null;
        if (this.isExpired(entry, nowMs)) {
            this.deleteToken(token);
            return null;
        }
        this.byToken.delete(token);
        this.byToken.set(token, entry);
        return { buffer: entry.buffer, contentType: entry.contentType };
    }

    deleteToken(token) {
        const entry = this.byToken.get(token);
        if (!entry) return;
        this.byToken.delete(token);
        if (this.keyToToken.get(entry.cacheKey) === token) {
            this.keyToToken.delete(entry.cacheKey);
        }
        this.totalBytes = Math.max(0, this.totalBytes - entry.bytes);
    }

    evictIfNeeded(nowMs = Date.now()) {
        for (const [token, entry] of this.byToken.entries()) {
            if (this.isExpired(entry, nowMs)) {
                this.deleteToken(token);
            }
        }
        while (this.byToken.size > this.maxEntries || this.totalBytes > this.maxBytes) {
            const oldest = this.byToken.keys().next().value;
            if (!oldest) break;
            this.deleteToken(oldest);
        }
    }

    clear() {
        this.byToken.clear();
        this.keyToToken.clear();
        this.inFlight.clear();
        this.totalBytes = 0;
    }
}

/**
 * Fetches an image via cache + in-flight deduplication + optional provider rate limiter, returning the local route URL.
 */
async function fetchCachedImageUrl({
    cacheKey,
    url,
    label,
    frameCache,
    rateLimiter = null,
    ttlMs = DEFAULT_CACHE_TTL_MS
}) {
    const existing = frameCache.getCachedUrl(cacheKey);
    if (existing) return existing;

    if (frameCache.inFlight && frameCache.inFlight.has(cacheKey)) {
        return frameCache.inFlight.get(cacheKey);
    }

    const runner = () => fetchSafeImage(url, label);
    const task = (async () => {
        const { buffer, contentType } = rateLimiter ? await rateLimiter(runner) : await runner();
        return frameCache.put(cacheKey, buffer, contentType, ttlMs);
    })();

    if (frameCache.inFlight) {
        frameCache.inFlight.set(cacheKey, task);
    }
    try {
        return await task;
    } finally {
        if (frameCache.inFlight && frameCache.inFlight.get(cacheKey) === task) {
            frameCache.inFlight.delete(cacheKey);
        }
    }
}

/**
 * Simple TTL cache for GetCapabilities / metadata JSON responses to avoid redundant metadata polls.
 */
class MetadataCache {
    constructor(defaultTtlMs = 4 * 60 * 1000) {
        this.defaultTtlMs = defaultTtlMs;
        this.entries = new Map();
        this.inFlight = new Map();
    }

    get(key, nowMs = Date.now()) {
        const entry = this.entries.get(key);
        if (!entry) return null;
        if (nowMs > entry.expiresAt || (Number.isFinite(entry.createdAt) && nowMs < entry.createdAt - 60000)) {
            this.entries.delete(key);
            return null;
        }
        return entry.value;
    }

    set(key, value, ttlMs = this.defaultTtlMs, nowMs = Date.now()) {
        if (this.entries.has(key)) {
            this.entries.delete(key);
        } else if (this.entries.size >= 256) {
            const oldest = this.entries.keys().next().value;
            if (oldest) this.entries.delete(oldest);
        }
        this.entries.set(key, { value, createdAt: nowMs, expiresAt: nowMs + ttlMs });
    }

    async getOrFetch(key, ttlMs, fetcher, nowMs = null) {
        const hasExplicitNow = Number.isFinite(nowMs);
        const checkNow = hasExplicitNow ? nowMs : Date.now();
        const cached = this.get(key, checkNow);
        if (cached !== null) return cached;
        if (this.inFlight.has(key)) {
            return this.inFlight.get(key);
        }
        const task = (async () => {
            const value = await fetcher();
            if (value !== null && value !== undefined) {
                const resolvedTtl = typeof ttlMs === "function" ? ttlMs(value) : ttlMs;
                if (Number.isFinite(resolvedTtl) && resolvedTtl > 0) {
                    this.set(key, value, resolvedTtl, hasExplicitNow ? nowMs : Date.now());
                }
            }
            return value;
        })();
        this.inFlight.set(key, task);
        try {
            return await task;
        } finally {
            if (this.inFlight.get(key) === task) {
                this.inFlight.delete(key);
            }
        }
    }

    clear() {
        this.entries.clear();
        this.inFlight.clear();
    }
}

/**
 * Pure Node.js (zero-dep) PNG 3x3 center-pixel sampler supporting color types 0, 2, 3, 4, 6.
 * Calls pixelToMmH(r, g, b, alpha) for each sampled pixel and returns the averaged mm/h rate.
 */
function samplePngCenter3x3(buf, px, py, pixelToMmH) {
    if (!Buffer.isBuffer(buf) || buf.length < 33 || typeof pixelToMmH !== "function") return 0;
    try {
        if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return 0;
        const w = buf.readUInt32BE(16);
        const h = buf.readUInt32BE(20);
        const bitDepth = buf[24];
        const colorType = buf[25];
        const interlaceMethod = buf[28];
        if (
            w <= 0 || h <= 0 || w > 1024 || h > 1024
            || bitDepth !== 8
            || interlaceMethod !== 0
            || ![0, 2, 3, 4, 6].includes(colorType)
        ) {
            return 0;
        }

        let pos = 8;
        const idats = [];
        let plte = null;
        let trns = null;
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
        let sumMmh = 0;
        let count = 0;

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
                    const pa = Math.abs(p - a);
                    const pb = Math.abs(p - b);
                    const pc = Math.abs(p - c);
                    const pr = (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
                    val = (rawB + pr) & 255;
                }
                curr[x] = val;
            }

            if (y >= minRow) {
                for (let x = minCol; x <= maxCol; x++) {
                    const off = x * bpp;
                    let r = 0;
                    let g = 0;
                    let bVal = 0;
                    let alpha = 255;
                    if (colorType === 3) {
                        const idx = curr[off];
                        alpha = trns && idx < trns.length ? trns[idx] : 255;
                        if (plte && idx * 3 + 2 < plte.length) {
                            r = plte[idx * 3];
                            g = plte[idx * 3 + 1];
                            bVal = plte[idx * 3 + 2];
                        }
                    } else if (colorType === 6) {
                        r = curr[off];
                        g = curr[off + 1];
                        bVal = curr[off + 2];
                        alpha = curr[off + 3];
                    } else if (colorType === 2) {
                        r = curr[off];
                        g = curr[off + 1];
                        bVal = curr[off + 2];
                        alpha = 255;
                    } else if (colorType === 4) {
                        r = curr[off];
                        g = r;
                        bVal = r;
                        alpha = curr[off + 1];
                    } else {
                        r = curr[off];
                        g = r;
                        bVal = r;
                        alpha = r > 0 ? 255 : 0;
                    }
                    const mmh = pixelToMmH(r, g, bVal, alpha);
                    if (Number.isFinite(mmh) && mmh > 0) {
                        sumMmh += mmh;
                    }
                    count++;
                }
            }

            if (y < maxRow) {
                const tmp = prev;
                prev = curr;
                curr = tmp;
            }
        }
        return count > 0 ? Number((sumMmh / count).toFixed(2)) : 0;
    } catch {
        return 0;
    }
}

/**
 * Builds canonical { hasPrecipitation, rainSummary, rainTimeline, stats } from live radar-sampled
 * future points (with optional areaRateMmH for rainSearchRadius nearby-only detection).
 */
function buildRadarAnalysisFromTimeline(timeline, minPrecipitation = 0.1, showIfRainWithin = 120) {
    if (!Array.isArray(timeline) || timeline.length === 0) return null;
    const thresholdMmH = Math.max(0, Number(minPrecipitation) || 0);
    const maxTriggerMin = parseFiniteNumber(showIfRainWithin, 120, 5, 120);
    const isWet = (rate) => rate > 0 && (thresholdMmH === 0 ? true : rate >= thresholdMmH);

    const firstCenterWetIdx = timeline.findIndex(pt => isWet(pt.rateMmH) && pt.mins <= maxTriggerMin);
    const firstAreaWetIdx = timeline.findIndex(pt => isWet(pt.areaRateMmH ?? pt.rateMmH) && pt.mins <= maxTriggerMin);
    const centerPeakMmH = timeline.reduce(
        (max, pt) => (pt.mins <= maxTriggerMin ? Math.max(max, pt.rateMmH) : max),
        0
    );
    const areaPeakMmH = timeline.reduce(
        (max, pt) => (pt.mins <= maxTriggerMin ? Math.max(max, pt.areaRateMmH ?? pt.rateMmH) : max),
        0
    );
    const cleanTimeline = timeline.map(pt => ({ mins: pt.mins, rateMmH: pt.rateMmH, timestampMs: pt.timestampMs }));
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

    if (firstCenterWetIdx === -1) {
        const firstAreaWet = timeline[firstAreaWetIdx];
        return {
            hasPrecipitation: true,
            rainSummary: {
                isNearbyOnly: true,
                isOngoing: firstAreaWet.mins <= 0,
                startsInMin: firstAreaWet.mins <= 0 ? 0 : Math.max(5, Math.round(firstAreaWet.mins / 5) * 5),
                durationMin: 0,
                continuesBeyondForecast: false,
                peakRateMmH: areaPeakMmH,
                firstTimestampMs: firstAreaWet.timestampMs,
                firstTimestamp: new Date(firstAreaWet.timestampMs).toISOString()
            },
            rainTimeline: cleanTimeline,
            maxHorizonMin,
            stats: { centerPeakMmH, areaPeakMmH }
        };
    }

    const firstWet = timeline[firstCenterWetIdx];
    const isOngoing = firstWet.mins <= 0;
    const startsInMin = isOngoing ? 0 : Math.max(5, Math.round(firstWet.mins / 5) * 5);

    const deltas = [];
    for (let i = 1; i < timeline.length; i++) {
        const d = Math.round(timeline[i].mins - timeline[i - 1].mins);
        if (d > 0) deltas.push(d);
    }
    deltas.sort((a, b) => a - b);
    const nominalStepMin = deltas.length > 0 ? Math.max(5, deltas[Math.floor(deltas.length / 2)]) : 10;

    let lastWetIdx = firstCenterWetIdx;
    let peakRateMmH = firstWet.rateMmH;
    for (let i = firstCenterWetIdx + 1; i < timeline.length; i++) {
        if (isWet(timeline[i].rateMmH)) {
            lastWetIdx = i;
            if (timeline[i].rateMmH > peakRateMmH) peakRateMmH = timeline[i].rateMmH;
        } else {
            break;
        }
    }

    const spanMin = Math.max(0, Math.round(timeline[lastWetIdx].mins - firstWet.mins));
    return {
        hasPrecipitation: true,
        rainSummary: {
            isNearbyOnly: false,
            isOngoing,
            startsInMin,
            durationMin: spanMin + nominalStepMin,
            continuesBeyondForecast: lastWetIdx === timeline.length - 1,
            peakRateMmH,
            firstTimestampMs: firstWet.timestampMs,
            firstTimestamp: new Date(firstWet.timestampMs).toISOString()
        },
        rainTimeline: cleanTimeline,
        maxHorizonMin,
        stats: { centerPeakMmH, areaPeakMmH }
    };
}

/**
 * Runs async tasks with bounded concurrency (preserves input order).
 */
async function mapWithConcurrency(items, concurrency, worker) {
    const limit = Math.max(1, concurrency);
    const results = new Array(items.length);
    let nextIdx = 0;

    async function runWorker() {
        while (nextIdx < items.length) {
            const current = nextIdx++;
            results[current] = await worker(items[current], current);
        }
    }

    const workers = [];
    for (let i = 0; i < Math.min(limit, items.length); i++) {
        workers.push(runWorker());
    }
    await Promise.all(workers);
    return results;
}

module.exports = {
    USER_AGENT,
    REQUEST_TIMEOUT_MS,
    MERCATOR_HALF_WORLD,
    MERCATOR_RES_Z0,
    EARTH_RADIUS,
    TILE_SIZE,
    MAX_WMS_DIM,
    MAX_RADAR_TILE_CANVAS_DIM,
    MAX_TILES_PER_FRAME,
    MAX_JSON_BYTES,
    MAX_XML_BYTES,
    MAX_IMAGE_BYTES,
    parseValidCoordinate,
    parseFiniteNumber,
    parsePixelDimension,
    lonLatToMercator,
    computeViewportSpec,
    computeVisibleTiles,
    getUsCanadaBorderLat,
    isInsideCanada,
    isInsideUsConus,
    isInsideBeneluxKnmi,
    parseIsoDurationMs,
    formatWmsTimeIso,
    parseWmsLayerDimensions,
    selectFrameTimestamps,
    getMonotonicNowMs,
    createRateLimiter,
    isPngBuffer,
    isWebpBuffer,
    isPrivateOrInternalHost,
    sanitizeHttpsUrl,
    fetchSafeBuffer,
    fetchSafeJson,
    fetchSafeText,
    fetchSafeImage,
    fetchCachedImageUrl,
    FrameCache,
    MetadataCache,
    samplePngCenter3x3,
    buildRadarAnalysisFromTimeline,
    mapWithConcurrency
};
