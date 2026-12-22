"use strict";

const crypto = require("node:crypto");
const { fetchSafeImage } = require("./http.js");

const MAX_CACHE_ENTRIES = 1800;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const DEFAULT_CACHE_TTL_MS = 45 * 60 * 1000;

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
        this.byToken.delete(token);
        this.byToken.set(token, entry);
        return `${this.routePrefix}/${token}`;
    }

    put(cacheKey, buffer, contentType = "image/png", ttlMs = this.ttlMs, nowMs = Date.now()) {
        if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
        const token = this.computeToken(cacheKey);
        if (this.byToken.has(token)) this.deleteToken(token);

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
        if (typeof token !== "string" || !/^[a-f0-9]{24}$/.test(token)) return null;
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
            if (this.isExpired(entry, nowMs)) this.deleteToken(token);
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

    if (frameCache.inFlight) frameCache.inFlight.set(cacheKey, task);
    try {
        return await task;
    } finally {
        if (frameCache.inFlight && frameCache.inFlight.get(cacheKey) === task) {
            frameCache.inFlight.delete(cacheKey);
        }
    }
}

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
        // Promote entry for true LRU eviction
        this.entries.delete(key);
        this.entries.set(key, entry);
        return entry.value;
    }

    set(key, value, ttlMs = this.defaultTtlMs, nowMs = Date.now()) {
        if (this.entries.has(key)) {
            this.entries.delete(key);
        } else if (this.entries.size >= 256) {
            for (const [k, e] of this.entries.entries()) {
                if (nowMs > e.expiresAt || (Number.isFinite(e.createdAt) && nowMs < e.createdAt - 60000)) {
                    this.entries.delete(k);
                }
            }
            if (this.entries.size >= 256) {
                const oldest = this.entries.keys().next().value;
                if (oldest) this.entries.delete(oldest);
            }
        }
        this.entries.set(key, { value, createdAt: nowMs, expiresAt: nowMs + ttlMs });
    }

    async getOrFetch(key, ttlMs, fetcher, nowMs = null) {
        const hasExplicitNow = Number.isFinite(nowMs);
        const checkNow = hasExplicitNow ? nowMs : Date.now();
        const cached = this.get(key, checkNow);
        if (cached !== null) return cached;
        if (this.inFlight.has(key)) return this.inFlight.get(key);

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
            if (this.inFlight.get(key) === task) this.inFlight.delete(key);
        }
    }

    clear() {
        this.entries.clear();
        this.inFlight.clear();
    }
}

module.exports = {
    FrameCache,
    MetadataCache,
    fetchCachedImageUrl
};
