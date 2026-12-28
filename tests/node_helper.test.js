"use strict";

const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const zlib = require("node:zlib");

const helperPath = path.resolve(__dirname, "..", "node_helper.js");

const TINY_PNG = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
]);

function loadFreshHelper() {
    const notifications = [];
    const logs = [];
    const routes = new Map();
    const origLoad = Module._load;

    Module._load = function(request, parent, isMain) {
        if (request === "node_helper") {
            return {
                create(def) {
                    return Object.assign({
                        name: "MMM-UniversalRainRadar",
                        expressApp: {
                            get(routePath, handler) {
                                routes.set(routePath, handler);
                            }
                        },
                        sendSocketNotification(notification, payload) {
                            notifications.push({ notification, payload });
                        }
                    }, def);
                }
            };
        }
        if (request === "logger") {
            return {
                info: (msg) => logs.push(["INFO", msg]),
                warn: (msg) => logs.push(["WARN", msg]),
                debug: (msg) => logs.push(["DEBUG", msg]),
                error: (msg) => logs.push(["ERROR", msg])
            };
        }
        return origLoad.call(this, request, parent, isMain);
    };

    try {
        delete require.cache[helperPath];
        const helper = require(helperPath);
        helper.start();
        return { helper, notifications, logs, routes };
    } finally {
        Module._load = origLoad;
    }
}

function encodeCompressedGrid(grid2d) {
    const rows = grid2d.length;
    const cols = grid2d[0].length;
    const buf = Buffer.alloc(rows * cols * 2);
    let idx = 0;
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            buf.writeUInt16LE(grid2d[r][c], idx * 2);
            idx++;
        }
    }
    return zlib.deflateSync(buf).toString("base64");
}

describe("node_helper.js", () => {
    let origFetch;
    let helper;
    let notifications;
    let logs;
    let routes;

    beforeEach(() => {
        origFetch = global.fetch;
        ({ helper, notifications, logs, routes } = loadFreshHelper());
    });

    afterEach(() => {
        helper.stop();
        global.fetch = origFetch;
    });

    it("serves cached frame buffers on Express route and returns 404 for unknown/invalid tokens", () => {
        const handler = routes.get("/MMM-UniversalRainRadar/frame/:token");
        assert.equal(typeof handler, "function");

        const url = helper.frameCache.put("test-key", TINY_PNG, "image/png");
        const token = url.split("/").pop();

        const resHeaders = {};
        let sentBody = null;
        let endedStatus = null;
        handler(
            { params: { token } },
            {
                set(k, v) { resHeaders[k] = v; },
                send(b) { sentBody = b; },
                status(code) { endedStatus = code; return { end() {} }; }
            }
        );
        assert.equal(resHeaders["Content-Type"], "image/png");
        assert.equal(resHeaders["X-Content-Type-Options"], "nosniff");
        assert.equal(resHeaders["Content-Security-Policy"], "default-src 'none'; sandbox");
        assert.equal(resHeaders["Cross-Origin-Resource-Policy"], "same-origin");
        assert.deepEqual(sentBody, TINY_PNG);
        assert.equal(endedStatus, null);

        // Unknown / malicious token -> 404
        let badStatus = null;
        handler(
            { params: { token: "../../secret" } },
            {
                status(code) { badStatus = code; return { end() {} }; }
            }
        );
        assert.equal(badStatus, 404);
    });

    it("runs native DWD path for Hamburg without calling Open-Meteo", async () => {
        const nowMs = Math.floor(Date.now() / (5 * 60000)) * (5 * 60000);
        const calledUrls = [];
        const grid = [[0, 0, 0], [0, 10, 0], [0, 0, 0]];
        const b64 = encodeCompressedGrid(grid);

        global.fetch = async (url) => {
            const s = String(url);
            calledUrls.push(s);
            if (s.includes("/radar")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({
                        bbox: [303, 542, 305, 544],
                        latlon_position: { x: 1, y: 1 },
                        radar: [
                            { timestamp: new Date(nowMs).toISOString(), precipitation_5: b64 },
                            { timestamp: new Date(nowMs + 5 * 60000).toISOString(), precipitation_5: b64 }
                        ]
                    })
                };
            }
            if (s.includes("/weather")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({ weather: [{ timestamp: new Date(nowMs).toISOString(), condition: "rain" }] })
                };
            }
            if (s.includes("/alerts")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({ alerts: [] })
                };
            }
            throw new Error(`Unexpected URL: ${s}`);
        };

        const state = helper.getOrCreateInstance("hamburg");
        state.config = { instanceId: "hamburg", lat: 53.5511, lon: 9.9937, provider: "auto", alwaysVisible: false, logLevel: "INFO" };
        await helper.checkWeather("hamburg");

        assert.ok(!calledUrls.some(u => u.includes("open-meteo")), "DWD must not call Open-Meteo");
        const msg = notifications.find(n => n.notification === "SHOW_RADAR");
        assert.ok(msg);
        assert.equal(msg.payload.show, true);
        assert.equal(msg.payload.providerMeta.id, "dwd");
        assert.equal(msg.payload.providerMeta.usesOpenMeteo, false);
        assert.equal(msg.payload.radarPayload.renderMode, "grid");
    });

    it("hides radar on dry Open-Meteo forecast without fetching WMS/tile frames when alwaysVisible is false", async () => {
        const nowMs = Math.floor(Date.now() / (15 * 60000)) * (15 * 60000);
        const calledUrls = [];

        global.fetch = async (url) => {
            const s = String(url);
            calledUrls.push(s);
            if (s.includes("open-meteo")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({
                        minutely_15: {
                            time: [0, 15, 30, 45].map(m => new Date(nowMs + m * 60000).toISOString().slice(0, 16)),
                            precipitation: [0, 0, 0, 0],
                            rain: [0, 0, 0, 0],
                            snowfall: [0, 0, 0, 0],
                            weather_code: [1, 1, 1, 1]
                        }
                    })
                };
            }
            throw new Error(`Should not fetch radar tiles when dry & alwaysVisible=false: ${s}`);
        };

        const state = helper.getOrCreateInstance("tokyo_dry");
        state.config = { instanceId: "tokyo_dry", lat: 35.6895, lon: 139.6917, provider: "auto", alwaysVisible: false, logLevel: "INFO" };
        await helper.checkWeather("tokyo_dry");

        assert.equal(calledUrls.length, 1);
        const msg = notifications.find(n => n.notification === "SHOW_RADAR");
        assert.ok(msg);
        assert.equal(msg.payload.show, false);
        assert.equal(msg.payload.providerMeta.id, "jma");
        assert.equal(msg.payload.providerMeta.usesOpenMeteo, true);
    });

    it("falls back automatically from librewxr to metno-global when LibreWXR fails in auto mode", async () => {
        const nowMs = Math.floor(Date.now() / (15 * 60000)) * (15 * 60000);
        global.fetch = async (url) => {
            const s = String(url);
            if (s.includes("open-meteo")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({
                        minutely_15: {
                            time: [0, 15, 30, 45].map(m => new Date(nowMs + m * 60000).toISOString().slice(0, 16)),
                            precipitation: [0.5, 0.5, 0, 0],
                            rain: [0.5, 0.5, 0, 0],
                            snowfall: [0, 0, 0, 0],
                            weather_code: [61, 61, 3, 3]
                        }
                    })
                };
            }
            if (s.includes("librewxr")) {
                return { ok: false, status: 503, headers: new Headers() };
            }
            if (s.includes("precipitation-amount/available.json")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({
                        maxzoom: 5,
                        times: [
                            { time: new Date(nowMs).toISOString(), tiles: { png: "https://tiles.yr.no/global/t0/{z}/{x}/{y}.png" } },
                            { time: new Date(nowMs + 3600000).toISOString(), tiles: { png: "https://tiles.yr.no/global/t1/{z}/{x}/{y}.png" } }
                        ]
                    })
                };
            }
            return { ok: true, status: 200, headers: new Headers({ "content-type": "image/png" }), arrayBuffer: async () => TINY_PNG };
        };

        const state = helper.getOrCreateInstance("sydney");
        state.config = { instanceId: "sydney", lat: -33.8688, lon: 151.2093, provider: "auto", alwaysVisible: false, logLevel: "INFO" };
        await helper.checkWeather("sydney");

        const msg = notifications.find(n => n.notification === "SHOW_RADAR");
        assert.ok(msg);
        assert.equal(msg.payload.show, true);
        assert.equal(msg.payload.providerMeta.id, "metno-global");
        assert.equal(msg.payload.radarPayload.tilePixelMode, "yr-chroma");
    });

    it("rejects out-of-coverage manual provider immediately and sanitizes CLIENT_DEBUG", async () => {
        const state = helper.getOrCreateInstance("bad_cov");
        state.config = { instanceId: "bad_cov", lat: 53.5511, lon: 9.9937, provider: "jma", logLevel: "DEBUG" };
        await helper.checkWeather("bad_cov");

        const err = notifications.find(n => n.notification === "RADAR_ERROR");
        assert.ok(err);
        assert.equal(err.payload.code, "OUT_OF_COVERAGE");

        logs.length = 0;
        helper.socketNotificationReceived("CLIENT_DEBUG", { instanceId: "bad_cov", message: "line1\n\x1b[31mline2" });
        assert.ok(logs.some(([lvl, m]) => lvl === "INFO" && m.includes("[Client] line1") && !m.includes("\x1b") && !m.includes("\n")));
    });

    it("logs clear one-time diagnostic notices when config options are clamped or unsupported by the active provider", () => {
        const state = helper.getOrCreateInstance("diag_test");
        state.config = {
            instanceId: "diag_test",
            timePast: 90,
            timeFuture: 120,
            zoomLevel: 10,
            rainSearchRadius: 15,
            customApiUrl: "http://insecure.local/maps.json",
            logLevel: "INFO"
        };
        const fakeProvider = {
            id: "jma",
            maxPastMin: 60,
            maxFutureMin: 60,
            maxZoom: 9,
            nativeStepMin: 5,
            nativePrecipitationData: false
        };

        logs.length = 0;
        helper.logProviderCapabilityNotices(state, fakeProvider, state.config, false);
        const firstCount = logs.length;
        assert.ok(logs.some(([, m]) => m.includes("timePast=90") && m.includes("max 60 min")));
        assert.ok(logs.some(([, m]) => m.includes("timeFuture=120") && m.includes("max 60 min")));
        assert.ok(logs.some(([, m]) => m.includes("zoomLevel=10") && m.includes("maxZoom=9")));
        assert.ok(logs.some(([, m]) => m.includes("rainSearchRadius=15")));
        assert.ok(logs.some(([lvl, m]) => lvl === "ERROR" && m.includes("customApiUrl")));

        // Subsequent polls must NOT duplicate the same one-time notices
        helper.logProviderCapabilityNotices(state, fakeProvider, state.config, false);
        assert.equal(logs.length, firstCount);
    });

    it("preserves last valid Open-Meteo sparkline when a transient 429 occurs on an alwaysVisible map", async () => {
        const nowMs = Math.floor(Date.now() / (15 * 60000)) * (15 * 60000);
        global.fetch = async (url) => {
            const s = String(url);
            if (s.includes("open-meteo")) {
                return { ok: false, status: 429, headers: new Headers() };
            }
            if (s.includes("precipitation-amount/available.json")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({
                        maxzoom: 5,
                        times: [
                            { time: new Date(nowMs).toISOString(), tiles: { png: "https://tiles.yr.no/global/t0/{z}/{x}/{y}.png" } },
                            { time: new Date(nowMs + 3600000).toISOString(), tiles: { png: "https://tiles.yr.no/global/t1/{z}/{x}/{y}.png" } }
                        ]
                    })
                };
            }
            return { ok: true, status: 200, headers: new Headers({ "content-type": "image/png" }), arrayBuffer: async () => TINY_PNG };
        };

        const state = helper.getOrCreateInstance("om_429");
        state.config = { instanceId: "om_429", lat: -33.8688, lon: 151.2093, provider: "metno-global", alwaysVisible: true, logLevel: "INFO" };
        state.lastGoodAnalysis = {
            hasPrecipitation: true,
            rainSummary: { isNearbyOnly: false, isOngoing: true, startsInMin: 0, durationMin: 45, continuesBeyondForecast: false, peakRateMmH: 2.0 },
            rainTimeline: [{ mins: 0, rateMmH: 2.0 }, { mins: 15, rateMmH: 1.5 }],
            precipType: "rain",
            stats: { centerPeakMmH: 2.0, areaPeakMmH: 2.0 }
        };

        await helper.checkWeather("om_429");
        const msg = notifications.find(n => n.notification === "SHOW_RADAR");
        assert.ok(msg);
        assert.equal(msg.payload.show, true);
        assert.equal(msg.payload.rainTimeline.length, 2);
        assert.equal(msg.payload.rainSummary.durationMin, 45);
    });

    it("defers background polls while suspended (MMM-pages) and reuses fresh cache or refreshes stale data on resume", async () => {
        let fetchCount = 0;
        const nowMs = Math.floor(Date.now() / (15 * 60000)) * (15 * 60000);
        global.fetch = async (url) => {
            fetchCount++;
            const s = String(url);
            if (s.includes("open-meteo")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({
                        minutely_15: {
                            time: [0, 15].map(m => new Date(nowMs + m * 60000).toISOString().slice(0, 16)),
                            precipitation: [0, 0],
                            rain: [0, 0],
                            snowfall: [0, 0],
                            weather_code: [1, 1]
                        }
                    })
                };
            }
            throw new Error(`Unexpected URL: ${s}`);
        };

        const state = helper.getOrCreateInstance("page2_inst");
        state.config = { instanceId: "page2_inst", lat: 35.6895, lon: 139.6917, provider: "auto", alwaysVisible: false, updateInterval: 600000, logLevel: "DEBUG" };
        await helper.checkWeather("page2_inst");
        assert.equal(fetchCount, 1);

        // Suspend module (page rotated away)
        helper.socketNotificationReceived("VISIBILITY_STATE", { instanceId: "page2_inst", suspended: true, screenOff: false });
        assert.equal(state.isSuspended, true);
        assert.equal(helper.isClientInactive(state), true);

        // Resume quickly while data is still fresh -> must NOT refetch
        helper.socketNotificationReceived("VISIBILITY_STATE", { instanceId: "page2_inst", suspended: false, screenOff: false });
        assert.equal(fetchCount, 1, "Fresh data must be reused without refetching on rapid page rotation");

        // Regular poll scheduled while already suspended (e.g., checkWeather finishing after page switched away)
        // must NOT mark pollDeferred=true and trigger an unnecessary refetch on quick resume
        helper.socketNotificationReceived("VISIBILITY_STATE", { instanceId: "page2_inst", suspended: true, screenOff: false });
        helper.scheduleNextPoll(state, "regular");
        assert.equal(state.pollDeferred, false, "Scheduling a future regular poll while suspended must not force immediate refetch on resume");
        helper.socketNotificationReceived("VISIBILITY_STATE", { instanceId: "page2_inst", suspended: false, screenOff: false });
        assert.equal(fetchCount, 1, "Quick resume after deferred regular scheduling must reuse fresh data");

        // Suspend again, simulate deferred poll while hidden (and expired metadata cache), then resume -> must refresh immediately
        helper.socketNotificationReceived("VISIBILITY_STATE", { instanceId: "page2_inst", suspended: true, screenOff: false });
        state.pollDeferred = true;
        helper.metadataCache.clear();
        const prevNotifCount = notifications.length;
        helper.socketNotificationReceived("VISIBILITY_STATE", { instanceId: "page2_inst", suspended: false, screenOff: false });
        await new Promise(resolve => setTimeout(resolve, 420));
        assert.equal(fetchCount, 2, "Deferred poll must execute immediately when page becomes visible again");
        assert.equal(notifications.length, prevNotifCount + 1, "Deferred refresh must emit updated SHOW_RADAR");
    });

    it("keeps full 2h sparkline horizon when upcoming rain occurs beyond a shorter radar horizon (e.g. JMA +60m vs rain at +90m)", async () => {
        const nowMs = Math.floor(Date.now() / (15 * 60000)) * (15 * 60000);
        const pad2 = n => String(n).padStart(2, "0");
        const toJma = (ms) => {
            const d = new Date(ms);
            return `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}00`;
        };

        global.fetch = async (url) => {
            const s = String(url);
            if (s.includes("open-meteo")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({
                        minutely_15: {
                            time: [0, 15, 30, 45, 60, 75, 90, 105, 120].map(m => new Date(nowMs + m * 60000).toISOString().slice(0, 16)),
                            precipitation: [0, 0, 0, 0, 0, 0, 1.0, 1.0, 0],
                            rain: [0, 0, 0, 0, 0, 0, 1.0, 1.0, 0],
                            snowfall: [0, 0, 0, 0, 0, 0, 0, 0, 0],
                            weather_code: [1, 1, 1, 1, 1, 1, 61, 61, 1]
                        }
                    })
                };
            }
            if (s.includes("targetTimes_N1.json")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => [{ basetime: toJma(nowMs), validtime: toJma(nowMs) }]
                };
            }
            if (s.includes("targetTimes_N2.json")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => [{ basetime: toJma(nowMs), validtime: toJma(nowMs + 60 * 60000) }]
                };
            }
            return { ok: true, status: 200, headers: new Headers({ "content-type": "image/png" }), arrayBuffer: async () => TINY_PNG };
        };

        const state = helper.getOrCreateInstance("jma_horizon");
        state.config = { instanceId: "jma_horizon", lat: 35.6895, lon: 139.6917, provider: "jma", alwaysVisible: true, logLevel: "INFO" };
        await helper.checkWeather("jma_horizon");

        const msg = notifications.find(n => n.notification === "SHOW_RADAR");
        assert.ok(msg);
        assert.equal(msg.payload.forecastHorizonMin, 120, "Must expand sparkline to 120m so header countdown and footer chart agree");
        assert.ok(msg.payload.rainTimeline.some(pt => pt.rateMmH > 0), "Sparkline must include the upcoming rain bar at +90m");
    });

    it("preserves upcoming beyond-horizon Open-Meteo rain for Auto-Hide and does not mutate cached radarPayload.radarAnalysis", async () => {
        const nowMs = Date.parse("2026-12-22T06:00:00Z");
        global.fetch = async (url) => {
            const s = String(url);
            if (s.includes("open-meteo")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({
                        minutely_15: {
                            time: [0, 15, 30, 45, 60, 75, 90, 105, 120].map(m => new Date(nowMs + m * 60000).toISOString().slice(0, 16)),
                            precipitation: [0, 0, 0, 0, 0, 0, 1.5, 1.5, 0],
                            rain: [0, 0, 0, 0, 0, 0, 1.5, 1.5, 0],
                            snowfall: [0, 0, 0, 0, 0, 0, 0, 0, 0],
                            weather_code: [1, 1, 1, 1, 1, 1, 63, 63, 1]
                        }
                    })
                };
            }
            throw new Error(`Unexpected URL: ${s}`);
        };

        const cachedPayload = {
            renderMode: "tiles",
            radarAnalysis: {
                hasPrecipitation: false,
                rainSummary: null,
                maxHorizonMin: 60,
                rainTimeline: [
                    { mins: 0, rateMmH: 0, timestampMs: nowMs },
                    { mins: 30, rateMmH: 0, timestampMs: nowMs + 30 * 60000 },
                    { mins: 60, rateMmH: 0, timestampMs: nowMs + 60 * 60000 }
                ],
                stats: { centerPeakMmH: 0, areaPeakMmH: 0 }
            },
            frames: [{ timestamp: new Date(nowMs).toISOString(), mins: 0, tiles: [] }]
        };
        const fakeProvider = {
            id: "librewxr",
            name: "LibreWXR",
            nativePrecipitationData: false,
            fetchData: async () => cachedPayload
        };

        const res = await helper.executeHybridProvider({
            provider: fakeProvider,
            fallbackProvider: null,
            lat: 51.5074,
            lon: -0.1278,
            config: { alwaysVisible: false, showIfRainWithin: 120, minPrecipitation: 0.1 },
            nowMs,
            isChartOnly: false,
            logFn: () => {}
        });

        assert.equal(res.shouldShow, true, "Must stay visible for upcoming rain at +90m beyond +60m radar horizon");
        assert.equal(res.analysis.rainSummary.startsInMin, 90);
        assert.deepEqual(
            res.analysis.rainTimeline.map(pt => pt.mins),
            [0, 15, 30, 45, 60, 75, 90, 105, 120],
            "Merged beyond-horizon timeline must keep uniform 15-min bar spacing"
        );
        assert.equal(res.analysis.rainTimeline.find(pt => pt.mins === 60).rateMmH, 0);
        assert.ok(res.analysis.rainTimeline.some(pt => pt.mins === 90 && pt.rateMmH > 0), "Merged timeline must include +90m rain");
        assert.ok(cachedPayload.radarAnalysis, "Cached provider payload must NOT be mutated by executeHybridProvider");
        assert.equal(res.radarPayload.radarAnalysis, undefined, "Client-bound payload must strip internal radarAnalysis");

        // Monotonic / backward clock jump safety in getDataAgeMs
        assert.equal(helper.getDataAgeMs({ lastSuccessMs: Date.now() + 600000, lastSuccessMonotonicMs: 0 }), Infinity);
    });

    it("optimizes poll cadence per provider & precipitation state and caches DWD weather/alerts across consecutive polls", async () => {
        // 1) Dry alwaysVisible map respects configured 10-min updateInterval instead of forcing 5-min polling
        const dryState = helper.getOrCreateInstance("cadence_dry");
        dryState.config = { instanceId: "cadence_dry", updateInterval: 600000, alwaysVisible: true };
        dryState.lastShown = true;
        dryState.lastHasPrecipitation = false;
        dryState.activeProviderMinPollMs = 5 * 60 * 1000;
        assert.equal(helper.getRefreshThresholdMs(dryState), 600000, "Dry alwaysVisible map should respect 10-min updateInterval");

        // 2) Active precipitation switches DWD to 5-min fast tracking, while GeoSphere stays at its native 15-min cadence
        dryState.lastHasPrecipitation = true;
        assert.equal(helper.getRefreshThresholdMs(dryState), 300000, "Active rain on DWD should switch to 5-min fast updates");
        dryState.activeProviderMinPollMs = 15 * 60 * 1000;
        assert.equal(helper.getRefreshThresholdMs(dryState), 900000, "GeoSphere must never poll faster than its 15-min INCA cadence");
        dryState.activeProviderMinPollMs = 10 * 60 * 1000;
        assert.equal(helper.getRefreshThresholdMs(dryState), 600000, "KNMI/LibreWXR must honor 10-min minimum visible cadence");

        // 3) DWD caches /weather and /alerts (including empty alert responses) across consecutive polls
        const nowMs = Math.floor(Date.now() / (5 * 60000)) * (5 * 60000);
        const grid = [[0, 0, 0], [0, 12, 0], [0, 0, 0]];
        const b64 = encodeCompressedGrid(grid);
        let radarCalls = 0;
        let weatherCalls = 0;
        let alertCalls = 0;

        global.fetch = async (url) => {
            const s = String(url);
            if (s.includes("/radar")) {
                radarCalls++;
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({
                        bbox: [303, 542, 305, 544],
                        latlon_position: { x: 1, y: 1 },
                        radar: [
                            { timestamp: new Date(nowMs).toISOString(), precipitation_5: b64 },
                            { timestamp: new Date(nowMs + 5 * 60000).toISOString(), precipitation_5: b64 }
                        ]
                    })
                };
            }
            if (s.includes("/weather")) {
                weatherCalls++;
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({ weather: [{ timestamp: new Date(nowMs).toISOString(), condition: "rain" }] })
                };
            }
            if (s.includes("/alerts")) {
                alertCalls++;
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({ alerts: [] })
                };
            }
            throw new Error(`Unexpected URL: ${s}`);
        };

        const dwdState = helper.getOrCreateInstance("dwd_cache");
        dwdState.config = { instanceId: "dwd_cache", lat: 53.5511, lon: 9.9937, provider: "dwd", alwaysVisible: true, logLevel: "INFO" };
        await helper.checkWeather("dwd_cache");
        await helper.checkWeather("dwd_cache");

        assert.equal(radarCalls, 1, "Identical 5-min DWD radar slot must reuse short radar cache");
        assert.equal(weatherCalls, 1, "DWD /weather must be cached across consecutive polls");
        assert.equal(alertCalls, 1, "DWD /alerts (even empty) must be cached across consecutive polls");
    });

    it("attaches official NOAA/NWS severe weather alert badges for US locations in node_helper", async () => {
        const nowMs = Math.floor(Date.now() / (15 * 60000)) * (15 * 60000);
        let nwsCalls = 0;

        global.fetch = async (url) => {
            const s = String(url);
            if (s.includes("open-meteo")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({
                        minutely_15: {
                            time: [0, 15, 30, 45].map(m => new Date(nowMs + m * 60000).toISOString().slice(0, 16)),
                            precipitation: [0, 0, 0, 0],
                            rain: [0, 0, 0, 0],
                            snowfall: [0, 0, 0, 0],
                            weather_code: [1, 1, 1, 1]
                        }
                    })
                };
            }
            if (s.includes("api.weather.gov/alerts/active")) {
                nwsCalls++;
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/geo+json" }),
                    json: async () => ({
                        features: [{
                            properties: {
                                status: "Actual",
                                event: "Flood Watch",
                                severity: "Severe",
                                onset: new Date(nowMs).toISOString(),
                                expires: new Date(nowMs + 4 * 3600000).toISOString()
                            }
                        }]
                    })
                };
            }
            throw new Error(`Unexpected URL: ${s}`);
        };

        const state = helper.getOrCreateInstance("nyc_alert");
        state.config = {
            instanceId: "nyc_alert",
            lat: 40.7128,
            lon: -74.0060,
            provider: "auto",
            displayMode: "chartOnly",
            alwaysVisible: true,
            showAlerts: true,
            logLevel: "INFO"
        };
        await helper.checkWeather("nyc_alert");
        await helper.checkWeather("nyc_alert");

        assert.equal(nwsCalls, 1, "NOAA/NWS alerts must be cached for 10 min across consecutive polls");
        const msg = notifications.find(n => n.notification === "SHOW_RADAR" && n.payload.instanceId === "nyc_alert");
        assert.ok(msg);
        assert.equal(msg.payload.providerMeta.supportsAlerts, true);
        assert.equal(msg.payload.activeAlert.severity, "severe");
        assert.equal(msg.payload.activeAlert.eventEn, "Flood Watch");
    });

    it("skips Open-Meteo completely on dry alwaysVisible live-analysis radars (GeoSphere) and caches Open-Meteo 429 negatively", async () => {
        const nowMs = Math.floor(Date.now() / (15 * 60000)) * (15 * 60000);
        const t0 = new Date(nowMs).toISOString();
        const t1 = new Date(nowMs + 15 * 60000).toISOString();
        let openMeteoCalls = 0;

        global.fetch = async (url) => {
            const s = String(url);
            if (s.includes("open-meteo")) {
                openMeteoCalls++;
                return { ok: false, status: 429, headers: new Headers() };
            }
            if (s.includes("hub.geosphere.at") && s.includes("/metadata")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({ available_forecast_reftimes: [t0] })
                };
            }
            if (s.includes("hub.geosphere.at")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({
                        timestamps: [t0, t1],
                        features: [{
                            geometry: { type: "Point", coordinates: [16.37, 48.21] },
                            properties: { parameters: { rr: { data: [0, 0] } } }
                        }]
                    })
                };
            }
            if (s.includes("warnungen.zamg.at")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({ properties: { warnings: [] } })
                };
            }
            throw new Error(`Unexpected URL: ${s}`);
        };

        const state = helper.getOrCreateInstance("vienna_dry");
        state.config = {
            instanceId: "vienna_dry",
            lat: 48.2082,
            lon: 16.3738,
            provider: "geosphere",
            alwaysVisible: true,
            timePast: 0,
            timeFuture: 120,
            showAlerts: false,
            logLevel: "INFO"
        };
        await helper.checkWeather("vienna_dry");
        assert.equal(openMeteoCalls, 0, "Dry alwaysVisible GeoSphere must skip Open-Meteo completely");
        const msg = notifications.find(n => n.notification === "SHOW_RADAR" && n.payload.instanceId === "vienna_dry");
        assert.ok(msg);
        assert.equal(msg.payload.show, true);
        assert.equal(msg.payload.providerMeta.usesOpenMeteo, false);

        // Verify Open-Meteo 429 global negative cache prevents sibling instances from hammering 429
        const { fetchOpenMeteoForecast } = require("../providers/openMeteo.js");
        await assert.rejects(() => fetchOpenMeteoForecast(48.85, 2.35, nowMs, {}, () => {}, helper.metadataCache), (err) => err && err.httpStatus === 429);
        await assert.rejects(() => fetchOpenMeteoForecast(40.41, -3.70, nowMs, {}, () => {}, helper.metadataCache), (err) => err && err.httpStatus === 429);
        assert.equal(openMeteoCalls, 1, "Second sibling coordinate must hit 60s Open-Meteo 429 negative cache without upstream call");
    });
});
