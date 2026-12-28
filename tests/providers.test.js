"use strict";

const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");

const base = require("../providers/base.js");
const openMeteo = require("../providers/openMeteo.js");
const dwd = require("../providers/dwd.js");
const geosphere = require("../providers/geosphere.js");
const knmi = require("../providers/knmi.js");
const metno = require("../providers/metno.js");
const eccc = require("../providers/eccc.js");
const iem = require("../providers/iem.js");
const jma = require("../providers/jma.js");
const librewxr = require("../providers/librewxr.js");
const alerts = require("../providers/alerts.js");
const registry = require("../providers/index.js");

const TINY_PNG = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
]);

describe("providers/index.js — Geo-Routing & Manual Provider Selection", () => {
    it("routes all regional and global areas automatically to forecast-capable providers", () => {
        assert.equal(registry.resolveProvider({ provider: "auto" }, 53.5511, 9.9937).provider.id, "dwd"); // Hamburg
        assert.equal(registry.resolveProvider({ provider: "auto" }, 50.9375, 6.9603).provider.id, "dwd"); // Cologne
        assert.equal(registry.resolveProvider({ provider: "auto" }, 48.1351, 11.5820).provider.id, "dwd"); // Munich (stays DWD!)
        assert.equal(registry.resolveProvider({ provider: "auto" }, 47.3769, 8.5417).provider.id, "dwd"); // Zurich (stays DWD!)
        assert.equal(registry.resolveProvider({ provider: "auto" }, 50.0755, 14.4378).provider.id, "dwd"); // Prague
        assert.equal(registry.resolveProvider({ provider: "auto" }, 48.2082, 16.3738).provider.id, "geosphere"); // Vienna
        assert.equal(registry.resolveProvider({ provider: "auto" }, 47.2692, 11.4041).provider.id, "geosphere"); // Innsbruck
        assert.equal(registry.resolveProvider({ provider: "auto" }, 48.1486, 17.1077).provider.id, "geosphere"); // Bratislava
        assert.equal(registry.resolveProvider({ provider: "auto" }, 46.0569, 14.5058).provider.id, "geosphere"); // Ljubljana
        assert.equal(registry.resolveProvider({ provider: "auto" }, 45.8150, 15.9819).provider.id, "geosphere"); // Zagreb
        assert.equal(registry.resolveProvider({ provider: "auto" }, 46.4983, 11.3548).provider.id, "geosphere"); // Bolzano
        assert.equal(registry.resolveProvider({ provider: "auto" }, 52.3676, 4.9041).provider.id, "knmi"); // Amsterdam (Option A)
        assert.equal(registry.resolveProvider({ provider: "auto" }, 50.8503, 4.3517).provider.id, "knmi"); // Brussels (Option A)
        assert.equal(registry.resolveProvider({ provider: "auto" }, 55.6761, 12.5683).provider.id, "metno"); // Copenhagen (full Nordic composite)
        assert.equal(registry.resolveProvider({ provider: "auto" }, 60.1699, 24.9384).provider.id, "metno"); // Helsinki
        assert.equal(registry.resolveProvider({ provider: "auto" }, 59.3293, 18.0686).provider.id, "metno"); // Stockholm
        assert.equal(registry.resolveProvider({ provider: "auto" }, 59.9139, 10.7522).provider.id, "metno"); // Oslo
        assert.equal(registry.resolveProvider({ provider: "auto" }, 59.4370, 24.7536).provider.id, "librewxr"); // Tallinn (Baltics excluded from MET Norway)
        assert.equal(registry.resolveProvider({ provider: "auto" }, 56.9496, 24.1052).provider.id, "librewxr"); // Riga
        assert.equal(registry.resolveProvider({ provider: "auto" }, 43.6532, -79.3832).provider.id, "eccc"); // Toronto
        assert.equal(registry.resolveProvider({ provider: "auto" }, 45.5017, -73.5673).provider.id, "eccc"); // Montreal
        assert.equal(registry.resolveProvider({ provider: "auto" }, 49.2827, -123.1207).provider.id, "eccc"); // Vancouver
        assert.equal(registry.resolveProvider({ provider: "auto" }, 41.8781, -87.6298).provider.id, "librewxr"); // Chicago (seamless NOAA NEXRAD via LibreWXR, IEM fallback)
        assert.equal(registry.resolveProvider({ provider: "auto" }, 41.8781, -87.6298).fallbackProvider.id, "iem");
        assert.equal(registry.resolveProvider({ provider: "auto" }, 47.6062, -122.3321).provider.id, "librewxr"); // Seattle
        assert.equal(registry.resolveProvider({ provider: "auto" }, 40.7128, -74.006).provider.id, "librewxr"); // New York
        assert.equal(registry.resolveProvider({ provider: "auto" }, 35.6895, 139.6917).provider.id, "jma"); // Tokyo
        assert.equal(registry.resolveProvider({ provider: "auto" }, 51.5074, -0.1278).provider.id, "librewxr"); // London
        assert.equal(registry.resolveProvider({ provider: "auto" }, -33.8688, 151.2093).provider.id, "librewxr"); // Sydney
    });

    it("supports explicit manual override and rejects unknown or out-of-coverage providers", () => {
        const forcedDwdInAms = registry.resolveProvider({ provider: "dwd" }, 52.3676, 4.9041);
        assert.equal(forcedDwdInAms.errorCode, null);
        assert.equal(forcedDwdInAms.provider.id, "dwd");

        const outOfCoverage = registry.resolveProvider({ provider: "jma" }, 53.5511, 9.9937);
        assert.equal(outOfCoverage.errorCode, "OUT_OF_COVERAGE");

        const invalid = registry.resolveProvider({ provider: "nonexistent" }, 53.5511, 9.9937);
        assert.equal(invalid.errorCode, "INVALID_PROVIDER");

        const list = registry.listProviders();
        assert.ok(list.length >= 9);
        assert.ok(list.every(p => p.supportsForecast === true), "All registered providers must support forecast");
    });
});

describe("providers/base.js — FrameCache, Viewport, WMS Parser & Security", () => {
    it("enforces strict token format and LRU eviction in FrameCache (zero SSRF)", () => {
        const cache = new base.FrameCache({ maxEntries: 2, maxBytes: 1024 });
        const url1 = cache.put("k1", TINY_PNG, "image/png");
        const url2 = cache.put("k2", TINY_PNG, "image/png");
        assert.match(url1, /^\/MMM-UniversalRainRadar\/frame\/[a-f0-9]{24}$/);
        const token1 = url1.split("/").pop();
        assert.ok(cache.getByToken(token1));

        // Adding a 3rd entry evicts oldest (k2 since k1 was touched)
        cache.put("k3", TINY_PNG, "image/png");
        assert.equal(cache.getByToken(url2.split("/").pop()), null);
        assert.equal(cache.getByToken("../etc/passwd"), null);
        assert.equal(cache.getByToken("https://evil.com"), null);
    });

    it("parses WMS ISO8601 time & reference_time dimensions and selects balanced frames", () => {
        const xml = `
            <Layer>
                <Name>precipitationfc</Name>
                <Dimension name="time" units="ISO8601" default="2026-12-21T17:00:00Z">2026-12-21T15:00:00Z/2026-12-21T17:00:00Z/PT5M</Dimension>
                <Dimension name="reference_time" units="ISO8601" default="2026-12-21T15:00:00Z">2026-12-21T14:00:00Z/2026-12-21T15:00:00Z/PT5M</Dimension>
            </Layer>`;
        const dims = base.parseWmsLayerDimensions(xml, "precipitationfc");
        assert.equal(dims.referenceTimeDefaultMs, Date.parse("2026-12-21T15:00:00Z"));
        assert.equal(dims.timestampsMs.length, 25);

        const picked = base.selectFrameTimestamps({
            availableMs: dims.timestampsMs,
            nowMs: Date.parse("2026-12-21T15:00:00Z"),
            timePast: 0,
            timeFuture: 120,
            stepMin: 15,
            maxFrames: 10
        });
        assert.ok(picked.length <= 10 && picked.length >= 5);
        assert.equal(picked[0], Date.parse("2026-12-21T15:00:00Z"));
        assert.equal(picked[picked.length - 1], Date.parse("2026-12-21T17:00:00Z"));
    });

    it("sanitizes HTTPS URLs and computes clamped Web Mercator viewports & visible tiles", () => {
        assert.equal(base.sanitizeHttpsUrl("http://insecure.example/x.json"), null);
        assert.equal(base.sanitizeHttpsUrl("javascript:alert(1)"), null);
        assert.equal(base.sanitizeHttpsUrl("https://api.example.com/maps.json"), "https://api.example.com/maps.json");

        const vp = base.computeViewportSpec({ lat: 35.6895, lon: 139.6917, zoomLevel: 9, width: "350px", height: "350px" });
        assert.equal(vp.bbox3857.length, 4);
        assert.ok(vp.bbox3857[2] > vp.bbox3857[0] && vp.bbox3857[3] > vp.bbox3857[1]);

        const vis = base.computeVisibleTiles(vp, 6, 0);
        assert.equal(vis.tileZoom, 6);
        assert.ok(vis.tiles.length >= 1 && vis.tiles.length <= 4);
    });
});

describe("providers/openMeteo.js — Global Hybrid Forecast Analysis", () => {
    it("converts 15-min precipitation (mm/15min -> mm/h), classifies snow/sleet/hail, and computes countdown", () => {
        const nowMs = Date.parse("2026-12-21T15:00:00Z");
        const sample = {
            minutely_15: {
                time: [
                    "2026-12-21T15:00",
                    "2026-12-21T15:15",
                    "2026-12-21T15:30",
                    "2026-12-21T15:45",
                    "2026-12-21T16:00"
                ],
                precipitation: [0, 0.25, 0.5, 0, 0],
                rain: [0, 0, 0, 0, 0],
                snowfall: [0, 0.2, 0.4, 0, 0],
                weather_code: [3, 73, 73, 3, 3]
            }
        };
        const res = openMeteo.analyzeOpenMeteoData(sample, nowMs, 120, 0.1);
        assert.equal(res.hasPrecipitation, true);
        assert.equal(res.precipType, "snow");
        assert.equal(res.rainSummary.isOngoing, false);
        assert.equal(res.rainSummary.startsInMin, 15);
        assert.equal(res.rainSummary.durationMin, 30);
        assert.equal(res.rainSummary.peakRateMmH, 2.0);
        assert.equal(res.rainTimeline.length, 5);
        assert.equal(res.rainTimeline[1].rateMmH, 1.0);
        assert.equal(openMeteo.classifyOpenMeteoPrecipType(96, 1, 0), "hail");
        assert.equal(openMeteo.classifyOpenMeteoPrecipType(67, 1, 1), "sleet");
    });

    it("falls back cleanly to hourly data when minutely_15 contains nulls", () => {
        const nowMs = Date.parse("2026-12-21T15:00:00Z");
        const sample = {
            minutely_15: {
                time: ["2026-12-21T15:00"],
                precipitation: [null]
            },
            hourly: {
                time: ["2026-12-21T15:00", "2026-12-21T16:00"],
                precipitation: [0.8, 0.0],
                rain: [0.8, 0],
                snowfall: [0, 0],
                weather_code: [61, 3]
            }
        };
        const res = openMeteo.analyzeOpenMeteoData(sample, nowMs, 120, 0.1);
        assert.equal(res.hasPrecipitation, true);
        assert.equal(res.precipType, "rain");
        assert.equal(res.rainSummary.isOngoing, true);
        assert.equal(res.rainSummary.durationMin, 60);
    });
});

describe("Provider-specific logic (IEM HRRR, JMA, ECCC Snow, KNMI, MET Norway, LibreWXR)", () => {
    let origFetch;
    beforeEach(() => { origFetch = global.fetch; });
    afterEach(() => { global.fetch = origFetch; });

    it("computes dynamic HRRR offset minutes relative to model_init_utc and parses JMA timestamps", () => {
        const initMs = Date.parse("2026-12-21T13:00:00Z");
        const targetMs = Date.parse("2026-12-21T15:30:00Z");
        assert.equal(iem.computeHrrrOffsetMinutes(targetMs, initMs), 150);
        assert.equal(iem.computeHrrrOffsetMinutes(Date.parse("2026-12-21T12:00:00Z"), initMs), null);

        assert.equal(jma.parseJmaTimestampMs("20261221152000"), Date.UTC(2026, 11, 21, 15, 20, 0));
        assert.ok(Number.isNaN(jma.parseJmaTimestampMs("invalid")));

        assert.equal(librewxr.getEffectiveApiUrl({ customApiUrl: "https://my-wxr.test/maps.json" }), "https://my-wxr.test/maps.json");
        assert.equal(librewxr.getEffectiveApiUrl({ customApiUrl: "http://bad.test/maps.json" }), librewxr.DEFAULT_LIBREWXR_URL);
        assert.equal(librewxr.maxPastMin, 120);
        assert.equal(jma.maxPastMin, 60);

        const lwxrAnalysis = librewxr.buildRadarAnalysisFromTimeline([
            { mins: 0, rateMmH: 5.5, timestampMs: Date.parse("2026-12-21T17:20:00Z") },
            { mins: 10, rateMmH: 1.4, timestampMs: Date.parse("2026-12-21T17:30:00Z") },
            { mins: 20, rateMmH: 0.0, timestampMs: Date.parse("2026-12-21T17:40:00Z") }
        ], 0.1);
        assert.equal(lwxrAnalysis.hasPrecipitation, true);
        assert.equal(lwxrAnalysis.rainSummary.isOngoing, true);
        assert.equal(lwxrAnalysis.rainSummary.durationMin, 20);
        assert.equal(lwxrAnalysis.rainSummary.peakRateMmH, 5.5);
    });

    it("switches ECCC layers to snow + snow extrapolation when precipType === 'snow'", async () => {
        const requestedUrls = [];
        global.fetch = async (url) => {
            requestedUrls.push(String(url));
            if (String(url).includes("GetCapabilities")) {
                const layer = String(url).includes("Extrapolation")
                    ? "Radar_1km_SnowPrecipRate-Extrapolation"
                    : "RADAR_1KM_RSNO";
                const xml = layer.includes("Extrapolation")
                    ? `<Layer><Name>${layer}</Name><Dimension name="time" default="2026-12-21T15:18:00Z">2026-12-21T15:18:00Z/2026-12-21T15:30:00Z/PT6M</Dimension><Dimension name="reference_time" default="2026-12-21T15:18:00Z">2026-12-21T15:18:00Z</Dimension></Layer>`
                    : `<Layer><Name>${layer}</Name><Dimension name="time" default="2026-12-21T15:12:00Z">2026-12-21T15:00:00Z/2026-12-21T15:12:00Z/PT6M</Dimension></Layer>`;
                return { ok: true, status: 200, headers: new Headers({ "content-type": "text/xml" }), arrayBuffer: async () => Buffer.from(xml) };
            }
            return { ok: true, status: 200, headers: new Headers({ "content-type": "image/png" }), arrayBuffer: async () => TINY_PNG };
        };

        const frameCache = new base.FrameCache();
        const metadataCache = new base.MetadataCache();
        const viewport = base.computeViewportSpec({ lat: 43.6532, lon: -79.3832, zoomLevel: 8, width: "350px", height: "350px" });
        const result = await eccc.fetchData({
            config: { timePast: 12, timeFuture: 18, frameStep: 6 },
            nowMs: Date.parse("2026-12-21T15:12:00Z"),
            viewport,
            precipType: "snow",
            frameCache,
            metadataCache
        });

        assert.equal(result.renderMode, "wms");
        assert.ok(result.frames.length >= 2);
        assert.ok(requestedUrls.some(u => u.includes("RADAR_1KM_RSNO")));
        assert.ok(requestedUrls.some(u => u.includes("Radar_1km_SnowPrecipRate-Extrapolation")));
    });

    it("loads MET Norway observations + nowcast tiles with yr-chroma pixel mode", async () => {
        global.fetch = async (url) => {
            const s = String(url);
            if (s.includes("precipitation-observations/available.json")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({
                        maxzoom: 6,
                        times: [{ time: "2026-12-21T14:50:00Z", tiles: { png: "https://tiles.yr.no/obs/t1/{z}/{x}/{y}.png" } }]
                    })
                };
            }
            if (s.includes("precipitation-nowcast/available.json")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({
                        maxzoom: 6,
                        times: [
                            { time: "2026-12-21T15:00:00Z", tiles: { png: "https://tiles.yr.no/fc/t2/{z}/{x}/{y}.png" } },
                            { time: "2026-12-21T15:30:00Z", tiles: { png: "https://tiles.yr.no/fc/t3/{z}/{x}/{y}.png" } }
                        ]
                    })
                };
            }
            return { ok: true, status: 200, headers: new Headers({ "content-type": "image/png" }), arrayBuffer: async () => TINY_PNG };
        };

        const frameCache = new base.FrameCache();
        const metadataCache = new base.MetadataCache();
        const viewport = base.computeViewportSpec({ lat: 60.1699, lon: 24.9384, zoomLevel: 9, width: "350px", height: "350px" });
        const result = await metno.fetchData({
            config: { timePast: 30, timeFuture: 60, frameStep: 10 },
            nowMs: Date.parse("2026-12-21T15:00:00Z"),
            viewport,
            frameCache,
            metadataCache
        });

        assert.equal(result.renderMode, "tiles");
        assert.equal(result.tilePixelMode, "yr-chroma");
        assert.equal(result.tileZoom, 6);
        assert.equal(result.frames.length, 3);
        assert.ok(result.frames[0].tiles[0].url.startsWith("/MMM-UniversalRainRadar/frame/"));
    });

    it("builds distinct KNMI datasets for past (precipitation) and forecast (precipitationfc)", () => {
        const vp = base.computeViewportSpec({ lat: 52.3676, lon: 4.9041, zoomLevel: 9, width: "350px", height: "350px" });
        const pastUrl = knmi.buildKnmiGetMapUrl({
            dataset: "radar_reflectivity_composites",
            layer: "precipitation",
            timeIso: "2026-12-21T14:30:00Z",
            referenceTimeIso: null,
            viewport: vp
        });
        const fcUrl = knmi.buildKnmiGetMapUrl({
            dataset: "radar_forecast",
            layer: "precipitationfc",
            timeIso: "2026-12-21T16:00:00Z",
            referenceTimeIso: "2026-12-21T15:00:00Z",
            viewport: vp
        });
        assert.ok(pastUrl.includes("DATASET=radar_reflectivity_composites") && !pastUrl.includes("DIM_REFERENCE_TIME"));
        assert.ok(fcUrl.includes("DATASET=radar_forecast") && fcUrl.includes("DIM_REFERENCE_TIME="));
    });

    it("quantizes and encodes DWD precipitation grids cleanly", () => {
        const vals = new Uint16Array([0, 0, 10, 0, 100]);
        const b64 = dwd.quantizeAndByteRleEncode(vals);
        assert.ok(typeof b64 === "string" && b64.length > 0);
        assert.equal(dwd.isAvailable(53.5511, 9.9937), true);
        assert.equal(dwd.isAvailable(35.6895, 139.6917), false);
    });

    it("rasterizes GeoSphere Austria INCA GeoJSON frames into latlon RLE grids", async () => {
        global.fetch = async (url) => {
            const s = String(url);
            if (s.includes("/metadata")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({
                        available_forecast_reftimes: ["2026-12-21T16:00+00:00", "2026-12-21T15:30+00:00"]
                    })
                };
            }
            const isPast = s.includes("forecast_offset=");
            return {
                ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                json: async () => ({
                    timestamps: isPast
                        ? ["2026-12-21T15:30+00:00", "2026-12-21T15:45+00:00"]
                        : ["2026-12-21T16:00+00:00", "2026-12-21T16:15+00:00", "2026-12-21T16:30+00:00"],
                    features: [
                        { geometry: { coordinates: [11.35, 47.25] }, properties: { parameters: { rr: { data: isPast ? [0.2, 0.3] : [0.5, 0.4, 0.1] } } } },
                        { geometry: { coordinates: [11.45, 47.30] }, properties: { parameters: { rr: { data: isPast ? [0.0, 0.1] : [0.2, 0.1, 0.0] } } } }
                    ]
                })
            };
        };

        const metadataCache = new base.MetadataCache();
        const viewport = base.computeViewportSpec({ lat: 47.2692, lon: 11.4041, zoomLevel: 9, width: "300px", height: "300px" });
        const result = await geosphere.fetchData({
            config: { timePast: 30, timeFuture: 60 },
            nowMs: Date.parse("2026-12-21T16:00:00Z"),
            viewport,
            metadataCache
        });

        assert.equal(result.renderMode, "grid");
        assert.equal(result.projection, "latlon");
        assert.equal(result.bbox.length, 4);
        assert.equal(result.frames.length, 5);
        assert.equal(result.frames[0].mins, -30);
        assert.equal(result.frames[4].mins, 30);
        assert.ok(result.frames.every(f => typeof f.b64 === "string" && f.b64.length > 0));
        assert.ok(result.radarAnalysis, "GeoSphere must attach 1:1 radarAnalysis sampled from the INCA grid");
        assert.equal(result.radarAnalysis.rainTimeline.length, 3);

        // Cached GeoSphere grid must recompute radarAnalysis per caller's minPrecipitation without cache collision
        const highThresh = await geosphere.fetchData({
            config: { timePast: 30, timeFuture: 60, minPrecipitation: 50 },
            nowMs: Date.parse("2026-12-21T16:00:00Z"),
            viewport,
            metadataCache
        });
        assert.equal(highThresh.radarAnalysis.hasPrecipitation, false, "High minPrecipitation must not reuse low-threshold cached decision");
    });

    it("enforces security & edge-case guards across base, Open-Meteo, LibreWXR, and KNMI", async () => {
        // 1) sanitizeHttpsUrl rejects embedded credentials
        assert.equal(base.sanitizeHttpsUrl("https://user:pass@example.com/maps.json"), null);
        assert.equal(base.sanitizeHttpsUrl("https://example.com/maps.json"), "https://example.com/maps.json");

        // 2) Open-Meteo centerPeakMmH must ignore past (-15m) slots
        const nowMs = Date.parse("2026-12-22T06:00:00Z");
        const om = openMeteo.analyzeOpenMeteoData({
            minutely_15: {
                time: ["2026-12-22T05:45", "2026-12-22T06:00", "2026-12-22T06:15", "2026-12-22T06:30"],
                precipitation: [2.5, 0, 0, 0],
                rain: [2.5, 0, 0, 0],
                snowfall: [0, 0, 0, 0],
                weather_code: [63, 1, 1, 1]
            }
        }, nowMs, 120, 0.1);
        assert.equal(om.hasPrecipitation, false);
        assert.equal(om.stats.centerPeakMmH, 0, "Past -15m slot must not inflate future centerPeakMmH");

        // 3) LibreWXR buildRadarAnalysisFromTimeline respects showIfRainWithin & handles missing intermediate frames
        const tl = [
            { mins: 0, rateMmH: 0, timestampMs: nowMs },
            { mins: 20, rateMmH: 2.0, timestampMs: nowMs + 20 * 60000 }, // gap at +10
            { mins: 30, rateMmH: 2.5, timestampMs: nowMs + 30 * 60000 },
            { mins: 40, rateMmH: 0, timestampMs: nowMs + 40 * 60000 }
        ];
        const constrained = librewxr.buildRadarAnalysisFromTimeline(tl, 0.1, 15);
        assert.equal(constrained.hasPrecipitation, false, "Rain at +20m must not trigger when showIfRainWithin=15");
        const full = librewxr.buildRadarAnalysisFromTimeline(tl, 0.1, 60);
        assert.equal(full.hasPrecipitation, true);
        assert.equal(full.rainSummary.durationMin, 20, "Duration must use actual span + median step, not doubled gap step");

        // 4) KNMI aborts immediately with RATE_LIMIT on HTTP 429 during frame fetch (no 14-frame storm)
        let getMapCalls = 0;
        global.fetch = async (url) => {
            const s = String(url);
            if (s.includes("GetCapabilities")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/xml" }),
                    text: async () => `<Layer><Name>precipitationfc</Name><Dimension name="reference_time" default="2026-12-22T06:00:00Z">2026-12-22T06:00:00Z</Dimension><Dimension name="time" default="2026-12-22T08:00:00Z">2026-12-22T06:00:00Z/2026-12-22T08:00:00Z/PT5M</Dimension></Layer>`
                };
            }
            getMapCalls++;
            return { ok: false, status: 429, headers: new Headers() };
        };
        const metadataCache = new base.MetadataCache();
        const frameCache = new base.FrameCache();
        const viewport = base.computeViewportSpec({ lat: 52.37, lon: 4.9, zoomLevel: 8, width: "260px", height: "200px" });
        await assert.rejects(
            () => knmi.fetchData({ config: { timePast: 30, timeFuture: 60 }, viewport, frameCache, metadataCache }),
            (err) => err && err.errorCode === "RATE_LIMIT"
        );
        assert.equal(getMapCalls, 1, "KNMI must abort immediately after first HTTP 429 instead of retrying all frames");
    });

    it("guards geo-routing borders (Korea/Japan, Mexico/US, Detroit, Sylt), clamps Mercator BBOX, deduplicates in-flight fetches, and handles clock-jump cache expiry", async () => {
        // 1) Geo-routing border precision
        assert.equal(registry.resolveProvider({ provider: "auto" }, 37.57, 126.98).provider.id, "librewxr", "Seoul must NOT route to JMA");
        assert.equal(registry.resolveProvider({ provider: "auto" }, 35.18, 129.08).provider.id, "librewxr", "Busan must NOT route to JMA");
        assert.equal(registry.resolveProvider({ provider: "auto" }, 26.21, 127.68).provider.id, "jma", "Okinawa must stay on JMA");
        assert.equal(registry.resolveProvider({ provider: "auto" }, 35.69, 139.69).provider.id, "jma", "Tokyo must stay on JMA");
        assert.equal(registry.resolveProvider({ provider: "auto" }, 25.69, -100.32).provider.id, "librewxr", "Monterrey MX must NOT route to IEM");
        assert.equal(registry.resolveProvider({ provider: "auto" }, 32.51, -117.04).provider.id, "librewxr", "Tijuana MX must NOT route to IEM");
        assert.equal(registry.resolveProvider({ provider: "auto" }, 25.05, -77.35).provider.id, "librewxr", "Nassau BS must NOT route to IEM");
        assert.equal(registry.resolveProvider({ provider: "auto" }, 24.55, -81.78).fallbackProvider.id, "iem", "Key West FL must have IEM US fallback");
        assert.equal(registry.resolveProvider({ provider: "auto" }, 42.33, -83.05).fallbackProvider.id, "iem", "Detroit MI must have IEM US fallback");
        assert.equal(registry.resolveProvider({ provider: "auto" }, 25.69, -100.32).fallbackProvider.id, "metno-global", "Monterrey MX must NOT use IEM fallback");
        assert.equal(registry.resolveProvider({ provider: "auto" }, 54.91, 8.33).provider.id, "dwd", "Sylt DE must route to DWD");

        // 2) Web Mercator BBOX clamping & strict selectFrameTimestamps maxFrames cap
        const vp = base.computeViewportSpec({ lat: 80, lon: 179.9, zoomLevel: 1, width: "350px", height: "350px" });
        assert.ok(vp.bbox3857.every(v => Math.abs(v) <= base.MERCATOR_HALF_WORLD + 0.01), `BBOX exceeded Mercator bounds: ${vp.bbox3857}`);
        const now = Date.parse("2026-12-22T06:00:00Z");
        const avail = Array.from({ length: 49 }, (_, i) => now + (i - 24) * 5 * 60000);
        const picked = base.selectFrameTimestamps({ availableMs: avail, nowMs: now, timePast: 120, timeFuture: 120, stepMin: 5, maxFrames: 4 });
        assert.ok(picked.length <= 4, `Expected <= 4 frames, got ${picked.length}`);

        // 3) In-flight fetch deduplication (no duplicate upstream requests for same cacheKey)
        let upstreamCalls = 0;
        global.fetch = async () => {
            upstreamCalls++;
            await new Promise(r => setTimeout(r, 25));
            return { ok: true, status: 200, headers: new Headers({ "content-type": "image/png" }), arrayBuffer: async () => TINY_PNG };
        };
        const fc = new base.FrameCache();
        const [u1, u2] = await Promise.all([
            base.fetchCachedImageUrl({ cacheKey: "shared-tile", url: "https://example.com/t.png", label: "Test", frameCache: fc }),
            base.fetchCachedImageUrl({ cacheKey: "shared-tile", url: "https://example.com/t.png", label: "Test", frameCache: fc })
        ]);
        assert.equal(u1, u2);
        assert.equal(upstreamCalls, 1, "Concurrent identical cache keys must share one upstream fetch");

        // 4) Backward NTP clock jump invalidates stale caches
        const mc = new base.MetadataCache();
        mc.set("k", { ok: true }, 60000, 1_000_000);
        assert.deepEqual(mc.get("k", 1_010_000), { ok: true });
        assert.equal(mc.get("k", 900_000), null, "Backward NTP clock jump (>60s) must invalidate cached metadata");

        // 5) SSRF protection on sanitizeHttpsUrl & LibreWXR external data.host
        assert.equal(base.sanitizeHttpsUrl("https://169.254.169.254/latest/meta-data"), null);
        assert.equal(base.sanitizeHttpsUrl("https://[fe80::1]/secret"), null);
        assert.equal(base.sanitizeHttpsUrl("https://127.0.0.1:8443/x", { allowPrivateLan: false }), null);
        assert.equal(base.sanitizeHttpsUrl("https://192.168.1.10/maps.json", { allowPrivateLan: false }), null);
        assert.equal(base.sanitizeHttpsUrl("https://192.168.1.10/maps.json", { allowPrivateLan: true }), "https://192.168.1.10/maps.json");

        global.fetch = async () => ({
            ok: true,
            status: 200,
            headers: new Headers({ "content-type": "application/json" }),
            json: async () => ({ host: "https://127.0.0.1:8443", radar: { past: [], nowcast: [] } })
        });
        await assert.rejects(
            () => librewxr.fetchData({
                config: { timePast: 30, timeFuture: 60 },
                nowMs: now,
                viewport: base.computeViewportSpec({ lat: 51.5, lon: -0.1, zoomLevel: 8, width: "260px", height: "200px" }),
                frameCache: new base.FrameCache(),
                metadataCache: new base.MetadataCache()
            }),
            (err) => err && err.errorCode === "INVALID_RESPONSE"
        );
    });

    it("deduplicates concurrent MetadataCache.getOrFetch calls, aligns tileZoom to canvas resolution, and shares cached GeoSphere/Open-Meteo data", async () => {
        // 1) MetadataCache.getOrFetch in-flight deduplication
        const mc = new base.MetadataCache();
        let metaCalls = 0;
        const loader = async () => {
            metaCalls++;
            await new Promise(r => setTimeout(r, 20));
            return { ok: true };
        };
        const [m1, m2] = await Promise.all([
            mc.getOrFetch("shared-meta", 60000, loader),
            mc.getOrFetch("shared-meta", 60000, loader)
        ]);
        assert.deepEqual(m1, { ok: true });
        assert.deepEqual(m2, { ok: true });
        assert.equal(metaCalls, 1, "Concurrent MetadataCache.getOrFetch calls must share 1 upstream request");

        // 2) Canvas-aware tileZoom reduction (350px viewport @ zoom 9 -> tileZoom 8; 220px @ zoom 9 -> tileZoom 9)
        const vp350 = base.computeViewportSpec({ lat: 35.6895, lon: 139.6917, zoomLevel: 9, width: "350px", height: "350px" });
        const vis350 = base.computeVisibleTiles(vp350, 10, 4);
        assert.equal(vis350.tileZoom, 8, "350px viewport rendered onto 220px canvas should step down 1 tile zoom level");
        assert.ok(vis350.tiles.length <= 4, `Expected <= 4 tiles at canvas-aligned zoom 8, got ${vis350.tiles.length}`);

        const vp220 = base.computeViewportSpec({ lat: 35.6895, lon: 139.6917, zoomLevel: 9, width: "220px", height: "220px" });
        const vis220 = base.computeVisibleTiles(vp220, 10, 4);
        assert.equal(vis220.tileZoom, 9, "220px viewport should preserve native zoom 9");
        assert.ok(vp350.wmsW <= base.MAX_WMS_DIM && base.MAX_WMS_DIM <= 320, "WMS image dimensions must stay compact");

        // 3) Open-Meteo rounds coordinates to 0.02 deg & deduplicates concurrent calls for nearby points
        const nowMs = Date.parse("2026-12-22T06:00:00Z");
        let omCalls = 0;
        global.fetch = async () => {
            omCalls++;
            await new Promise(r => setTimeout(r, 15));
            return {
                ok: true,
                status: 200,
                headers: new Headers({ "content-type": "application/json" }),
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
        };
        await Promise.all([
            openMeteo.fetchOpenMeteoForecast(51.501, -0.121, nowMs, {}, () => {}, mc),
            openMeteo.fetchOpenMeteoForecast(51.504, -0.124, nowMs, {}, () => {}, mc)
        ]);
        assert.equal(omCalls, 1, "Nearby Open-Meteo lookups within 0.02 deg must share 1 upstream request");
    });
});

describe("providers/alerts.js — Worldwide Official Severe Weather Warnings", () => {
    it("routes alert sources accurately by coordinates while excluding Germany (handled natively by DWD) and border cities", () => {
        // Germany stays null in external alerts (handled natively by DWD Bright Sky)
        assert.equal(alerts.resolveAlertSource(53.5511, 9.9937), null); // Hamburg
        assert.equal(alerts.resolveAlertSource(48.1351, 11.5820), null); // Munich
        assert.equal(alerts.resolveAlertSource(-33.8688, 151.2093), null); // Sydney (outside alert coverage)
        // European EMMA/NUTS geocode countries route to meteoalarm-geo (Option A + C)
        assert.equal(alerts.resolveAlertSource(48.8566, 2.3522)?.id, "meteoalarm-geo"); // Paris
        assert.equal(alerts.resolveAlertSource(40.4168, -3.7038)?.id, "meteoalarm-geo"); // Madrid
        assert.equal(alerts.resolveAlertSource(48.1486, 17.1077)?.id, "meteoalarm-geo"); // Bratislava
        assert.equal(alerts.resolveAlertSource(55.6761, 12.5683)?.id, "meteoalarm-geo"); // Copenhagen
        assert.equal(alerts.resolveAlertSource(60.1699, 24.9384)?.id, "meteoalarm-geo"); // Helsinki
        assert.equal(alerts.resolveAlertSource(50.8503, 4.3517)?.id, "meteoalarm-geo"); // Brussels
        assert.equal(alerts.resolveAlertSource(53.3498, -6.2603)?.id, "meteoalarm-geo"); // Dublin

        // Supported keyless exact-location alert countries
        assert.equal(alerts.resolveAlertSource(40.7128, -74.0060)?.id, "nws"); // New York
        assert.equal(alerts.resolveAlertSource(61.2181, -149.9003)?.id, "nws"); // Anchorage AK
        assert.equal(alerts.resolveAlertSource(21.3069, -157.8583)?.id, "nws"); // Honolulu HI
        assert.equal(alerts.resolveAlertSource(18.4655, -66.1057)?.id, "nws"); // San Juan PR
        assert.equal(alerts.resolveAlertSource(43.6532, -79.3832)?.id, "eccc"); // Toronto
        assert.equal(alerts.resolveAlertSource(45.5017, -73.5673)?.id, "eccc"); // Montreal
        assert.equal(alerts.resolveAlertSource(48.2082, 16.3738)?.id, "geosphere"); // Vienna
        assert.equal(alerts.resolveAlertSource(47.2692, 11.4041)?.id, "geosphere"); // Innsbruck
        assert.equal(alerts.resolveAlertSource(47.3769, 8.5417)?.slug, "switzerland"); // Zurich
        assert.equal(alerts.resolveAlertSource(52.3676, 4.9041)?.slug, "netherlands"); // Amsterdam
        assert.equal(alerts.resolveAlertSource(51.5074, -0.1278)?.slug, "united-kingdom"); // London
        assert.equal(alerts.resolveAlertSource(59.9139, 10.7522)?.id, "metno"); // Oslo
        assert.equal(alerts.resolveAlertSource(59.3293, 18.0686)?.id, "smhi"); // Stockholm
        assert.equal(alerts.resolveAlertSource(46.0569, 14.5058)?.slug, "slovenia"); // Ljubljana
        assert.equal(alerts.resolveAlertSource(59.4370, 24.7536)?.slug, "estonia"); // Tallinn
        assert.equal(alerts.resolveAlertSource(56.9496, 24.1052)?.slug, "latvia"); // Riga
        assert.equal(alerts.resolveAlertSource(64.1466, -21.9426)?.slug, "iceland"); // Reykjavik
        assert.equal(alerts.resolveAlertSource(50.4501, 30.5234)?.slug, "ukraine"); // Kyiv
        assert.equal(alerts.resolveAlertSource(22.3193, 114.1694)?.id, "hko"); // Hong Kong
    });

    it("parses and ranks NWS, ECCC (EN/FR), GeoSphere (DE/EN), MET Norway, SMHI (polygon), MeteoAlarm (CAP polygon), and HKO alerts", () => {
        const nowMs = Date.parse("2026-12-22T08:00:00Z");

        // 1) NOAA/NWS (ranks Severe above Minor, ignores expired, Cancel, and non-weather beach/marine statements)
        const nwsAlert = alerts.parseNwsAlerts({
            features: [
                { properties: { status: "Actual", event: "Wind Advisory", severity: "Minor", expires: "2026-12-22T12:00:00Z" } },
                { properties: { status: "Actual", event: "Flood Watch", severity: "Severe", expires: "2026-12-22T18:00:00Z" } },
                { properties: { status: "Actual", event: "Rip Current Statement", severity: "Moderate", expires: "2026-12-22T18:00:00Z" } },
                { properties: { status: "Actual", event: "Expired Alert", severity: "Extreme", expires: "2026-12-22T07:00:00Z" } },
                { properties: { status: "Actual", messageType: "Cancel", event: "Tornado Warning", severity: "Extreme", expires: "2026-12-22T12:00:00Z" } }
            ]
        }, nowMs);
        assert.equal(nwsAlert.severity, "severe");
        assert.equal(nwsAlert.eventEn, "Flood Watch");
        assert.equal(nwsAlert.count, 2);
        assert.equal(nwsAlert.items.length, 2);
        assert.equal(nwsAlert.items[0].eventEn, "Flood Watch");
        assert.equal(nwsAlert.items[1].eventEn, "Wind Advisory");

        // 2) ECCC (GeoJSON polygon check + bilingual EN/FR + skips status_en === 'ended')
        const ecccAlert = alerts.parseEcccAlerts({
            features: [
                {
                    geometry: { type: "Polygon", coordinates: [[[-79.6, 43.5], [-79.2, 43.5], [-79.2, 43.8], [-79.6, 43.8], [-79.6, 43.5]]] },
                    properties: {
                        status_en: "active",
                        alert_type: "warning",
                        alert_name_en: "snowfall warning",
                        alert_name_fr: "avertissement de neige",
                        risk_colour_en: "orange",
                        expiration_datetime: "2026-12-22T15:00:00Z"
                    }
                },
                {
                    geometry: { type: "Polygon", coordinates: [[[-79.6, 43.5], [-79.2, 43.5], [-79.2, 43.8], [-79.6, 43.8], [-79.6, 43.5]]] },
                    properties: { status_en: "ended", alert_name_en: "old warning", expiration_datetime: "2026-12-22T15:00:00Z" }
                }
            ]
        }, 43.65, -79.38, nowMs);
        assert.equal(ecccAlert.severity, "severe");
        assert.equal(ecccAlert.eventEn, "Snowfall Warning");
        assert.equal(ecccAlert.eventByLang.fr, "Avertissement De Neige");
        assert.equal(ecccAlert.count, 1);
        assert.equal(alerts.parseEcccAlerts({ features: [{ geometry: { type: "Polygon", coordinates: [[[-79.6, 43.5], [-79.2, 43.5], [-79.2, 43.8], [-79.6, 43.8], [-79.6, 43.5]]] }, properties: { status_en: "active", alert_name_en: "snowfall warning", expiration_datetime: "2026-12-22T15:00:00Z" } }] }, 45.5, -73.5, nowMs), null);

        // 3) GeoSphere Austria (wtype DE/EN & wlevel + ignores far-future advance warnings >2h ahead)
        const geoAlert = alerts.parseGeoSphereAlerts({
            properties: {
                warnings: [
                    { properties: { rawinfo: { wtype: 3, wlevel: 2, start: Math.floor(nowMs / 1000) + 5400, end: Math.floor(nowMs / 1000) + 14400 } } },
                    { properties: { rawinfo: { wtype: 2, wlevel: 3, start: Math.floor(nowMs / 1000) + 48 * 3600, end: Math.floor(nowMs / 1000) + 72 * 3600 } } }
                ]
            }
        }, nowMs);
        assert.equal(geoAlert.severity, "severe");
        assert.equal(geoAlert.eventDe, "Schnee");
        assert.equal(geoAlert.eventEn, "Snowfall");
        assert.equal(geoAlert.count, 1, "48h advance warning must be ignored until within the 2h radar window");
        assert.equal(alerts.parseGeoSphereAlerts({
            properties: {
                warnings: [
                    { properties: { rawinfo: { wtype: 2, wlevel: 1, start: Math.floor(nowMs / 1000) + 48 * 3600, end: Math.floor(nowMs / 1000) + 72 * 3600 } } }
                ]
            }
        }, nowMs), null);

        // 4) MET Norway MetAlerts (skips green level 1)
        const mnAlert = alerts.parseMetNoAlerts({
            features: [
                { properties: { status: "Actual", eventAwarenessName: "Gale", awareness_level: "3; orange; Severe" }, when: { interval: ["2026-12-22T06:00:00Z", "2026-12-22T18:00:00Z"] } },
                { properties: { status: "Actual", eventAwarenessName: "Green", awareness_level: "1; green; Minor" }, when: { interval: ["2026-12-22T06:00:00Z", "2026-12-22T18:00:00Z"] } }
            ]
        }, nowMs);
        assert.equal(mnAlert.severity, "severe");
        assert.equal(mnAlert.eventEn, "Gale");
        assert.equal(mnAlert.count, 1);

        // 5) SMHI Sweden (skips MESSAGE, matches GeoJSON polygon, SV/EN)
        const smhiAlert = alerts.parseSmhiAlerts([
            {
                event: { sv: "Risk för vattenbrist", en: "Risk for water shortage" },
                warningAreas: [{ warningLevel: { code: "MESSAGE" }, area: { geometry: { type: "Polygon", coordinates: [[[17.5, 59.0], [18.5, 59.0], [18.5, 59.6], [17.5, 59.6], [17.5, 59.0]]] } } }]
            },
            {
                event: { sv: "Snöfall", en: "Snowfall" },
                warningAreas: [{ warningLevel: { code: "YELLOW" }, approximateEnd: "2026-12-22T18:00:00Z", area: { geometry: { type: "Polygon", coordinates: [[[17.5, 59.0], [18.5, 59.0], [18.5, 59.6], [17.5, 59.6], [17.5, 59.0]]] } } }]
            }
        ], 59.33, 18.07, nowMs);
        assert.equal(smhiAlert.severity, "moderate");
        assert.equal(smhiAlert.eventEn, "Snowfall");
        assert.equal(smhiAlert.eventByLang.sv, "Snöfall");

        // 6) MeteoAlarm Atom CAP polygon (lat,lon order!)
        const maXml = `
            <feed>
                <entry>
                    <cap:status>Actual</cap:status>
                    <cap:event>Yellow Ice Warning</cap:event>
                    <cap:severity>Moderate</cap:severity>
                    <cap:onset>2026-12-22T06:00:00Z</cap:onset>
                    <cap:expires>2026-12-22T16:00:00Z</cap:expires>
                    <cap:polygon>51.3,-0.5 51.3,0.3 51.7,0.3 51.7,-0.5 51.3,-0.5</cap:polygon>
                </entry>
            </feed>`;
        const maEntries = alerts.parseMeteoAlarmAtomEntries(maXml);
        assert.equal(maEntries.length, 1);
        const maLondon = alerts.matchMeteoAlarmEntries(maEntries, 51.5074, -0.1278, nowMs, "MeteoAlarm / Met Office");
        assert.equal(maLondon.severity, "moderate");
        assert.equal(maLondon.eventEn, "Yellow Ice Warning");
        assert.equal(alerts.matchMeteoAlarmEntries(maEntries, 55.95, -3.19, nowMs), null, "Edinburgh must not match London CAP polygon");

        // 7) Hong Kong Observatory
        const hkoAlert = alerts.parseHkoAlerts({
            WRAIN: { code: "WRAINR", type: "Red", name: "Rainstorm Warning Signal", actionCode: "ISSUE", issueTime: "2026-12-22T07:00:00+08:00" }
        }, nowMs);
        assert.equal(hkoAlert.severity, "severe");
        assert.ok(hkoAlert.eventEn.includes("Red"));

        // 8) MeteoAlarm EMMA/NUTS geocode matching: Option A (Nominatim tokens) + Option C (explicit alertRegion code/name)
        const geoXml = `
            <feed>
                <entry>
                    <cap:status>Actual</cap:status>
                    <cap:event>Orange Rain-Flood Warning</cap:event>
                    <cap:severity>Severe</cap:severity>
                    <cap:onset>2026-12-22T06:00:00Z</cap:onset>
                    <cap:expires>2026-12-22T18:00:00Z</cap:expires>
                    <cap:areaDesc>Hautes-Pyrénées</cap:areaDesc>
                    <cap:geocode><valueName>NUTS3</valueName><value>FR626</value></cap:geocode>
                </entry>
                <entry>
                    <cap:status>Actual</cap:status>
                    <cap:event>Yellow Wind Warning</cap:event>
                    <cap:severity>Moderate</cap:severity>
                    <cap:onset>2026-12-22T06:00:00Z</cap:onset>
                    <cap:expires>2026-12-22T18:00:00Z</cap:expires>
                    <cap:areaDesc>Uusimaa, Päijät-Häme, Kymenlaakso</cap:areaDesc>
                    <cap:geocode><valueName>EMMA_ID</valueName><value>FI001</value></cap:geocode>
                </entry>
                <entry>
                    <cap:status>Actual</cap:status>
                    <cap:event>Yellow Wind Warning</cap:event>
                    <cap:severity>Moderate</cap:severity>
                    <cap:onset>2026-12-22T07:00:00Z</cap:onset>
                    <cap:expires>2026-12-22T18:00:00Z</cap:expires>
                    <cap:areaDesc>Uusimaa</cap:areaDesc>
                    <cap:geocode><valueName>EMMA_ID</valueName><value>FI001</value></cap:geocode>
                </entry>
            </feed>`;
        const geoEntries = alerts.parseMeteoAlarmAtomEntries(geoXml);
        assert.equal(geoEntries.length, 3);
        assert.deepEqual(geoEntries[0].geocodes, ["FR626"]);

        // Option A: Nominatim token matching (accent-insensitive + deduplicated!)
        const nomTokens = alerts.extractNominatimRegionTokens({ city: "Helsinki", state: "Uusimaa", country: "Finland" });
        const fiMatch = alerts.matchMeteoAlarmEntries(geoEntries, 60.17, 24.94, nowMs, "MeteoAlarm / FMI", { regionTokens: nomTokens });
        assert.equal(fiMatch.severity, "moderate");
        assert.equal(fiMatch.eventEn, "Yellow Wind Warning");
        assert.equal(fiMatch.count, 1, "Duplicate identical events across overlapping areas must be deduplicated");

        // Option A: Stop-word protection ("France" must NOT falsely match "Hautes-Pyrénées")
        assert.equal(
            alerts.matchMeteoAlarmEntries(geoEntries, 48.85, 2.35, nowMs, "MeteoAlarm / FR", { regionTokens: ["paris", "france"] }),
            null
        );

        // Option C: Explicit alertRegion matches exact EMMA/NUTS geocode OR accent-insensitive region name
        const byCode = alerts.matchMeteoAlarmEntries(geoEntries, 43.23, 0.07, nowMs, "MeteoAlarm / FR", { alertRegion: "fr626" });
        assert.equal(byCode.severity, "severe");
        assert.equal(byCode.eventEn, "Orange Rain-Flood Warning");
        const byName = alerts.matchMeteoAlarmEntries(geoEntries, 43.23, 0.07, nowMs, "MeteoAlarm / FR", { alertRegion: "Hautes-Pyrenees" });
        assert.equal(byName.eventEn, "Orange Rain-Flood Warning");
    });

    it("caches KNMI HTTP 403/429 rate-limit negatively across sibling instances to avoid duplicate blocked requests", async () => {
        let capsCalls = 0;
        global.fetch = async () => {
            capsCalls++;
            return { ok: false, status: 403, headers: new Headers() };
        };
        const metadataCache = new base.MetadataCache();
        const frameCache = new base.FrameCache();
        const viewport = base.computeViewportSpec({ lat: 52.37, lon: 4.9, zoomLevel: 8, width: "240px", height: "195px" });

        await assert.rejects(
            () => knmi.fetchData({ config: { timePast: 30, timeFuture: 60 }, viewport, frameCache, metadataCache }),
            (err) => err && err.errorCode === "RATE_LIMIT"
        );
        await assert.rejects(
            () => knmi.fetchData({ config: { timePast: 30, timeFuture: 60 }, viewport, frameCache, metadataCache }),
            (err) => err && err.errorCode === "RATE_LIMIT"
        );
        assert.equal(capsCalls, 1, "Second Benelux instance must fail over immediately via 2-min KNMI rate-limit negative cache");
    });

    it("skips green level-0 GeoSphere/MeteoAlarm entries and promotes surviving cached alerts when top alert expires", async () => {
        const nowMs = Date.parse("2026-12-22T10:00:00Z");

        // 1) GeoSphere wlevel === 0 ("keine Warnung") must be ignored
        assert.equal(alerts.parseGeoSphereAlerts({
            properties: {
                warnings: [
                    { properties: { rawinfo: { wtype: 2, wlevel: 0, start: Math.floor(nowMs / 1000), end: Math.floor(nowMs / 1000) + 3600 } } }
                ]
            }
        }, nowMs), null);

        // 2) MeteoAlarm "Green" / "No particular awareness" entry must be skipped
        const greenXml = `<feed><entry><cap:status>Actual</cap:status><cap:event>Green No particular awareness</cap:event><cap:severity>Minor</cap:severity><cap:areaDesc>Test</cap:areaDesc></entry></feed>`;
        assert.equal(alerts.parseMeteoAlarmAtomEntries(greenXml).length, 0);

        // 3) Raw-response caching: when top alert expires within the 10-min cache window, surviving second alert is promoted
        let nwsCalls = 0;
        global.fetch = async () => {
            nwsCalls++;
            return {
                ok: true,
                status: 200,
                headers: new Headers({ "content-type": "application/geo+json" }),
                json: async () => ({
                    features: [
                        { properties: { status: "Actual", event: "Severe Thunderstorm Warning", severity: "Severe", onset: "2026-12-22T09:30:00Z", expires: "2026-12-22T10:05:00Z" } },
                        { properties: { status: "Actual", event: "Wind Advisory", severity: "Minor", onset: "2026-12-22T09:00:00Z", expires: "2026-12-22T16:00:00Z" } }
                    ]
                })
            };
        };
        const mc = new base.MetadataCache();
        const first = await alerts.fetchExternalAlert(40.71, -74.01, nowMs, { metadataCache: mc });
        assert.equal(first.eventEn, "Severe Thunderstorm Warning");
        assert.equal(first.count, 2);

        // 6 minutes later (still within 10-min cache TTL!): Thunderstorm expired, Wind Advisory must still show without new fetch!
        const later = await alerts.fetchExternalAlert(40.71, -74.01, nowMs + 6 * 60 * 1000, { metadataCache: mc });
        assert.equal(nwsCalls, 1, "Second alert check within 10-min TTL must reuse cached raw NWS payload");
        assert.equal(later.eventEn, "Wind Advisory");
        assert.equal(later.count, 1);
    });

    it("avoids misrouting neighboring capitals (Zagreb, Bucharest, Chisinau, Trieste, Lublin) and handles edge cases in analysis/cache", async () => {
        // Border capitals must fall through to meteoalarm-geo (Nominatim ISO country) instead of Ukraine/Slovenia/Latvia rectangles
        assert.equal(alerts.resolveAlertSource(45.8150, 15.9819)?.id, "meteoalarm-geo", "Zagreb (Croatia) must not route to Slovenia");
        assert.equal(alerts.resolveAlertSource(45.6495, 13.7768)?.id, "meteoalarm-geo", "Trieste (Italy) must not route to Slovenia");
        assert.equal(alerts.resolveAlertSource(44.4268, 26.1025)?.id, "meteoalarm-geo", "Bucharest (Romania) must not route to Ukraine");
        assert.equal(alerts.resolveAlertSource(47.0105, 28.8638)?.id, "meteoalarm-geo", "Chisinau (Moldova) must not route to Ukraine");
        assert.equal(alerts.resolveAlertSource(51.2465, 22.5684)?.id, "meteoalarm-geo", "Lublin (Poland) must not route to Ukraine");
        assert.equal(alerts.resolveAlertSource(55.9349, 23.3137)?.id, "meteoalarm-geo", "Siauliai (Lithuania) must not route to Latvia");

        // rankAndDedupeAlerts skips empty/control-char top candidates so source/onset/expires always match items[0]
        const ranked = base.rankAndDedupeAlerts([
            { severity: "extreme", rank: 4, onsetMs: 1000, eventEn: "\u0000  ", eventDe: "", source: "Broken", onset: "2026-01-01T00:00:00Z" },
            { severity: "moderate", rank: 2, onsetMs: 2000, eventEn: "Heavy Rain", eventDe: "Starkregen", source: "RealFeed", onset: "2026-01-01T01:00:00Z", expires: "2026-01-01T03:00:00Z" }
        ]);
        assert.equal(ranked.eventEn, "Heavy Rain");
        assert.equal(ranked.source, "RealFeed");
        assert.equal(ranked.onset, "2026-01-01T01:00:00Z");

        // buildRadarAnalysisFromTimeline must not throw when timestampMs is omitted
        const noTs = base.buildRadarAnalysisFromTimeline([
            { mins: 0, rateMmH: 0 },
            { mins: 10, rateMmH: 1.5 },
            { mins: 20, rateMmH: 0 }
        ], 0.1, 120);
        assert.equal(noTs.hasPrecipitation, true);
        assert.equal(noTs.rainSummary.firstTimestamp, null);

        // MetadataCache promotes hot keys (true LRU) and sweeps expired entries before evicting live ones
        const mc = new base.MetadataCache(60000);
        mc.set("hot", { v: 1 }, 60000, 1000);
        for (let i = 0; i < 255; i++) {
            mc.set(`old-${i}`, { i }, 100, 1000);
        }
        assert.deepEqual(mc.get("hot", 1500), { v: 1 });
        mc.set("new", { v: 2 }, 60000, 1500);
        assert.deepEqual(mc.get("hot", 1600), { v: 1 }, "Recently read key must survive eviction via LRU + expired sweep");

        // Alert failures are negatively cached for 2 minutes so sibling instances don't pile onto a broken feed
        let failingCalls = 0;
        global.fetch = async () => {
            failingCalls++;
            return { ok: false, status: 503, headers: new Headers() };
        };
        const alertCache = new base.MetadataCache();
        const r1 = await alerts.fetchExternalAlert(40.71, -74.01, 2_000_000, { metadataCache: alertCache });
        const r2 = await alerts.fetchExternalAlert(40.71, -74.01, 2_030_000, { metadataCache: alertCache });
        assert.equal(r1, null);
        assert.equal(r2, null);
        assert.equal(failingCalls, 1, "Failing alert endpoint must be negatively cached for 2 minutes");

        // JMA HTTP 404 dry tiles are cached as 1x1 transparent PNGs so dry polls never re-request 404s or drop frames
        let jmaTileCalls = 0;
        const jmaNow = Date.parse("2026-12-22T14:00:00Z");
        global.fetch = async (url) => {
            const s = String(url);
            if (s.includes("targetTimes_N1.json")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => [{ basetime: "20261222140000", validtime: "20261222140000" }]
                };
            }
            if (s.includes("targetTimes_N2.json")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => [{ basetime: "20261222140000", validtime: "20261222141000" }]
                };
            }
            jmaTileCalls++;
            return { ok: false, status: 404, headers: new Headers() };
        };
        const jmaFrameCache = new base.FrameCache();
        const jmaMetaCache = new base.MetadataCache();
        const jmaVp = base.computeViewportSpec({ lat: 35.6895, lon: 139.6917, zoomLevel: 8, width: "200px", height: "200px" });
        const jmaRes1 = await jma.fetchData({ config: { timePast: 0, timeFuture: 10, frameStep: 10 }, nowMs: jmaNow, viewport: jmaVp, frameCache: jmaFrameCache, metadataCache: jmaMetaCache });
        const callsAfterFirst = jmaTileCalls;
        const jmaRes2 = await jma.fetchData({ config: { timePast: 0, timeFuture: 10, frameStep: 10 }, nowMs: jmaNow, viewport: jmaVp, frameCache: jmaFrameCache, metadataCache: jmaMetaCache });
        assert.equal(jmaRes1.frames.length, 2, "Dry JMA 404 frames must be preserved via transparent placeholders");
        assert.equal(jmaRes1.tilePixelMode, "jma-hrpns", "JMA must use numeric jma-hrpns decoding for unified clouds & LUT");
        assert.equal(jmaRes1.radarAnalysis?.hasPrecipitation, false, "Dry 404 JMA frames must produce dry radarAnalysis");
        assert.equal(jmaRes2.frames.length, 2);
        assert.equal(jmaTileCalls, callsAfterFirst, "Second poll must serve cached dry JMA tiles without re-fetching 404s");

        // JMA only populates even zoom levels (4, 6, 8, 10); odd viewports (z=7, z=9) must snap to even tileZoom
        const jmaVp7 = base.computeViewportSpec({ lat: 33.59, lon: 130.40, zoomLevel: 7, width: "300px", height: "210px" });
        const jmaVp9 = base.computeViewportSpec({ lat: 35.68, lon: 139.65, zoomLevel: 9, width: "260px", height: "220px" });
        assert.equal(base.computeVisibleTiles(jmaVp7, 10, 4, [4, 6, 8, 10]).tileZoom % 2, 0, "JMA z=7 must snap to even tileZoom");
        assert.equal(base.computeVisibleTiles(jmaVp9, 10, 4, [4, 6, 8, 10]).tileZoom % 2, 0, "JMA z=9 must snap to even tileZoom");

        // Verify JMA 8-color hrpns palette decoding
        assert.equal(base.decodeJmaHrpnsRgbToMmH(242, 242, 255, 0), 0, "Transparent JMA pixel must decode to 0");
        assert.equal(base.decodeJmaHrpnsRgbToMmH(242, 242, 255, 255), 0.45, "JMA <1 mm/h pale blue must decode to 0.45 mm/h");
        assert.equal(base.decodeJmaHrpnsRgbToMmH(160, 210, 255, 255), 2.2, "JMA 1-5 mm/h light blue must decode to 2.2 mm/h");
        assert.equal(base.decodeJmaHrpnsRgbToMmH(33, 140, 255, 255), 7.0, "JMA 5-10 mm/h blue must decode to 7.0 mm/h");
        assert.equal(base.decodeJmaHrpnsRgbToMmH(255, 40, 0, 255), 60.0, "JMA 50-80 mm/h red must decode to 60.0 mm/h");
        assert.equal(base.decodeJmaHrpnsRgbToMmH(180, 0, 104, 255), 85.0, "JMA >=80 mm/h magenta must decode to 85.0 mm/h");

        // Verify ECCC 1 km rain & snow WMS RGB ramp decoding
        assert.equal(base.decodeEcccRadarRgbToMmH(151, 203, 255, 0), 0, "Transparent ECCC pixel must decode to 0");
        assert.equal(base.decodeEcccRadarRgbToMmH(151, 203, 255, 255), 0.15, "ECCC light pale-blue must decode to 0.15 mm/h");
        assert.equal(base.decodeEcccRadarRgbToMmH(0, 248, 89, 255), 2.0, "ECCC bright green must decode to 2.0 mm/h");
        assert.equal(base.decodeEcccRadarRgbToMmH(254, 233, 0, 255), 16.0, "ECCC yellow must decode to 16.0 mm/h");
        assert.equal(base.decodeEcccRadarRgbToMmH(254, 30, 0, 255), 50.0, "ECCC red must decode to 50.0 mm/h");

        // Verify KNMI ADAGUC WMS RGB ramp decoding
        assert.equal(base.decodeKnmiRadarRgbToMmH(254, 254, 254, 255), 0, "KNMI pure white (0 mm/h) must decode to 0");
        assert.equal(base.decodeKnmiRadarRgbToMmH(172, 228, 255, 0), 0, "Transparent KNMI pixel must decode to 0");
        assert.equal(base.decodeKnmiRadarRgbToMmH(172, 228, 255, 255), 0.5, "KNMI 0.5 mm/h ice-blue must decode to 0.5");
        assert.equal(base.decodeKnmiRadarRgbToMmH(131, 205, 60, 255), 2.0, "KNMI 2.0 mm/h green must decode to 2.0");
        assert.equal(base.decodeKnmiRadarRgbToMmH(227, 52, 15, 255), 10.0, "KNMI 10.0 mm/h red must decode to 10.0");
        assert.equal(base.decodeKnmiRadarRgbToMmH(141, 1, 218, 255), 40.0, "KNMI 40.0 mm/h violet must decode to 40.0");
    });

    it("decodes IEM N0Q palette, upgrades standalone IEM to numeric mode, and extends US CONUS LibreWXR to +120m with HRRR (with soft fallback)", async () => {
        // 1) Palette decoding & clutter rejection
        assert.equal(base.decodeIemN0qRgbToMmH(0, 0, 0, 255), 0);
        assert.equal(base.decodeIemN0qRgbToMmH(138, 123, 133, 255), 0, "Clear-air clutter (< 5 dBZ) must map to 0");
        assert.equal(base.decodeIemN0qRgbToMmH(16, 205, 23, 0), 0, "Transparent pixel must map to 0");
        const mmh23 = base.decodeIemN0qRgbToMmH(16, 205, 23, 255);
        assert.ok(mmh23 >= 0.9 && mmh23 <= 1.1, `23 dBZ green should decode near 1.0 mm/h, got ${mmh23}`);
        const mmh43 = base.decodeIemN0qRgbToMmH(255, 196, 0, 255);
        assert.ok(mmh43 >= 16 && mmh43 <= 19, `43 dBZ yellow should decode near 17.8 mm/h, got ${mmh43}`);

        // Minimal 1x1 PNG buffer helper (valid PNG signature + IHDR + IDAT + IEND)
        const fakePng = Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVQI12NgAAIAAAUAAeImBZsAAAAASUVORK5CYII=",
            "base64"
        );
        const nowMs = Date.parse("2026-12-23T12:00:00Z");
        const hrrrInitIso = "2026-12-23T10:00:00Z";
        const usViewport = base.computeViewportSpec({ lat: 47.61, lon: -122.33, zoomLevel: 8, width: "250px", height: "250px" });

        // 2) Standalone IEM returns numeric tilePixelMode + isModelForecast flags
        global.fetch = async (url) => {
            const s = String(url);
            if (s.includes("n0q_0.json")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({ meta: { valid: "2026-12-23T12:00:00Z" } })
                };
            }
            if (s.includes("refd_0000.json")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({ model_init_utc: hrrrInitIso })
                };
            }
            return {
                ok: true, status: 200, headers: new Headers({ "content-type": "image/png" }),
                arrayBuffer: async () => fakePng.buffer.slice(fakePng.byteOffset, fakePng.byteOffset + fakePng.byteLength)
            };
        };

        const iemRes = await iem.fetchData({
            config: { timePast: 15, timeFuture: 60, frameStep: 15 },
            viewport: usViewport,
            frameCache: new base.FrameCache(),
            metadataCache: new base.MetadataCache()
        });
        assert.equal(iemRes.tilePixelMode, "iem-n0q");
        const nexradFrames = iemRes.frames.filter(f => f.mins <= 0);
        const hrrrFrames = iemRes.frames.filter(f => f.mins > 0);
        assert.ok(nexradFrames.length >= 2 && nexradFrames.every(f => f.isModelForecast === false && f.pixelMode === "iem-n0q"));
        assert.ok(hrrrFrames.length >= 2 && hrrrFrames.every(f => f.isModelForecast === true && f.pixelMode === "iem-n0q"));

        // 3) US CONUS LibreWXR seamlessly extends +75..+120m with IEM HRRR + uniform 15-min 2h sparkline
        const librePast = [-20, -10, 0].map(m => ({ time: Math.floor((nowMs + m * 60000) / 1000), path: `/v2/radar/${m}` }));
        const libreNowcast = [10, 20, 30, 40, 50, 60].map(m => ({ time: Math.floor((nowMs + m * 60000) / 1000), path: `/v2/radar/fc_${m}` }));
        let hrrrFail = false;
        global.fetch = async (url) => {
            const s = String(url);
            if (s.includes("weather-maps.json")) {
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({ host: "https://tilecache.librewxr.net", radar: { past: librePast, nowcast: libreNowcast } })
                };
            }
            if (s.includes("refd_0000.json")) {
                if (hrrrFail) return { ok: false, status: 503, headers: new Headers() };
                return {
                    ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
                    json: async () => ({ model_init_utc: hrrrInitIso })
                };
            }
            return {
                ok: true, status: 200, headers: new Headers({ "content-type": "image/png" }),
                arrayBuffer: async () => fakePng.buffer.slice(fakePng.byteOffset, fakePng.byteOffset + fakePng.byteLength)
            };
        };

        const hybridRes = await librewxr.fetchData({
            config: { timePast: 20, timeFuture: 120, frameStep: 10 },
            nowMs,
            viewport: usViewport,
            frameCache: new base.FrameCache(),
            metadataCache: new base.MetadataCache()
        });
        assert.equal(hybridRes.extendedByHrrr, true);
        assert.ok(Array.isArray(hybridRes.bbox3857) && hybridRes.bbox3857.length === 4);
        const maxHybridMin = Math.max(...hybridRes.frames.map(f => f.mins));
        assert.equal(maxHybridMin, 120, "US CONUS LibreWXR+HRRR must reach +120 min");
        const modelExtFrames = hybridRes.frames.filter(f => f.isModelForecast);
        assert.equal(modelExtFrames.length, 4, "Should append 4 HRRR frames (+75, +90, +105, +120 min)");
        assert.ok(modelExtFrames.every(f => f.sourceKind === "wms" && f.pixelMode === "iem-n0q"));
        assert.deepEqual(
            hybridRes.radarAnalysis.rainTimeline.map(p => p.mins),
            [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120],
            "Extended 2h sparkline must match the 10-min radar cadence 1:1 through +120m"
        );

        // 4) Soft fallback: if IEM HRRR fails, LibreWXR still returns its full -20..+60m timeline
        hrrrFail = true;
        const softFallbackRes = await librewxr.fetchData({
            config: { timePast: 20, timeFuture: 120, frameStep: 10 },
            nowMs,
            viewport: usViewport,
            frameCache: new base.FrameCache(),
            metadataCache: new base.MetadataCache()
        });
        assert.equal(softFallbackRes.extendedByHrrr, undefined);
        assert.equal(Math.max(...softFallbackRes.frames.map(f => f.mins)), 60);
    });
});
