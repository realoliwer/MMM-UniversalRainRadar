(() => {
    "use strict";

    const LOG_LEVELS = { NONE: 0, ERROR: 1, INFO: 2, DEBUG: 3 };
    const DEFAULT_MAP_TILE_URL = "https://tile.openstreetmap.de/{z}/{x}/{y}.png";
    const DOM_CHECK_INTERVAL_MS = 50;
    const DOM_CHECK_MAX_RETRIES = 50;
    const DEFAULT_ANIMATION_FPS = 15;
    const PERF_LOG_INTERVAL_MS = 60000;
    const ALERT_CYCLE_INTERVAL_MS = 4000;
    const POWER_NOTIFICATION_RE = /(PIR|SCREEN|MONITOR|PRESENCE|DISPLAY|SLEEP|WAKE|SUSPEND)/i;
    const MAX_SEARCH_RADIUS_KM = 50;
    const MAX_SPARKLINE_BARS = 48;
    const SAFE_GRADIENT_RE = /^linear-gradient\((?:to (?:right|top)|[0-9]{1,3}deg)(?:,\s*#[0-9a-f]{3,8}){2,10}\)$/i;

    function hasOwn(obj, key) {
        return Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key);
    }

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = text;
        return node;
    }

    function getMonotonicMs() {
        return typeof performance !== "undefined" && typeof performance.now === "function"
            ? performance.now()
            : Date.now();
    }

    function parseConfigNumber(value, fallback, min, max) {
        const lib = globalThis.MMMUniversalRainRadar;
        if (lib && typeof lib.parseFiniteNumber === "function") {
            return lib.parseFiniteNumber(value, fallback, min, max);
        }
        if (value === null || value === undefined || typeof value === "boolean") return fallback;
        if (typeof value === "string" && value.trim() === "") return fallback;
        const num = Number(value);
        return Number.isFinite(num) ? Math.max(min, Math.min(max, num)) : fallback;
    }

    function formatCssDimension(value, fallback) {
        if (typeof value === "number" && Number.isFinite(value) && value > 0) {
            return `${value}px`;
        }
        if (typeof value === "string" && value.trim().length > 0) {
            return value.trim();
        }
        return fallback;
    }

    function sanitizeCssGradient(gradient, vertical = false) {
        if (typeof gradient !== "string") return null;
        const trimmed = gradient.trim();
        if (!SAFE_GRADIENT_RE.test(trimmed)) return null;
        return vertical
            ? trimmed.replace(/^linear-gradient\(to right,/i, "linear-gradient(to top,")
            : trimmed;
    }

    const PRECIP_META = {
        rain: { expected: "RAIN_EXPECTED", noun: "PRECIP_RAIN" },
        snow: { expected: "SNOW_EXPECTED", noun: "PRECIP_SNOW" },
        sleet: { expected: "SLEET_EXPECTED", noun: "PRECIP_SLEET" },
        hail: { expected: "HAIL_EXPECTED", noun: "PRECIP_HAIL" }
    };

    const ERROR_REASON_KEYS = {
        TIMEOUT: "ERROR_REASON_TIMEOUT",
        NETWORK: "ERROR_REASON_NETWORK",
        NO_DATA: "ERROR_REASON_NO_DATA",
        OUT_OF_COVERAGE: "ERROR_REASON_OUT_OF_COVERAGE",
        STALE_DATA: "ERROR_REASON_STALE_DATA",
        INVALID_RESPONSE: "ERROR_REASON_INVALID",
        RATE_LIMIT: "ERROR_REASON_RATE_LIMIT"
    };

    const SUPPORTED_TRANSLATIONS = {
        en: "translations/en.json",
        de: "translations/de.json",
        nl: "translations/nl.json",
        fr: "translations/fr.json",
        nb: "translations/nb.json",
        sv: "translations/sv.json",
        fi: "translations/fi.json",
        da: "translations/da.json",
        ja: "translations/ja.json",
        es: "translations/es.json",
        it: "translations/it.json",
        pt: "translations/pt.json",
        pl: "translations/pl.json",
        cs: "translations/cs.json",
        sk: "translations/sk.json",
        hu: "translations/hu.json",
        sl: "translations/sl.json",
        hr: "translations/hr.json",
        ro: "translations/ro.json",
        el: "translations/el.json",
        bg: "translations/bg.json",
        uk: "translations/uk.json",
        ru: "translations/ru.json",
        tr: "translations/tr.json",
        is: "translations/is.json",
        et: "translations/et.json",
        lv: "translations/lv.json",
        lt: "translations/lt.json",
        ko: "translations/ko.json",
        "zh-cn": "translations/zh-cn.json",
        "zh-tw": "translations/zh-tw.json",
        th: "translations/th.json",
        id: "translations/id.json",
        vi: "translations/vi.json",
        hi: "translations/hi.json",
        ar: "translations/ar.json"
    };

    const FALLBACK_TRANSLATIONS = {
        PAST: "PAST",
        NOW: "NOW",
        FORECAST: "FORECAST",
        RAIN_EXPECTED: " - Rain expected:",
        SNOW_EXPECTED: " - Snow expected:",
        SLEET_EXPECTED: " - Sleet expected:",
        HAIL_EXPECTED: " - Hail expected:",
        PRECIP_RAIN: "Rain",
        PRECIP_SNOW: "Snow",
        PRECIP_SLEET: "Sleet",
        PRECIP_HAIL: "Hail",
        COUNTDOWN_NOW: "{precip} now ({duration} Min)",
        COUNTDOWN_UPCOMING: "{precip} in ~{minutes} Min ({duration} Min)",
        COUNTDOWN_NEARBY: "{precip} nearby (≤{radius} km)",
        LOADING: "Loading radar data...",
        LIGHT: "Light",
        HEAVY: "Heavy",
        DRY: "Dry",
        NO_PRECIP_EXPECTED: "No precipitation expected",
        DRY_AT_LOCATION: "Dry at location",
        NEXT_2H: "next 2h",
        NEXT_HOURS: "next {hours}h",
        NEXT_MINUTES: "next {minutes} min",
        MIN: "Min",
        ATTR_RADAR: "Radar",
        ATTR_FORECAST: "Forecast",
        ERROR_TITLE: "Rain Radar",
        ERROR_NO_DATA: "No current data",
        ERROR_STALE: "Data outdated",
        ERROR_REASON_HTTP: "Radar API error (HTTP {status})",
        ERROR_REASON_TIMEOUT: "API request timed out",
        ERROR_REASON_NETWORK: "No network connection",
        ERROR_REASON_NO_DATA: "No radar data available",
        ERROR_REASON_OUT_OF_COVERAGE: "Location outside selected provider coverage",
        ERROR_REASON_STALE_DATA: "Radar data outdated (check clock)",
        ERROR_REASON_INVALID: "Invalid API response",
        ERROR_REASON_RATE_LIMIT: "Provider rate limit reached",
        ERROR_REASON_UNKNOWN: "API temporarily unavailable"
    };

    Module.register("MMM-UniversalRainRadar", {
        requiresVersion: "2.25.0",

        defaults: {
            lat: 53.5511,
            lon: 9.9937,
            provider: "auto",
            customApiUrl: null,
            zoomLevel: 9,
            updateInterval: 10 * 60 * 1000,
            showIfRainWithin: 120,
            rainSearchRadius: 0,
            minPrecipitation: 0.1,
            alwaysVisible: false,
            displayMode: "map",
            locationLabel: null,

            timePast: 30,
            timeFuture: 120,
            frameStep: 10,
            animationSpeed: 2000,
            nowFrameDelay: 0,
            loopEndDelay: 1500,
            smoothAnimation: true,
            animationFps: DEFAULT_ANIMATION_FPS,

            width: "350px",
            height: "350px",
            border: "none",
            markerSymbol: "fa-home",
            markerColor: "#ff0000",
            cloudBlur: 12,
            darkMode: true,
            mapOpacity: null,
            radarOpacity: 0.75,
            mapTileUrl: DEFAULT_MAP_TILE_URL,

            showHeader: true,
            showTimestamp: true,
            showLegend: true,
            legendPosition: "bottom",
            showCountdown: true,
            showRainChart: true,
            showTimeline: true,
            showAlerts: true,
            alertRegion: null,
            showSearchRadius: false,
            showErrorStatus: true,

            language: "auto",
            logLevel: "ERROR"
        },

        getScripts: function() {
            return [this.file("radarRenderer.js")];
        },

        getStyles: function() {
            return ["MMM-UniversalRainRadar.css", "font-awesome.css"];
        },

        getTranslations: function() {
            return SUPPORTED_TRANSLATIONS;
        },

        getInstanceId: function() {
            return this.identifier || "default";
        },

        interpolateTemplate: function(template, vars) {
            if (!vars || typeof template !== "string") return template;
            return template.replace(/\{(\w+)\}/g, (match, key) => (
                Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : match
            ));
        },

        t: function(key, vars = null) {
            if (hasOwn(this.customTranslations, key) && typeof this.customTranslations[key] === "string") {
                return this.interpolateTemplate(this.customTranslations[key], vars);
            }

            if (typeof this.translate === "function") {
                const translated = vars ? this.translate(key, vars) : this.translate(key);
                if (translated && translated !== key) {
                    return translated;
                }
            }

            const fallback = hasOwn(FALLBACK_TRANSLATIONS, key) ? FALLBACK_TRANSLATIONS[key] : key;
            return this.interpolateTemplate(fallback, vars);
        },

        loadCustomTranslations: async function() {
            const loadSeq = (this.translationLoadSeq || 0) + 1;
            this.translationLoadSeq = loadSeq;

            const lang = typeof this.config.language === "string"
                ? this.config.language.trim().toLowerCase()
                : "auto";

            if (!lang || lang === "auto") {
                this.customTranslations = null;
                return;
            }

            const baseLang = lang.includes("-") ? lang.split("-")[0] : lang;
            const resolvedLang = hasOwn(SUPPORTED_TRANSLATIONS, lang)
                ? lang
                : (hasOwn(SUPPORTED_TRANSLATIONS, baseLang) ? baseLang : null);
            const relPath = resolvedLang ? SUPPORTED_TRANSLATIONS[resolvedLang] : null;
            if (!relPath) {
                this.log("ERROR", `Unsupported module language '${this.config.language}'. Falling back to MagicMirror language.`);
                this.customTranslations = null;
                return;
            }

            if (typeof this.file !== "function" || typeof fetch !== "function") {
                return;
            }

            try {
                const res = await fetch(this.file(relPath));
                if (loadSeq !== this.translationLoadSeq) return;
                if (!res.ok) throw new Error(`Status ${res.status}`);
                const parsed = await res.json();
                if (loadSeq !== this.translationLoadSeq) return;
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                    throw new Error("Invalid translation JSON");
                }
                this.customTranslations = parsed;
                this.log("DEBUG", `Loaded custom module language override: '${lang}'.`);
                this.refreshTranslatedLabels();
            } catch (error) {
                if (loadSeq !== this.translationLoadSeq) return;
                this.log("ERROR", `Failed to load translation file '${relPath}': ${error.message}`);
                this.customTranslations = null;
            }
        },

        getLocationLabel: function() {
            if (typeof this.config?.locationLabel !== "string") return "";
            return this.config.locationLabel.trim().slice(0, 40);
        },

        isChartOnlyMode: function() {
            return String(this.config?.displayMode || "map").toLowerCase() === "chartonly";
        },

        getActiveBaseLanguage: function() {
            const raw = String(this.config?.language || "auto").toLowerCase().trim();
            if (raw && raw !== "auto") {
                return raw.includes("-") ? raw.split("-")[0] : raw;
            }
            if (this.t("DRY") === "Trocken") return "de";
            if (this.t("DRY") === "Sec") return "fr";
            if (this.t("DRY") === "Torrt") return "sv";
            if (this.t("DRY") === "Tørt") return "no";
            return "en";
        },

        isGermanLanguage: function() {
            return this.getActiveBaseLanguage() === "de";
        },

        getAlertItems: function() {
            if (!this.config.showAlerts || !this.activeAlert || typeof this.activeAlert !== "object") return [];
            const rawList = Array.isArray(this.activeAlert.items) && this.activeAlert.items.length > 0
                ? this.activeAlert.items
                : [this.activeAlert];
            return rawList.filter(item => item && typeof item === "object" && Boolean(this.formatSingleAlertLabel(item)));
        },

        formatSingleAlertLabel: function(item) {
            if (!item || typeof item !== "object") return "";
            const baseLang = this.getActiveBaseLanguage();
            const byLang = item.eventByLang && typeof item.eventByLang === "object"
                ? item.eventByLang
                : null;
            const langLookup = (baseLang === "nb" || baseLang === "nn") ? "no" : baseLang;
            let text = (byLang && typeof byLang[langLookup] === "string" && byLang[langLookup]) || "";
            if (!text) {
                text = baseLang === "de"
                    ? (item.eventDe || item.eventEn || "")
                    : (item.eventEn || item.eventDe || "");
            }
            return typeof text === "string" ? text.trim() : "";
        },

        getActiveAlertEntry: function() {
            const items = this.getAlertItems();
            if (items.length === 0) return null;
            const idx = ((this.alertCycleIndex || 0) % items.length + items.length) % items.length;
            const current = items[idx];
            const label = this.formatSingleAlertLabel(current);
            if (!label) return null;
            const rawSev = typeof current.severity === "string" ? current.severity.toLowerCase() : "minor";
            const severity = ["minor", "moderate", "severe", "extreme"].includes(rawSev) ? rawSev : "minor";
            return {
                text: `⚠ ${label}`,
                severity,
                index: idx,
                total: items.length
            };
        },

        formatAlertBadgeText: function() {
            const entry = this.getActiveAlertEntry();
            if (!entry) return "";
            return entry.total > 1 ? `${entry.text} (${entry.index + 1}/${entry.total})` : entry.text;
        },

        populateAlertContent: function(container, entry) {
            const nodes = [el("span", "rainradar-alert-text", entry.text)];
            if (entry.total > 1) {
                nodes.push(el("span", "rainradar-alert-counter", `${entry.index + 1}/${entry.total}`));
            }
            container.replaceChildren(...nodes);
        },

        buildAlertBadgeElement: function() {
            const entry = this.getActiveAlertEntry();
            if (!entry) return null;
            const badge = el("div", `rainradar-alert-badge alert-severity-${entry.severity}`);
            this.populateAlertContent(badge, entry);
            return badge;
        },

        updateDockedAlertBar: function() {
            const bar = this.domRefs.alertBar;
            if (!bar) return;
            const entry = this.getActiveAlertEntry();
            bar.classList.remove("alert-severity-minor", "alert-severity-moderate", "alert-severity-severe", "alert-severity-extreme");
            if (!entry) {
                bar.replaceChildren();
                bar.style.display = "none";
                return;
            }
            bar.classList.add(`alert-severity-${entry.severity}`);
            this.populateAlertContent(bar, entry);
            bar.style.display = "flex";
        },

        stopAlertCycle: function() {
            if (this.alertCycleTimer) {
                clearInterval(this.alertCycleTimer);
                this.alertCycleTimer = null;
            }
        },

        startAlertCycle: function() {
            this.stopAlertCycle();
            if (!this.showRadar || this.isAnimationPaused()) return;
            const items = this.getAlertItems();
            if (items.length <= 1) return;
            this.alertCycleTimer = setInterval(() => {
                if (!this.showRadar || this.isAnimationPaused()) {
                    this.stopAlertCycle();
                    return;
                }
                const currentItems = this.getAlertItems();
                if (currentItems.length <= 1) {
                    this.stopAlertCycle();
                    return;
                }
                this.alertCycleIndex = ((this.alertCycleIndex || 0) + 1) % currentItems.length;
                if (this.isChartOnlyMode()) {
                    this.updateChartOnlyHeader();
                } else {
                    this.updateDockedAlertBar();
                }
            }, ALERT_CYCLE_INTERVAL_MS);
        },

        getErrorTitleText: function() {
            const loc = this.getLocationLabel();
            const prefix = loc ? `${this.t("ERROR_TITLE")} (${loc})` : this.t("ERROR_TITLE");
            return `${prefix}: ${this.t("ERROR_NO_DATA")}`;
        },

        getLoadingOrErrorText: function() {
            return this.radarError && this.config.showErrorStatus
                ? `⚠ ${this.t("ERROR_NO_DATA")} · ${this.formatErrorReason(this.radarError)}`
                : this.t("LOADING");
        },

        populateAttributionElement: function(container, includeOsm = true) {
            if (!container) return;
            const nodes = [];
            const meta = this.providerMeta;
            const radarName = meta?.attribution || "Radar";
            let radarUrl = null;
            if (typeof meta?.attributionUrl === "string" && /^https:\/\//i.test(meta.attributionUrl.trim())) {
                try {
                    const parsed = new URL(meta.attributionUrl.trim());
                    if (parsed.protocol === "https:" && !parsed.username && !parsed.password) {
                        radarUrl = parsed.toString();
                    }
                } catch {
                    radarUrl = null;
                }
            }
            const usesOpenMeteo = Boolean(meta?.usesOpenMeteo);

            const makeLink = (label, href, title = "") => {
                const link = el("a", null, label);
                link.href = href;
                link.target = "_blank";
                link.rel = "noopener noreferrer";
                if (title) link.title = title;
                return link;
            };

            if (includeOsm) {
                nodes.push(document.createTextNode(`${this.t("ATTR_RADAR")}: `));
                nodes.push(radarUrl ? makeLink(radarName, radarUrl) : document.createTextNode(radarName));
                if (usesOpenMeteo) {
                    nodes.push(document.createTextNode(` · ${this.t("ATTR_FORECAST")}: `));
                    nodes.push(makeLink("Open-Meteo.com", "https://open-meteo.com/", "Weather data by Open-Meteo.com (CC BY 4.0)"));
                }
                nodes.push(document.createTextNode(" · © "));
                nodes.push(makeLink("OpenStreetMap", "https://www.openstreetmap.org/copyright", "© OpenStreetMap contributors (ODbL)"));
            } else if (usesOpenMeteo) {
                nodes.push(document.createTextNode(`${this.t("ATTR_FORECAST")}: `));
                nodes.push(makeLink("Open-Meteo.com", "https://open-meteo.com/", "Weather data by Open-Meteo.com (CC BY 4.0)"));
            } else {
                nodes.push(document.createTextNode(`${this.t("ATTR_RADAR")}: `));
                nodes.push(radarUrl ? makeLink(radarName, radarUrl) : document.createTextNode(radarName));
            }
            container.replaceChildren(...nodes);
        },

        applyLegendGradient: function() {
            const barEl = this.domRefs.legendBar;
            if (!barEl) return;
            const gradObj = this.providerMeta?.legendGradient;
            if (!gradObj || typeof gradObj !== "object") {
                barEl.style.background = "";
                return;
            }
            const raw = this.config.darkMode === false ? gradObj.light : gradObj.dark;
            const isVertical = this.domRefs.legend && this.domRefs.legend.classList.contains("legend-vertical");
            const safe = sanitizeCssGradient(raw, isVertical);
            barEl.style.background = safe || "";
        },

        refreshTranslatedLabels: function() {
            if (!this.showRadar) {
                if (this.radarError && this.config.showErrorStatus) {
                    if (this.domRefs.errorTitle) {
                        this.domRefs.errorTitle.textContent = this.getErrorTitleText();
                    }
                    if (this.domRefs.errorReason) {
                        this.domRefs.errorReason.textContent = this.formatErrorReason(this.radarError);
                    }
                }
                return;
            }

            if (this.domRefs.legendLight) {
                this.domRefs.legendLight.textContent = this.t("LIGHT");
            }
            if (this.domRefs.legendHeavy) {
                this.domRefs.legendHeavy.textContent = this.t("HEAVY");
            }
            if (this.domRefs.attribution) {
                this.populateAttributionElement(this.domRefs.attribution, !this.isChartOnlyMode());
            }

            this.updateRainChart();
            if (this.isChartOnlyMode()) {
                this.updateChartOnlyHeader();
                return;
            }
            this.updateDockedAlertBar();
            const frames = this.renderer ? this.renderer.radarFrames : [];
            if (frames.length > 0) {
                const idx = Math.min(Math.round(this.animProgress), frames.length - 1);
                this.updateTimeOverlay(frames[idx]);
            } else if (this.domRefs.time) {
                if (this.config.showTimestamp === false && !(this.radarError && this.config.showErrorStatus)) {
                    this.domRefs.time.style.display = "none";
                } else {
                    this.domRefs.time.style.display = "";
                    this.domRefs.time.textContent = this.getLoadingOrErrorText();
                }
            }
        },

        isDebugLogging: function() {
            return String(this.config?.logLevel || "ERROR").toUpperCase() === "DEBUG";
        },

        debugClient: function(message) {
            if (!this.isDebugLogging()) return;
            this.log("DEBUG", message);
            if (typeof this.sendSocketNotification === "function") {
                this.sendSocketNotification("CLIENT_DEBUG", {
                    instanceId: this.getInstanceId(),
                    message: String(message)
                });
            }
        },

        resetPerfStats: function() {
            this.perfStats = {
                windowStartMs: getMonotonicMs(),
                frames: 0,
                uploads: 0,
                clears: 0,
                skips: 0,
                renderMsSum: 0,
                renderMsMax: 0,
                dirtyRatioSum: 0
            };
        },

        flushPerfStats: function(reason = "60s") {
            if (!this.isDebugLogging() || !this.perfStats || this.perfStats.frames === 0) return;
            const stats = this.perfStats;
            const elapsedMs = Math.max(1, getMonotonicMs() - stats.windowStartMs);
            const elapsedSec = (elapsedMs / 1000).toFixed(1);
            const actualFps = ((stats.frames * 1000) / elapsedMs).toFixed(1);
            const targetFps = this.config.smoothAnimation
                ? Math.round(parseConfigNumber(this.config.animationFps, DEFAULT_ANIMATION_FPS, 1, 30))
                : "discrete";
            const avgMs = (stats.renderMsSum / stats.frames).toFixed(2);
            const maxMs = stats.renderMsMax.toFixed(2);
            const dims = this.renderer ? `${this.renderer.canvasWidth}x${this.renderer.canvasHeight}` : "0x0";
            const providerId = this.providerMeta?.id || "unknown";
            this.debugClient(
                `[Perf][${providerId}] (${reason}, ${elapsedSec}s) actualFps=${actualFps}/${targetFps}, renderMs avg=${avgMs} max=${maxMs}, uploads=${stats.uploads}/${stats.frames} (skips=${stats.skips}, clears=${stats.clears}, canvas=${dims})`
            );
            this.resetPerfStats();
        },

        log: function(level, message) {
            const configuredKey = String(this.config?.logLevel || "ERROR").toUpperCase();
            const configLevel = hasOwn(LOG_LEVELS, configuredKey) ? LOG_LEVELS[configuredKey] : LOG_LEVELS.ERROR;
            const msgLevel = hasOwn(LOG_LEVELS, level) ? LOG_LEVELS[level] : LOG_LEVELS.INFO;

            if (msgLevel <= configLevel) {
                const loc = this.getLocationLabel();
                const prefix = loc ? `[${this.name}] [${loc}] ` : `[${this.name}] `;
                if (level === "ERROR") {
                    Log.error(prefix + message);
                } else if (level === "DEBUG") {
                    Log.info(`${prefix}[DEBUG] ${message}`);
                } else {
                    Log.info(prefix + message);
                }
            }
        },

        start: function() {
            this.config = Object.assign({}, this.defaults, this.config);

            this.showRadar = false;
            this.isSuspended = false;
            this.isScreenOff = false;
            this.radarError = null;
            this.providerMeta = null;
            this.forecastHorizonMin = 120;
            this.currentPrecipType = null;
            this.activeAlert = null;
            this.alertCycleIndex = 0;
            this.alertCycleTimer = null;
            this.rainSummary = null;
            this.rainTimeline = [];
            this.sparklineBars = [];
            this.activeSparklineIdx = -1;
            this.lastSparklineFrameMins = null;
            this.customTranslations = null;

            this.domRefs = {};
            this.basemapInitialized = false;
            this.lastMapWidth = 0;
            this.lastMapHeight = 0;
            this.resizeObserver = null;
            this.observedMapEl = null;
            this.domCheckTimer = null;
            this.animationTimer = null;

            this.pendingRadarPayload = null;
            this.renderer = null;
            this.animProgress = 0;
            this.lastTickMs = 0;
            this.lastDisplayedFrameIdx = -1;
            this.pausedNowThisLoop = false;
            this.lastTimelineColor = null;
            this.lastTimelineTransform = null;
            this.resetPerfStats();

            if (!this.boundVisibilityHandler && typeof document !== "undefined" && typeof document.addEventListener === "function") {
                this.boundVisibilityHandler = () => {
                    if (document.hidden) {
                        this.flushPerfStats("hidden");
                        this.debugClient("[PIR] Document hidden (visibilitychange) -> animationPaused=true.");
                        this.clearDomCheckTimer();
                        this.stopAnimation();
                        this.stopAlertCycle();
                    } else {
                        this.debugClient(`[PIR] Document visible (visibilitychange) -> screenOff=${this.isScreenOff}, suspended=${this.isSuspended}, animationPaused=${this.isAnimationPaused()}.`);
                        if (this.showRadar && !this.isAnimationPaused()) {
                            this.startAlertCycle();
                            if (!this.basemapInitialized && !this.hasVisibleMapLayout()) {
                                this.waitForMapContainer();
                            } else {
                                this.applyRadarUpdate();
                            }
                        }
                    }
                };
                document.addEventListener("visibilitychange", this.boundVisibilityHandler);
            }

            const effectiveFps = Math.round(parseConfigNumber(this.config.animationFps, DEFAULT_ANIMATION_FPS, 1, 30));
            this.log(
                "INFO",
                `Module version 0.1.0 started (provider=${this.config.provider}, mode=${this.isChartOnlyMode() ? "chartOnly" : "map"}, zoom=${this.config.zoomLevel}, darkMode=${this.config.darkMode !== false}, smoothAnimation=${this.config.smoothAnimation}, fps=${effectiveFps}, language=${this.config.language}).`
            );
            this.loadCustomTranslations();
            this.sendSocketNotification("CONFIG", Object.assign({}, this.config, {
                instanceId: this.getInstanceId()
            }));
        },

        getDom: function() {
            const needsReinit = this.showRadar && this.basemapInitialized;
            if (needsReinit) {
                this.clearDomCheckTimer();
                this.stopAnimation();
                if (this.resizeObserver) {
                    this.resizeObserver.disconnect();
                    this.resizeObserver = null;
                }
                this.observedMapEl = null;
                this.basemapInitialized = false;
                this.lastMapWidth = 0;
                this.lastMapHeight = 0;
                this.lastDisplayedFrameIdx = -1;
            }

            const wrapper = el("div", "rainradar-wrapper");
            const widthCss = formatCssDimension(this.config.width, "350px");
            wrapper.dataset.instanceId = this.getInstanceId();
            if (this.providerMeta?.id) {
                wrapper.dataset.provider = this.providerMeta.id;
            }
            wrapper.style.width = widthCss;
            wrapper.style.height = formatCssDimension(this.config.height, "350px");
            wrapper.style.border = this.config.border;
            if (widthCss.toLowerCase() !== "auto") {
                wrapper.classList.add("rainradar-container");
            }

            this.domRefs = { wrapper };
            this.lastTimelineColor = null;
            this.lastTimelineTransform = null;
            this.sparklineBars = [];
            this.activeSparklineIdx = -1;
            this.lastSparklineFrameMins = null;

            if (!this.showRadar) {
                if (this.radarError && this.config.showErrorStatus) {
                    wrapper.classList.add(this.config.darkMode === false ? "rainradar-light" : "rainradar-dark", "rainradar-error-mode");
                    wrapper.style.height = "auto";
                    wrapper.style.border = "none";
                    wrapper.appendChild(this.buildErrorBoxElement());
                    return wrapper;
                }
                wrapper.style.display = "none";
                return wrapper;
            }

            if (this.isChartOnlyMode()) {
                wrapper.classList.add(this.config.darkMode === false ? "rainradar-light" : "rainradar-dark", "rainradar-chart-only");
                wrapper.style.height = "auto";

                const cardEl = el("div", "rainradar-chart-card");
                const headerEl = el("div", "rainradar-chart-header");
                this.domRefs.chartHeader = headerEl;
                cardEl.appendChild(headerEl);
                this.updateChartOnlyHeader();

                cardEl.appendChild(this.buildRainChartElement());
                if (this.config.showLegend) {
                    cardEl.appendChild(this.buildLegendElement(true));
                }
                const attrEl = el("div", "rainradar-chart-attribution");
                this.domRefs.attribution = attrEl;
                this.populateAttributionElement(attrEl, false);
                cardEl.appendChild(attrEl);

                wrapper.appendChild(cardEl);
                return wrapper;
            }

            const showHeader = this.config.showHeader !== false;
            const hasChart = Boolean(this.config.showRainChart && this.rainTimeline.length > 0);
            const hasCountdown = Boolean(showHeader && this.config.showCountdown && this.rainSummary);
            const hasAlert = Boolean(this.formatAlertBadgeText());
            const legendPos = this.getValidLegendPosition();
            const hasTopLegend = Boolean(this.config.showLegend && legendPos === "top");
            const hasDockedLegend = Boolean(this.config.showLegend && legendPos === "bottom");

            wrapper.classList.add(this.config.darkMode === false ? "rainradar-light" : "rainradar-dark");
            if (this.config.showTimeline) wrapper.classList.add("has-timeline");
            if (hasCountdown) wrapper.classList.add("has-countdown");
            if (hasAlert) wrapper.classList.add("has-alert");
            if (this.radarError && this.config.showErrorStatus) wrapper.classList.add("has-error");

            if (hasTopLegend) {
                const topLegendBar = el("div", "rainradar-header-legend");
                topLegendBar.appendChild(this.buildLegendElement(true));
                wrapper.appendChild(topLegendBar);
                this.domRefs.topLegendBar = topLegendBar;
            }

            // Dock severe weather alert strip cleanly outside the map stage so it never obscures radar clouds or the center marker
            const alertBar = el("div", "rainradar-alert-bar");
            wrapper.appendChild(alertBar);
            this.domRefs.alertBar = alertBar;
            this.updateDockedAlertBar();

            const mapStage = el("div", "rainradar-map-stage");
            const mapEl = el("div", "rainradar-map");
            const canvasEl = el("canvas", "rainradar-canvas");
            const timeEl = showHeader ? el("div", "rainradar-time", this.getLoadingOrErrorText()) : null;
            if (timeEl && this.config.showTimestamp === false && !(this.radarError && this.config.showErrorStatus)) {
                timeEl.style.display = "none";
            }
            Object.assign(this.domRefs, { mapStage, map: mapEl, canvas: canvasEl, time: timeEl });

            mapStage.appendChild(mapEl);
            mapStage.appendChild(canvasEl);
            const radiusRingEl = this.buildSearchRadiusElement();
            if (radiusRingEl) {
                mapStage.appendChild(radiusRingEl);
                this.domRefs.searchRadius = radiusRingEl;
            }
            if (this.config.showTimeline) mapStage.appendChild(this.buildTimelineElement());
            if (timeEl) mapStage.appendChild(timeEl);
            if (this.config.showLegend && !hasDockedLegend && !hasTopLegend) {
                mapStage.appendChild(this.buildLegendElement(false));
            }

            const rawMarker = this.config.markerSymbol;
            const hideMarker = rawMarker === null || rawMarker === false
                || (typeof rawMarker === "string" && rawMarker.trim() === "");
            if (!hideMarker) {
                const markerEl = el("div", "rainradar-marker");
                markerEl.style.color = this.config.markerColor;
                const safeMarkerSymbol = typeof rawMarker === "string"
                    && /^[a-z0-9\s-]+$/i.test(rawMarker.trim())
                    ? rawMarker.trim()
                    : "fa-home";
                markerEl.appendChild(el("i", `fas ${safeMarkerSymbol}`));
                mapStage.appendChild(markerEl);
            }

            const attributionEl = el("div", "rainradar-attribution");
            this.domRefs.attribution = attributionEl;
            this.populateAttributionElement(attributionEl, true);
            mapStage.appendChild(attributionEl);

            wrapper.appendChild(mapStage);

            const footerEl = el("div", "rainradar-footer");
            if (this.config.showRainChart) footerEl.appendChild(this.buildRainChartElement());
            if (hasDockedLegend) footerEl.appendChild(this.buildLegendElement(true));
            footerEl.style.display = (hasChart || hasDockedLegend) ? "flex" : "none";
            wrapper.appendChild(footerEl);
            this.domRefs.footer = footerEl;

            if (needsReinit && !this.isAnimationPaused()) {
                this.waitForMapContainer();
            }

            return wrapper;
        },

        buildSearchRadiusElement: function() {
            const radiusKm = parseConfigNumber(this.config.rainSearchRadius, 0, 0, MAX_SEARCH_RADIUS_KM);
            if (!this.config.showSearchRadius || radiusKm <= 0) return null;
            const lat = parseConfigNumber(this.config.lat, 53.5511, -85.0511, 85.0511);
            const zoom = parseConfigNumber(this.config.zoomLevel, 9, 1, 18);
            const cosLat = Math.max(Math.abs(Math.cos((lat * Math.PI) / 180)), 0.1);
            const metersPerPixel = (156543.03392 * cosLat) / (2 ** zoom);
            const diameterPx = Math.max(8, Math.round(((radiusKm * 1000) / metersPerPixel) * 2));
            const ring = el("div", "rainradar-search-radius");
            ring.style.width = `${diameterPx}px`;
            ring.style.height = `${diameterPx}px`;
            return ring;
        },

        updateChartOnlyHeader: function() {
            const headerEl = this.domRefs.chartHeader;
            if (!headerEl) return;

            const rows = [];
            const topRow = el("div", "rainradar-chart-title-row");
            const loc = this.getLocationLabel();
            if (loc) {
                topRow.appendChild(el("span", "rainradar-location-label", `${loc} · `));
            }
            const countdownText = this.formatCountdownText();
            const statusText = countdownText || (this.currentPrecipType ? this.getPrecipNoun() : this.t("DRY"));
            topRow.appendChild(el("span", countdownText ? "rainradar-countdown" : "rainradar-chart-dry", statusText));
            rows.push(topRow);

            const alertEl = this.buildAlertBadgeElement();
            if (alertEl) rows.push(alertEl);
            if (this.radarError && this.config.showErrorStatus) {
                rows.push(el("div", "rainradar-error-inline", `⚠ ${this.t("ERROR_STALE")} · ${this.formatErrorReason(this.radarError)}`));
            }
            headerEl.replaceChildren(...rows);
        },

        buildErrorBoxElement: function() {
            const box = el("div", "rainradar-error-box");
            const header = el("div", "rainradar-error-header");
            const title = el("span", "rainradar-error-title", this.getErrorTitleText());
            const reason = el("div", "rainradar-error-reason", this.formatErrorReason(this.radarError));

            header.appendChild(el("i", "fas fa-exclamation-triangle rainradar-error-icon"));
            header.appendChild(title);
            box.appendChild(header);
            box.appendChild(reason);
            Object.assign(this.domRefs, { errorBox: box, errorTitle: title, errorReason: reason });
            return box;
        },

        formatErrorReason: function(errorObj) {
            if (!errorObj || typeof errorObj !== "object") return this.t("ERROR_REASON_UNKNOWN");
            if (errorObj.code === "API_HTTP" && Number.isInteger(errorObj.status)) {
                return this.t("ERROR_REASON_HTTP", { status: errorObj.status });
            }
            const key = hasOwn(ERROR_REASON_KEYS, errorObj.code) ? ERROR_REASON_KEYS[errorObj.code] : "ERROR_REASON_UNKNOWN";
            return this.t(key);
        },

        getValidLegendPosition: function() {
            const validPositions = ["top", "bottom", "left", "right"];
            return validPositions.includes(this.config.legendPosition) ? this.config.legendPosition : "bottom";
        },

        buildLegendElement: function(docked) {
            const lightText = this.t("LIGHT");
            const heavyText = this.t("HEAVY");
            const barEl = el("div", "legend-bar");

            let legendEl;
            let lightLabel;
            let heavyLabel;
            if (docked) {
                legendEl = el("div", "rainradar-custom-legend legend-docked");
                lightLabel = el("span", "legend-docked-label", lightText);
                heavyLabel = el("span", "legend-docked-label", heavyText);
                legendEl.appendChild(lightLabel);
                legendEl.appendChild(barEl);
                legendEl.appendChild(heavyLabel);
            } else {
                const pos = this.getValidLegendPosition();
                legendEl = el("div", `rainradar-custom-legend legend-vertical legend-pos-${pos}`);
                heavyLabel = el("span", "legend-vertical-label", heavyText);
                lightLabel = el("span", "legend-vertical-label", lightText);
                legendEl.appendChild(heavyLabel);
                legendEl.appendChild(barEl);
                legendEl.appendChild(lightLabel);
            }

            Object.assign(this.domRefs, { legend: legendEl, legendBar: barEl, legendLight: lightLabel, legendHeavy: heavyLabel });
            this.applyLegendGradient();
            return legendEl;
        },

        buildRainChartElement: function() {
            const container = el("div", "rainradar-sparkline");
            this.domRefs.sparkline = container;
            this.populateRainChart(container);
            return container;
        },

        getIntensityColor: function(rateMmH) {
            const isDark = this.config?.darkMode !== false;
            const lib = globalThis.MMMUniversalRainRadar;
            if (lib && typeof lib.getIntensityColor === "function") {
                return lib.getIntensityColor(rateMmH, isDark);
            }
            if (!isDark) {
                if (rateMmH < 1.2) return "#0077ff";
                if (rateMmH < 4.0) return "#00b844";
                if (rateMmH < 10.0) return "#e6b800";
                if (rateMmH < 22.0) return "#f06400";
                if (rateMmH < 35.0) return "#d50032";
                return "#a300c4";
            }
            if (rateMmH < 1.2) return "#00e5ff";
            if (rateMmH < 4.0) return "#00ff55";
            if (rateMmH < 10.0) return "#ffee00";
            if (rateMmH < 22.0) return "#ff8800";
            if (rateMmH < 35.0) return "#ff1744";
            return "#ff00ff";
        },

        formatForecastHorizonText: function() {
            const mins = Math.max(15, Math.min(120, Math.round(Number(this.forecastHorizonMin) || 120)));
            if (mins === 120) return this.t("NEXT_2H");
            if (mins % 60 === 0) return this.t("NEXT_HOURS", { hours: mins / 60 });
            return this.t("NEXT_MINUTES", { minutes: mins });
        },

        formatAxisTick: function(mins) {
            const rounded = Math.max(0, Math.round(mins));
            if (rounded === 0) return this.t("NOW");
            if (rounded % 60 === 0) return `+${rounded / 60}h`;
            return `+${rounded}m`;
        },

        populateRainChart: function(container) {
            if (!container) return;

            this.sparklineBars = [];
            this.activeSparklineIdx = -1;
            this.lastSparklineFrameMins = null;

            if (!this.rainTimeline || this.rainTimeline.length === 0) {
                container.style.display = "none";
                container.replaceChildren();
                return;
            }

            const points = this.rainTimeline
                .slice(0, MAX_SPARKLINE_BARS)
                .filter(pt => pt && typeof pt === "object");
            if (points.length === 0) {
                container.style.display = "none";
                container.replaceChildren();
                return;
            }

            container.style.display = "flex";
            const hasAnyRain = points.some(pt => {
                const rawRate = Number(pt.rateMmH);
                return Number.isFinite(rawRate) && rawRate > 0;
            });

            if (!hasAnyRain) {
                const drySummary = el("div", "sparkline-dry-summary");
                const dryKey = this.rainSummary && this.rainSummary.isNearbyOnly
                    ? "DRY_AT_LOCATION"
                    : "NO_PRECIP_EXPECTED";
                drySummary.appendChild(el("span", "sparkline-dry-text", this.t(dryKey)));
                drySummary.appendChild(el("span", "sparkline-dry-horizon", this.formatForecastHorizonText()));
                container.replaceChildren(drySummary);
                return;
            }

            const barsEl = el("div", "sparkline-bars");
            const cursorTrackEl = this.isChartOnlyMode() ? null : el("div", "sparkline-cursor-track");

            for (const point of points) {
                const bar = el("div", "sparkline-bar");
                const rawRate = Number(point.rateMmH);
                const rate = Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 0;
                const isWet = rate > 0;

                if (isWet) {
                    const heightPct = Math.max(15, Math.round(Math.min(1, Math.sqrt(rate / 10)) * 100));
                    bar.style.height = `${heightPct}%`;
                    bar.style.backgroundColor = this.getIntensityColor(rate);
                } else {
                    bar.classList.add("sparkline-bar-dry");
                }
                barsEl.appendChild(bar);

                let cursorEl = null;
                if (cursorTrackEl) {
                    cursorEl = el("div", "sparkline-cursor-cell");
                    cursorTrackEl.appendChild(cursorEl);
                }

                this.sparklineBars.push({ el: bar, cursorEl, mins: Number(point.mins) || 0, isWet });
            }

            const horizonMin = Math.max(30, Math.min(120, Math.round(Number(this.forecastHorizonMin) || 120)));
            const midMin = Math.round(horizonMin / 2);
            const axisEl = el("div", "sparkline-axis");
            axisEl.appendChild(el("span", null, this.t("NOW")));
            axisEl.appendChild(el("span", null, this.formatAxisTick(midMin)));
            axisEl.appendChild(el("span", null, this.formatAxisTick(horizonMin)));

            if (cursorTrackEl) {
                container.replaceChildren(barsEl, cursorTrackEl, axisEl);
            } else {
                container.replaceChildren(barsEl, axisEl);
            }
        },

        updateSparklineCursor: function(frameMins) {
            if (!this.config.showRainChart || !this.sparklineBars || this.sparklineBars.length === 0) return;
            if (frameMins === this.lastSparklineFrameMins) return;
            this.lastSparklineFrameMins = frameMins;
            let nextIdx = -1;
            if (Number.isFinite(frameMins) && frameMins >= 0) {
                let bestDiff = Infinity;
                for (let i = 0; i < this.sparklineBars.length; i++) {
                    const diff = Math.abs(this.sparklineBars[i].mins - frameMins);
                    if (diff < bestDiff) {
                        bestDiff = diff;
                        nextIdx = i;
                    }
                }
                // Tolerate 15-min Open-Meteo slot spacing
                if (bestDiff > 8) nextIdx = -1;
            }
            if (nextIdx === this.activeSparklineIdx) return;
            if (this.activeSparklineIdx >= 0 && this.sparklineBars[this.activeSparklineIdx]) {
                const prev = this.sparklineBars[this.activeSparklineIdx];
                prev.el.classList.remove("sparkline-bar-active");
                if (prev.cursorEl) {
                    prev.cursorEl.classList.remove("sparkline-cursor-active", "sparkline-cursor-now");
                }
            }
            if (nextIdx >= 0 && this.sparklineBars[nextIdx]) {
                const next = this.sparklineBars[nextIdx];
                if (next.isWet) {
                    next.el.classList.add("sparkline-bar-active");
                }
                if (next.cursorEl) {
                    next.cursorEl.classList.add("sparkline-cursor-active");
                    if (next.mins === 0) {
                        next.cursorEl.classList.add("sparkline-cursor-now");
                    }
                }
            }
            this.activeSparklineIdx = nextIdx;
        },

        updateRainChart: function() {
            const hasChart = Boolean(this.config.showRainChart && this.rainTimeline.length > 0);
            const hasDockedLegend = Boolean(this.config.showLegend && this.getValidLegendPosition() === "bottom");

            if (this.domRefs.sparkline) {
                this.populateRainChart(this.domRefs.sparkline);
            }
            if (this.domRefs.footer) {
                this.domRefs.footer.style.display = (hasChart || hasDockedLegend) ? "flex" : "none";
            }
        },

        buildTimelineElement: function() {
            const track = el("div", "rainradar-timeline");
            const progress = el("div", "timeline-progress");
            const nowMarker = el("div", "timeline-now-marker");
            track.appendChild(progress);
            track.appendChild(nowMarker);
            Object.assign(this.domRefs, { timeline: track, timelineProgress: progress, timelineNow: nowMarker });
            return track;
        },

        updateTimeline: function(progressFloat) {
            const frames = this.renderer ? this.renderer.radarFrames : [];
            if (frames.length === 0) return;

            const total = frames.length;
            const safeProgress = Number.isFinite(progressFloat) ? progressFloat : 0;
            const clampedProgress = Math.max(0, Math.min(safeProgress, total - 1));
            const frameIdx = Math.min(Math.round(clampedProgress), total - 1);
            const item = frames[frameIdx];

            if (item) {
                this.updateSparklineCursor(item.mins);
            }

            if (!this.config.showTimeline) return;

            const progressEl = this.domRefs.timelineProgress;
            const nowMarkerEl = this.domRefs.timelineNow;
            const firstMins = frames[0].mins;
            const lastMins = frames[total - 1].mins;
            const span = lastMins - firstMins;

            if (progressEl && item) {
                let pct = 100;
                if (total > 1) {
                    if (span > 0) {
                        const idxA = Math.floor(clampedProgress);
                        const idxB = Math.min(idxA + 1, total - 1);
                        const frac = clampedProgress - idxA;
                        const currentMins = frames[idxA].mins + (frames[idxB].mins - frames[idxA].mins) * frac;
                        pct = Math.max(0, Math.min(100, ((currentMins - firstMins) / span) * 100));
                    } else {
                        pct = (clampedProgress / (total - 1)) * 100;
                    }
                }
                const scaleStr = `scaleX(${(pct / 100).toFixed(3)})`;
                if (this.lastTimelineTransform !== scaleStr) {
                    this.lastTimelineTransform = scaleStr;
                    progressEl.style.transform = scaleStr;
                }
                const nextColor = item.mins < 0 ? "#aaaaaa" : (item.mins === 0 ? "#ffff00" : "#00ff00");
                if (this.lastTimelineColor !== nextColor) {
                    this.lastTimelineColor = nextColor;
                    progressEl.style.backgroundColor = nextColor;
                }
            }

            if (nowMarkerEl) {
                if (span > 0 && firstMins <= 0 && lastMins >= 0) {
                    const nowPct = `${(((0 - firstMins) / span) * 100).toFixed(1)}%`;
                    if (nowMarkerEl.style.display !== "block") nowMarkerEl.style.display = "block";
                    if (nowMarkerEl.style.left !== nowPct) nowMarkerEl.style.left = nowPct;
                } else if (nowMarkerEl.style.display !== "none") {
                    nowMarkerEl.style.display = "none";
                }
            }
        },

        resetVisibleRadarState: function() {
            this.showRadar = false;
            this.currentPrecipType = null;
            this.activeAlert = null;
            this.alertCycleIndex = 0;
            this.alertCycleTimer = null;
            this.rainSummary = null;
            this.rainTimeline = [];
            this.sparklineBars = [];
            this.activeSparklineIdx = -1;
            this.lastSparklineFrameMins = null;
            this.pendingRadarPayload = null;
            this.clearDomCheckTimer();
            this.stopAnimation();
            this.stopAlertCycle();
            this.destroyMap();
        },

        isMapAttached: function() {
            const mapEl = this.domRefs.map;
            return Boolean(mapEl && (typeof mapEl.isConnected === "boolean" ? mapEl.isConnected : true));
        },

        hasVisibleMapLayout: function() {
            if (!this.isMapAttached()) return false;
            const mapEl = this.domRefs.map;
            return Number(mapEl.clientWidth) > 0 && Number(mapEl.clientHeight) > 0;
        },

        notifyVisibilityState: function() {
            if (typeof this.sendSocketNotification !== "function") return;
            this.sendSocketNotification("VISIBILITY_STATE", {
                instanceId: this.getInstanceId(),
                suspended: Boolean(this.isSuspended),
                screenOff: Boolean(this.isScreenOff)
            });
        },

        socketNotificationReceived: function(notification, payload) {
            if (!payload || typeof payload !== "object") return;
            if (payload.instanceId && payload.instanceId !== this.getInstanceId()) return;

            if (notification === "RADAR_ERROR") {
                const nextError = {
                    code: typeof payload.code === "string" ? payload.code : "UNKNOWN",
                    status: Number.isInteger(payload.status) ? payload.status : null,
                    isStale: Boolean(payload.isStale)
                };
                this.log("DEBUG", `Received RADAR_ERROR (code=${nextError.code}, status=${nextError.status ?? "n/a"}, stale=${nextError.isStale}).`);

                const mustHideStale = this.showRadar
                    && ((!this.config.alwaysVisible && nextError.isStale) || nextError.code === "OUT_OF_COVERAGE");

                if (!this.config.showErrorStatus) {
                    if (mustHideStale) {
                        this.radarError = null;
                        this.resetVisibleRadarState();
                        this.updateDom(300);
                    }
                    return;
                }

                this.radarError = nextError;

                if (this.showRadar) {
                    if (mustHideStale) {
                        this.resetVisibleRadarState();
                        this.updateDom(300);
                    } else {
                        if (this.domRefs.wrapper) {
                            this.domRefs.wrapper.classList.add("has-error");
                        }
                        if (this.isChartOnlyMode()) {
                            this.updateChartOnlyHeader();
                        } else {
                            const frames = this.renderer ? this.renderer.radarFrames : [];
                            if (frames.length > 0) {
                                const idx = Math.min(Math.round(this.animProgress), frames.length - 1);
                                this.updateTimeOverlay(frames[idx]);
                            } else if (this.domRefs.time) {
                                this.domRefs.time.style.display = "";
                                this.domRefs.time.textContent = `⚠ ${this.t("ERROR_NO_DATA")} · ${this.formatErrorReason(nextError)}`;
                            }
                        }
                    }
                } else if (this.domRefs.errorReason) {
                    this.domRefs.errorReason.textContent = this.formatErrorReason(nextError);
                } else {
                    this.updateDom(300);
                }
                return;
            }

            if (notification !== "SHOW_RADAR") return;

            const wasShowingError = Boolean(this.radarError);
            this.radarError = null;

            if (payload.show) {
                const wasHidden = !this.showRadar;
                this.showRadar = true;
                this.providerMeta = payload.providerMeta && typeof payload.providerMeta === "object"
                    ? payload.providerMeta
                    : this.providerMeta;
                this.forecastHorizonMin = Number.isFinite(Number(payload.forecastHorizonMin)) && Number(payload.forecastHorizonMin) > 0
                    ? Math.max(15, Math.min(120, Math.round(Number(payload.forecastHorizonMin))))
                    : 120;
                this.currentPrecipType = payload.precipType ?? null;
                this.activeAlert = payload.activeAlert && typeof payload.activeAlert === "object" && !Array.isArray(payload.activeAlert)
                    ? payload.activeAlert
                    : null;
                if (this.alertCycleIndex >= this.getAlertItems().length) {
                    this.alertCycleIndex = 0;
                }
                this.rainSummary = payload.rainSummary && typeof payload.rainSummary === "object" && !Array.isArray(payload.rainSummary)
                    ? payload.rainSummary
                    : null;
                this.rainTimeline = Array.isArray(payload.rainTimeline)
                    ? payload.rainTimeline
                        .slice(0, MAX_SPARKLINE_BARS)
                        .filter(pt => pt && typeof pt === "object")
                        .map(pt => {
                            const rate = Number(pt.rateMmH);
                            return {
                                mins: Number.isFinite(Number(pt.mins)) ? Number(pt.mins) : 0,
                                rateMmH: Number.isFinite(rate) && rate > 0 ? rate : 0
                            };
                        })
                    : [];
                if (payload.radarPayload) {
                    this.pendingRadarPayload = payload.radarPayload;
                }

                if (this.isChartOnlyMode()) {
                    if (wasHidden) {
                        this.updateDom(0);
                    } else {
                        if (this.domRefs.wrapper) {
                            this.domRefs.wrapper.classList.remove("has-error");
                            if (this.providerMeta?.id) this.domRefs.wrapper.dataset.provider = this.providerMeta.id;
                        }
                        this.updateChartOnlyHeader();
                        this.updateRainChart();
                        this.applyLegendGradient();
                        if (this.domRefs.attribution) {
                            this.populateAttributionElement(this.domRefs.attribution, false);
                        }
                    }
                    this.startAlertCycle();
                    return;
                }

                if (wasHidden) {
                    this.updateDom(0);
                    this.startAlertCycle();
                    if (!this.isAnimationPaused()) this.waitForMapContainer();
                } else {
                    if (this.domRefs.wrapper) {
                        this.domRefs.wrapper.classList.toggle("has-countdown", Boolean(this.config.showHeader !== false && this.config.showCountdown && this.rainSummary));
                        this.domRefs.wrapper.classList.toggle("has-alert", Boolean(this.formatAlertBadgeText()));
                        this.domRefs.wrapper.classList.remove("has-error");
                        if (this.providerMeta?.id) this.domRefs.wrapper.dataset.provider = this.providerMeta.id;
                    }
                    this.applyLegendGradient();
                    this.updateDockedAlertBar();
                    this.startAlertCycle();
                    if (this.domRefs.attribution) {
                        this.populateAttributionElement(this.domRefs.attribution, true);
                    }
                    this.updateRainChart();
                    if (!this.isAnimationPaused()) this.applyRadarUpdate();
                }
            } else {
                if (!this.showRadar && !wasShowingError) return;
                this.resetVisibleRadarState();
                this.updateDom(500);
            }
        },

        ensureRendererForMode: function(renderMode) {
            const lib = globalThis.MMMUniversalRainRadar;
            if (!lib) return null;
            const desiredKind = renderMode === "grid" ? "grid" : "image";
            if (this.renderer && this.renderer.mode === desiredKind) {
                return this.renderer;
            }
            if (this.renderer) {
                this.renderer.dispose();
            }
            this.renderer = lib.createRadarRenderer(renderMode, this.config);
            if (this.renderer.mode === "image") {
                this.renderer.onFrameReady = () => {
                    if (this.showRadar && !this.isAnimationPaused() && this.domRefs.canvas) {
                        this.renderFrameAt(this.animProgress);
                    }
                };
            }
            return this.renderer;
        },

        initBasemapAndObserver: function() {
            const lib = globalThis.MMMUniversalRainRadar;
            const mapContainer = this.domRefs.map;
            if (!lib) {
                this.log("ERROR", "radarRenderer.js is not loaded. Cannot initialize radar map.");
                return false;
            }
            if (!mapContainer) return false;

            const tileCount = lib.renderOsmBasemap(mapContainer, this.config);
            this.basemapInitialized = true;
            this.lastMapWidth = mapContainer.clientWidth;
            this.lastMapHeight = mapContainer.clientHeight;
            this.log(
                "DEBUG",
                `Basemap rendered: ${tileCount} tiles (z=${this.config.zoomLevel}, darkMode=${this.config.darkMode !== false}).`
            );

            if (typeof ResizeObserver !== "undefined") {
                if (this.resizeObserver && this.observedMapEl !== mapContainer) {
                    this.resizeObserver.disconnect();
                    this.resizeObserver = null;
                    this.observedMapEl = null;
                }
                if (!this.resizeObserver) {
                    this.resizeObserver = new ResizeObserver(() => {
                        if (!this.showRadar || this.isAnimationPaused() || !this.domRefs.map) return;
                        const w = this.domRefs.map.clientWidth;
                        const h = this.domRefs.map.clientHeight;
                        if (w <= 0 || h <= 0 || (w === this.lastMapWidth && h === this.lastMapHeight)) return;
                        this.lastMapWidth = w;
                        this.lastMapHeight = h;
                        this.log("DEBUG", `Map container resized (${w}x${h}). Refreshing OSM tiles and radar canvas.`);
                        lib.renderOsmBasemap(this.domRefs.map, this.config);
                        if (this.renderer && this.domRefs.canvas) {
                            this.renderer.onResize(this.domRefs.canvas, this.domRefs.map);
                            this.renderFrameAt(this.animProgress);
                        }
                    });
                    this.resizeObserver.observe(mapContainer);
                    this.observedMapEl = mapContainer;
                }
            }

            return true;
        },

        applyRadarUpdate: function() {
            const lib = globalThis.MMMUniversalRainRadar;
            if (!this.showRadar || this.isChartOnlyMode() || this.isAnimationPaused()) {
                return;
            }
            if (!lib) {
                this.log("ERROR", "radarRenderer.js is not loaded. Cannot render radar.");
                return;
            }

            let didRefreshLayout = false;
            if (!this.basemapInitialized) {
                if (!this.hasVisibleMapLayout()) {
                    this.log("DEBUG", "Map container not laid out in DOM yet. Waiting for visible container dimensions.");
                    if (!this.domCheckTimer) this.waitForMapContainer();
                    return;
                }
                didRefreshLayout = this.initBasemapAndObserver();
            } else if (this.domRefs.map) {
                const w = this.domRefs.map.clientWidth;
                const h = this.domRefs.map.clientHeight;
                if (w > 0 && h > 0 && (w !== this.lastMapWidth || h !== this.lastMapHeight)) {
                    this.lastMapWidth = w;
                    this.lastMapHeight = h;
                    this.log("DEBUG", `Map container size changed (${w}x${h}). Refreshing OSM tiles and radar canvas.`);
                    lib.renderOsmBasemap(this.domRefs.map, this.config);
                    if (this.renderer && this.domRefs.canvas) {
                        this.renderer.onResize(this.domRefs.canvas, this.domRefs.map);
                    }
                    didRefreshLayout = true;
                }
            }

            if (this.pendingRadarPayload) {
                const payload = this.pendingRadarPayload;
                this.pendingRadarPayload = null;
                const renderer = this.ensureRendererForMode(payload.renderMode || "wms");
                if (renderer) {
                    const ingestStart = getMonotonicMs();
                    if (renderer.ingestPayload(payload, this.domRefs.canvas, this.domRefs.map)) {
                        const ingestMs = Math.max(0, getMonotonicMs() - ingestStart).toFixed(1);
                        this.debugClient(
                            `[Perf] Radar payload ready in ${ingestMs}ms (provider=${this.providerMeta?.id || "unknown"}, mode=${payload.renderMode}, frames=${renderer.radarFrames.length}, canvas=${renderer.canvasWidth}x${renderer.canvasHeight}).`
                        );
                        this.lastDisplayedFrameIdx = -1;
                        this.startAnimation(true);
                        return;
                    }
                }
                this.log("ERROR", "Rejected invalid radar payload.");
            }

            const frames = this.renderer ? this.renderer.radarFrames : [];
            if (frames.length > 0) {
                if (didRefreshLayout && this.domRefs.canvas) {
                    this.renderer.onResize(this.domRefs.canvas, this.domRefs.map);
                    this.lastDisplayedFrameIdx = -1;
                    this.renderFrameAt(this.animProgress);
                }
                if (!this.animationTimer) {
                    this.startAnimation(false);
                } else {
                    const idx = Math.min(Math.round(this.animProgress), frames.length - 1);
                    this.updateTimeOverlay(frames[idx]);
                }
            } else if (this.domRefs.time) {
                if (this.config.showTimestamp === false && !(this.radarError && this.config.showErrorStatus)) {
                    this.domRefs.time.style.display = "none";
                } else {
                    this.domRefs.time.style.display = "";
                    this.domRefs.time.textContent = this.getLoadingOrErrorText();
                }
            }
        },

        waitForMapContainer: function() {
            if (this.isChartOnlyMode()) return;
            this.clearDomCheckTimer();
            let retries = 0;

            this.domCheckTimer = setInterval(() => {
                if (!this.showRadar || this.isAnimationPaused()) {
                    this.clearDomCheckTimer();
                    return;
                }

                if (this.hasVisibleMapLayout()) {
                    this.clearDomCheckTimer();
                    this.updateRainChart();
                    this.applyRadarUpdate();
                    return;
                }

                if (++retries > DOM_CHECK_MAX_RETRIES) {
                    this.clearDomCheckTimer();
                    if (this.isMapAttached()) {
                        this.log("DEBUG", "Map container attached with 0x0 layout after wait; initializing with configured fallback dimensions.");
                        this.initBasemapAndObserver();
                        this.updateRainChart();
                        this.applyRadarUpdate();
                    } else {
                        this.log("ERROR", "Timed out waiting for map container in DOM.");
                    }
                }
            }, DOM_CHECK_INTERVAL_MS);
        },

        clearDomCheckTimer: function() {
            if (this.domCheckTimer) {
                clearInterval(this.domCheckTimer);
                this.domCheckTimer = null;
            }
        },

        isAnimationPaused: function() {
            const docHidden = typeof document !== "undefined" && document.hidden === true;
            return Boolean(this.isSuspended || this.isScreenOff || docHidden);
        },

        setScreenOff: function(off) {
            const nextOff = Boolean(off);
            if (nextOff === this.isScreenOff) return;
            this.isScreenOff = nextOff;
            this.notifyVisibilityState();
            if (nextOff) {
                this.flushPerfStats("screen-off");
                this.debugClient("[PIR] Screen turned off -> pausing radar animation (0% GPU) and deferring background polls.");
                this.clearDomCheckTimer();
                this.stopAnimation();
                this.stopAlertCycle();
            } else {
                this.debugClient(`[PIR] Screen turned on -> resuming radar animation (showRadar=${this.showRadar}, paused=${this.isAnimationPaused()}).`);
                if (!this.showRadar || this.isAnimationPaused()) return;
                this.startAlertCycle();
                if (!this.basemapInitialized && !this.hasVisibleMapLayout()) {
                    this.waitForMapContainer();
                } else {
                    this.applyRadarUpdate();
                }
            }
        },

        notificationReceived: function(notification, payload) {
            const prevScreenOff = this.isScreenOff;
            let handled = false;
            if (notification === "USER_PRESENCE") {
                if (payload === false || payload === 0 || payload === "false") {
                    handled = true;
                    this.setScreenOff(true);
                } else if (payload === true || payload === 1 || payload === "true") {
                    handled = true;
                    this.setScreenOff(false);
                }
            } else if (notification === "SCREEN_OFF" || notification === "MONITOR_OFF") {
                handled = true;
                this.setScreenOff(true);
            } else if (notification === "SCREEN_ON" || notification === "MONITOR_ON") {
                handled = true;
                this.setScreenOff(false);
            } else if (notification === "MONITOR_STATUS") {
                if (payload === false || payload === "OFF" || payload === "off") {
                    handled = true;
                    this.setScreenOff(true);
                } else if (payload === true || payload === "ON" || payload === "on") {
                    handled = true;
                    this.setScreenOff(false);
                }
            }

            const stateChanged = this.isScreenOff !== prevScreenOff;
            if (this.isDebugLogging() && (!handled || stateChanged) && typeof notification === "string" && POWER_NOTIFICATION_RE.test(notification)) {
                this.debugClient(
                    `[PIR] Notification ${notification} -> handled=${handled}, screenOff=${this.isScreenOff}, paused=${this.isAnimationPaused()}.`
                );
            }
        },

        suspend: function() {
            if (this.isSuspended) return;
            this.isSuspended = true;
            this.flushPerfStats("suspend");
            this.notifyVisibilityState();
            this.debugClient(
                `[Lifecycle] Module suspended (page hidden) -> pausing animation (0% GPU) and deferring background polls (showRadar=${this.showRadar}).`
            );
            this.clearDomCheckTimer();
            this.stopAnimation();
            this.stopAlertCycle();
        },

        resume: function() {
            if (!this.isSuspended) return;
            this.isSuspended = false;
            this.notifyVisibilityState();
            const frameCount = this.renderer ? this.renderer.radarFrames.length : 0;
            this.debugClient(
                `[Lifecycle] Module resumed (page visible) -> showRadar=${this.showRadar}, pendingPayload=${Boolean(this.pendingRadarPayload)}, cachedFrames=${frameCount}, paused=${this.isAnimationPaused()}.`
            );
            if (!this.showRadar || this.isAnimationPaused()) return;
            this.startAlertCycle();
            if (!this.basemapInitialized && !this.hasVisibleMapLayout()) {
                this.waitForMapContainer();
            } else {
                this.applyRadarUpdate();
            }
        },

        stopAnimation: function() {
            if (this.animationTimer) {
                clearTimeout(this.animationTimer);
                this.animationTimer = null;
            }
        },

        destroyMap: function() {
            this.flushPerfStats("hide");
            if (this.resizeObserver) {
                this.resizeObserver.disconnect();
                this.resizeObserver = null;
            }
            this.observedMapEl = null;
            if (this.renderer) {
                this.renderer.dispose();
                this.renderer = null;
            }
            this.domRefs = {};
            this.basemapInitialized = false;
            this.lastMapWidth = 0;
            this.lastMapHeight = 0;
            this.animProgress = 0;
            this.lastDisplayedFrameIdx = -1;
            this.lastTimelineColor = null;
            this.lastTimelineTransform = null;
            this.sparklineBars = [];
            this.activeSparklineIdx = -1;
            this.lastSparklineFrameMins = null;
        },

        getExpectedPrecipText: function() {
            if (!this.currentPrecipType) return "";
            const meta = hasOwn(PRECIP_META, this.currentPrecipType) ? PRECIP_META[this.currentPrecipType] : PRECIP_META.rain;
            return this.t(meta.expected);
        },

        getPrecipNoun: function() {
            const meta = hasOwn(PRECIP_META, this.currentPrecipType) ? PRECIP_META[this.currentPrecipType] : PRECIP_META.rain;
            return this.t(meta.noun);
        },

        formatCountdownText: function() {
            if (!this.config.showCountdown || !this.rainSummary || typeof this.rainSummary !== "object") return "";

            const precip = this.getPrecipNoun();
            const { isNearbyOnly, isOngoing, startsInMin, durationMin, continuesBeyondForecast } = this.rainSummary;

            if (isNearbyOnly) {
                const radius = Math.max(0, Math.min(Number(this.config.rainSearchRadius) || 0, MAX_SEARCH_RADIUS_KM));
                return this.t("COUNTDOWN_NEARBY", { precip, radius });
            }

            const safeDuration = Number.isFinite(Number(durationMin)) ? Math.max(0, Math.round(Number(durationMin))) : null;
            const safeStartsIn = Number.isFinite(Number(startsInMin)) ? Math.max(0, Math.round(Number(startsInMin))) : null;
            if (safeDuration === null || (!isOngoing && safeStartsIn === null)) {
                return "";
            }

            const duration = `${continuesBeyondForecast ? ">" : "~"}${safeDuration}`;
            if (isOngoing) {
                return this.t("COUNTDOWN_NOW", { precip, duration });
            }
            return this.t("COUNTDOWN_UPCOMING", { precip, minutes: safeStartsIn, duration });
        },

        updateTimeOverlay: function(item) {
            const timeEl = this.domRefs.time;
            if (!timeEl || !item || this.config.showHeader === false) return;

            const countdownText = this.formatCountdownText();
            const rows = [];

            if (this.config.showTimestamp !== false) {
                const expectedText = countdownText ? "" : this.getExpectedPrecipText();
                let tag;
                let tagColor;

                if (item.mins < 0) {
                    tag = this.t("PAST");
                    tagColor = "#aaaaaa";
                } else if (item.mins === 0) {
                    tag = this.t("NOW") + expectedText;
                    tagColor = "#ffff00";
                } else {
                    tag = this.t("FORECAST") + expectedText;
                    tagColor = "#00ff00";
                }

                const minDisplay = item.mins > 0 ? `+${item.mins}` : String(item.mins);
                const hasValidTime = item.time instanceof Date && Number.isFinite(item.time.getTime());
                const hours = hasValidTime ? String(item.time.getHours()).padStart(2, "0") : "--";
                const minutes = hasValidTime ? String(item.time.getMinutes()).padStart(2, "0") : "--";

                const frameRow = el("div", "rainradar-time-row");
                const loc = this.getLocationLabel();
                if (loc) {
                    frameRow.appendChild(el("span", "rainradar-location-label", `${loc} · `));
                }
                const tagSpan = el("span", "rainradar-tag", tag);
                tagSpan.style.color = tagColor;
                frameRow.appendChild(tagSpan);
                frameRow.appendChild(document.createTextNode(` ${minDisplay} ${this.t("MIN")} (${hours}:${minutes})`));
                rows.push(frameRow);
            }

            if (countdownText) rows.push(el("div", "rainradar-countdown", countdownText));
            if (this.radarError && this.config.showErrorStatus) {
                rows.push(el("div", "rainradar-error-inline", `⚠ ${this.t("ERROR_STALE")} · ${this.formatErrorReason(this.radarError)}`));
            }

            if (rows.length === 0) {
                timeEl.replaceChildren();
                timeEl.style.display = "none";
                return;
            }
            timeEl.style.display = "";
            timeEl.replaceChildren(...rows);
        },

        renderFrameAt: function(progressFloat) {
            if (!this.renderer || this.renderer.radarFrames.length === 0) return;

            const trackPerf = this.isDebugLogging();
            const t0 = trackPerf ? getMonotonicMs() : 0;
            const displayIdx = this.renderer.renderAtProgress(progressFloat, this.domRefs.canvas);
            if (displayIdx !== null && displayIdx !== this.lastDisplayedFrameIdx) {
                this.lastDisplayedFrameIdx = displayIdx;
                this.updateTimeOverlay(this.renderer.radarFrames[displayIdx]);
            }
            this.updateTimeline(progressFloat);

            if (trackPerf) {
                if (!this.perfStats) this.resetPerfStats();
                const now = getMonotonicMs();
                const renderMs = Math.max(0, now - t0);
                const stats = this.perfStats;
                const rStats = this.renderer.lastRenderStats;
                stats.frames++;
                stats.renderMsSum += renderMs;
                if (renderMs > stats.renderMsMax) stats.renderMsMax = renderMs;
                if (rStats && rStats.uploaded) {
                    stats.uploads++;
                    stats.dirtyRatioSum += rStats.dirtyRatio || 0;
                } else if (rStats && rStats.cleared) {
                    stats.clears++;
                } else {
                    stats.skips++;
                }
                if (now - stats.windowStartMs >= PERF_LOG_INTERVAL_MS) {
                    this.flushPerfStats("60s");
                }
            }
        },

        scheduleNextFrame: function(lastRenderCostMs = 0) {
            const frames = this.renderer ? this.renderer.radarFrames : [];
            if (frames.length === 0 || this.isAnimationPaused() || !this.showRadar) {
                this.animationTimer = null;
                return;
            }

            const maxIdx = frames.length - 1;
            if (maxIdx === 0) {
                this.animationTimer = null;
                return;
            }

            const baseSpeedMs = parseConfigNumber(this.config.animationSpeed, 2000, 200, 60000);
            const nowDelay = parseConfigNumber(this.config.nowFrameDelay, 0, 0, 60000);
            const endDelay = parseConfigNumber(this.config.loopEndDelay, 1500, 0, 60000);

            if (!this.config.smoothAnimation) {
                const curIdx = Math.round(this.animProgress);
                const isLast = curIdx >= maxIdx;
                const isNowFrame = !isLast && nowDelay > 0 && frames[curIdx] && frames[curIdx].mins === 0;
                const delay = isLast ? baseSpeedMs + endDelay : (isNowFrame ? baseSpeedMs + nowDelay : baseSpeedMs);

                this.animationTimer = setTimeout(() => {
                    this.animationTimer = null;
                    if (!this.renderer || this.renderer.radarFrames.length === 0 || this.isAnimationPaused() || !this.showRadar) {
                        return;
                    }
                    this.animProgress = isLast ? 0 : Math.min(maxIdx, curIdx + 1);
                    this.renderFrameAt(this.animProgress);
                    this.scheduleNextFrame();
                }, delay);
                return;
            }

            if (this.animProgress >= maxIdx) {
                this.animationTimer = setTimeout(() => {
                    this.animationTimer = null;
                    if (!this.renderer || this.renderer.radarFrames.length === 0 || this.isAnimationPaused() || !this.showRadar) {
                        return;
                    }
                    this.animProgress = 0;
                    this.pausedNowThisLoop = false;
                    this.lastTickMs = getMonotonicMs();
                    this.renderFrameAt(0);
                    this.scheduleNextFrame();
                }, baseSpeedMs * 0.4 + endDelay);
                return;
            }

            const nowIdx = nowDelay > 0 ? frames.findIndex(f => f.mins === 0) : -1;
            if (nowIdx === 0 && nowDelay > 0 && this.animProgress === 0 && !this.pausedNowThisLoop) {
                this.pausedNowThisLoop = true;
                this.animationTimer = setTimeout(() => {
                    this.animationTimer = null;
                    if (!this.renderer || this.renderer.radarFrames.length === 0 || this.isAnimationPaused() || !this.showRadar) {
                        return;
                    }
                    this.lastTickMs = getMonotonicMs();
                    this.scheduleNextFrame();
                }, nowDelay);
                return;
            }

            const stepMins = parseConfigNumber(this.config.frameStep, 10, 5, 60);
            const curSegIdx = Math.min(Math.floor(this.animProgress), maxIdx - 1);
            const segSpanMins = Math.max(5, Math.min(60, (frames[curSegIdx + 1]?.mins ?? 5) - (frames[curSegIdx]?.mins ?? 0) || 5));
            const rawSegmentMs = baseSpeedMs * (segSpanMins / stepMins);
            // Prevent wide 10-15 min provider gaps from crawling in slow motion
            const segmentMs = segSpanMins > 6
                ? Math.max(300, Math.min(rawSegmentMs, baseSpeedMs * 0.75))
                : Math.max(250, rawSegmentMs);
            const targetFps = Math.round(parseConfigNumber(this.config.animationFps, DEFAULT_ANIMATION_FPS, 1, 30));
            const tickMs = Math.max(33, Math.round(1000 / targetFps));
            const maxStepDt = Math.max(250, tickMs * 2);
            const safeCost = Number.isFinite(lastRenderCostMs) && lastRenderCostMs > 0 ? Math.min(tickMs, lastRenderCostMs) : 0;
            const initialDelay = Math.max(10, Math.round(tickMs - safeCost));

            const scheduleTick = (delayMs) => {
                this.animationTimer = setTimeout(() => {
                    this.animationTimer = null;
                    if (!this.renderer || this.renderer.radarFrames.length === 0 || this.isAnimationPaused() || !this.showRadar) {
                        return;
                    }
                    const now = getMonotonicMs();
                    const elapsed = now - this.lastTickMs;
                    if (elapsed < 0) {
                        this.lastTickMs = now;
                        scheduleTick(tickMs);
                        return;
                    }
                    if (elapsed < tickMs * 0.5) {
                        scheduleTick(Math.max(1, Math.ceil(tickMs - elapsed)));
                        return;
                    }
                    const dt = Math.min(maxStepDt, elapsed);
                    this.lastTickMs = now;
                    const prevProgress = this.animProgress;
                    const nextProgress = Math.min(maxIdx, prevProgress + (dt / segmentMs));

                    if (nowIdx > 0 && nowIdx < maxIdx && prevProgress < nowIdx && nextProgress >= nowIdx) {
                        this.animProgress = nowIdx;
                        this.renderFrameAt(nowIdx);
                        this.animationTimer = setTimeout(() => {
                            this.animationTimer = null;
                            if (!this.renderer || this.renderer.radarFrames.length === 0 || this.isAnimationPaused() || !this.showRadar) {
                                return;
                            }
                            this.lastTickMs = getMonotonicMs();
                            this.scheduleNextFrame();
                        }, nowDelay);
                        return;
                    }

                    this.animProgress = nextProgress;
                    const renderStart = getMonotonicMs();
                    this.renderFrameAt(this.animProgress);
                    const renderCost = Math.max(0, getMonotonicMs() - renderStart);
                    this.scheduleNextFrame(renderCost);
                }, delayMs);
            };

            scheduleTick(initialDelay);
        },

        startAnimation: function(resetToFirst = true) {
            this.stopAnimation();
            const frames = this.renderer ? this.renderer.radarFrames : [];
            if (frames.length === 0 || this.isAnimationPaused() || !this.showRadar) return;

            const maxIdx = frames.length - 1;
            this.animProgress = resetToFirst ? 0 : Math.max(0, Math.min(this.animProgress, maxIdx));
            if (resetToFirst) this.pausedNowThisLoop = false;
            this.lastTickMs = getMonotonicMs();
            this.lastDisplayedFrameIdx = -1;
            this.resetPerfStats();
            this.renderFrameAt(this.animProgress);
            this.scheduleNextFrame();
        }
    });
})();
