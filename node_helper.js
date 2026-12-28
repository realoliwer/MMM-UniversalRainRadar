"use strict";

const dns = require("node:dns");
if (typeof dns.setDefaultResultOrder === "function") {
    dns.setDefaultResultOrder("ipv4first");
}

const NodeHelper = require("node_helper");
const Log = require("logger");
const { version: MODULE_VERSION } = require("./package.json");
const {
    FrameCache,
    MetadataCache,
    getMonotonicNowMs,
    parseValidCoordinate,
    parseFiniteNumber,
    computeViewportSpec,
    isInsideUsConus,
    sanitizeHttpsUrl
} = require("./providers/base.js");
const { fetchOpenMeteoForecast } = require("./providers/openMeteo.js");
const { fetchExternalAlert, resolveAlertSource } = require("./providers/alerts.js");
const { resolveProvider, getProviderPublicMeta } = require("./providers/index.js");

const LOG_LEVELS = { NONE: 0, ERROR: 1, INFO: 2, DEBUG: 3 };
const RETRY_BASE_DELAY_MS = 30000;
const RETRY_MAX_DELAY_MS = 300000;
const ERROR_REMINDER_INTERVAL_MS = 60 * 60 * 1000;
const ERROR_DISPLAY_AFTER_FAILURES = 3;
const STALE_HIDE_AFTER_MS = 30 * 60 * 1000;
const VISIBLE_POLL_INTERVAL_MS = 5 * 60 * 1000;
const MAX_UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const MAX_INSTANCES = 64;
const FRAME_ROUTE_PREFIX = "/MMM-UniversalRainRadar/frame";

function sanitizeLogValue(value, maxLen = 80) {
    return String(value ?? "")
        .replace(/[\x00-\x1f\x7f]+/g, " ") // eslint-disable-line no-control-regex
        .trim()
        .slice(0, maxLen);
}

function cloneSafeConfig(payload) {
    const safe = Object.create(null);
    for (const [k, v] of Object.entries(payload)) {
        if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
        safe[k] = v;
    }
    return safe;
}

function classifyError(error) {
    if (error && typeof error.errorCode === "string") {
        return { code: error.errorCode, status: Number.isInteger(error.httpStatus) ? error.httpStatus : null };
    }
    const msg = typeof error?.message === "string" ? error.message : "";
    const causeMsg = typeof error?.cause?.message === "string" ? error.cause.message : "";
    const httpMatch = msg.match(/status (\d{3})/);
    if (httpMatch) {
        const status = Number(httpMatch[1]);
        if (status === 429) return { code: "RATE_LIMIT", status };
        return { code: "API_HTTP", status };
    }
    if (error?.name === "TimeoutError" || /timeout|aborted/i.test(msg)) {
        return { code: "TIMEOUT", status: null };
    }
    if (/redirect/i.test(msg) || /redirect/i.test(causeMsg)) {
        return { code: "INVALID_RESPONSE", status: null };
    }
    if (/fetch failed|enotfound|econnrefused|econnreset|etimedout|network/i.test(msg)) {
        return { code: "NETWORK", status: null };
    }
    if (
        error instanceof SyntaxError
        || (typeof error?.code === "string" && error.code.startsWith("Z_"))
        || /content-type|size limit|invalid json|valid json|unexpected end of json|compressed radar grid|non-image|image signature/i.test(msg)
    ) {
        return { code: "INVALID_RESPONSE", status: null };
    }
    return { code: "UNKNOWN", status: null };
}

function resetInstanceCounters(state) {
    state.retryAttempts = 0;
    state.consecutiveFailures = 0;
    state.lastErrorLogMs = 0;
    state.lastSuccessMs = 0;
    state.lastSuccessMonotonicMs = 0;
    state.lastShown = false;
    state.lastHasPrecipitation = false;
    state.activeProviderMinPollMs = VISIBLE_POLL_INTERVAL_MS;
    state.hasCheckedOnce = false;
    state.isOutOfCoverage = false;
    state.isSuspended = false;
    state.isScreenOff = false;
    state.pollDeferred = false;
    state.lastProviderId = null;
    state.lastAlertKey = null;
    state.lastGoodAnalysis = null;
    state.lastGoodAnalysisAtMs = 0;
    state.loggedNotices = new Set();
}

function formatErrorHint(errorInfo) {
    switch (errorInfo?.code) {
        case "RATE_LIMIT":
            return " (Hint: upstream rate limit reached; consider increasing updateInterval or waiting for quota reset)";
        case "TIMEOUT":
            return " (Hint: upstream server timed out; automatic retry & fallback will recover when reachable)";
        case "STALE_DATA":
            return " (Hint: verify system clock / NTP sync if this persists)";
        case "OUT_OF_COVERAGE":
            return " (Hint: set provider: \"auto\" or pick a provider covering your coordinates)";
        default:
            return "";
    }
}

module.exports = NodeHelper.create({
    start: function() {
        this.instances = new Map();
        this.frameCache = new FrameCache({ routePrefix: FRAME_ROUTE_PREFIX });
        this.metadataCache = new MetadataCache();
        this.routeRegistered = false;
        this.registerFrameRoute();
    },

    registerFrameRoute: function() {
        if (this.routeRegistered || !this.expressApp || typeof this.expressApp.get !== "function") {
            return;
        }
        this.routeRegistered = true;
        this.expressApp.get(`${FRAME_ROUTE_PREFIX}/:token`, (req, res) => {
            const token = req?.params?.token;
            const entry = this.frameCache.getByToken(token);
            if (!entry) {
                res.status(404).end();
                return;
            }
            if (typeof res.set === "function") {
                res.set("Content-Type", entry.contentType);
                res.set("Cache-Control", "private, max-age=1800, immutable");
                res.set("X-Content-Type-Options", "nosniff");
                res.set("Content-Security-Policy", "default-src 'none'; sandbox");
                res.set("Cross-Origin-Resource-Policy", "same-origin");
            }
            res.send(entry.buffer);
        });
    },

    stop: function() {
        for (const state of this.instances.values()) {
            this.clearInstanceTimers(state);
            resetInstanceCounters(state);
        }
        this.instances.clear();
        if (this.frameCache) this.frameCache.clear();
        if (this.metadataCache) this.metadataCache.clear();
    },

    getOrCreateInstance: function(instanceId = "default") {
        const key = String(instanceId || "default").slice(0, 128);
        if (!this.instances.has(key)) {
            if (this.instances.size >= MAX_INSTANCES) {
                this.log("ERROR", `[${key}] Maximum instance limit (${MAX_INSTANCES}) reached. Ignoring new instance.`);
                return null;
            }
            this.instances.set(key, {
                instanceId: key,
                instanceIndex: this.instances.size,
                config: null,
                pollTimer: null,
                pollMode: null,
                retryAttempts: 0,
                consecutiveFailures: 0,
                lastErrorLogMs: 0,
                lastSuccessMs: 0,
                lastSuccessMonotonicMs: 0,
                isCheckingWeather: false,
                configVersion: 0,
                lastShown: false,
                lastHasPrecipitation: false,
                activeProviderMinPollMs: VISIBLE_POLL_INTERVAL_MS,
                hasCheckedOnce: false,
                isOutOfCoverage: false,
                isSuspended: false,
                isScreenOff: false,
                pollDeferred: false,
                lastProviderId: null,
                lastAlertKey: null,
                lastGoodAnalysis: null,
                lastGoodAnalysisAtMs: 0,
                loggedNotices: new Set()
            });
        }
        return this.instances.get(key);
    },

    clearInstanceTimers: function(state) {
        if (!state) return;
        if (state.pollTimer) {
            clearTimeout(state.pollTimer);
            state.pollTimer = null;
        }
        state.pollMode = null;
    },

    isInstanceActive: function(state) {
        return Boolean(state && this.instances && this.instances.get(state.instanceId) === state);
    },

    isClientInactive: function(state) {
        return Boolean(state && (state.isSuspended || state.isScreenOff));
    },

    getDataAgeMs: function(state) {
        if (!state || !state.lastSuccessMs) return Infinity;
        if (state.lastSuccessMonotonicMs) {
            return Math.max(0, getMonotonicNowMs() - state.lastSuccessMonotonicMs);
        }
        const wallAge = Date.now() - state.lastSuccessMs;
        return wallAge < 0 ? Infinity : wallAge;
    },

    getRefreshThresholdMs: function(state) {
        const configuredInterval = parseFiniteNumber(state?.config?.updateInterval, 600000, 60000, MAX_UPDATE_INTERVAL_MS);
        const providerMinMs = parseFiniteNumber(state?.activeProviderMinPollMs, VISIBLE_POLL_INTERVAL_MS, 60000, MAX_UPDATE_INTERVAL_MS);
        const isVisible = Boolean(state?.lastShown || state?.config?.alwaysVisible);
        const hasPrecip = Boolean(state?.lastHasPrecipitation);
        if (isVisible && hasPrecip) {
            return Math.max(providerMinMs, Math.min(configuredInterval, VISIBLE_POLL_INTERVAL_MS));
        }
        return isVisible ? Math.max(providerMinMs, configuredInterval) : configuredInterval;
    },

    formatInstanceTag: function(instanceId) {
        if (!this.instances || this.instances.size <= 1) return "";
        const key = String(instanceId || "default");
        const rawLabel = this.instances.get(key)?.config?.locationLabel;
        const safeLabel = typeof rawLabel === "string"
            ? sanitizeLogValue(rawLabel.replace(/[[\]]+/g, " "), 40)
            : "";
        return safeLabel ? `[${safeLabel}] ` : `[${sanitizeLogValue(key, 40)}] `;
    },

    logOutageFailure: function(state, message, errorInfo = { code: "UNKNOWN", status: null }) {
        const now = Date.now();
        state.consecutiveFailures = (state.consecutiveFailures || 0) + 1;
        const tag = this.formatInstanceTag(state.instanceId);

        if (state.consecutiveFailures === 1) {
            state.lastErrorLogMs = now;
            this.log("ERROR", `${tag}${message}${formatErrorHint(errorInfo)}`, state.config);
        } else if (now - (state.lastErrorLogMs || 0) >= ERROR_REMINDER_INTERVAL_MS) {
            state.lastErrorLogMs = now;
            this.log(
                "ERROR",
                `${tag}API still unavailable (${state.consecutiveFailures} consecutive failures, latest: ${message})`,
                state.config
            );
        } else {
            this.log(
                "DEBUG",
                `${tag}API failure #${state.consecutiveFailures} (ERROR log throttled during ongoing outage): ${message}`,
                state.config
            );
        }

        if (state.consecutiveFailures >= ERROR_DISPLAY_AFTER_FAILURES) {
            const isStale = !state.lastSuccessMs || (now - state.lastSuccessMs >= STALE_HIDE_AFTER_MS);
            const errorCode = errorInfo.code || "UNKNOWN";
            const errorStatus = Number.isInteger(errorInfo.status) ? errorInfo.status : null;
            if (state.consecutiveFailures === ERROR_DISPLAY_AFTER_FAILURES) {
                const statusSuffix = errorStatus !== null ? ` (${errorStatus})` : "";
                this.log(
                    "INFO",
                    `${tag}Showing outage status notice after ${state.consecutiveFailures} consecutive failures (code=${errorCode}${statusSuffix}, stale=${isStale}).`,
                    state.config
                );
            }
            if (!state.config?.alwaysVisible && isStale && state.lastShown) {
                state.lastShown = false;
                this.log(
                    "INFO",
                    `${tag}Hiding stale radar map after prolonged API outage; switching back to hidden polling interval.`,
                    state.config
                );
            }
            this.sendSocketNotification("RADAR_ERROR", {
                instanceId: state.instanceId,
                code: errorCode,
                status: errorStatus,
                consecutiveFailures: state.consecutiveFailures,
                isStale
            });
        }
    },

    log: function(level, message, config = null) {
        const activeConfig = config || this.instances?.values().next().value?.config;
        const configuredKey = String(activeConfig?.logLevel || "ERROR").toUpperCase();
        const configLevel = Object.prototype.hasOwnProperty.call(LOG_LEVELS, configuredKey)
            ? LOG_LEVELS[configuredKey]
            : LOG_LEVELS.ERROR;
        const msgLevel = Object.prototype.hasOwnProperty.call(LOG_LEVELS, level)
            ? LOG_LEVELS[level]
            : LOG_LEVELS.INFO;

        if (msgLevel <= configLevel) {
            if (level === "ERROR") {
                Log.error(message);
            } else if (level === "DEBUG") {
                Log.info(`[DEBUG] ${message}`);
            } else {
                Log.info(message);
            }
        }
    },

    socketNotificationReceived: function(notification, payload) {
        if (notification === "CLIENT_DEBUG" && payload && typeof payload === "object" && !Array.isArray(payload)) {
            const state = this.instances.get(String(payload.instanceId || "default"));
            if (!state || !state.config || String(state.config.logLevel || "ERROR").toUpperCase() !== "DEBUG") {
                return;
            }
            if (typeof payload.message !== "string" || payload.message.length === 0) {
                return;
            }
            const safeMsg = sanitizeLogValue(payload.message, 300);
            this.log("DEBUG", `${this.formatInstanceTag(state.instanceId)}[Client] ${safeMsg}`, state.config);
            return;
        }

        if (notification === "VISIBILITY_STATE" && payload && typeof payload === "object" && !Array.isArray(payload)) {
            const state = this.instances.get(String(payload.instanceId || "default"));
            if (!state || !state.config) return;

            const prevInactive = this.isClientInactive(state);
            if (typeof payload.suspended === "boolean") {
                state.isSuspended = payload.suspended;
            }
            if (typeof payload.screenOff === "boolean") {
                state.isScreenOff = payload.screenOff;
            }
            const nextInactive = this.isClientInactive(state);
            if (prevInactive === nextInactive) return;

            const tag = this.formatInstanceTag(state.instanceId);
            if (nextInactive) {
                if (state.pollTimer) {
                    const wasImmediateOrRetry = state.pollMode === "init" || state.pollMode === "retry";
                    this.clearInstanceTimers(state);
                    if (wasImmediateOrRetry) {
                        state.pollDeferred = true;
                    }
                }
                this.log(
                    "DEBUG",
                    `${tag}[Lifecycle] Client inactive (suspended=${state.isSuspended}, screenOff=${state.isScreenOff}) -> deferring background polls until visible.`,
                    state.config
                );
            } else {
                const thresholdMs = this.getRefreshThresholdMs(state);
                const ageMs = this.getDataAgeMs(state);
                const needsRefresh = !state.hasCheckedOnce || state.pollDeferred || ageMs >= thresholdMs;
                if (needsRefresh && !state.isOutOfCoverage) {
                    const reason = !state.hasCheckedOnce ? "initial" : (state.pollDeferred ? "deferred-poll" : "stale");
                    const ageLabel = Number.isFinite(ageMs) ? `${Math.round(ageMs / 1000)}s` : "none";
                    if (state.isCheckingWeather) {
                        this.log(
                            "DEBUG",
                            `${tag}[Lifecycle] Client active again while check already in flight (reason=${reason}, age=${ageLabel}).`,
                            state.config
                        );
                    } else {
                        this.log(
                            "DEBUG",
                            `${tag}[Lifecycle] Client active again -> refreshing radar data (reason=${reason}, age=${ageLabel}).`,
                            state.config
                        );
                        this.checkWeather(state.instanceId);
                    }
                } else {
                    const ageSec = Number.isFinite(ageMs) ? Math.round(ageMs / 1000) : 0;
                    const nextDelayMs = Math.max(1000, thresholdMs - ageMs);
                    this.log(
                        "DEBUG",
                        `${tag}[Lifecycle] Client active again -> reusing cached data (age=${ageSec}s < ${Math.round(thresholdMs / 1000)}s, next poll in ${Math.round(nextDelayMs / 1000)}s).`,
                        state.config
                    );
                    this.scheduleNextPoll(state, "regular", nextDelayMs, { silentLog: true });
                }
            }
            return;
        }

        if (notification === "CONFIG" && payload && typeof payload === "object" && !Array.isArray(payload)) {
            const instanceId = payload.instanceId || "default";
            const state = this.getOrCreateInstance(instanceId);
            if (!state) return;
            state.config = cloneSafeConfig(payload);
            state.configVersion = (state.configVersion || 0) + 1;
            resetInstanceCounters(state);
            const {
                lat,
                lon,
                provider = "auto",
                zoomLevel = 9,
                minPrecipitation = 0.1,
                alwaysVisible = false
            } = state.config;
            this.log(
                "INFO",
                `${this.formatInstanceTag(state.instanceId)}Universal radar monitor v${MODULE_VERSION} started (lat=${sanitizeLogValue(lat, 20)}, lon=${sanitizeLogValue(lon, 20)}, provider=${sanitizeLogValue(provider, 32)}, zoom=${sanitizeLogValue(zoomLevel, 10)}, minPrecip=${sanitizeLogValue(minPrecipitation, 12)}mm/h, alwaysVisible=${Boolean(alwaysVisible)}).`,
                state.config
            );

            this.clearInstanceTimers(state);
            this.scheduleNextPoll(state, "init");
        }
    },

    getNextRetryDelayMs: function(stateOrAttempts = 0) {
        const attempts = typeof stateOrAttempts === "object" && stateOrAttempts !== null
            ? stateOrAttempts.retryAttempts
            : Number(stateOrAttempts) || 0;
        return Math.min(RETRY_BASE_DELAY_MS * (2 ** attempts), RETRY_MAX_DELAY_MS);
    },

    computeNextPollDelayMs: function(state, mode = "regular") {
        if (mode === "init") {
            return 400 + Math.min(4000, (state.instanceIndex || 0) * 200);
        }
        if (mode === "retry") {
            return this.getNextRetryDelayMs(state);
        }
        const baseInterval = this.getRefreshThresholdMs(state);
        const staggerMs = (state.instanceIndex || 0) > 0
            ? Math.min(18000, ((state.instanceIndex || 0) % 12) * 1500)
            : 0;
        return baseInterval + staggerMs;
    },

    scheduleNextPoll: function(state, mode = "regular", overrideDelayMs = null, { silentLog = false } = {}) {
        if (!this.isInstanceActive(state) || state.isOutOfCoverage) return;
        this.clearInstanceTimers(state);
        if (this.isClientInactive(state)) {
            if (mode === "init" || mode === "retry" || Number.isFinite(overrideDelayMs)) {
                state.pollDeferred = true;
            }
            this.log(
                "DEBUG",
                `${this.formatInstanceTag(state.instanceId)}[Lifecycle] Deferring ${mode} poll while module is inactive (suspended=${state.isSuspended}, screenOff=${state.isScreenOff}, urgent=${Boolean(state.pollDeferred)}).`,
                state.config
            );
            return;
        }
        const delayMs = Number.isFinite(overrideDelayMs) && overrideDelayMs >= 0
            ? overrideDelayMs
            : this.computeNextPollDelayMs(state, mode);
        if (mode === "retry") {
            state.retryAttempts++;
            const retryLogLevel = state.retryAttempts === 1 ? "INFO" : "DEBUG";
            this.log(
                retryLogLevel,
                `${this.formatInstanceTag(state.instanceId)}Network not ready or API unreachable. Scheduling automatic retry in ${Math.round(delayMs / 1000)} seconds...`,
                state.config
            );
        } else if (mode === "regular" && !silentLog) {
            this.log(
                "DEBUG",
                `${this.formatInstanceTag(state.instanceId)}Next poll scheduled in ${Math.round(delayMs / 1000)}s (visible=${Boolean(state.lastShown)}, precip=${Boolean(state.lastHasPrecipitation)}).`,
                state.config
            );
        }

        state.pollMode = mode;
        state.pollTimer = setTimeout(() => {
            state.pollTimer = null;
            state.pollMode = null;
            if (!this.isInstanceActive(state)) return;
            if (this.isClientInactive(state)) {
                state.pollDeferred = true;
                return;
            }
            this.checkWeather(state.instanceId);
        }, delayMs);
    },

    logNoticeOnce: function(state, key, message, level = "INFO") {
        if (!state) return;
        if (!state.loggedNotices) state.loggedNotices = new Set();
        if (state.loggedNotices.has(key)) return;
        state.loggedNotices.add(key);
        this.log(level, `${this.formatInstanceTag(state.instanceId)}${message}`, state.config);
    },

    logProviderCapabilityNotices: function(state, activeProvider, config, isChartOnly) {
        if (!state || !activeProvider || !config) return;
        const pid = activeProvider.id;

        if (!isChartOnly) {
            const reqPast = Number(config.timePast);
            if (Number.isFinite(reqPast) && Number.isFinite(activeProvider.maxPastMin) && reqPast > activeProvider.maxPastMin) {
                this.logNoticeOnce(
                    state,
                    `clamp:past:${pid}`,
                    `[${pid}] Configured timePast=${reqPast} min exceeds provider limit (max ${activeProvider.maxPastMin} min); capped to ${activeProvider.maxPastMin} min.`
                );
            }
            const reqFuture = Number(config.timeFuture);
            const hasUsHrrrExt = pid === "librewxr"
                && !sanitizeHttpsUrl(config.customApiUrl)
                && isInsideUsConus(Number(config.lat), Number(config.lon));
            const effectiveMaxFutureMin = hasUsHrrrExt ? 120 : activeProvider.maxFutureMin;
            if (Number.isFinite(reqFuture) && Number.isFinite(effectiveMaxFutureMin) && reqFuture > effectiveMaxFutureMin) {
                this.logNoticeOnce(
                    state,
                    `clamp:future:${pid}`,
                    `[${pid}] Configured timeFuture=${reqFuture} min exceeds provider forecast horizon (max ${effectiveMaxFutureMin} min); using ${effectiveMaxFutureMin} min.`
                );
            }
            const reqZoom = Number(config.zoomLevel);
            if (Number.isFinite(reqZoom) && Number.isFinite(activeProvider.maxZoom) && reqZoom > activeProvider.maxZoom) {
                this.logNoticeOnce(
                    state,
                    `clamp:zoom:${pid}`,
                    `[${pid}] Configured zoomLevel=${reqZoom} exceeds native tile maxZoom=${activeProvider.maxZoom}; radar tiles will be smoothly upscaled.`
                );
            }
            if (Number.isFinite(activeProvider.nativeStepMin) && activeProvider.nativeStepMin !== 5 && activeProvider.nativeStepMin !== 10) {
                this.logNoticeOnce(
                    state,
                    `cadence:${pid}`,
                    `[${pid}] Provider uses native ${activeProvider.nativeStepMin}-min scan intervals (max forecast +${activeProvider.maxFutureMin} min).`
                );
            }
        }

        const reqRadius = Number(config.rainSearchRadius);
        const supportsRadius = Boolean(activeProvider.nativePrecipitationData || activeProvider.id === "geosphere");
        if (Number.isFinite(reqRadius) && reqRadius > 0 && !supportsRadius) {
            this.logNoticeOnce(
                state,
                `unsupported:radius:${pid}`,
                `[${pid}] Configured rainSearchRadius=${reqRadius} km is only supported by raw-grid providers ('dwd', 'geosphere'); evaluating exact coordinates instead.`
            );
        }

        if (typeof config.customApiUrl === "string" && config.customApiUrl.trim().length > 0 && !sanitizeHttpsUrl(config.customApiUrl)) {
            this.logNoticeOnce(
                state,
                "invalid:customApiUrl",
                `Ignoring invalid customApiUrl (must be a valid https:// URL); using default public LibreWXR endpoint.`,
                "ERROR"
            );
        }
    },

    async executeHybridProvider({
        state = null,
        provider,
        fallbackProvider,
        lat,
        lon,
        config,
        nowMs,
        isChartOnly,
        logFn
    }) {
        const alwaysVisible = Boolean(config.alwaysVisible);
        const clampedShowWithin = parseFiniteNumber(config.showIfRainWithin, 120, 5, 120);
        const openMeteoTtlMs = (alwaysVisible && !isChartOnly && Boolean(provider?.hasRadarAnalysis))
            ? 25 * 60 * 1000
            : undefined;
        let openMeteoFailed = false;
        let usesOpenMeteo = !provider.nativePrecipitationData;

        const loadOpenMeteo = async (allowDryFallback) => {
            try {
                return await fetchOpenMeteoForecast(lat, lon, nowMs, config, logFn, this.metadataCache, openMeteoTtlMs);
            } catch (error) {
                openMeteoFailed = true;
                if (!allowDryFallback) throw error;
                const lastGoodAgeMs = state?.lastGoodAnalysisAtMs ? (nowMs - state.lastGoodAnalysisAtMs) : 0;
                const hasFreshLastGood = Boolean(
                    state?.lastGoodAnalysis
                    && lastGoodAgeMs >= 0
                    && lastGoodAgeMs < STALE_HIDE_AFTER_MS
                );
                logFn(
                    "INFO",
                    `[Open-Meteo] Point forecast temporarily unavailable (${error.message}); continuing with radar map because alwaysVisible=true${hasFreshLastGood ? " (keeping last valid sparkline)" : ""}.`
                );
                return hasFreshLastGood
                    ? state.lastGoodAnalysis
                    : {
                        hasPrecipitation: false,
                        rainSummary: null,
                        rainTimeline: [],
                        precipType: null,
                        stats: { centerPeakMmH: 0, areaPeakMmH: 0 }
                    };
            }
        };

        const fetchRadarWithFallback = async (precipTypeHint) => {
            const viewport = computeViewportSpec(config);
            const fetchArgs = {
                lat,
                lon,
                config,
                nowMs,
                viewport,
                precipType: precipTypeHint,
                frameCache: this.frameCache,
                metadataCache: this.metadataCache,
                log: logFn
            };
            try {
                return { activeProvider: provider, radarPayload: await provider.fetchData(fetchArgs), nativeResult: null };
            } catch (primaryErr) {
                if (!fallbackProvider) throw primaryErr;
                const errInfo = classifyError(primaryErr);
                const statusPart = errInfo.status !== null ? ` HTTP ${errInfo.status}` : "";
                logFn(
                    "INFO",
                    `[${provider.id}] Primary radar provider failed (${errInfo.code}${statusPart}: ${primaryErr.message}). Falling back to '${fallbackProvider.id}' (${fallbackProvider.name}).`
                );
                if (fallbackProvider.nativePrecipitationData) {
                    const hasExternalAlerts = Boolean(resolveAlertSource(lat, lon));
                    const fbRes = await fallbackProvider.fetchData({
                        lat,
                        lon,
                        config,
                        nowMs,
                        isChartOnly: false,
                        shouldPrefetchFull: true,
                        skipNativeAlerts: hasExternalAlerts,
                        metadataCache: this.metadataCache,
                        log: logFn
                    });
                    return {
                        activeProvider: fallbackProvider,
                        radarPayload: null,
                        nativeResult: {
                            activeProvider: fallbackProvider,
                            shouldShow: alwaysVisible || fbRes.analysis.hasPrecipitation,
                            analysis: fbRes.analysis,
                            precipType: fbRes.precipType,
                            activeAlert: fbRes.activeAlert,
                            radarPayload: fbRes.radarGrid ? Object.assign({ renderMode: "grid" }, fbRes.radarGrid) : null,
                            usesOpenMeteo: false
                        }
                    };
                }
                return { activeProvider: fallbackProvider, radarPayload: await fallbackProvider.fetchData(fetchArgs), nativeResult: null };
            }
        };

        // Fast path: when alwaysVisible=true and the radar provider natively extracts 1:1 mm/h rates covering
        // the full forecast horizon (GeoSphere, MET Norway, US LibreWXR+HRRR, or LibreWXR with showIfRainWithin <= 60m),
        // fetch radar first and skip Open-Meteo completely when dry (~85% fewer Open-Meteo requests).
        const hasUsHrrrHorizon = provider?.id === "librewxr"
            && !sanitizeHttpsUrl(config.customApiUrl)
            && isInsideUsConus(lat, lon)
            && parseFiniteNumber(config.timeFuture, 120, 0, 120) > 60;
        const expectedRadarHorizonMin = hasUsHrrrHorizon ? 120 : (Number(provider?.maxFutureMin) || 0);
        const radarFirstEligible = alwaysVisible
            && !isChartOnly
            && Boolean(provider?.hasRadarAnalysis)
            && expectedRadarHorizonMin >= clampedShowWithin - 5;

        let analysis;
        let activeProvider = provider;
        let radarPayload = null;

        if (radarFirstEligible) {
            const fetched = await fetchRadarWithFallback(null);
            if (fetched.nativeResult) return fetched.nativeResult;
            activeProvider = fetched.activeProvider;
            radarPayload = fetched.radarPayload;

            const coversFullHorizon = !hasUsHrrrHorizon || Boolean(radarPayload?.extendedByHrrr);
            if (radarPayload && radarPayload.radarAnalysis && Array.isArray(radarPayload.radarAnalysis.rainTimeline) && radarPayload.radarAnalysis.rainTimeline.length > 0 && coversFullHorizon) {
                const { radarAnalysis: ra, extendedByHrrr, ...payloadWithoutAnalysis } = radarPayload;
                let precipType = null;
                if (ra.hasPrecipitation) {
                    const om = await loadOpenMeteo(true);
                    precipType = om?.precipType || "rain";
                    usesOpenMeteo = !openMeteoFailed;
                } else {
                    usesOpenMeteo = false;
                    logFn("DEBUG", `[${activeProvider.id}] Radar-first dry -> skipped Open-Meteo request.`);
                }
                return {
                    activeProvider,
                    shouldShow: true,
                    analysis: {
                        hasPrecipitation: ra.hasPrecipitation,
                        rainSummary: ra.rainSummary,
                        rainTimeline: ra.rainTimeline,
                        precipType,
                        stats: ra.stats
                    },
                    precipType,
                    activeAlert: null,
                    radarPayload: payloadWithoutAnalysis,
                    extendedByHrrr: Boolean(extendedByHrrr),
                    openMeteoFailed,
                    usesOpenMeteo
                };
            }
            analysis = await loadOpenMeteo(true);
            usesOpenMeteo = !openMeteoFailed;
        } else {
            analysis = await loadOpenMeteo(alwaysVisible && !isChartOnly);
            const shouldShow = alwaysVisible || analysis.hasPrecipitation;
            if (shouldShow && !isChartOnly) {
                const fetched = await fetchRadarWithFallback(analysis.precipType);
                if (fetched.nativeResult) return fetched.nativeResult;
                activeProvider = fetched.activeProvider;
                radarPayload = fetched.radarPayload;
            }
        }

        // If the radar provider extracted exact live mm/h rates at the user's location (LibreWXR, MET Norway, GeoSphere),
        // align the footer sparkline & countdown directly with the radar map without mutating cached payloads.
        let effectiveAnalysis = analysis;
        let cleanRadarPayload = radarPayload;
        const extendedByHrrr = Boolean(radarPayload?.extendedByHrrr);
        if (radarPayload && radarPayload.radarAnalysis && Array.isArray(radarPayload.radarAnalysis.rainTimeline) && radarPayload.radarAnalysis.rainTimeline.length > 0) {
            const ra = radarPayload.radarAnalysis;
            cleanRadarPayload = Object.assign({}, radarPayload);
            delete cleanRadarPayload.radarAnalysis;
            delete cleanRadarPayload.extendedByHrrr;

            const radarMaxMin = Number.isFinite(ra.maxHorizonMin)
                ? ra.maxHorizonMin
                : (ra.rainTimeline[ra.rainTimeline.length - 1]?.mins ?? 0);
            const omStartsBeyondRadar = !ra.hasPrecipitation
                && Boolean(analysis.hasPrecipitation)
                && Boolean(analysis.rainSummary)
                && !analysis.rainSummary.isOngoing
                && Number(analysis.rainSummary.startsInMin) > radarMaxMin;

            if (omStartsBeyondRadar) {
                // Live radar is dry up to its horizon (e.g. +60m), but Open-Meteo expects rain later within showIfRainWithin:
                // keep uniform 15-min Open-Meteo bar spacing (so the +1h axis stays aligned) while zeroing out the dry 0..horizon slots.
                const uniformTimeline = Array.isArray(analysis.rainTimeline)
                    ? analysis.rainTimeline.map(pt => ({
                        mins: pt.mins,
                        rateMmH: Number(pt?.mins) <= radarMaxMin ? 0 : pt.rateMmH
                    }))
                    : ra.rainTimeline;
                effectiveAnalysis = {
                    hasPrecipitation: true,
                    rainSummary: analysis.rainSummary,
                    rainTimeline: uniformTimeline,
                    precipType: analysis.precipType || "rain",
                    stats: analysis.stats
                };
                logFn(
                    "INFO",
                    `[${activeProvider.id}] Live radar dry through +${radarMaxMin} min, keeping Open-Meteo forecast for upcoming rain at +${analysis.rainSummary.startsInMin} min.`
                );
            } else {
                const omPeak = analysis?.stats?.centerPeakMmH ?? 0;
                const radarPeak = ra?.stats?.centerPeakMmH ?? 0;
                if (Math.abs(radarPeak - omPeak) >= 0.5 || Boolean(ra.hasPrecipitation) !== Boolean(analysis.hasPrecipitation)) {
                    logFn(
                        "INFO",
                        `[${activeProvider.id}] Syncing footer sparkline & countdown to live radar intensity at location (radar peak ${radarPeak} mm/h vs Open-Meteo NWP ${omPeak} mm/h).`
                    );
                }
                effectiveAnalysis = {
                    hasPrecipitation: ra.hasPrecipitation,
                    rainSummary: ra.rainSummary,
                    rainTimeline: ra.rainTimeline,
                    precipType: ra.hasPrecipitation ? (analysis.precipType || "rain") : null,
                    stats: ra.stats
                };
            }
        } else if (extendedByHrrr && radarPayload) {
            cleanRadarPayload = Object.assign({}, radarPayload);
            delete cleanRadarPayload.extendedByHrrr;
        }

        return {
            activeProvider,
            shouldShow: alwaysVisible || effectiveAnalysis.hasPrecipitation,
            analysis: effectiveAnalysis,
            precipType: effectiveAnalysis.precipType,
            activeAlert: null,
            radarPayload: cleanRadarPayload,
            extendedByHrrr,
            openMeteoFailed,
            usesOpenMeteo
        };
    },

    async checkWeather(instanceId = "default") {
        const state = this.instances.get(String(instanceId || "default"));
        if (!state || !state.config || state.isCheckingWeather) {
            return;
        }

        this.clearInstanceTimers(state);
        state.isCheckingWeather = true;
        state.pollDeferred = false;
        const runVersion = state.configVersion || 0;
        const isCurrentRun = () => this.isInstanceActive(state) && (state.configVersion || 0) === runVersion;
        const config = state.config;
        const tag = this.formatInstanceTag(state.instanceId);
        const logFn = (level, msg) => this.log(level, `${tag}${msg}`, config);

        const parsedLat = parseValidCoordinate(config.lat, -85.0511, 85.0511);
        const parsedLon = parseValidCoordinate(config.lon, -180, 180);
        if (parsedLat === null || parsedLon === null) {
            this.log("ERROR", `${tag}Invalid coordinates configured (lat=${config.lat}, lon=${config.lon}).`, config);
            state.isCheckingWeather = false;
            return;
        }

        const resolved = resolveProvider(config, parsedLat, parsedLon);
        if (resolved.errorCode === "INVALID_PROVIDER") {
            state.isOutOfCoverage = true;
            this.clearInstanceTimers(state);
            this.log("ERROR", `${tag}Unknown radar provider '${sanitizeLogValue(resolved.requestedId, 40)}'. Check config.provider.`, config);
            this.sendSocketNotification("RADAR_ERROR", {
                instanceId: state.instanceId,
                code: "INVALID_RESPONSE",
                status: null,
                consecutiveFailures: 1,
                isStale: true
            });
            state.isCheckingWeather = false;
            return;
        }
        if (resolved.errorCode === "OUT_OF_COVERAGE") {
            state.isOutOfCoverage = true;
            state.lastShown = false;
            this.clearInstanceTimers(state);
            this.log(
                "ERROR",
                `${tag}Configured coordinates (lat=${parsedLat}, lon=${parsedLon}) are outside '${resolved.requestedId}' coverage. Set provider: "auto" or choose a matching provider.`,
                config
            );
            this.sendSocketNotification("RADAR_ERROR", {
                instanceId: state.instanceId,
                code: "OUT_OF_COVERAGE",
                status: null,
                consecutiveFailures: 1,
                isStale: true
            });
            state.isCheckingWeather = false;
            return;
        }

        const { provider, fallbackProvider } = resolved;
        const isChartOnly = String(config.displayMode || "map").toLowerCase() === "chartonly";
        const alwaysVisible = Boolean(config.alwaysVisible);

        const routeMode = resolved.requestedId === "auto" ? "Auto-routed" : "Manually configured";
        const fallbackNote = fallbackProvider ? `, fallback: '${fallbackProvider.id}'` : "";
        const companionNote = provider.nativePrecipitationData ? ", native grid/alerts" : ", companion: Open-Meteo";
        this.logNoticeOnce(
            state,
            `route:${provider.id}`,
            `${routeMode} (${parsedLat}, ${parsedLon}) -> '${provider.id}' (${provider.name}${fallbackNote}${companionNote}).`
        );

        try {
            this.log("DEBUG", `${tag}--- UNIVERSAL RADAR CHECK STARTED (provider=${provider.id}) ---`, config);
            const nowMs = Date.now();
            let result;

            const alertSource = resolveAlertSource(parsedLat, parsedLon);
            if (provider.nativePrecipitationData) {
                try {
                    const nativeRes = await provider.fetchData({
                        lat: parsedLat,
                        lon: parsedLon,
                        config,
                        nowMs,
                        isChartOnly,
                        shouldPrefetchFull: alwaysVisible || state.lastShown,
                        skipNativeAlerts: Boolean(alertSource),
                        metadataCache: this.metadataCache,
                        log: logFn
                    });
                    result = {
                        activeProvider: provider,
                        shouldShow: alwaysVisible || nativeRes.analysis.hasPrecipitation,
                        analysis: nativeRes.analysis,
                        precipType: nativeRes.precipType,
                        activeAlert: nativeRes.activeAlert,
                        radarPayload: nativeRes.radarGrid
                            ? Object.assign({ renderMode: "grid" }, nativeRes.radarGrid)
                            : null
                    };
                } catch (nativeErr) {
                    if (!fallbackProvider) {
                        throw nativeErr;
                    }
                    const errInfo = classifyError(nativeErr);
                    const statusPart = errInfo.status !== null ? ` HTTP ${errInfo.status}` : "";
                    logFn(
                        "INFO",
                        `[${provider.id}] Primary provider failed (${errInfo.code}${statusPart}: ${nativeErr.message}). Falling back to '${fallbackProvider.id}' (${fallbackProvider.name}).`
                    );
                    result = await this.executeHybridProvider({
                        state,
                        provider: fallbackProvider,
                        fallbackProvider: null,
                        lat: parsedLat,
                        lon: parsedLon,
                        config,
                        nowMs,
                        isChartOnly,
                        logFn
                    });
                }
            } else {
                result = await this.executeHybridProvider({
                    state,
                    provider,
                    fallbackProvider,
                    lat: parsedLat,
                    lon: parsedLon,
                    config,
                    nowMs,
                    isChartOnly,
                    logFn
                });
            }

            if (!isCurrentRun()) {
                return;
            }

            state.lastSuccessMs = Date.now();
            state.lastSuccessMonotonicMs = getMonotonicNowMs();
            if (state.consecutiveFailures > 0) {
                const failedCount = state.consecutiveFailures;
                state.consecutiveFailures = 0;
                state.lastErrorLogMs = 0;
                this.log(
                    "INFO",
                    `${tag}Radar API (${result.activeProvider.id}) recovered after ${failedCount} failed attempt${failedCount === 1 ? "" : "s"}.`,
                    config
                );
            }

            const { activeProvider, shouldShow, analysis, precipType, radarPayload, openMeteoFailed } = result;
            const usesOpenMeteo = typeof result.usesOpenMeteo === "boolean"
                ? result.usesOpenMeteo
                : !activeProvider.nativePrecipitationData;
            let activeAlert = result.activeAlert || null;
            if (!activeAlert && shouldShow && config.showAlerts !== false && alertSource) {
                activeAlert = await fetchExternalAlert(parsedLat, parsedLon, nowMs, {
                    metadataCache: this.metadataCache,
                    alertRegion: config.alertRegion || null,
                    log: logFn
                });
                if (!isCurrentRun()) {
                    return;
                }
            }
            const alertKey = activeAlert ? `${activeAlert.source || "Alert"}|${activeAlert.severity}|${activeAlert.eventEn}|${activeAlert.count || 1}` : null;
            if (alertKey !== state.lastAlertKey) {
                state.lastAlertKey = alertKey;
                if (activeAlert) {
                    const extra = (activeAlert.count || 1) > 1 ? ` (${activeAlert.count} active)` : "";
                    this.log(
                        "INFO",
                        `${tag}[Alerts/${activeAlert.source || activeProvider.id}] Active weather warning: ${activeAlert.severity} '${activeAlert.eventEn}'${extra}.`,
                        config
                    );
                } else if (state.hasCheckedOnce) {
                    this.log("INFO", `${tag}[Alerts] All active weather warnings cleared.`, config);
                }
            } else if (activeAlert) {
                this.log(
                    "DEBUG",
                    `${tag}[Alerts/${activeAlert.source || activeProvider.id}] Active warning unchanged: ${activeAlert.severity} '${activeAlert.eventEn}' (${activeAlert.count || 1} active).`,
                    config
                );
            }
            if (!openMeteoFailed && analysis && Array.isArray(analysis.rainTimeline)) {
                state.lastGoodAnalysis = analysis;
                state.lastGoodAnalysisAtMs = nowMs;
            }
            if (state.lastProviderId && state.lastProviderId !== activeProvider.id && activeProvider.id === provider.id) {
                logFn("INFO", `[${activeProvider.id}] Primary radar provider recovered; switching back from fallback '${state.lastProviderId}'.`);
            }
            this.logProviderCapabilityNotices(state, activeProvider, config, isChartOnly);

            const providerChanged = state.lastProviderId !== activeProvider.id;
            const visibilityChanged = !state.hasCheckedOnce || shouldShow !== state.lastShown || providerChanged;
            const statusLogLevel = visibilityChanged ? "INFO" : "DEBUG";
            const frameCount = radarPayload?.frames?.length ?? 0;

            // Align the footer sparkline horizon to the active radar's actual forecast horizon (e.g. 60m for LibreWXR/JMA, 75m for ECCC, 120m for DWD/KNMI/MET Norway)
            const reqFutureCap = parseFiniteNumber(config.timeFuture, 120, 15, 120);
            const providerDefaultHorizon = !isChartOnly && Number.isFinite(activeProvider.maxFutureMin) && activeProvider.maxFutureMin > 0
                ? Math.max(30, Math.min(120, Math.ceil(activeProvider.maxFutureMin / 15) * 15))
                : 120;
            let forecastHorizonMin = Math.min(reqFutureCap, providerDefaultHorizon);
            if (!isChartOnly && radarPayload && Array.isArray(radarPayload.frames) && radarPayload.frames.length > 0) {
                const maxFutureMin = radarPayload.frames.reduce((max, f) => {
                    const m = Number(f?.mins);
                    return Number.isFinite(m) && m > max ? m : max;
                }, 0);
                if (maxFutureMin > 0) {
                    const cappedMaxFuture = Math.min(reqFutureCap, maxFutureMin);
                    forecastHorizonMin = Math.max(30, Math.min(120, Math.ceil(cappedMaxFuture / 15) * 15));
                }
            }
            let alignedTimeline = Array.isArray(analysis.rainTimeline)
                ? analysis.rainTimeline.filter(pt => Number(pt?.mins) <= forecastHorizonMin)
                : [];
            // Avoid contradiction where header countdown announces upcoming rain beyond a shorter radar horizon
            // (e.g. JMA +60m) while the trimmed sparkline cuts off before startsInMin or claims "No precipitation expected"
            if (analysis.hasPrecipitation && Array.isArray(analysis.rainTimeline) && alignedTimeline.length < analysis.rainTimeline.length) {
                const startsBeyondHorizon = Boolean(
                    analysis.rainSummary
                    && !analysis.rainSummary.isNearbyOnly
                    && !analysis.rainSummary.isOngoing
                    && Number(analysis.rainSummary.startsInMin) > forecastHorizonMin
                );
                const hasWetInAligned = alignedTimeline.some(pt => Number(pt?.rateMmH) > 0);
                if (startsBeyondHorizon || (!hasWetInAligned && analysis.rainTimeline.some(pt => Number(pt?.rateMmH) > 0))) {
                    forecastHorizonMin = 120;
                    alignedTimeline = analysis.rainTimeline;
                }
            }

            if (analysis.hasPrecipitation) {
                const { isNearbyOnly, isOngoing, startsInMin, durationMin, continuesBeyondForecast, peakRateMmH } = analysis.rainSummary;
                const durPrefix = continuesBeyondForecast ? ">" : "~";
                const timingInfo = isNearbyOnly
                    ? "nearby"
                    : (isOngoing ? `ongoing (${durPrefix}${durationMin} min)` : `in ~${startsInMin} min (${durPrefix}${durationMin} min)`);
                this.log(
                    statusLogLevel,
                    `${tag}[${activeProvider.id}] Precipitation detected (${precipType}, ${timingInfo}, peak ${peakRateMmH} mm/h, frames=${frameCount}). Radar shown.`,
                    config
                );
            } else if (!alwaysVisible) {
                const peakMmH = analysis?.stats?.areaPeakMmH ?? analysis?.stats?.centerPeakMmH ?? 0;
                const minP = config.minPrecipitation ?? 0.1;
                this.log(
                    statusLogLevel,
                    `${tag}[${activeProvider.id}] No precipitation expected within ${config.showIfRainWithin ?? 120} min (peak ${peakMmH} mm/h < minPrecipitation ${minP} mm/h). Radar hidden.`,
                    config
                );
            } else {
                this.log(
                    statusLogLevel,
                    `${tag}[${activeProvider.id}] No precipitation detected, keeping radar visible (alwaysVisible=true, frames=${frameCount}).`,
                    config
                );
            }

            state.hasCheckedOnce = true;
            state.lastProviderId = activeProvider.id;
            state.lastShown = shouldShow;
            state.lastHasPrecipitation = Boolean(analysis.hasPrecipitation);
            state.activeProviderMinPollMs = parseFiniteNumber(
                activeProvider.minVisiblePollIntervalMs,
                VISIBLE_POLL_INTERVAL_MS,
                60000,
                MAX_UPDATE_INTERVAL_MS
            );
            state.retryAttempts = 0;
            const wantsUsHrrrRecovery = !isChartOnly
                && activeProvider.id === "librewxr"
                && !result.extendedByHrrr
                && !sanitizeHttpsUrl(config.customApiUrl)
                && isInsideUsConus(parsedLat, parsedLon)
                && parseFiniteNumber(config.timeFuture, 120, 0, 120) > 60;
            const recoveryDelayMs = wantsUsHrrrRecovery
                ? 90 * 1000 + ((state.instanceIndex || 0) % 12) * 1500
                : null;
            if (wantsUsHrrrRecovery) {
                this.log("DEBUG", `${tag}[librewxr] US 2h HRRR extension temporarily unavailable; scheduling fast recovery check in ${Math.round(recoveryDelayMs / 1000)}s.`, config);
            }
            this.scheduleNextPoll(state, "regular", recoveryDelayMs);
            this.sendSocketNotification("SHOW_RADAR", {
                instanceId: state.instanceId,
                show: shouldShow,
                providerMeta: getProviderPublicMeta(
                    activeProvider,
                    usesOpenMeteo,
                    Boolean(alertSource),
                    result.extendedByHrrr ? { attribution: "LibreWXR & IEM/NOAA HRRR" } : null
                ),
                forecastHorizonMin,
                precipType,
                activeAlert,
                rainSummary: analysis.rainSummary,
                rainTimeline: alignedTimeline,
                radarPayload: shouldShow ? radarPayload : null
            });
        } catch (error) {
            if (!isCurrentRun()) {
                return;
            }
            this.logOutageFailure(state, `Radar check failed (${provider.id}): ${error.message}`, classifyError(error));
            this.scheduleNextPoll(state, "retry");
        } finally {
            state.isCheckingWeather = false;
            if (
                this.isInstanceActive(state)
                && (state.configVersion || 0) !== runVersion
                && !this.isClientInactive(state)
                && state.pollMode !== "init"
            ) {
                this.checkWeather(state.instanceId);
            }
        }
    }
});
