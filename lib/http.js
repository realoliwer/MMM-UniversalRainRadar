"use strict";

const { version: MODULE_VERSION } = require("../package.json");

const USER_AGENT = `MMM-UniversalRainRadar/${MODULE_VERSION} (+https://github.com/realoliwer/MMM-UniversalRainRadar)`;
const REQUEST_TIMEOUT_MS = 15000;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_XML_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES = 1024 * 1024;

function getMonotonicNowMs() {
    if (typeof performance !== "undefined" && typeof performance.now === "function") {
        return performance.now();
    }
    return Number(process.hrtime.bigint() / 1000000n);
}

function createRateLimiter(minIntervalMs = 0) {
    let nextAvailableMs = 0;
    return function schedule(fn) {
        if (minIntervalMs <= 0) return Promise.resolve().then(fn);
        const now = getMonotonicNowMs();
        const scheduledMs = Math.max(now, nextAvailableMs);
        nextAvailableMs = scheduledMs + minIntervalMs;
        const waitMs = scheduledMs - now;
        return waitMs <= 0
            ? Promise.resolve().then(fn)
            : new Promise(resolve => setTimeout(resolve, waitMs)).then(fn);
    };
}

function isPngBuffer(buf) {
    return Buffer.isBuffer(buf)
        && buf.length >= 8
        && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
        && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a;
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

    if (
        h === "0.0.0.0" || h === "::" || h === "::0"
        || h.startsWith("169.254.")
        || /^fe[89ab][0-9a-f]:/i.test(h)
        || /^::ffff:169\.254\./i.test(h)
        || /^::ffff:0\.0\.0\.0$/i.test(h)
    ) {
        return true;
    }
    if (allowPrivateLan) return false;

    return h === "localhost"
        || h.endsWith(".localhost")
        || h.endsWith(".local")
        || h === "::1"
        || h.startsWith("127.")
        || h.startsWith("10.")
        || h.startsWith("192.168.")
        || /^172\.(1[6-9]|2\d|3[0-1])\./.test(h)
        || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)
        || /^f[cd][0-9a-f]{2}:/i.test(h)
        || /^::ffff:(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.)/i.test(h);
}

function sanitizeHttpsUrl(url, { allowPrivateLan = true } = {}) {
    if (typeof url !== "string") return null;
    const trimmed = url.trim();
    if (!/^https:\/\//i.test(trimmed)) return null;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
        if (isPrivateOrInternalHost(parsed.hostname, { allowPrivateLan })) return null;
        return parsed.toString();
    } catch {
        return null;
    }
}

async function readStreamWithLimit(body, maxBytes, label) {
    const reader = body.getReader();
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
        if (typeof reader.releaseLock === "function") reader.releaseLock();
    }
    return Buffer.concat(chunks, totalBytes);
}

async function cancelResponseBody(res) {
    try {
        if (res.body && typeof res.body.cancel === "function") await res.body.cancel();
    } catch {
        // Ignore cleanup errors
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

    if (!res.ok) {
        await cancelResponseBody(res);
        const err = new Error(`${label} status ${res.status}`);
        err.httpStatus = res.status;
        throw err;
    }

    let contentType = "";
    if (res.headers && typeof res.headers.get === "function") {
        contentType = String(res.headers.get("content-type") || "").toLowerCase();
        if (expectedContentType && contentType && !contentType.includes(expectedContentType)) {
            await cancelResponseBody(res);
            throw new Error(`${label} unexpected content-type`);
        }
        const contentLength = Number(res.headers.get("content-length"));
        if (Number.isFinite(contentLength) && contentLength > maxBytes) {
            await cancelResponseBody(res);
            throw new Error(`${label} response exceeds size limit`);
        }
    }

    let buffer;
    if (res.body && typeof res.body.getReader === "function") {
        buffer = await readStreamWithLimit(res.body, maxBytes, label);
    } else if (typeof res.arrayBuffer === "function") {
        const ab = await res.arrayBuffer();
        if (ab.byteLength > maxBytes) throw new Error(`${label} response exceeds size limit`);
        buffer = Buffer.from(ab);
    } else if (typeof res.text === "function") {
        buffer = Buffer.from(await res.text(), "utf8");
        if (buffer.length > maxBytes) throw new Error(`${label} response exceeds size limit`);
    } else if (typeof res.json === "function" && expectedContentType === "json") {
        return { json: await res.json(), contentType };
    } else {
        throw new Error(`${label} unreadable response body`);
    }

    return { buffer, contentType };
}

async function fetchSafeJson(url, maxBytes = MAX_JSON_BYTES, label = "JSON API", timeoutMs = REQUEST_TIMEOUT_MS) {
    const res = await fetchSafeBuffer(url, {
        maxBytes,
        label,
        accept: "application/json",
        expectedContentType: "json",
        timeoutMs
    });
    const data = Object.prototype.hasOwnProperty.call(res, "json")
        ? res.json
        : JSON.parse(res.buffer.toString("utf8"));
    if (data === null || typeof data !== "object") {
        throw new Error(`${label} invalid JSON payload`);
    }
    return data;
}

async function fetchSafeText(url, maxBytes = MAX_XML_BYTES, label = "XML API", timeoutMs = REQUEST_TIMEOUT_MS) {
    const { buffer } = await fetchSafeBuffer(url, {
        maxBytes,
        label,
        accept: "application/xml, text/xml, text/plain, */*",
        timeoutMs
    });
    return buffer.toString("utf8");
}

async function fetchSafeImage(url, label = "Radar Image", maxBytes = MAX_IMAGE_BYTES) {
    const { buffer, contentType } = await fetchSafeBuffer(url, {
        maxBytes,
        label,
        accept: "image/png, image/webp, image/*"
    });
    if (isPngBuffer(buffer)) return { buffer, contentType: "image/png" };
    if (isWebpBuffer(buffer)) return { buffer, contentType: "image/webp" };
    if (contentType && contentType.includes("image/")) {
        throw new Error(`${label} invalid image signature`);
    }
    throw new Error(`${label} unexpected non-image response`);
}

async function fetchWithMetaCache(metadataCache, cacheKey, ttlMs, fetcher, nowMs = null) {
    if (metadataCache && typeof metadataCache.getOrFetch === "function") {
        return metadataCache.getOrFetch(cacheKey, ttlMs, fetcher, nowMs);
    }
    const checkNow = Number.isFinite(nowMs) ? nowMs : Date.now();
    const cached = metadataCache ? metadataCache.get(cacheKey, checkNow) : null;
    if (cached !== null && cached !== undefined) return cached;
    const value = await fetcher();
    if (metadataCache && value !== null && value !== undefined) {
        const resolvedTtl = typeof ttlMs === "function" ? ttlMs(value) : ttlMs;
        if (Number.isFinite(resolvedTtl) && resolvedTtl > 0) {
            metadataCache.set(cacheKey, value, resolvedTtl, checkNow);
        }
    }
    return value;
}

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
    for (let i = 0; i < Math.min(limit, items.length); i++) workers.push(runWorker());
    await Promise.all(workers);
    return results;
}

module.exports = {
    USER_AGENT,
    REQUEST_TIMEOUT_MS,
    MAX_JSON_BYTES,
    MAX_XML_BYTES,
    MAX_IMAGE_BYTES,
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
    fetchWithMetaCache,
    mapWithConcurrency
};
