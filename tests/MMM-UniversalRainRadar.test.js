"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Ajv = require("ajv");

const repoRoot = path.resolve(__dirname, "..");
const rendererSource = fs.readFileSync(path.join(repoRoot, "radarRenderer.js"), "utf8");
const moduleSource = fs.readFileSync(path.join(repoRoot, "MMM-UniversalRainRadar.js"), "utf8");
const enTranslations = JSON.parse(fs.readFileSync(path.join(repoRoot, "translations", "en.json"), "utf8"));
const deTranslations = JSON.parse(fs.readFileSync(path.join(repoRoot, "translations", "de.json"), "utf8"));
const schema = JSON.parse(fs.readFileSync(path.join(repoRoot, "config.schema.json"), "utf8"));
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));

function createFakeEl(tag, drawCalls) {
    const classes = new Set();
    const el = {
        tagName: tag.toUpperCase(),
        className: "",
        dataset: {},
        href: "",
        target: "",
        rel: "",
        src: "",
        alt: "",
        decoding: "",
        referrerPolicy: "",
        width: 0,
        height: 0,
        clientWidth: 350,
        clientHeight: 280,
        isConnected: true,
        classList: {
            add: (...cs) => cs.forEach(c => classes.add(c)),
            remove: (...cs) => cs.forEach(c => classes.delete(c)),
            contains: (c) => classes.has(c),
            toggle: (c, force) => (force ? classes.add(c) : classes.delete(c))
        },
        style: {},
        children: [],
        textContent: "",
        addEventListener() {},
        appendChild(c) { this.children.push(c); return c; },
        replaceChildren(...cs) { this.textContent = ""; this.children = cs; }
    };

    if (tag.toLowerCase() === "canvas") {
        el.getContext = () => ({
            globalAlpha: 1,
            imageSmoothingEnabled: true,
            createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
            getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
            clearRect: (x, y, w, h) => { drawCalls.push({ op: "clearRect", x, y, w, h }); },
            putImageData: (imgData, x, y, dx, dy, dw, dh) => { drawCalls.push({ op: "putImageData", x, y, dx, dy, dw, dh }); },
            drawImage: (img, dx, dy, dw, dh) => { drawCalls.push({ op: "drawImage", img, dx, dy, dw, dh }); }
        });
    }

    return el;
}

function createModuleHarness(mirrorLanguage = "en", identifier = "module_1_MMM-UniversalRainRadar") {
    let registered = null;
    const scheduledTimeouts = [];
    const drawCalls = [];
    const logs = [];
    const sentSockets = [];
    const createdImages = [];

    const mirrorDict = mirrorLanguage === "de" ? deTranslations : enTranslations;
    let nextTimerId = 1;

    class FakeImage {
        constructor() {
            this.decoding = "";
            this.onload = null;
            this.onerror = null;
            this._src = "";
            createdImages.push(this);
        }
        set src(v) {
            this._src = v;
            if (typeof this.onload === "function") this.onload();
        }
        get src() { return this._src; }
    }

    const sandbox = {
        console, Date, Math, Object, String, Array, Number, Boolean, URL, Float32Array, Float64Array, Uint8Array, Uint8ClampedArray, Uint32Array, Buffer,
        Image: FakeImage,
        atob: (b64) => Buffer.from(b64, "base64").toString("binary"),
        setInterval: (fn, delay) => {
            const id = nextTimerId++;
            scheduledTimeouts.push({ id, fn, delay, isInterval: true, cleared: false });
            return id;
        },
        clearInterval: (id) => {
            const entry = scheduledTimeouts.find(t => t.id === id);
            if (entry) entry.cleared = true;
        },
        setTimeout: (fn, delay) => {
            const id = nextTimerId++;
            scheduledTimeouts.push({ id, fn, delay, cleared: false });
            return id;
        },
        clearTimeout: (id) => {
            const entry = scheduledTimeouts.find(t => t.id === id);
            if (entry) entry.cleared = true;
        },
        Log: {
            info: (m) => logs.push(["INFO", m]),
            error: (m) => logs.push(["ERROR", m])
        },
        document: {
            hidden: false,
            _listeners: {},
            addEventListener(type, fn) {
                this._listeners[type] = this._listeners[type] || [];
                this._listeners[type].push(fn);
            },
            createElement: (tag) => createFakeEl(tag, drawCalls),
            createTextNode: (t) => ({ nodeType: 3, textContent: t })
        },
        ResizeObserver: class {
            observe() {}
            disconnect() {}
        },
        fetch: async (url) => {
            const filePath = path.join(repoRoot, url);
            return { ok: true, json: async () => JSON.parse(fs.readFileSync(filePath, "utf8")) };
        },
        Module: {
            register(name, def) {
                registered = Object.assign({
                    name,
                    identifier,
                    config: {},
                    sendSocketNotification(n, p) { sentSockets.push({ n, p }); },
                    file: (relPath) => relPath,
                    translate: (key, vars) => {
                        const tmpl = mirrorDict[key] ?? key;
                        if (!vars) return tmpl;
                        return tmpl.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
                    },
                    updateDom() {
                        this.lastDom = this.getDom();
                    }
                }, def);
            }
        }
    };

    const context = vm.createContext(sandbox);
    vm.runInContext(rendererSource, context);
    vm.runInContext(moduleSource, context);

    return { mod: registered, scheduledTimeouts, drawCalls, logs, sentSockets, createdImages, context };
}

function collectText(node) {
    if (!node) return "";
    if (node.nodeType === 3) return node.textContent || "";
    const parts = [];
    if (node.textContent) parts.push(node.textContent);
    if (Array.isArray(node.children)) {
        for (const c of node.children) parts.push(collectText(c));
    }
    return parts.join("");
}

describe("MMM-UniversalRainRadar.js, radarRenderer.js, schema & translations", () => {
    it("has zero runtime dependencies, zero CDN/Leaflet/OpenLayers references, and valid Ajv Draft-07 schema", () => {
        assert.equal(pkg.dependencies, undefined, "package.json must not declare runtime dependencies");
        assert.ok(!moduleSource.includes("cdn.jsdelivr.net"));
        assert.ok(!moduleSource.includes("innerHTML"));
        assert.ok(!rendererSource.includes("leaflet"));
        assert.ok(!rendererSource.includes("ol.js"));

        const ajv = new Ajv({ allErrors: true });
        const validate = ajv.compile(schema);
        const { mod } = createModuleHarness();
        assert.equal(mod.requiresVersion, "2.25.0");
        assert.equal(validate(mod.defaults), true, JSON.stringify(validate.errors));

        for (const providerId of ["auto", "dwd", "geosphere", "knmi", "metno", "eccc", "iem", "jma", "librewxr", "metno-global"]) {
            assert.equal(validate({ ...mod.defaults, provider: providerId }), true);
        }
        assert.equal(validate({ ...mod.defaults, provider: "invalid_provider" }), false);
        assert.equal(validate({ ...mod.defaults, carouselId: "slide_0" }), true);
        assert.equal(validate({ ...mod.defaults, carouselId: 1 }), true);
        assert.equal(validate({ ...mod.defaults, unknownKey: 123 }), false);

        // Translation parity & placeholder integrity across all registered languages (36)
        const registeredLangs = Object.keys(mod.getTranslations()).sort();
        assert.ok(registeredLangs.length >= 36, `Expected >= 36 translations, got ${registeredLangs.length}`);
        const schemaLangs = schema.properties.language.enum.filter(l => l !== "auto").sort();
        assert.deepEqual(schemaLangs, registeredLangs, "config.schema.json language enum must match SUPPORTED_TRANSLATIONS");

        const baseKeys = Object.keys(enTranslations).sort();
        const extractPlaceholders = (str) => [...String(str).matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
        for (const lang of registeredLangs) {
            assert.equal(validate({ ...mod.defaults, language: lang }), true, `Schema rejected language '${lang}'`);
            const dict = JSON.parse(fs.readFileSync(path.join(repoRoot, "translations", `${lang}.json`), "utf8"));
            assert.deepEqual(Object.keys(dict).sort(), baseKeys, `Translation keys mismatch in ${lang}.json`);
            for (const key of baseKeys) {
                assert.equal(typeof dict[key], "string", `${lang}.json[${key}] must be a string`);
                assert.ok(dict[key].length > 0, `${lang}.json[${key}] must not be empty`);
                assert.deepEqual(
                    extractPlaceholders(dict[key]),
                    extractPlaceholders(enTranslations[key]),
                    `Placeholder mismatch in ${lang}.json[${key}]`
                );
            }
        }
    });

    it("decodes MET Norway RGB palette to numeric mm/h and blends RGBA frames without mid-transition opacity dip", () => {
        const { context } = createModuleHarness();
        const lib = context.MMMUniversalRainRadar;
        const imgData = {
            width: 4,
            height: 1,
            data: new Uint8ClampedArray([
                0, 0, 0, 255,         // dry -> 0
                255, 255, 255, 255,   // no-data -> 0
                0, 170, 255, 255,     // 0.65 mm/h
                122, 0, 135, 255      // 22.0 mm/h
            ])
        };
        const mmh = lib.decodeYrImageDataToMmH(imgData);
        assert.equal(mmh[0], 0);
        assert.equal(mmh[1], 0);
        assert.ok(mmh[2] > 0.5 && mmh[2] < 1.0);
        assert.ok(mmh[3] >= 20);

        const dbzData = {
            width: 3,
            height: 1,
            data: new Uint8ClampedArray([
                0, 0, 0, 0,         // transparent -> 0
                47, 47, 47, 255,    // 15 dBZ -> ~0.31 mm/h
                68, 68, 68, 255     // 36 dBZ -> ~6.48 mm/h
            ])
        };
        const dbzMmh = lib.decodeDbzRawImageDataToMmH(dbzData);
        assert.equal(dbzMmh[0], 0);
        assert.ok(dbzMmh[1] > 0.25 && dbzMmh[1] < 0.4);
        assert.ok(dbzMmh[2] > 5.5 && dbzMmh[2] < 7.5);

        lib.applyYrChromaKey(imgData);
        assert.equal(imgData.data[3], 0);
        assert.equal(imgData.data[7], 0);
        assert.equal(imgData.data[11], 255);

        // Premultiplied RGBA extraction tracks active bounds cleanly
        const rgba = {
            width: 2,
            height: 2,
            data: new Uint8ClampedArray([
                0, 0, 0, 0,
                0, 200, 255, 255,
                0, 0, 0, 0,
                0, 0, 0, 0
            ])
        };
        const ext = lib.extractPremultipliedFrameData(rgba);
        assert.deepEqual({ ...ext.bounds }, { minX: 1, maxX: 1, minY: 0, maxY: 0 });
        assert.equal(ext.premul[4 + 1], 200);
        assert.equal(ext.premul[4 + 3], 255);
    });

    it("renders WMS frames with dynamic provider legend, dynamic Open-Meteo attribution, and pauses on PIR SCREEN_OFF", () => {
        const { mod, drawCalls, scheduledTimeouts, createdImages } = createModuleHarness("de");
        mod.config = { lat: 52.3676, lon: 4.9041, provider: "knmi", alwaysVisible: true, showLegend: true, legendPosition: "bottom" };
        mod.start();

        const nowMs = Date.now();
        mod.socketNotificationReceived("SHOW_RADAR", {
            instanceId: mod.getInstanceId(),
            show: true,
            providerMeta: {
                id: "knmi",
                name: "KNMI",
                attribution: "KNMI",
                usesOpenMeteo: true,
                renderMode: "wms",
                legendGradient: {
                    dark: "linear-gradient(to right, #84c5ff, #3b82f6, #e11d48)",
                    light: "linear-gradient(to right, #60a5fa, #2563eb, #dc2626)"
                }
            },
            precipType: "rain",
            rainSummary: { isOngoing: false, startsInMin: 15, durationMin: 30, continuesBeyondForecast: false },
            rainTimeline: [
                { mins: 0, rateMmH: 0 },
                { mins: 15, rateMmH: 1.5 },
                { mins: 30, rateMmH: 2.0 }
            ],
            radarPayload: {
                renderMode: "wms",
                bbox3857: [500000, 6800000, 600000, 6900000],
                frames: [
                    { timestamp: new Date(nowMs - 15 * 60000).toISOString(), mins: -15, frameUrl: "/MMM-UniversalRainRadar/frame/0123456789abcdef01234567" },
                    { timestamp: new Date(nowMs).toISOString(), mins: 0, frameUrl: "/MMM-UniversalRainRadar/frame/abcdef0123456789abcdef01" },
                    { timestamp: new Date(nowMs + 15 * 60000).toISOString(), mins: 15, frameUrl: "/MMM-UniversalRainRadar/frame/fedcba9876543210fedcba98" }
                ]
            }
        });

        // Trigger DOM check interval to attach basemap & start rendering
        const domCheck = scheduledTimeouts.find(t => t.isInterval && !t.cleared);
        assert.ok(domCheck);
        domCheck.fn();

        assert.equal(createdImages.length, 3);
        assert.ok(drawCalls.some(c => c.op === "drawImage"));
        assert.equal(mod.domRefs.legendBar.style.background, "linear-gradient(to right, #84c5ff, #3b82f6, #e11d48)");
        const attrText = collectText(mod.domRefs.attribution);
        assert.ok(attrText.includes("KNMI") && attrText.includes("Open-Meteo") && attrText.includes("OpenStreetMap"));

        // PIR SCREEN_OFF pauses animation immediately
        mod.notificationReceived("SCREEN_OFF");
        assert.equal(mod.isAnimationPaused(), true);
        assert.equal(mod.animationTimer, null);

        // SCREEN_ON resumes
        mod.notificationReceived("SCREEN_ON");
        assert.equal(mod.isAnimationPaused(), false);
        assert.ok(mod.animationTimer !== null);
    });

    it("aligns sparkline axis & dry horizon dynamically to the active radar forecast horizon (e.g. 60 min)", () => {
        const { mod } = createModuleHarness("de");
        mod.config = { alwaysVisible: true, showRainChart: true };
        mod.start();

        mod.socketNotificationReceived("SHOW_RADAR", {
            instanceId: mod.getInstanceId(),
            show: true,
            providerMeta: { id: "librewxr", attribution: "LibreWXR", usesOpenMeteo: true },
            forecastHorizonMin: 60,
            precipType: "rain",
            rainSummary: { isOngoing: true, startsInMin: 0, durationMin: 60, continuesBeyondForecast: true },
            rainTimeline: [
                { mins: 0, rateMmH: 1.0 },
                { mins: 15, rateMmH: 1.5 },
                { mins: 30, rateMmH: 2.0 },
                { mins: 45, rateMmH: 1.2 },
                { mins: 60, rateMmH: 0.8 }
            ]
        });

        const text = collectText(mod.lastDom);
        assert.ok(text.includes("+30m") && text.includes("+1h"), `Expected +30m/+1h axis, got: ${text}`);
        assert.ok(!text.includes("+2h"), `Axis must not exceed 60 min radar horizon: ${text}`);
    });

    it("supports displayMode: 'chartOnly' and localized error boxes", () => {
        const { mod } = createModuleHarness("en");
        mod.config = { displayMode: "chartOnly", alwaysVisible: true, locationLabel: "Tokyo" };
        mod.start();

        mod.socketNotificationReceived("SHOW_RADAR", {
            instanceId: mod.getInstanceId(),
            show: true,
            providerMeta: { id: "jma", attribution: "JMA", usesOpenMeteo: true },
            precipType: "rain",
            rainSummary: { isOngoing: true, startsInMin: 0, durationMin: 45, continuesBeyondForecast: false },
            rainTimeline: [{ mins: 0, rateMmH: 2.5 }, { mins: 15, rateMmH: 1.5 }]
        });

        const text = collectText(mod.lastDom);
        assert.ok(text.includes("Tokyo") && text.includes("Rain now") && text.includes("Open-Meteo"));
        assert.ok(!text.includes("OpenStreetMap"));
    });

    it("renders latlon-projected raw grids (GeoSphere Austria) via RadarGridRenderer", () => {
        const { context } = createModuleHarness("de");
        const lib = context.MMMUniversalRainRadar;
        assert.equal(lib.isValidLatLonBbox([46.8, 10.6, 47.75, 12.2]), true);
        assert.equal(lib.isValidLatLonBbox([48.0, 12.0, 47.0, 11.0]), false);

        const renderer = new lib.RadarGridRenderer({
            lat: 47.2692,
            lon: 11.4041,
            zoomLevel: 9,
            width: "200px",
            height: "200px",
            radarOpacity: 0.75,
            cloudBlur: 0,
            smoothAnimation: true
        });
        const uploadedRects = [];
        const canvas = {
            width: 0,
            height: 0,
            getContext: () => ({
                createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
                putImageData: (_img, _x, _y, dx, dy, dw, dh) => uploadedRects.push({ dx, dy, dw, dh }),
                clearRect: () => {}
            })
        };
        const mapContainer = { clientWidth: 100, clientHeight: 100 };
        const fullWet = Buffer.from(new Uint8Array(16).fill(140)).toString("base64");
        const ok = renderer.ingestPayload({
            projection: "latlon",
            bbox: [46.8, 10.6, 47.75, 12.2],
            rows: 4,
            cols: 4,
            scale: 1,
            frames: [
                { timestamp: "2026-12-21T16:00:00Z", mins: 0, b64: fullWet },
                { timestamp: "2026-12-21T16:15:00Z", mins: 15, b64: fullWet }
            ]
        }, canvas, mapContainer);
        assert.equal(ok, true);
        renderer.renderAtProgress(0.5, canvas);
        assert.equal(renderer.hasRenderedPixels, true);
        assert.ok(uploadedRects.length >= 1);
    });

    it("handles MMM-pages suspend/resume cleanly, emits VISIBILITY_STATE, waits for non-zero layout, and tags client logs with locationLabel", () => {
        const { mod, scheduledTimeouts, logs, sentSockets } = createModuleHarness("en", "module_pages_test");
        mod.config = {
            lat: 53.5511,
            lon: 9.9937,
            alwaysVisible: true,
            locationLabel: "P2·Garmisch",
            logLevel: "DEBUG"
        };
        mod.start();

        assert.ok(logs.some(([, m]) => m.includes("[MMM-UniversalRainRadar] [P2·Garmisch]")));

        // Module starts on a hidden page -> MMM-pages calls suspend()
        mod.suspend();
        assert.equal(mod.isSuspended, true);
        assert.equal(mod.isAnimationPaused(), true);
        assert.ok(sentSockets.some(s => s.n === "VISIBILITY_STATE" && s.p.suspended === true && s.p.screenOff === false));

        // First radar payload arrives while hidden on inactive page
        mod.socketNotificationReceived("SHOW_RADAR", {
            instanceId: mod.getInstanceId(),
            show: true,
            providerMeta: { id: "dwd", attribution: "DWD", usesOpenMeteo: false },
            rainTimeline: [{ mins: 0, rateMmH: 0 }],
            radarPayload: {
                renderMode: "wms",
                bbox3857: [500000, 6800000, 600000, 6900000],
                frames: [
                    { timestamp: new Date().toISOString(), mins: 0, frameUrl: "/MMM-UniversalRainRadar/frame/0123456789abcdef01234567" },
                    { timestamp: new Date(Date.now() + 600000).toISOString(), mins: 10, frameUrl: "/MMM-UniversalRainRadar/frame/abcdef0123456789abcdef01" }
                ]
            }
        });
        assert.equal(mod.basemapInitialized, false, "Hidden page must not initialize basemap or animate");
        assert.equal(mod.animationTimer, null);

        // Simulate display:none 0x0 layout right when resume() fires, then layout becomes visible
        mod.domRefs.map.clientWidth = 0;
        mod.domRefs.map.clientHeight = 0;
        mod.resume();
        assert.equal(mod.isSuspended, false);
        assert.ok(sentSockets.some(s => s.n === "VISIBILITY_STATE" && s.p.suspended === false));
        assert.equal(mod.basemapInitialized, false, "Must wait for non-zero layout instead of initializing 0x0");
        assert.ok(mod.domCheckTimer !== null);

        // Layout completes -> next domCheck tick initializes basemap and starts animation
        mod.domRefs.map.clientWidth = 260;
        mod.domRefs.map.clientHeight = 160;
        const domCheck = scheduledTimeouts.find(t => t.isInterval && !t.cleared);
        assert.ok(domCheck);
        domCheck.fn();
        assert.equal(mod.basemapInitialized, true);
        assert.ok(mod.animationTimer !== null);

        // Page rotates away -> suspend stops animation immediately
        mod.suspend();
        assert.equal(mod.animationTimer, null);
    });

    it("smoothly fades dry->wet transitions without snapping to 100% and finishes multi-tile frames even if one tile errors", () => {
        const { context } = createModuleHarness("en");
        const lib = context.MMMUniversalRainRadar;

        // 1) Numeric & RGBA dry->wet transition must blend smoothly instead of snapping to full intensity at frac=0.2
        const renderer = new lib.RadarImageRenderer({
            lat: 51.5, lon: -0.1, zoomLevel: 8, width: "100px", height: "100px",
            radarOpacity: 1.0, darkMode: true, smoothAnimation: true
        });
        const uploaded = [];
        const canvas = {
            width: 4,
            height: 4,
            getContext: () => ({
                createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
                putImageData: (img) => uploaded.push(new Uint8ClampedArray(img.data)),
                clearRect: () => {}
            })
        };
        renderer.canvasWidth = 4;
        renderer.canvasHeight = 4;
        renderer.imageData = canvas.getContext().createImageData(4, 4);
        renderer.imageData32 = new Uint32Array(renderer.imageData.data.buffer);
        renderer.tilePixelMode = "rgba";

        const dryFrame = { time: new Date(0), mins: 0, premul: new Uint8ClampedArray(4 * 4 * 4), pixelBounds: null, ready: true };
        const wetPremul = new Uint8ClampedArray(4 * 4 * 4);
        for (let i = 0; i < 16; i++) {
            wetPremul[i * 4] = 0;
            wetPremul[i * 4 + 1] = 200;
            wetPremul[i * 4 + 2] = 255;
            wetPremul[i * 4 + 3] = 200;
        }
        const wetFrame = { time: new Date(600000), mins: 10, premul: wetPremul, pixelBounds: { minX: 0, maxX: 3, minY: 0, maxY: 3 }, ready: true };
        renderer.radarFrames = [dryFrame, wetFrame];
        renderer.motionVectors = [{ dx: 0, dy: 0 }];

        // At frac=0.2 (smoothstep ~0.104), alpha must be gently faded (~21), NOT snapped to 200!
        renderer.renderAtProgress(0.2, canvas);
        assert.ok(uploaded.length > 0);
        const alphaAt02 = uploaded[uploaded.length - 1][3];
        assert.ok(alphaAt02 > 0 && alphaAt02 < 60, `Expected smooth fade-in alpha < 60 at frac=0.2, got ${alphaAt02}`);

        // 2) Tile frame with 1 failing URL and 1 valid URL must still mark frame ready
        const tileRenderer = new lib.RadarImageRenderer({
            lat: 51.5, lon: -0.1, zoomLevel: 8, width: "100px", height: "100px",
            radarOpacity: 0.75, darkMode: true, smoothAnimation: false
        });
        tileRenderer.ingestPayload({
            renderMode: "tiles",
            tileZoom: 8,
            frames: [{
                timestamp: new Date().toISOString(),
                mins: 0,
                tiles: [
                    { x: 10, y: 10, tx: 10, url: "/MMM-UniversalRainRadar/frame/0123456789abcdef01234567" },
                    { x: 11, y: 10, tx: 11, url: "invalid-url-triggers-onerror" }
                ]
            }]
        }, canvas, { clientWidth: 100, clientHeight: 100 });
        assert.equal(tileRenderer.radarFrames[0].ready, true, "Frame must complete even when a single tile fails");

        // 3) Unready frames during 5-min refresh must NOT clear the canvas (prevents flicker & dirty-rect desync)
        let clearCalls = 0;
        const refreshCanvas = {
            width: 4,
            height: 4,
            getContext: () => ({
                clearRect: () => { clearCalls++; },
                drawImage: () => {}
            })
        };
        const refreshRenderer = new lib.RadarImageRenderer({
            lat: 51.5, lon: -0.1, zoomLevel: 8, width: "100px", height: "100px",
            radarOpacity: 0.75, darkMode: true, smoothAnimation: true
        });
        refreshRenderer.canvasWidth = 4;
        refreshRenderer.canvasHeight = 4;
        refreshRenderer.radarFrames = [{ time: new Date(), mins: 0, img: null, composite: null, premul: null, numericGrid: null, ready: false }];
        refreshRenderer.renderAtProgress(0, refreshCanvas);
        assert.equal(clearCalls, 0, "Must not clearRect while replacement frames are still loading");
    });

    it("hides stale Auto-Hide radar on RADAR_ERROR even when showErrorStatus is false", () => {
        const { mod } = createModuleHarness("en");
        mod.config = { alwaysVisible: false, showErrorStatus: false };
        mod.start();

        mod.socketNotificationReceived("SHOW_RADAR", {
            instanceId: mod.getInstanceId(),
            show: true,
            providerMeta: { id: "dwd", attribution: "DWD", usesOpenMeteo: false },
            rainTimeline: [{ mins: 0, rateMmH: 1.5 }]
        });
        assert.equal(mod.showRadar, true);

        mod.socketNotificationReceived("RADAR_ERROR", {
            instanceId: mod.getInstanceId(),
            code: "TIMEOUT",
            status: null,
            isStale: true
        });
        assert.equal(mod.showRadar, false, "Stale radar must hide when alwaysVisible=false even if showErrorStatus=false");
        assert.equal(mod.lastDom.style.display, "none");
    });

    it("clears previous radar pixels when a 5-min refresh switches from wet to dry at identical canvas dimensions (no ghost pixels)", () => {
        const { context } = createModuleHarness("en");
        const lib = context.MMMUniversalRainRadar;
        let clearCalls = 0;
        const canvas = {
            width: 4,
            height: 4,
            getContext: () => ({
                createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
                putImageData: () => {},
                clearRect: () => { clearCalls++; }
            })
        };
        const r = new lib.RadarImageRenderer({
            lat: 51.5, lon: -0.1, zoomLevel: 8, width: "4px", height: "4px",
            radarOpacity: 0.75, darkMode: true, smoothAnimation: true
        });
        r.syncCanvasDimensions(canvas, { clientWidth: 4, clientHeight: 4 });
        const wetPremul = new Uint8ClampedArray(4 * 4 * 4).fill(200);
        r.radarFrames = [{ time: new Date(0), mins: 0, premul: wetPremul, pixelBounds: { minX: 0, maxX: 3, minY: 0, maxY: 3 }, ready: true }];
        r.renderAtProgress(0, canvas);
        assert.equal(r.hasRenderedPixels, true);

        // Simulate 5-minute refresh with identical canvas size -> imageData & hasRenderedPixels must stay synced
        r.syncCanvasDimensions(canvas, { clientWidth: 4, clientHeight: 4 });
        assert.equal(r.hasRenderedPixels, true, "syncCanvasDimensions at identical size must preserve hasRenderedPixels");

        // Now render a dry frame -> must clearRect to remove old wet pixels!
        r.radarFrames = [{ time: new Date(300000), mins: 0, premul: new Uint8ClampedArray(4 * 4 * 4), pixelBounds: null, ready: true }];
        r.renderAtProgress(0, canvas);
        assert.equal(clearCalls, 1, "Dry frame after same-size refresh must clearRect so no ghost pixels remain");
        assert.equal(r.hasRenderedPixels, false);

        // Security: tile URL template sanitizer rejects credentials, javascript:, and missing placeholders
        assert.equal(lib.sanitizeTileUrlTemplate("javascript:alert(1)"), lib.DEFAULT_MAP_TILE_URL);
        assert.equal(lib.sanitizeTileUrlTemplate("https://user:pass@tiles.example/{z}/{x}/{y}.png"), lib.DEFAULT_MAP_TILE_URL);
        assert.equal(lib.sanitizeTileUrlTemplate("https://tiles.example/no-placeholders.png"), lib.DEFAULT_MAP_TILE_URL);
        assert.equal(lib.sanitizeTileUrlTemplate("https://tiles.example/{z}/{x}/{y}.png"), "https://tiles.example/{z}/{x}/{y}.png");
    });

    it("cycles through all active weather warnings in the docked alert bar and pauses on suspend", () => {
        const { mod, scheduledTimeouts } = createModuleHarness("en");
        mod.config = { alwaysVisible: true, showAlerts: true, displayMode: "map" };
        mod.start();

        mod.socketNotificationReceived("SHOW_RADAR", {
            instanceId: mod.getInstanceId(),
            show: true,
            providerMeta: { id: "librewxr", attribution: "LibreWXR", usesOpenMeteo: true },
            rainTimeline: [{ mins: 0, rateMmH: 0 }],
            activeAlert: {
                severity: "severe",
                eventEn: "Severe thunderstorm warning",
                eventDe: "Schweres Gewitter",
                count: 3,
                items: [
                    { severity: "severe", eventEn: "Severe thunderstorm warning", eventDe: "Schweres Gewitter" },
                    { severity: "moderate", eventEn: "Moderate snow-ice warning", eventDe: "Schnee und Eis" },
                    { severity: "minor", eventEn: "Wind advisory", eventDe: "Windböen" }
                ]
            }
        });

        assert.equal(collectText(mod.domRefs.alertBar), "⚠ Severe thunderstorm warning1/3");
        assert.equal(mod.domRefs.alertBar.classList.contains("alert-severity-severe"), true);
        const cycleTimer = scheduledTimeouts.find(t => t.isInterval && t.delay === 4000 && !t.cleared);
        assert.ok(cycleTimer, "Must schedule 4s alert cycle interval when multiple warnings are active");

        cycleTimer.fn();
        assert.equal(collectText(mod.domRefs.alertBar), "⚠ Moderate snow-ice warning2/3");
        assert.equal(mod.domRefs.alertBar.classList.contains("alert-severity-moderate"), true);

        cycleTimer.fn();
        assert.equal(collectText(mod.domRefs.alertBar), "⚠ Wind advisory3/3");
        assert.equal(mod.domRefs.alertBar.classList.contains("alert-severity-minor"), true);

        mod.suspend();
        assert.equal(cycleTimer.cleared, true, "Alert cycle interval must stop on suspend (0% idle CPU)");
        assert.equal(mod.alertCycleTimer, null);

        mod.resume();
        assert.ok(mod.alertCycleTimer !== null, "Alert cycle interval must resume when module becomes visible again");
    });

    it("supports minimalist map mode via showHeader: false and countdown-only overlay via showTimestamp: false", () => {
        // 1) showHeader: false omits .rainradar-time completely
        const h1 = createModuleHarness("en");
        h1.mod.config = { alwaysVisible: true, showHeader: false, showTimeline: true, showRainChart: false, showLegend: false };
        h1.mod.start();
        h1.mod.socketNotificationReceived("SHOW_RADAR", {
            instanceId: h1.mod.getInstanceId(),
            show: true,
            providerMeta: { id: "dwd", attribution: "DWD", usesOpenMeteo: false },
            rainSummary: { isOngoing: true, startsInMin: 0, durationMin: 30, continuesBeyondForecast: false },
            rainTimeline: [{ mins: 0, rateMmH: 2.0 }]
        });
        assert.equal(h1.mod.domRefs.time, null, "showHeader: false must not create .rainradar-time overlay");
        assert.equal(h1.mod.domRefs.wrapper.classList.contains("has-countdown"), false);
        assert.equal(h1.mod.domRefs.timelineProgress !== undefined, true, "Timeline bar still renders when showTimeline: true");

        // 2) showTimestamp: false + showCountdown: true + showLegend: false shows only countdown when wet, hides cockpit completely when dry
        const h2 = createModuleHarness("en");
        h2.mod.config = { alwaysVisible: true, showHeader: true, showTimestamp: false, showCountdown: true, showLegend: false };
        h2.mod.start();
        h2.mod.socketNotificationReceived("SHOW_RADAR", {
            instanceId: h2.mod.getInstanceId(),
            show: true,
            providerMeta: { id: "dwd", attribution: "DWD", usesOpenMeteo: false },
            rainSummary: { isOngoing: false, startsInMin: 15, durationMin: 25, continuesBeyondForecast: false },
            rainTimeline: [{ mins: 15, rateMmH: 1.5 }]
        });
        h2.mod.updateTimeOverlay({ mins: 15, time: new Date("2026-12-22T12:15:00Z") });
        assert.equal(h2.mod.domRefs.time.style.display, "flex");
        assert.equal(collectText(h2.mod.domRefs.time), "Rain in ~15 Min (~25 Min)");

        // Switch to dry -> empty cockpit must hide itself cleanly
        h2.mod.rainSummary = null;
        h2.mod.updateTimeOverlay({ mins: 15, time: new Date("2026-12-22T12:15:00Z") });
        assert.equal(h2.mod.domRefs.time.style.display, "none");
        assert.equal(collectText(h2.mod.domRefs.time), "");

        // 2b) V2 Zero-Overlay Cockpit places inline legend in header when legendPosition="top" and preserves docked footer legend when legendPosition="bottom"
        const hTop = createModuleHarness("en");
        hTop.mod.config = { alwaysVisible: true, showHeader: true, showLegend: true, legendPosition: "top" };
        hTop.mod.start();
        hTop.mod.socketNotificationReceived("SHOW_RADAR", {
            instanceId: hTop.mod.getInstanceId(),
            show: true,
            providerMeta: { id: "dwd", attribution: "DWD", usesOpenMeteo: false },
            rainTimeline: [{ mins: 0, rateMmH: 1.5 }]
        });
        assert.equal(hTop.mod.domRefs.legend.className.includes("legend-inline"), true, "Default top legend must dock inline inside cockpit row 2");
        assert.equal(hTop.mod.domRefs.cockpitRow2.children.includes(hTop.mod.domRefs.legend), true);

        const hBot = createModuleHarness("en");
        hBot.mod.config = { alwaysVisible: true, showHeader: true, showLegend: true, legendPosition: "bottom" };
        hBot.mod.start();
        hBot.mod.socketNotificationReceived("SHOW_RADAR", {
            instanceId: hBot.mod.getInstanceId(),
            show: true,
            providerMeta: { id: "dwd", attribution: "DWD", usesOpenMeteo: false },
            rainTimeline: [{ mins: 0, rateMmH: 1.5 }]
        });
        assert.equal(hBot.mod.domRefs.legend.className.includes("legend-inline"), false, "legendPosition: 'bottom' must keep docked footer legend");
        assert.equal(hBot.mod.domRefs.footer.children.includes(hBot.mod.domRefs.legend), true);

        // 3) Empty-label alert entries must be filtered out of getAlertItems() so cycling never flashes blank
        h2.mod.activeAlert = {
            severity: "moderate",
            eventEn: "Wind Warning",
            items: [
                { severity: "moderate", eventEn: "Wind Warning" },
                { severity: "minor", eventEn: "   ", eventDe: "" }
            ]
        };
        assert.equal(h2.mod.getAlertItems().length, 1);

        // 4) RadarGridRenderer.buildProjectionLut clears canvas even when pixel dimensions stay identical (no ghost pixels on bbox shift)
        let gridClears = 0;
        const gridCanvas = {
            width: 4,
            height: 4,
            getContext: () => ({
                createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
                putImageData: () => {},
                clearRect: () => { gridClears++; }
            })
        };
        const gr = new h2.context.MMMUniversalRainRadar.RadarGridRenderer({
            lat: 53.55, lon: 9.99, zoomLevel: 9, width: "4px", height: "4px",
            radarOpacity: 0.75, darkMode: true, smoothAnimation: true
        });
        gr.radarBbox = [100, 100, 110, 110];
        gr.gridRows = 11;
        gr.gridCols = 11;
        gr.hasRenderedPixels = true;
        gr.buildProjectionLut(gridCanvas, { clientWidth: 4, clientHeight: 4 });
        assert.equal(gridClears, 1, "Re-allocating buffers at identical canvas size must clearRect so stale pixels cannot linger");
    });

    it("decodes IEM N0Q pixels to numeric mm/h and smoothly blends live radar into HRRR model frames across NOW and +60m", () => {
        const rendererLib = createModuleHarness("en").context.MMMUniversalRainRadar;
        // 1) Palette decoding in browser renderer (clutter stripped, rain decoded via Marshall-Palmer)
        const imgData = {
            width: 3,
            height: 1,
            data: new Uint8ClampedArray([
                138, 123, 133, 255, // clear-air clutter (< 5 dBZ) -> 0
                16, 205, 23, 255,   // 23 dBZ green -> ~1.0 mm/h
                255, 196, 0, 255    // 43 dBZ yellow -> ~17.8 mm/h
            ])
        };
        const decoded = rendererLib.decodeIemN0qImageDataToMmH(imgData);
        assert.equal(decoded[0], 0, "Clear-air clutter must decode to 0 mm/h");
        assert.ok(decoded[1] >= 0.9 && decoded[1] <= 1.1, `23 dBZ green should decode near 1.0 mm/h, got ${decoded[1]}`);
        assert.ok(decoded[2] >= 16 && decoded[2] <= 19, `43 dBZ yellow should decode near 17.8 mm/h, got ${decoded[2]}`);

        // 2) Standalone IEM NOW blend: NEXRAD wet (10 mm/h) -> HRRR dry (0 mm/h) must ramp smoothly instead of vanishing
        const w = 16, h = 16;
        const wetGrid = new Float32Array(w * h);
        const dryGrid = new Float32Array(w * h);
        for (let y = 6; y <= 10; y++) {
            for (let x = 6; x <= 10; x++) wetGrid[y * w + x] = 10.0;
        }
        const wetBounds = { minCol: 6, maxCol: 10, minRow: 6, maxRow: 10 };
        const iemRenderer = new rendererLib.RadarImageRenderer({ smoothAnimation: true, darkMode: true, radarOpacity: 0.75 });
        iemRenderer.canvasWidth = w;
        iemRenderer.canvasHeight = h;
        iemRenderer.tilePixelMode = "iem-n0q";
        iemRenderer.radarFrames = [
            { mins: -15, time: new Date(0), isModelForecast: false, numericGrid: wetGrid, gridBounds: wetBounds, motionGrid: null },
            { mins: 0, time: new Date(15 * 60000), isModelForecast: false, numericGrid: wetGrid, gridBounds: wetBounds, motionGrid: null },
            { mins: 15, time: new Date(30 * 60000), isModelForecast: true, rawNumericGrid: dryGrid, numericGrid: dryGrid, gridBounds: null, motionGrid: null },
            { mins: 30, time: new Date(45 * 60000), isModelForecast: true, rawNumericGrid: dryGrid, numericGrid: dryGrid, gridBounds: null, motionGrid: null },
            { mins: 45, time: new Date(60 * 60000), isModelForecast: true, rawNumericGrid: dryGrid, numericGrid: dryGrid, gridBounds: null, motionGrid: null },
            { mins: 60, time: new Date(75 * 60000), isModelForecast: true, rawNumericGrid: dryGrid, numericGrid: dryGrid, gridBounds: null, motionGrid: null }
        ];
        assert.equal(iemRenderer.applyRadarToModelBlend(), true);
        const cIdx = 8 * w + 8;
        assert.ok(iemRenderer.radarFrames[2].numericGrid[cIdx] > 5.0, "+15m HRRR must retain strong live NEXRAD blend");
        assert.ok(iemRenderer.radarFrames[3].numericGrid[cIdx] > 3.0 && iemRenderer.radarFrames[3].numericGrid[cIdx] < iemRenderer.radarFrames[2].numericGrid[cIdx], "+30m HRRR must fade smoothly below +15m");
        assert.ok(iemRenderer.radarFrames[4].numericGrid[cIdx] > 1.0 && iemRenderer.radarFrames[4].numericGrid[cIdx] < iemRenderer.radarFrames[3].numericGrid[cIdx], "+45m HRRR must fade smoothly below +30m");
        assert.equal(iemRenderer.radarFrames[5].numericGrid[cIdx], 0, "+60m HRRR must converge to 100% HRRR");

        // 3) Hour-2 LibreWXR (+60m) -> HRRR (+70/+80/+90m) splice: continuous linear fade over 30 min
        const hybridRenderer = new rendererLib.RadarImageRenderer({ smoothAnimation: true, darkMode: true, radarOpacity: 0.75 });
        hybridRenderer.canvasWidth = w;
        hybridRenderer.canvasHeight = h;
        hybridRenderer.tilePixelMode = "dbz-raw";
        hybridRenderer.radarFrames = [
            { mins: 50, time: new Date(50 * 60000), isModelForecast: false, numericGrid: wetGrid, gridBounds: wetBounds, motionGrid: null },
            { mins: 60, time: new Date(60 * 60000), isModelForecast: false, numericGrid: wetGrid, gridBounds: wetBounds, motionGrid: null },
            { mins: 70, time: new Date(70 * 60000), isModelForecast: true, rawNumericGrid: dryGrid, numericGrid: dryGrid, gridBounds: null, motionGrid: null },
            { mins: 80, time: new Date(80 * 60000), isModelForecast: true, rawNumericGrid: dryGrid, numericGrid: dryGrid, gridBounds: null, motionGrid: null },
            { mins: 90, time: new Date(90 * 60000), isModelForecast: true, rawNumericGrid: dryGrid, numericGrid: dryGrid, gridBounds: null, motionGrid: null }
        ];
        assert.equal(hybridRenderer.applyRadarToModelBlend(), true);
        assert.ok(Math.abs(hybridRenderer.radarFrames[2].numericGrid[cIdx] - 3.33) < 0.1, "+70m HRRR must blend ~33% LibreWXR +60m");
        assert.ok(Math.abs(hybridRenderer.radarFrames[3].numericGrid[cIdx] - 1.67) < 0.1, "+80m HRRR must blend ~17% LibreWXR +60m");
        assert.equal(hybridRenderer.radarFrames[4].numericGrid[cIdx], 0, "+90m HRRR must converge to 100% HRRR");

        // 3b) Uniform cadence resampling: 10-min LibreWXR (-10..+60m) + odd 15-min HRRR (+65, +80, +95, +110, +125m)
        //     must produce exact 10-min slots (-10, 0, +10..+60, +70, +80, +90, +100, +110, +120m) with zero 60->80 jump!
        const uniR = new rendererLib.RadarImageRenderer({ smoothAnimation: true, darkMode: true, radarOpacity: 0.75, frameStep: 10, timeFuture: 120 });
        const t0 = Date.parse("2026-12-28T07:40:00Z");
        const dummyCanvas = { width: 16, height: 16, getContext: () => ({ createImageData: (cw, ch) => ({ width: cw, height: ch, data: new Uint8ClampedArray(cw * ch * 4) }), putImageData: () => {}, clearRect: () => {} }) };
        uniR.ingestPayload({
            renderMode: "tiles",
            tilePixelMode: "dbz-raw",
            bbox3857: [0, 0, 1000, 1000],
            frames: [
                ...[-10, 0, 10, 20, 30, 40, 50, 60].map(m => ({ timestamp: new Date(t0 + m * 60000).toISOString(), mins: m, tiles: [] })),
                ...[65, 80, 95, 110, 125].map(m => ({ timestamp: new Date(t0 + m * 60000).toISOString(), mins: m, sourceKind: "wms", pixelMode: "iem-n0q", isModelForecast: true, frameUrl: "/MMM-UniversalRainRadar/frame/aaaaaaaaaaaaaaaaaaaaaaaa" }))
            ]
        }, dummyCanvas, { clientWidth: 16, clientHeight: 16 });
        assert.equal(
            uniR.radarFrames.map(f => f.mins).join(","),
            "-10,0,10,20,30,40,50,60,70,80,90,100,110,120",
            "Mixed 10m LibreWXR + 15m HRRR must unify onto exact 10-min cadence through +120m"
        );
        // Simulate loaded HRRR source grids & verify advection-resampling populates +70..+120m grids
        for (const src of uniR.modelSourceFrames) {
            src.rawNumericGrid = new Float32Array(w * h).fill(src.mins === 65 ? 6.0 : 12.0);
            src.numericGrid = src.rawNumericGrid;
            src.gridW = w;
            src.gridH = h;
            src.gridPad = 0;
            src.ready = true;
        }
        assert.equal(uniR.resampleModelFramesToCadence(), true);
        const f70 = uniR.radarFrames.find(f => f.mins === 70);
        assert.ok(f70.ready && Math.abs(f70.numericGrid[cIdx] - 8.0) < 0.2, "+70m resampled between +65m (6 mm/h) and +80m (12 mm/h) should interpolate to ~8 mm/h");

        // 4) Diagonal advection morphing must never leave black corner cutouts at (0, h-1) or (w-1, 0)
        const edgeW = 24, edgeH = 24;
        const fullWet = new Float32Array(edgeW * edgeH).fill(8.0);
        const fullBounds = { minCol: 0, maxCol: edgeW - 1, minRow: 0, maxRow: edgeH - 1 };
        const edgeImg = { width: edgeW, height: edgeH, data: new Uint8ClampedArray(edgeW * edgeH * 4) };
        const edgeCtx = {
            createImageData: () => edgeImg,
            putImageData: () => {},
            clearRect: () => {}
        };
        const edgeCanvas = { width: edgeW, height: edgeH, getContext: () => edgeCtx };
        const edgeR = new rendererLib.RadarImageRenderer({ smoothAnimation: true, darkMode: true, radarOpacity: 0.8 });
        edgeR.canvasWidth = edgeW;
        edgeR.canvasHeight = edgeH;
        edgeR.tilePixelMode = "dbz-raw";
        edgeR.imageData = edgeImg;
        edgeR.imageData32 = new Uint32Array(edgeImg.data.buffer);
        edgeR.radarFrames = [
            { mins: 0, time: new Date(0), numericGrid: fullWet, gridBounds: fullBounds, gridW: edgeW, gridH: edgeH, gridPad: 0 },
            { mins: 10, time: new Date(600000), numericGrid: fullWet, gridBounds: fullBounds, gridW: edgeW, gridH: edgeH, gridPad: 0 }
        ];
        edgeR.motionVectors = [{ dx: -10, dy: -10 }];
        edgeR.renderAtProgress(0.5, edgeCanvas);
        const alphaAt = (x, y) => edgeImg.data[(y * edgeW + x) * 4 + 3];
        assert.ok(alphaAt(0, edgeH - 1) > 100, "Bottom-left corner must remain wet during diagonal advection");
        assert.ok(alphaAt(edgeW - 1, 0) > 100, "Top-right corner must remain wet during diagonal advection");
        assert.ok(alphaAt(0, 0) > 100 && alphaAt(edgeW - 1, edgeH - 1) > 100, "All four corners must stay artifact-free");
    });

    it("docks left/right legends outside map stage and preserves sparkline cursor across wide cadences and refreshes", () => {
        // 1) Docked right legend rail sits inside .rainradar-stage-row beside .rainradar-map-stage (zero map overlay)
        const h = createModuleHarness("en");
        h.mod.config = { alwaysVisible: true, showLegend: true, legendPosition: "right", showRainChart: true };
        h.mod.start();
        h.mod.socketNotificationReceived("SHOW_RADAR", {
            instanceId: h.mod.getInstanceId(),
            show: true,
            providerMeta: { id: "librewxr", attribution: "LibreWXR", usesOpenMeteo: true },
            forecastHorizonMin: 120,
            rainSummary: { isOngoing: true, durationMin: 60, continuesBeyondForecast: false, peakRateMmH: 2.0 },
            rainTimeline: [
                { mins: 0, rateMmH: 2.0 },
                { mins: 30, rateMmH: 1.5 },
                { mins: 60, rateMmH: 0.8 },
                { mins: 90, rateMmH: 0 },
                { mins: 120, rateMmH: 0 }
            ]
        });
        const findNodeByClass = (root, cls) => {
            if (!root) return null;
            if ((root.classList && root.classList.contains(cls)) || String(root.className || "").split(/\s+/).includes(cls)) return root;
            for (const ch of (root.children || [])) {
                const found = findNodeByClass(ch, cls);
                if (found) return found;
            }
            return null;
        };
        const stageRow = findNodeByClass(h.mod.lastDom, "rainradar-stage-row");
        assert.ok(stageRow, "Right legend must create .rainradar-stage-row");
        assert.equal(stageRow.children[0].className.includes("rainradar-map-stage"), true);
        assert.equal(stageRow.children[1].className.includes("legend-vertical"), true);
        assert.equal(findNodeByClass(h.mod.domRefs.mapStage, "legend-vertical"), null, "Side legend must not overlay inside .rainradar-map-stage");

        // 2) Dynamic sparkline cursor tolerance handles 30-min bar spacing (frame at +20m matches +30m bar within half-slot)
        h.mod.updateSparklineCursor(20);
        assert.equal(h.mod.activeSparklineIdx, 1, "30-min sparkline must highlight nearest bar at +20m");

        // 3) Live refresh updates header countdown even while suspended and preserves active bar highlight
        h.mod.renderer = { radarFrames: [{ mins: 30, time: new Date() }] };
        h.mod.animProgress = 0;
        h.mod.suspend();
        h.mod.socketNotificationReceived("SHOW_RADAR", {
            instanceId: h.mod.getInstanceId(),
            show: true,
            providerMeta: { id: "librewxr", attribution: "LibreWXR", usesOpenMeteo: true },
            forecastHorizonMin: 120,
            rainSummary: { isOngoing: false, startsInMin: 25, durationMin: 40, continuesBeyondForecast: false, peakRateMmH: 3.0 },
            rainTimeline: [
                { mins: 0, rateMmH: 0 },
                { mins: 30, rateMmH: 3.0 },
                { mins: 60, rateMmH: 1.0 },
                { mins: 90, rateMmH: 0 },
                { mins: 120, rateMmH: 0 }
            ]
        });
        assert.ok(h.mod.domRefs.countdown.textContent.includes("25"), "Countdown must update on refresh even while suspended");
        assert.equal(h.mod.activeSparklineIdx, 1, "updateRainChart must immediately re-highlight active sparkline bar");

        // 4) JMA hrpns client-side decoder converts discrete 8-color tiles into numeric mm/h
        const jmaGrid = h.context.MMMUniversalRainRadar.decodeJmaHrpnsImageDataToMmH({
            width: 3,
            height: 1,
            data: new Uint8ClampedArray([
                242, 242, 255, 0,   // transparent dry -> 0
                242, 242, 255, 255, // <1 mm/h -> 0.45
                250, 245, 0, 255    // 20-30 mm/h -> 24.0
            ])
        });
        assert.equal(jmaGrid[0], 0);
        assert.ok(Math.abs(jmaGrid[1] - 0.45) < 0.01);
        assert.ok(Math.abs(jmaGrid[2] - 24.0) < 0.01);

        // 5) ECCC client-side decoder converts GeoMet rain/snow WMS pixels into numeric mm/h
        const ecccGrid = h.context.MMMUniversalRainRadar.decodeEcccRadarImageDataToMmH({
            width: 3,
            height: 1,
            data: new Uint8ClampedArray([
                151, 203, 255, 0,   // transparent dry -> 0
                151, 203, 255, 255, // light pale-blue -> 0.15
                0, 248, 89, 255     // bright green -> 2.0
            ])
        });
        assert.equal(ecccGrid[0], 0);
        assert.ok(Math.abs(ecccGrid[1] - 0.15) < 0.01);
        assert.ok(Math.abs(ecccGrid[2] - 2.0) < 0.01);

        // 6) KNMI client-side decoder & blue snow palette across LUT, sparkline bars, and legend
        const knmiGrid = h.context.MMMUniversalRainRadar.decodeKnmiRadarImageDataToMmH({
            width: 3,
            height: 1,
            data: new Uint8ClampedArray([
                254, 254, 254, 255, // pure white 0 mm/h -> 0
                172, 228, 255, 255, // 0.5 mm/h -> 0.5
                248, 131, 11, 255   // 5.0 mm/h -> 5.0
            ])
        });
        assert.equal(knmiGrid[0], 0);
        assert.ok(Math.abs(knmiGrid[1] - 0.5) < 0.01);
        assert.ok(Math.abs(knmiGrid[2] - 5.0) < 0.01);

        const snowH = createModuleHarness("en");
        snowH.mod.config = { alwaysVisible: true, showLegend: true, legendPosition: "top", showRainChart: true, darkMode: true };
        snowH.mod.start();
        snowH.mod.socketNotificationReceived("SHOW_RADAR", {
            instanceId: snowH.mod.getInstanceId(),
            show: true,
            precipType: "snow",
            providerMeta: {
                id: "dwd",
                attribution: "DWD",
                usesOpenMeteo: false,
                legendGradient: { dark: "linear-gradient(to right, #00e5ff, #00ff55, #ffee00)", light: "linear-gradient(to right, #0077ff, #00b844)" }
            },
            rainSummary: { isOngoing: true, durationMin: 60, continuesBeyondForecast: false, peakRateMmH: 2.0 },
            rainTimeline: [{ mins: 0, rateMmH: 2.0 }, { mins: 10, rateMmH: 4.0 }]
        });
        assert.ok(snowH.mod.domRefs.legendBar.style.background.includes("#bae6fd"), "Snow mode must switch legend to icy blue snow gradient");
        const snowBarColor = snowH.mod.getIntensityColor(4.0);
        const rainBarColor = snowH.context.MMMUniversalRainRadar.getIntensityColor(4.0, true, "rain");
        assert.notEqual(snowBarColor, rainBarColor, "Snow sparkline bar color must differ visually from rain yellow/green");
        const snowRenderer = snowH.context.MMMUniversalRainRadar.createRadarRenderer("wms", snowH.mod.config);
        const rainLutByte = snowRenderer.colorLut[512 * 4 + 1]; // green channel mid-intensity for rain
        assert.equal(snowRenderer.setPrecipType("snow"), true);
        const snowLutBlue = snowRenderer.colorLut[512 * 4 + 2]; // blue channel mid-intensity for snow
        assert.ok(snowLutBlue > 200 && snowRenderer.colorLut[512 * 4 + 1] !== rainLutByte, "Snow LUT must shift radar clouds to blue tones");
    });

    it("resolves local frame URLs with MagicMirror basePath and rejects unsafe basePath values", () => {
        const token = "0123456789abcdef01234567";
        const rawUrl = `/MMM-UniversalRainRadar/frame/${token}`;

        const loadRendererInContext = (extraGlobals = {}) => {
            const ctx = vm.createContext({
                console,
                Math,
                Date,
                Number,
                Array,
                Object,
                Map,
                Set,
                Float32Array,
                Uint8Array,
                Uint8ClampedArray,
                Uint32Array,
                Int32Array,
                ...extraGlobals
            });
            ctx.globalThis = ctx;
            vm.runInContext(rendererSource, ctx);
            return ctx.MMMUniversalRainRadar;
        };

        // Default root basePath
        const rootLib = loadRendererInContext();
        assert.equal(rootLib.sanitizeLocalFrameUrl(rawUrl), rawUrl);
        assert.equal(rootLib.sanitizeLocalFrameUrl(`MMM-UniversalRainRadar/frame/${token}`), rawUrl);
        assert.equal(rootLib.sanitizeLocalFrameUrl("https://evil.example/frame.png"), null);

        // Explicit MagicMirror config.basePath (with and without trailing slash)
        const subSlashLib = loadRendererInContext({ config: { basePath: "/mirror/" } });
        assert.equal(subSlashLib.sanitizeLocalFrameUrl(rawUrl), `/mirror/MMM-UniversalRainRadar/frame/${token}`);

        const subNoSlashLib = loadRendererInContext({ config: { basePath: "/home/mm" } });
        assert.equal(subNoSlashLib.sanitizeLocalFrameUrl(rawUrl), `/home/mm/MMM-UniversalRainRadar/frame/${token}`);

        // Fallback to location.pathname when config.basePath is absent
        const locLib = loadRendererInContext({ location: { pathname: "/magicmirror/index.html" } });
        assert.equal(locLib.sanitizeLocalFrameUrl(rawUrl), `/magicmirror/MMM-UniversalRainRadar/frame/${token}`);

        // Unsafe basePath values must fall back safely to "/"
        for (const badBase of ["//evil.com/", "https://evil.com/", "/../secret/", "/mirror?x=1", "/mirror#frag"]) {
            const badLib = loadRendererInContext({ config: { basePath: badBase } });
            assert.equal(badLib.sanitizeLocalFrameUrl(rawUrl), rawUrl, `Unsafe basePath '${badBase}' must fall back to '/'`);
        }
    });
});
