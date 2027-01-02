(() => {
    "use strict";

    const DEFAULT_MAP_TILE_URL = "https://tile.openstreetmap.de/{z}/{x}/{y}.png";
    const MAX_CANVAS_DIM = 180;
    const MAX_IMAGE_CANVAS_DIM = 220;
    const OVERSCAN_PAD = 14;
    const MOTION_GRID_DIM = 48;
    const MAX_CSS_DIM = 4096;
    const MAX_TILES = 100;
    const DWD_GRID_MAX_ROW = 1199;
    const DWD_GRID_MAX_COL = 1099;
    const MAX_GRID_ROWS = DWD_GRID_MAX_ROW + 1;
    const MAX_GRID_COLS = DWD_GRID_MAX_COL + 1;
    const MAX_GRID_FRAMES = 120;
    const LUT_SIZE = 1024;
    const LUT_MAX_MMH = 35;
    const QUANT_MAX_MMH = 35;
    const TILE_SIZE = 256;

    // Exact DWD RADOLAN / RV Polar-Stereographic ellipsoid constants
    const DWD_A = 6378137.0;
    const DWD_B = 6356752.3142451802;
    const DWD_E = Math.sqrt(1 - (DWD_B * DWD_B) / (DWD_A * DWD_A));
    const DWD_LON0 = (10 * Math.PI) / 180;
    const DWD_LAT_TS = (60 * Math.PI) / 180;
    const DWD_X0 = 543196.83521776402;
    const DWD_Y0 = 3622588.8619310018;
    const DWD_MC = Math.cos(DWD_LAT_TS) / Math.sqrt(1 - DWD_E * DWD_E * (Math.sin(DWD_LAT_TS) ** 2));
    const DWD_TC = calcStereoT(DWD_LAT_TS);
    const MERCATOR_HALF_WORLD = 20037508.342789244;
    const MERCATOR_RES_Z0 = 156543.03392804097;

    // Official MET Norway / Yr precipitation RGB palette -> numeric mm/h values
    const YR_PALETTE = [
        { r: 0, g: 0, b: 0, mmh: 0 },
        { r: 255, g: 255, b: 255, mmh: 0 },
        { r: 145, g: 228, b: 255, mmh: 0.09 },
        { r: 94, g: 215, b: 255, mmh: 0.20 },
        { r: 0, g: 170, b: 255, mmh: 0.65 },
        { r: 0, g: 128, b: 255, mmh: 2.50 },
        { r: 0, g: 85, b: 255, mmh: 9.00 },
        { r: 122, g: 0, b: 135, mmh: 22.0 }
    ];

    // Official IEM N0Q / HRRR shared 0.5-dBZ RGB color table anchors (clutter < 5 dBZ -> 0; 5..75 dBZ -> Marshall-Palmer mm/h)
    const IEM_N0Q_PALETTE = [
        ...[
            [0, 0, 0], [133, 113, 143], [138, 123, 133], [143, 133, 124],
            [155, 151, 91], [176, 175, 126], [199, 202, 166], [192, 196, 180],
            [164, 171, 180], [144, 152, 180], [108, 125, 170]
        ].map(([r, g, b]) => ({ r, g, b, mmh: 0 })),
        ...[
            [103, 121, 169, 5], [87, 109, 164, 7], [67, 94, 159, 9], [72, 111, 170, 11],
            [81, 139, 187, 13], [94, 173, 207, 15], [103, 201, 224, 17], [89, 214, 179, 19],
            [60, 214, 109, 21], [16, 205, 23, 23], [15, 183, 20, 25], [13, 166, 18, 27],
            [12, 149, 16, 29], [10, 128, 14, 31], [9, 111, 12, 33], [9, 94, 9, 35],
            [111, 146, 7, 37], [193, 189, 5, 39], [255, 216, 0, 41], [255, 196, 0, 43],
            [255, 177, 0, 45], [255, 153, 0, 47], [255, 133, 0, 49], [241, 0, 0, 51],
            [205, 0, 0, 53], [177, 0, 0, 55], [148, 0, 0, 57], [113, 0, 0, 59],
            [255, 223, 255, 61], [255, 179, 255, 63], [252, 107, 253, 65], [240, 64, 241, 67],
            [225, 11, 227, 69], [155, 0, 244, 71], [121, 0, 226, 73], [5, 235, 240, 75]
        ].map(([r, g, b, dbz]) => ({ r, g, b, mmh: Math.pow(10, (dbz - 23.0103) / 16) }))
    ];

    // Official JMA Bosai High-Resolution Precipitation Nowcast (hrpns) 8-color discrete RGB palette -> mm/h midpoints
    const JMA_HRPNS_PALETTE = [
        { r: 242, g: 242, b: 255, mmh: 0.45 },
        { r: 160, g: 210, b: 255, mmh: 2.2 },
        { r: 33, g: 140, b: 255, mmh: 7.0 },
        { r: 0, g: 65, b: 255, mmh: 14.0 },
        { r: 250, g: 245, b: 0, mmh: 24.0 },
        { r: 255, g: 153, b: 0, mmh: 38.0 },
        { r: 255, g: 40, b: 0, mmh: 60.0 },
        { r: 180, g: 0, b: 104, mmh: 85.0 }
    ];

    // Official ECCC MSC GeoMet 1 km rain & snow radar WMS RGB ramp -> numeric mm/h
    const ECCC_RADAR_PALETTE = [
        { r: 151, g: 203, b: 255, mmh: 0.15 },
        { r: 105, g: 188, b: 255, mmh: 0.35 },
        { r: 55, g: 171, b: 255, mmh: 0.65 },
        { r: 0, g: 157, b: 248, mmh: 1.0 },
        { r: 0, g: 202, b: 178, mmh: 1.5 },
        { r: 0, g: 248, b: 89, mmh: 2.0 },
        { r: 0, g: 193, b: 0, mmh: 4.0 },
        { r: 0, g: 138, b: 0, mmh: 8.0 },
        { r: 85, g: 152, b: 0, mmh: 12.0 },
        { r: 254, g: 233, b: 0, mmh: 16.0 },
        { r: 254, g: 176, b: 0, mmh: 24.0 },
        { r: 254, g: 121, b: 0, mmh: 32.0 },
        { r: 254, g: 30, b: 0, mmh: 50.0 },
        { r: 254, g: 1, b: 114, mmh: 64.0 },
        { r: 169, g: 43, b: 195, mmh: 100.0 },
        { r: 106, g: 4, b: 157, mmh: 125.0 },
        { r: 51, g: 0, b: 77, mmh: 200.0 }
    ];

    // Official KNMI ADAGUC WMS (precip-smooth-white-to-purple/bilinear) RGB ramp -> numeric mm/h
    const KNMI_RADAR_PALETTE = [
        { r: 254, g: 254, b: 254, mmh: 0 },
        { r: 236, g: 249, b: 255, mmh: 0.25 },
        { r: 172, g: 228, b: 255, mmh: 0.5 },
        { r: 94, g: 177, b: 250, mmh: 0.75 },
        { r: 37, g: 121, b: 242, mmh: 1.0 },
        { r: 24, g: 146, b: 195, mmh: 1.25 },
        { r: 16, g: 187, b: 135, mmh: 1.5 },
        { r: 44, g: 214, b: 85, mmh: 1.75 },
        { r: 131, g: 205, b: 60, mmh: 2.0 },
        { r: 240, g: 185, b: 27, mmh: 3.5 },
        { r: 248, g: 131, b: 11, mmh: 5.0 },
        { r: 254, g: 92, b: 0, mmh: 7.5 },
        { r: 227, g: 52, b: 15, mmh: 10.0 },
        { r: 203, g: 18, b: 29, mmh: 15.0 },
        { r: 176, g: 2, b: 88, mmh: 20.0 },
        { r: 161, g: 1, b: 144, mmh: 30.0 },
        { r: 141, g: 1, b: 218, mmh: 40.0 }
    ];

    function isNumericPixelMode(mode) {
        return mode === "yr-chroma" || mode === "dbz-raw" || mode === "iem-n0q"
            || mode === "jma-hrpns" || mode === "eccc-radar" || mode === "knmi-radar";
    }

    function calcStereoT(phi) {
        const eSin = DWD_E * Math.sin(phi);
        return Math.tan(Math.PI / 4 - phi / 2) / Math.pow((1 - eSin) / (1 + eSin), DWD_E / 2);
    }

    function lonLatToDwdPixel(lonDeg, latDeg) {
        const phi = (latDeg * Math.PI) / 180;
        const lam = (lonDeg * Math.PI) / 180;
        const rho = (DWD_A * DWD_MC * calcStereoT(phi)) / DWD_TC;
        const col = (rho * Math.sin(lam - DWD_LON0) + DWD_X0) / 1000;
        const row = (rho * Math.cos(lam - DWD_LON0) - DWD_Y0) / 1000;
        return { col, row };
    }

    function smoothstep(edge0, edge1, x) {
        const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
        return t * t * (3 - 2 * t);
    }

    function lerp(a, b, t) {
        return a + (b - a) * t;
    }

    function clampOpacity(value, fallback) {
        if (value === null || value === undefined || typeof value === "boolean") {
            return fallback;
        }
        if (typeof value === "string" && value.trim() === "") {
            return fallback;
        }
        const num = Number(value);
        if (!Number.isFinite(num)) return fallback;
        return Math.max(0, Math.min(1, num));
    }

    function parsePixelDimension(value, fallback = 350) {
        if (typeof value === "number" && Number.isFinite(value) && value > 0) {
            return Math.min(value, MAX_CSS_DIM);
        }
        if (typeof value === "string") {
            const match = value.trim().match(/^(\d+(?:\.\d+)?)\s*px$/i);
            if (match) {
                const parsed = Number(match[1]);
                if (Number.isFinite(parsed) && parsed > 0) return Math.min(parsed, MAX_CSS_DIM);
            }
        }
        return fallback;
    }

    function parseFiniteNumber(value, fallback, min, max) {
        if (value === null || value === undefined || typeof value === "boolean") {
            return fallback;
        }
        if (typeof value === "string" && value.trim() === "") {
            return fallback;
        }
        const num = Number(value);
        if (!Number.isFinite(num)) {
            return fallback;
        }
        return Math.max(min, Math.min(max, num));
    }

    function isValidDwdBbox(bbox) {
        if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(Number.isFinite)) {
            return false;
        }
        const [top, left, bottom, right] = bbox;
        return top >= 0 && left >= 0 && bottom >= top && right >= left
            && bottom < MAX_GRID_ROWS && right < MAX_GRID_COLS;
    }

    function isValidLatLonBbox(bbox) {
        if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(Number.isFinite)) {
            return false;
        }
        const [minLat, minLon, maxLat, maxLon] = bbox;
        return minLat >= -85.0511 && maxLat <= 85.0511 && maxLat > minLat
            && minLon >= -180 && maxLon <= 180 && maxLon > minLon;
    }

    function sanitizeTileUrlTemplate(url) {
        if (typeof url === "string") {
            const trimmed = url.trim();
            if (/^https?:\/\//i.test(trimmed) && trimmed.includes("{z}") && trimmed.includes("{x}") && trimmed.includes("{y}")) {
                try {
                    const probe = new URL(
                        trimmed
                            .replaceAll("{s}", "a")
                            .replaceAll("{z}", "1")
                            .replaceAll("{x}", "0")
                            .replaceAll("{y}", "0")
                    );
                    if ((probe.protocol === "https:" || probe.protocol === "http:") && !probe.username && !probe.password) {
                        return trimmed;
                    }
                } catch {
                    return DEFAULT_MAP_TILE_URL;
                }
            }
        }
        return DEFAULT_MAP_TILE_URL;
    }

    function normalizeBasePath(raw) {
        if (typeof raw !== "string") return null;
        const trimmed = raw.trim();
        if (!trimmed) return null;
        if (trimmed === "/") return "/";
        if (!trimmed.startsWith("/")) return null;
        const normalized = trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
        if (!/^\/(?:[A-Za-z0-9._-]+\/)*$/.test(normalized)) return null;
        if (normalized.includes("/../") || normalized.includes("/./")) return null;
        return normalized;
    }

    function resolveBasePath() {
        const cfgBase = typeof globalThis !== "undefined"
            && globalThis.config
            && typeof globalThis.config.basePath === "string"
            ? normalizeBasePath(globalThis.config.basePath)
            : null;
        if (cfgBase) return cfgBase;

        const locPath = typeof location !== "undefined" && typeof location.pathname === "string"
            ? normalizeBasePath(location.pathname.replace(/[^/]*$/, ""))
            : null;
        return locPath || "/";
    }

    function sanitizeLocalFrameUrl(url) {
        if (typeof url !== "string") return null;
        const trimmed = url.trim();
        const match = /^\/?MMM-UniversalRainRadar\/frame\/([a-f0-9]{24})$/.exec(trimmed);
        if (!match) return null;
        return `${resolveBasePath()}MMM-UniversalRainRadar/frame/${match[1]}`;
    }

    function computeViewportMercatorBbox(config, cssW, cssH) {
        const centerLon = parseFiniteNumber(config.lon, 9.9937, -180, 180);
        const centerLat = parseFiniteNumber(config.lat, 53.5511, -85.0511, 85.0511);
        const zoom = parseFiniteNumber(config.zoomLevel, 9, 1, 18);
        const cx = (centerLon / 180) * MERCATOR_HALF_WORLD;
        const cy = Math.log(Math.tan(((90 + centerLat) * Math.PI) / 360)) * DWD_A;
        const resCss = MERCATOR_RES_Z0 / (2 ** zoom);
        const halfW = (cssW / 2) * resCss;
        const halfH = (cssH / 2) * resCss;
        return [cx - halfW, cy - halfH, cx + halfW, cy + halfH];
    }

    const COLOR_STOPS_DARK = [
        { mmh: 0.06, r: 0, g: 229, b: 255, a: 0.0 },
        { mmh: 0.25, r: 0, g: 229, b: 255, a: 0.58 },
        { mmh: 1.20, r: 0, g: 255, b: 85, a: 0.80 },
        { mmh: 4.00, r: 255, g: 238, b: 0, a: 0.90 },
        { mmh: 10.0, r: 255, g: 136, b: 0, a: 0.95 },
        { mmh: 22.0, r: 255, g: 23, b: 68, a: 0.98 },
        { mmh: 35.0, r: 255, g: 0, b: 255, a: 1.0 }
    ];

    const COLOR_STOPS_LIGHT = [
        { mmh: 0.06, r: 0, g: 119, b: 255, a: 0.0 },
        { mmh: 0.25, r: 0, g: 119, b: 255, a: 0.68 },
        { mmh: 1.20, r: 0, g: 184, b: 68, a: 0.84 },
        { mmh: 4.00, r: 230, g: 184, b: 0, a: 0.92 },
        { mmh: 10.0, r: 240, g: 100, b: 0, a: 0.96 },
        { mmh: 22.0, r: 213, g: 0, b: 50, a: 0.98 },
        { mmh: 35.0, r: 163, g: 0, b: 196, a: 1.0 }
    ];

    const COLOR_STOPS_SNOW_DARK = [
        { mmh: 0.06, r: 224, g: 242, b: 254, a: 0.0 },
        { mmh: 0.25, r: 186, g: 230, b: 253, a: 0.60 },
        { mmh: 1.20, r: 56, g: 189, b: 248, a: 0.82 },
        { mmh: 4.00, r: 37, g: 99, b: 235, a: 0.90 },
        { mmh: 10.0, r: 99, g: 102, b: 241, a: 0.95 },
        { mmh: 22.0, r: 168, g: 85, b: 247, a: 0.98 },
        { mmh: 35.0, r: 232, g: 121, b: 249, a: 1.0 }
    ];

    const COLOR_STOPS_SNOW_LIGHT = [
        { mmh: 0.06, r: 56, g: 189, b: 248, a: 0.0 },
        { mmh: 0.25, r: 56, g: 189, b: 248, a: 0.68 },
        { mmh: 1.20, r: 2, g: 132, b: 199, a: 0.84 },
        { mmh: 4.00, r: 29, g: 78, b: 216, a: 0.92 },
        { mmh: 10.0, r: 67, g: 56, b: 202, a: 0.96 },
        { mmh: 22.0, r: 109, g: 40, b: 217, a: 0.98 },
        { mmh: 35.0, r: 147, g: 51, b: 234, a: 1.0 }
    ];

    const SNOW_LEGEND_GRADIENT = {
        dark: "linear-gradient(to right, #bae6fd, #38bdf8, #2563eb, #6366f1, #a855f7, #e879f9)",
        light: "linear-gradient(to right, #38bdf8, #0284c7, #1d4ed8, #4338ca, #6d28d9, #9333ea)"
    };

    function sampleColorStop(mmh, darkMode = true, precipType = "rain") {
        const isSnow = precipType === "snow";
        const stops = isSnow
            ? (darkMode === false ? COLOR_STOPS_SNOW_LIGHT : COLOR_STOPS_SNOW_DARK)
            : (darkMode === false ? COLOR_STOPS_LIGHT : COLOR_STOPS_DARK);
        const clamped = Math.max(stops[0].mmh, Math.min(stops[stops.length - 1].mmh, Number(mmh) || 0));
        let s0 = stops[0];
        let s1 = stops[stops.length - 1];
        for (let s = 0; s < stops.length - 1; s++) {
            if (clamped >= stops[s].mmh && clamped <= stops[s + 1].mmh) {
                s0 = stops[s];
                s1 = stops[s + 1];
                break;
            }
        }
        const span = Math.max(1e-6, s1.mmh - s0.mmh);
        const t = s0 === stops[0]
            ? smoothstep(s0.mmh, s1.mmh, clamped)
            : Math.max(0, Math.min(1, (clamped - s0.mmh) / span));
        return {
            r: Math.round(lerp(s0.r, s1.r, t)),
            g: Math.round(lerp(s0.g, s1.g, t)),
            b: Math.round(lerp(s0.b, s1.b, t)),
            a: lerp(s0.a, s1.a, t)
        };
    }

    function getIntensityColor(rateMmH, darkMode = true, precipType = "rain") {
        const { r, g, b } = sampleColorStop(rateMmH, darkMode, precipType);
        return `rgb(${r}, ${g}, ${b})`;
    }

    function buildColorLut(radarOpacity, darkMode = true, precipType = "rain") {
        const lut = new Uint8ClampedArray(LUT_SIZE * 4);
        const opacity = clampOpacity(radarOpacity, 0.75);
        const minMmh = COLOR_STOPS_DARK[0].mmh;
        for (let i = 0; i < LUT_SIZE; i++) {
            const norm = i / (LUT_SIZE - 1);
            const mmh = norm * norm * LUT_MAX_MMH;
            const offset = i * 4;
            if (mmh <= minMmh) {
                lut[offset] = 0;
                lut[offset + 1] = 0;
                lut[offset + 2] = 0;
                lut[offset + 3] = 0;
                continue;
            }
            const c = sampleColorStop(mmh, darkMode, precipType);
            lut[offset] = c.r;
            lut[offset + 1] = c.g;
            lut[offset + 2] = c.b;
            lut[offset + 3] = Math.round(c.a * opacity * 255);
        }
        return lut;
    }

    function base64ToBytes(base64Str) {
        try {
            if (typeof atob === "function") {
                const binary = atob(base64Str);
                const bytes = new Uint8Array(binary.length);
                for (let i = 0; i < binary.length; i++) {
                    bytes[i] = binary.charCodeAt(i);
                }
                return bytes;
            }
            if (typeof Buffer !== "undefined") {
                return new Uint8Array(Buffer.from(base64Str, "base64"));
            }
        } catch {
            return new Uint8Array(0);
        }
        return new Uint8Array(0);
    }

    function decodeByteRleToMmH(base64Str, expectedLen) {
        const out = new Float32Array(expectedLen);
        if (typeof base64Str !== "string" || base64Str.length === 0) return out;
        const bytes = base64ToBytes(base64Str);
        let outIdx = 0;
        let i = 0;
        while (i < bytes.length && outIdx < expectedLen) {
            const b = bytes[i++];
            if (b === 0) {
                const runLen = i < bytes.length ? bytes[i++] : 0;
                outIdx += runLen;
            } else {
                const norm = b / 255;
                out[outIdx++] = norm * norm * QUANT_MAX_MMH;
            }
        }
        return out;
    }

    function smoothGridInValueSpace(grid, rows, cols, cloudBlur) {
        const blurVal = Math.max(0, Number(cloudBlur) || 0);
        if (blurVal === 0 || rows < 3 || cols < 3) return grid;
        let hasSignal = false;
        for (let i = 0; i < grid.length; i++) {
            if (grid[i] > 0) {
                hasSignal = true;
                break;
            }
        }
        if (!hasSignal) return grid;
        const sigma = Math.min(3.5, Math.sqrt(blurVal) * 0.48);
        const radius = Math.max(1, Math.ceil(sigma * 2));
        const kernelSize = radius * 2 + 1;
        const kernel = new Float32Array(kernelSize);
        let sum = 0;
        for (let k = -radius; k <= radius; k++) {
            const w = Math.exp(-(k * k) / (2 * sigma * sigma));
            kernel[k + radius] = w;
            sum += w;
        }
        for (let k = 0; k < kernelSize; k++) kernel[k] /= sum;

        const temp = new Float32Array(rows * cols);
        const out = new Float32Array(rows * cols);
        for (let r = 0; r < rows; r++) {
            const rowOff = r * cols;
            for (let c = 0; c < cols; c++) {
                let acc = 0;
                for (let k = -radius; k <= radius; k++) {
                    const cc = c + k;
                    const clampedC = cc < 0 ? 0 : (cc >= cols ? cols - 1 : cc);
                    acc += grid[rowOff + clampedC] * kernel[k + radius];
                }
                temp[rowOff + c] = acc;
            }
        }
        for (let r = 0; r < rows; r++) {
            const rowOff = r * cols;
            for (let c = 0; c < cols; c++) {
                let acc = 0;
                for (let k = -radius; k <= radius; k++) {
                    const rr = r + k;
                    const clampedR = rr < 0 ? 0 : (rr >= rows ? rows - 1 : rr);
                    acc += temp[clampedR * cols + c] * kernel[k + radius];
                }
                out[rowOff + c] = acc;
            }
        }
        return out;
    }

    function estimateMotionVectorRegion(gridA, gridB, rows, cols, rStart, rEnd, cStart, cEnd, maxShiftLimit = 8) {
        const maxShift = Math.min(maxShiftLimit, Math.floor(Math.min(rows, cols) / 3) - 1);
        if (maxShift < 1) return { dx: 0, dy: 0, confidence: 0 };

        const stride = Math.max(1, Math.floor(Math.max(rEnd - rStart, cEnd - cStart) / 36));
        let hasSignal = false;
        for (let r = rStart; r < rEnd && !hasSignal; r += stride) {
            const rowOff = r * cols;
            for (let c = cStart; c < cEnd; c += stride) {
                if (gridA[rowOff + c] > 0.04) {
                    hasSignal = true;
                    break;
                }
            }
        }
        if (!hasSignal) return { dx: 0, dy: 0, confidence: 0 };

        const span = maxShift * 2 + 1;
        const scores = new Float64Array(span * span).fill(Infinity);
        let bestDx = 0;
        let bestDy = 0;
        let bestScore = Infinity;

        for (let dy = -maxShift; dy <= maxShift; dy++) {
            const rrMin = Math.max(rStart, -dy);
            const rrMax = Math.min(rEnd, rows - dy);
            if (rrMax <= rrMin) continue;
            for (let dx = -maxShift; dx <= maxShift; dx++) {
                const ccMin = Math.max(cStart, -dx);
                const ccMax = Math.min(cEnd, cols - dx);
                if (ccMax <= ccMin) continue;
                let ssd = 0;
                let energy = 0;
                for (let r = rrMin; r < rrMax; r += stride) {
                    const rowA = r * cols;
                    const rowB = (r + dy) * cols;
                    for (let c = ccMin; c < ccMax; c += stride) {
                        const va = gridA[rowA + c];
                        const vb = gridB[rowB + c + dx];
                        if (va > 0.04 || vb > 0.04) {
                            const diff = va - vb;
                            ssd += diff * diff;
                            energy += va * va + vb * vb;
                        }
                    }
                }
                if (energy < 1e-4) continue;
                const score = (ssd / energy) + 0.0004 * (dx * dx + dy * dy);
                scores[(dy + maxShift) * span + (dx + maxShift)] = score;
                if (score < bestScore) {
                    bestScore = score;
                    bestDx = dx;
                    bestDy = dy;
                }
            }
        }

        if (!Number.isFinite(bestScore) || bestScore > 0.85) {
            return { dx: 0, dy: 0, confidence: 0 };
        }

        let subDx = bestDx;
        let subDy = bestDy;
        const ix = bestDx + maxShift;
        const iy = bestDy + maxShift;
        if (ix > 0 && ix < span - 1) {
            const sL = scores[iy * span + (ix - 1)];
            const sC = scores[iy * span + ix];
            const sR = scores[iy * span + (ix + 1)];
            const denom = sL - 2 * sC + sR;
            if (Number.isFinite(sL) && Number.isFinite(sR) && denom > 1e-6) {
                subDx += Math.max(-0.5, Math.min(0.5, 0.5 * (sL - sR) / denom));
            }
        }
        if (iy > 0 && iy < span - 1) {
            const sU = scores[(iy - 1) * span + ix];
            const sC = scores[iy * span + ix];
            const sD = scores[(iy + 1) * span + ix];
            const denom = sU - 2 * sC + sD;
            if (Number.isFinite(sU) && Number.isFinite(sD) && denom > 1e-6) {
                subDy += Math.max(-0.5, Math.min(0.5, 0.5 * (sU - sD) / denom));
            }
        }
        return { dx: subDx, dy: subDy, confidence: Math.max(0.05, 1 - bestScore) };
    }

    function estimateMotionVector(gridA, gridB, rows, cols, maxShiftLimit = 8) {
        return estimateMotionVectorRegion(gridA, gridB, rows, cols, 0, rows, 0, cols, maxShiftLimit);
    }

    function smoothMotionVectors(rawVectors) {
        if (rawVectors.length <= 1) {
            return rawVectors.map(v => ({ dx: v.dx, dy: v.dy }));
        }
        const smoothed = [];
        for (let i = 0; i < rawVectors.length; i++) {
            const selfScale = rawVectors[i].dtScale > 0 ? rawVectors[i].dtScale : 1;
            let sumVx = 0;
            let sumVy = 0;
            let sumW = 0;
            for (let k = -2; k <= 2; k++) {
                const j = i + k;
                if (j < 0 || j >= rawVectors.length || rawVectors[j].confidence <= 0) continue;
                const kernelW = k === 0 ? 0.40 : (Math.abs(k) === 1 ? 0.22 : 0.08);
                const w = kernelW * rawVectors[j].confidence;
                const jScale = rawVectors[j].dtScale > 0 ? rawVectors[j].dtScale : 1;
                sumVx += (rawVectors[j].dx / jScale) * w;
                sumVy += (rawVectors[j].dy / jScale) * w;
                sumW += w;
            }
            smoothed.push(
                sumW > 0
                    ? { dx: (sumVx / sumW) * selfScale, dy: (sumVy / sumW) * selfScale }
                    : { dx: 0, dy: 0 }
            );
        }
        return smoothed;
    }

    function getCssViewportDimensions(config, container) {
        const cssW = Math.min(MAX_CSS_DIM, (container && container.clientWidth) || parsePixelDimension(config.width, 350));
        const cssH = Math.min(MAX_CSS_DIM, (container && container.clientHeight) || parsePixelDimension(config.height, 350));
        return { cssW, cssH };
    }

    function computeTileOrigin(config, tileZoom) {
        const lat = parseFiniteNumber(config.lat, 53.5511, -85.0511, 85.0511);
        const lon = parseFiniteNumber(config.lon, 9.9937, -180, 180);
        const zoom = parseFiniteNumber(config.zoomLevel, 9, 1, 18);
        const scale = 2 ** (zoom - tileZoom);
        const scaledTileSize = TILE_SIZE * scale;
        const numTiles = 2 ** tileZoom;
        const latRad = (lat * Math.PI) / 180;
        const centerTileX = ((lon + 180) / 360) * numTiles;
        const centerTileY = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * numTiles;
        return { scaledTileSize, numTiles, centerTileX, centerTileY };
    }

    /**
     * Native lightweight OSM XYZ Slippy-Tile renderer (zero Leaflet/OpenLayers/CDN dependencies).
     */
    function renderOsmBasemap(container, config) {
        if (!container) return 0;

        const { cssW, cssH } = getCssViewportDimensions(config, container);
        if (cssW <= 0 || cssH <= 0) return 0;

        const zoom = parseFiniteNumber(config.zoomLevel, 9, 1, 18);
        const tileZoom = Math.max(1, Math.min(18, Math.round(zoom)));
        const { scaledTileSize, numTiles, centerTileX, centerTileY } = computeTileOrigin(config, tileZoom);

        const halfTilesX = (cssW / 2) / scaledTileSize;
        const halfTilesY = (cssH / 2) / scaledTileSize;
        const minX = Math.floor(centerTileX - halfTilesX);
        const maxX = Math.floor(centerTileX + halfTilesX);
        const minY = Math.max(0, Math.floor(centerTileY - halfTilesY));
        const maxY = Math.min(numTiles - 1, Math.floor(centerTileY + halfTilesY));
        if (!Number.isFinite(minX) || !Number.isFinite(maxX) || !Number.isFinite(minY) || !Number.isFinite(maxY)) {
            return 0;
        }

        const tileUrlTemplate = sanitizeTileUrlTemplate(config.mapTileUrl);
        const isDark = config.darkMode !== false;
        const defaultOpacity = isDark ? 0.4 : 1.0;
        const mapOpacity = config.mapOpacity === null || config.mapOpacity === undefined
            ? defaultOpacity
            : clampOpacity(config.mapOpacity, defaultOpacity);

        const layer = document.createElement("div");
        layer.className = isDark ? "rainradar-tile-layer osmdark-map" : "rainradar-tile-layer";
        layer.style.opacity = String(mapOpacity);

        const subdomains = ["a", "b", "c"];
        let tileCount = 0;
        for (let ty = minY; ty <= maxY && tileCount < MAX_TILES; ty++) {
            for (let tx = minX; tx <= maxX && tileCount < MAX_TILES; tx++) {
                const wrappedX = ((tx % numTiles) + numTiles) % numTiles;
                const sub = subdomains[Math.abs(tx + ty) % subdomains.length];
                const url = tileUrlTemplate
                    .replaceAll("{s}", sub)
                    .replaceAll("{z}", String(tileZoom))
                    .replaceAll("{x}", String(wrappedX))
                    .replaceAll("{y}", String(ty));

                const img = document.createElement("img");
                img.className = "rainradar-tile";
                img.alt = "";
                img.decoding = "async";
                img.referrerPolicy = "no-referrer-when-downgrade";
                if (typeof img.addEventListener === "function") {
                    img.addEventListener("error", () => {
                        img.style.visibility = "hidden";
                    }, { once: true });
                }
                img.src = url;

                const left = (cssW / 2) + (tx - centerTileX) * scaledTileSize;
                const top = (cssH / 2) + (ty - centerTileY) * scaledTileSize;
                img.style.left = `${Math.round(left)}px`;
                img.style.top = `${Math.round(top)}px`;
                img.style.width = `${Math.ceil(scaledTileSize) + 1}px`;
                img.style.height = `${Math.ceil(scaledTileSize) + 1}px`;

                layer.appendChild(img);
                tileCount++;
            }
        }

        container.replaceChildren(layer);
        return tileCount;
    }

    function computeGridBounds(grid, rows, cols) {
        let minRow = rows;
        let maxRow = -1;
        let minCol = cols;
        let maxCol = -1;
        for (let r = 0; r < rows; r++) {
            const rowOff = r * cols;
            for (let c = 0; c < cols; c++) {
                if (grid[rowOff + c] > 0.06) {
                    if (r < minRow) minRow = r;
                    if (r > maxRow) maxRow = r;
                    if (c < minCol) minCol = c;
                    if (c > maxCol) maxCol = c;
                }
            }
        }
        return maxRow >= minRow ? { minRow, maxRow, minCol, maxCol } : null;
    }

    /**
     * Converts MET Norway / Yr opaque RGB precipitation PNGs into transparent RGBA by chroma-keying
     * #000000 (dry) and #FFFFFF (no-data) to alpha = 0.
     */
    function applyYrChromaKey(imageData) {
        if (!imageData || !imageData.data) return;
        const d = imageData.data;
        for (let i = 0; i < d.length; i += 4) {
            const r = d[i];
            const g = d[i + 1];
            const b = d[i + 2];
            if ((r < 12 && g < 12 && b < 12) || (r > 246 && g > 246 && b > 246)) {
                d[i + 3] = 0;
            }
        }
    }

    function decodeDbzRawImageDataToMmH(imageData) {
        const w = imageData.width;
        const h = imageData.height;
        const d = imageData.data;
        const grid = new Float32Array(w * h);

        for (let i = 0, p = 0; i < grid.length; i++, p += 4) {
            const a = d[p + 3];
            if (a < 16) continue;
            const r = d[p];
            if (r <= 36) continue; // < 5 dBZ (~0.06 mm/h)
            const dbz = r - 32;
            grid[i] = Math.pow(10, (dbz - 23.0103) / 16);
        }
        return grid;
    }

    /**
     * Decodes MET Norway / Yr 8-color RGB pixels into a true numeric Float32Array (mm/h) grid
     * so low-zoom (z=6) Nordic tiles receive DWD-grade value-space smoothing & advection morphing.
     */
    function decodeYrImageDataToMmH(imageData) {
        const w = imageData.width;
        const h = imageData.height;
        const d = imageData.data;
        const grid = new Float32Array(w * h);

        for (let i = 0, p = 0; i < grid.length; i++, p += 4) {
            const a = d[p + 3];
            if (a < 16) continue;
            const r = d[p];
            const g = d[p + 1];
            const b = d[p + 2];
            if ((r < 12 && g < 12 && b < 12) || (r > 246 && g > 246 && b > 246)) {
                continue;
            }
            let bestDist = Infinity;
            let bestMmh = 0;
            for (let k = 0; k < YR_PALETTE.length; k++) {
                const c = YR_PALETTE[k];
                const dr = r - c.r;
                const dg = g - c.g;
                const db = b - c.b;
                const dist = dr * dr + dg * dg + db * db;
                if (dist < bestDist) {
                    bestDist = dist;
                    bestMmh = c.mmh;
                }
            }
            grid[i] = bestMmh;
        }
        return grid;
    }

    /**
     * Decodes IEM NEXRAD (n0q) and IEM HRRR (refd) WMS pixels using their shared 0.5-dBZ color table
     * into numeric Float32Array (mm/h) while filtering clear-air clutter (< 5 dBZ) to 0.
     */
    function decodeIemN0qImageDataToMmH(imageData) {
        const w = imageData.width;
        const h = imageData.height;
        const d = imageData.data;
        const grid = new Float32Array(w * h);

        for (let i = 0, p = 0; i < grid.length; i++, p += 4) {
            const a = d[p + 3];
            if (a < 16) continue;
            const r = d[p];
            const g = d[p + 1];
            const b = d[p + 2];
            let bestDist = Infinity;
            let bestMmh = 0;
            for (let k = 0; k < IEM_N0Q_PALETTE.length; k++) {
                const c = IEM_N0Q_PALETTE[k];
                const dr = r - c.r;
                const dg = g - c.g;
                const db = b - c.b;
                const dist = dr * dr + dg * dg + db * db;
                if (dist < bestDist) {
                    bestDist = dist;
                    bestMmh = c.mmh;
                    if (dist === 0) break;
                }
            }
            if (bestDist <= 2200) grid[i] = bestMmh;
        }
        return grid;
    }

    /**
     * Decodes JMA Bosai High-Resolution Precipitation Nowcast (hrpns) 8-color PNG tiles
     * into numeric Float32Array (mm/h) for unified DWD-grade smoothing, advection morphing, & Dark/Light LUT.
     */
    function decodeJmaHrpnsImageDataToMmH(imageData) {
        const w = imageData.width;
        const h = imageData.height;
        const d = imageData.data;
        const grid = new Float32Array(w * h);

        for (let i = 0, p = 0; i < grid.length; i++, p += 4) {
            const a = d[p + 3];
            if (a < 16) continue;
            const r = d[p];
            const g = d[p + 1];
            const b = d[p + 2];
            let bestDist = Infinity;
            let bestMmh = 0;
            for (let k = 0; k < JMA_HRPNS_PALETTE.length; k++) {
                const c = JMA_HRPNS_PALETTE[k];
                const dr = r - c.r;
                const dg = g - c.g;
                const db = b - c.b;
                const dist = dr * dr + dg * dg + db * db;
                if (dist < bestDist) {
                    bestDist = dist;
                    bestMmh = c.mmh;
                    if (dist === 0) break;
                }
            }
            if (bestDist <= 2200) grid[i] = bestMmh;
        }
        return grid;
    }

    /**
     * Decodes ECCC MSC GeoMet 1 km rain & snow WMS PNGs into numeric Float32Array (mm/h)
     * so Canadian radar renders with unified smooth clouds, edge alpha-fading, and Dark/Light LUT.
     */
    function decodeEcccRadarImageDataToMmH(imageData) {
        const w = imageData.width;
        const h = imageData.height;
        const d = imageData.data;
        const grid = new Float32Array(w * h);

        for (let i = 0, p = 0; i < grid.length; i++, p += 4) {
            const a = d[p + 3];
            if (a < 16) continue;
            const r = d[p];
            const g = d[p + 1];
            const b = d[p + 2];
            let bestDist = Infinity;
            let bestMmh = 0;
            for (let k = 0; k < ECCC_RADAR_PALETTE.length; k++) {
                const c = ECCC_RADAR_PALETTE[k];
                const dr = r - c.r;
                const dg = g - c.g;
                const db = b - c.b;
                const dist = dr * dr + dg * dg + db * db;
                if (dist < bestDist) {
                    bestDist = dist;
                    bestMmh = c.mmh;
                    if (dist === 0) break;
                }
            }
            if (bestDist <= 3600) grid[i] = bestMmh;
        }
        return grid;
    }

    /**
     * Decodes KNMI ADAGUC WMS (precip-smooth-white-to-purple/bilinear) PNGs into numeric Float32Array (mm/h)
     * so Benelux radar uses the exact same smooth cloud visuals, snow palette, and Dark/Light LUT as all other providers.
     */
    function decodeKnmiRadarImageDataToMmH(imageData) {
        const w = imageData.width;
        const h = imageData.height;
        const d = imageData.data;
        const grid = new Float32Array(w * h);

        for (let i = 0, p = 0; i < grid.length; i++, p += 4) {
            const a = d[p + 3];
            if (a < 16) continue;
            const r = d[p];
            const g = d[p + 1];
            const b = d[p + 2];
            let bestDist = Infinity;
            let bestMmh = 0;
            for (let k = 0; k < KNMI_RADAR_PALETTE.length; k++) {
                const c = KNMI_RADAR_PALETTE[k];
                const dr = r - c.r;
                const dg = g - c.g;
                const db = b - c.b;
                const dist = dr * dr + dg * dg + db * db;
                if (dist < bestDist) {
                    bestDist = dist;
                    bestMmh = c.mmh;
                    if (dist === 0) break;
                }
            }
            if (bestDist <= 3600) grid[i] = bestMmh;
        }
        return grid;
    }

    /**
     * Builds premultiplied RGBA + active pixel bounds + 48x48 intensity field for fast optical-flow advection.
     */
    function extractPremultipliedFrameData(imageData) {
        const w = imageData.width;
        const h = imageData.height;
        const src = imageData.data;
        const premul = new Uint8ClampedArray(w * h * 4);

        let minX = w;
        let maxX = -1;
        let minY = h;
        let maxY = -1;

        for (let y = 0; y < h; y++) {
            const rowOff = y * w;
            for (let x = 0; x < w; x++) {
                const idx = (rowOff + x) * 4;
                const a = src[idx + 3];
                if (a > 6) {
                    const af = a / 255;
                    premul[idx] = Math.round(src[idx] * af);
                    premul[idx + 1] = Math.round(src[idx + 1] * af);
                    premul[idx + 2] = Math.round(src[idx + 2] * af);
                    premul[idx + 3] = a;
                    if (x < minX) minX = x;
                    if (x > maxX) maxX = x;
                    if (y < minY) minY = y;
                    if (y > maxY) maxY = y;
                }
            }
        }

        const bounds = maxX >= minX ? { minX, maxX, minY, maxY } : null;
        const motionGrid = new Float32Array(MOTION_GRID_DIM * MOTION_GRID_DIM);
        if (bounds) {
            const scaleX = w / MOTION_GRID_DIM;
            const scaleY = h / MOTION_GRID_DIM;
            for (let my = 0; my < MOTION_GRID_DIM; my++) {
                const sy = Math.min(h - 1, Math.floor((my + 0.5) * scaleY));
                for (let mx = 0; mx < MOTION_GRID_DIM; mx++) {
                    const sx = Math.min(w - 1, Math.floor((mx + 0.5) * scaleX));
                    const p = (sy * w + sx) * 4;
                    const a = src[p + 3];
                    if (a > 6) {
                        // Weight alpha + chroma luminance so intense storm cores anchor motion tracking
                        const luma = (src[p] * 0.3 + src[p + 1] * 0.59 + src[p + 2] * 0.11) / 255;
                        motionGrid[my * MOTION_GRID_DIM + mx] = (a / 255) * (0.5 + 0.5 * luma);
                    }
                }
            }
        }

        return { premul, bounds, motionGrid };
    }

    /**
     * Fast 1-pass separable 3x3 Gaussian feather ([0.25, 0.5, 0.25]) in premultiplied RGBA space
     * so hard stair-stepped WMS/tile radar edges soften into smooth organic cloud contours.
     */
    function smoothPremultipliedRgba(premul, w, h, passes = 1) {
        if (!premul || w < 3 || h < 3 || passes <= 0) return premul;
        let current = premul;
        const temp = new Uint8ClampedArray(w * h * 4);
        const out = new Uint8ClampedArray(w * h * 4);

        for (let pass = 0; pass < passes; pass++) {
            for (let y = 0; y < h; y++) {
                const rowOff = y * w;
                for (let x = 0; x < w; x++) {
                    const xm = x > 0 ? x - 1 : 0;
                    const xp = x < w - 1 ? x + 1 : w - 1;
                    const oL = (rowOff + xm) * 4;
                    const oC = (rowOff + x) * 4;
                    const oR = (rowOff + xp) * 4;
                    temp[oC] = (current[oL] + current[oC] * 2 + current[oR] + 2) >> 2;
                    temp[oC + 1] = (current[oL + 1] + current[oC + 1] * 2 + current[oR + 1] + 2) >> 2;
                    temp[oC + 2] = (current[oL + 2] + current[oC + 2] * 2 + current[oR + 2] + 2) >> 2;
                    temp[oC + 3] = (current[oL + 3] + current[oC + 3] * 2 + current[oR + 3] + 2) >> 2;
                }
            }
            for (let y = 0; y < h; y++) {
                const ym = y > 0 ? y - 1 : 0;
                const yp = y < h - 1 ? y + 1 : h - 1;
                const rU = ym * w;
                const rC = y * w;
                const rD = yp * w;
                for (let x = 0; x < w; x++) {
                    const oU = (rU + x) * 4;
                    const oC = (rC + x) * 4;
                    const oD = (rD + x) * 4;
                    out[oC] = (temp[oU] + temp[oC] * 2 + temp[oD] + 2) >> 2;
                    out[oC + 1] = (temp[oU + 1] + temp[oC + 1] * 2 + temp[oD + 1] + 2) >> 2;
                    out[oC + 2] = (temp[oU + 2] + temp[oC + 2] * 2 + temp[oD + 2] + 2) >> 2;
                    out[oC + 3] = (temp[oU + 3] + temp[oC + 3] * 2 + temp[oD + 3] + 2) >> 2;
                }
            }
            current = out;
        }
        return current;
    }

    function downsampleNumericToMotionGrid(grid, rows, cols) {
        const motionGrid = new Float32Array(MOTION_GRID_DIM * MOTION_GRID_DIM);
        const scaleX = cols / MOTION_GRID_DIM;
        const scaleY = rows / MOTION_GRID_DIM;
        for (let my = 0; my < MOTION_GRID_DIM; my++) {
            const sy = Math.min(rows - 1, Math.floor((my + 0.5) * scaleY));
            const rowOff = sy * cols;
            for (let mx = 0; mx < MOTION_GRID_DIM; mx++) {
                const sx = Math.min(cols - 1, Math.floor((mx + 0.5) * scaleX));
                motionGrid[my * MOTION_GRID_DIM + mx] = grid[rowOff + sx];
            }
        }
        return motionGrid;
    }

    function allocateCanvasBuffers(canvasEl, w, h, clearExisting = false) {
        const ctx = canvasEl && typeof canvasEl.getContext === "function" ? canvasEl.getContext("2d") : null;
        if (canvasEl) {
            if (canvasEl.width !== w || canvasEl.height !== h) {
                canvasEl.width = w;
                canvasEl.height = h;
            } else if (clearExisting && ctx && typeof ctx.clearRect === "function") {
                ctx.clearRect(0, 0, w, h);
            }
        }
        const totalPixels = w * h;
        const imageData = ctx && typeof ctx.createImageData === "function"
            ? ctx.createImageData(w, h)
            : { width: w, height: h, data: new Uint8ClampedArray(totalPixels * 4) };
        const imageData32 = imageData && imageData.data && imageData.data.buffer
            && (imageData.data.byteOffset % 4 === 0)
            ? new Uint32Array(imageData.data.buffer, imageData.data.byteOffset, totalPixels)
            : null;
        return { imageData, imageData32 };
    }

    function zeroImageData(renderer) {
        if (renderer.imageData32) renderer.imageData32.fill(0);
        else if (renderer.imageData && renderer.imageData.data) renderer.imageData.data.fill(0);
    }

    function clearRendererIfNeeded(renderer, ctx, skipClearRect = false) {
        renderer.lastRenderStats = { uploaded: false, cleared: false, dirtyRatio: 0 };
        if (renderer.hasRenderedPixels) {
            zeroImageData(renderer);
            if (!skipClearRect && ctx && typeof ctx.clearRect === "function") {
                ctx.clearRect(0, 0, renderer.canvasWidth, renderer.canvasHeight);
                renderer.lastRenderStats.cleared = true;
            }
            renderer.hasRenderedPixels = false;
        }
    }

    function commitDirtyRect(renderer, ctx, dirtyMinX, dirtyMinY, dirtyMaxX, dirtyMaxY, fullUpload = false) {
        const w = renderer.canvasWidth;
        const h = renderer.canvasHeight;
        renderer.lastRenderStats = { uploaded: false, cleared: false, dirtyRatio: 0 };
        if (!ctx || typeof ctx.putImageData !== "function") return;
        if (fullUpload) {
            ctx.putImageData(renderer.imageData, 0, 0);
            renderer.lastRenderStats.uploaded = true;
            renderer.lastRenderStats.dirtyRatio = 1;
        } else if (dirtyMaxX >= dirtyMinX) {
            const dw = dirtyMaxX - dirtyMinX + 1;
            const dh = dirtyMaxY - dirtyMinY + 1;
            ctx.putImageData(renderer.imageData, 0, 0, dirtyMinX, dirtyMinY, dw, dh);
            renderer.lastRenderStats.uploaded = true;
            renderer.lastRenderStats.dirtyRatio = (w > 0 && h > 0) ? (dw * dh) / (w * h) : 1;
        }
    }

    function resolveProgressFrameIndices(progressFloat, total) {
        const safeProgress = Number.isFinite(progressFloat) ? progressFloat : 0;
        const clamped = Math.max(0, Math.min(safeProgress, total - 1));
        const idxA = Math.floor(clamped);
        const idxB = Math.min(idxA + 1, total - 1);
        return { clamped, idxA, idxB, frac: clamped - idxA, rounded: Math.min(Math.round(clamped), total - 1) };
    }

    function sampleGridBilinear(grid, cols, maxCol, maxRow, c, r) {
        const c0 = c | 0;
        const r0 = r | 0;
        const c1 = c0 < maxCol ? c0 + 1 : c0;
        const r1 = r0 < maxRow ? r0 + 1 : r0;
        const fc = c - c0;
        const fr = r - r0;
        const row0 = r0 * cols;
        const row1 = r1 * cols;
        const v00 = grid[row0 + c0];
        const v10 = grid[row0 + c1];
        const v01 = grid[row1 + c0];
        const v11 = grid[row1 + c1];
        if (v00 <= 0 && v10 <= 0 && v01 <= 0 && v11 <= 0) return 0;
        return (v00 + (v10 - v00) * fc) * (1 - fr) + (v01 + (v11 - v01) * fc) * fr;
    }

    function addPremulBilinearSample(premul, w, maxX, maxY, x, y, weight, acc) {
        const x0 = x | 0;
        const y0 = y | 0;
        const x1 = x0 < maxX ? x0 + 1 : x0;
        const y1 = y0 < maxY ? y0 + 1 : y0;
        const fx = x - x0;
        const fy = y - y0;
        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;
        const o00 = (y0 * w + x0) * 4;
        const o10 = (y0 * w + x1) * 4;
        const o01 = (y1 * w + x0) * 4;
        const o11 = (y1 * w + x1) * 4;
        const a = premul[o00 + 3] * w00 + premul[o10 + 3] * w10 + premul[o01 + 3] * w01 + premul[o11 + 3] * w11;
        if (a > 1) {
            acc.pr += weight * (premul[o00] * w00 + premul[o10] * w10 + premul[o01] * w01 + premul[o11] * w11);
            acc.pg += weight * (premul[o00 + 1] * w00 + premul[o10 + 1] * w10 + premul[o01 + 1] * w01 + premul[o11 + 1] * w11);
            acc.pb += weight * (premul[o00 + 2] * w00 + premul[o10 + 2] * w10 + premul[o01 + 2] * w01 + premul[o11 + 2] * w11);
            acc.pa += weight * a;
        }
    }

    /**
     * Unified numeric advection + LUT + dirty-rect rendering kernel shared by RadarGridRenderer
     * (projected LUT coords via pixelToCol/pixelToRow) and RadarImageRenderer numeric mode (1:1 coords).
     */
    function renderNumericAdvectedField(renderer, ctx, opts) {
        const {
            gridA, gridB, bA, bB, rows, cols, isMorphed, idxA, frac,
            pCol = null, pRow = null, padX = 0, padY = 0, normalizeEdges = false, canvasResized = false
        } = opts;
        const w = renderer.canvasWidth;
        const h = renderer.canvasHeight;

        if (!bA && !bB) {
            clearRendererIfNeeded(renderer, ctx, canvasResized);
            return;
        }

        const data = renderer.imageData.data;
        const data32 = renderer.imageData32;
        const lut = renderer.colorLut;
        const lut32 = renderer.colorLut32;
        const invMax = 1 / LUT_MAX_MMH;
        const lutMaxIdx = LUT_SIZE - 1;

        const mv = isMorphed && renderer.motionVectors[idxA] ? renderer.motionVectors[idxA] : { dx: 0, dy: 0 };
        const shiftAx = -frac * mv.dx;
        const shiftAy = -frac * mv.dy;
        const shiftBx = (1 - frac) * mv.dx;
        const shiftBy = (1 - frac) * mv.dy;
        const invFrac = 1 - frac;
        const maxCol = cols - 1;
        const maxRow = rows - 1;
        const isProjected = Boolean(pCol && pRow);

        let activeMinCol = Infinity;
        let activeMaxCol = -Infinity;
        let activeMinRow = Infinity;
        let activeMaxRow = -Infinity;
        if (bA) {
            const sX = isMorphed ? shiftAx : 0;
            const sY = isMorphed ? shiftAy : 0;
            activeMinCol = Math.min(activeMinCol, (normalizeEdges && bA.minCol === 0) ? 0 : bA.minCol - 1 - sX);
            activeMaxCol = Math.max(activeMaxCol, (normalizeEdges && bA.maxCol === maxCol) ? maxCol : bA.maxCol + 1 - sX);
            activeMinRow = Math.min(activeMinRow, (normalizeEdges && bA.minRow === 0) ? 0 : bA.minRow - 1 - sY);
            activeMaxRow = Math.max(activeMaxRow, (normalizeEdges && bA.maxRow === maxRow) ? maxRow : bA.maxRow + 1 - sY);
        }
        if (bB) {
            activeMinCol = Math.min(activeMinCol, (normalizeEdges && bB.minCol === 0) ? 0 : bB.minCol - 1 - shiftBx);
            activeMaxCol = Math.max(activeMaxCol, (normalizeEdges && bB.maxCol === maxCol) ? maxCol : bB.maxCol + 1 - shiftBx);
            activeMinRow = Math.min(activeMinRow, (normalizeEdges && bB.minRow === 0) ? 0 : bB.minRow - 1 - shiftBy);
            activeMaxRow = Math.max(activeMaxRow, (normalizeEdges && bB.maxRow === maxRow) ? maxRow : bB.maxRow + 1 - shiftBy);
        }

        let dirtyMinX = w;
        let dirtyMinY = h;
        let dirtyMaxX = -1;
        let dirtyMaxY = -1;
        let anyNonZero = false;

        for (let py = 0; py < h; py++) {
            const rowBase = py * w;
            const fixedRow = py + padY;
            const inY = isProjected || (fixedRow >= activeMinRow && fixedRow <= activeMaxRow);
            for (let px = 0; px < w; px++) {
                const i = rowBase + px;
                const col = isProjected ? pCol[i] : (px + padX);
                const row = isProjected ? pRow[i] : fixedRow;
                let rate = 0;

                if (inY && col >= activeMinCol && col <= activeMaxCol && (!isProjected || (row >= activeMinRow && row <= activeMaxRow))) {
                    if (isMorphed) {
                        const ca = col + shiftAx;
                        const ra = row + shiftAy;
                        const cb = col + shiftBx;
                        const rb = row + shiftBy;
                        if (normalizeEdges) {
                            // Overscan halo supplies real off-viewport clouds; edge clamp prevents any corner/border cutout
                            const caC = ca < 0 ? 0 : (ca > maxCol ? maxCol : ca);
                            const raC = ra < 0 ? 0 : (ra > maxRow ? maxRow : ra);
                            const cbC = cb < 0 ? 0 : (cb > maxCol ? maxCol : cb);
                            const rbC = rb < 0 ? 0 : (rb > maxRow ? maxRow : rb);
                            const va = (bA && gridA) ? sampleGridBilinear(gridA, cols, maxCol, maxRow, caC, raC) : 0;
                            const vb = (bB && gridB) ? sampleGridBilinear(gridB, cols, maxCol, maxRow, cbC, rbC) : 0;
                            rate = invFrac * va + frac * vb;
                        } else {
                            const inA = ca >= 0 && ra >= 0 && ca <= maxCol && ra <= maxRow;
                            const va = (inA && bA && gridA) ? sampleGridBilinear(gridA, cols, maxCol, maxRow, ca, ra) : 0;
                            const inB = cb >= 0 && rb >= 0 && cb <= maxCol && rb <= maxRow;
                            const vb = (inB && bB && gridB) ? sampleGridBilinear(gridB, cols, maxCol, maxRow, cb, rb) : 0;
                            rate = invFrac * va + frac * vb;
                        }
                    } else if (!isProjected) {
                        rate = gridA ? gridA[row * cols + col] : 0;
                    } else if (gridA && col >= 0 && row >= 0 && col <= maxCol && row <= maxRow) {
                        rate = sampleGridBilinear(gridA, cols, maxCol, maxRow, col, row);
                    }
                }

                if (data32) {
                    let nextPx = 0;
                    if (rate > 0.06) {
                        const norm = rate >= LUT_MAX_MMH ? 1 : Math.sqrt(rate * invMax);
                        nextPx = lut32[Math.round(norm * lutMaxIdx)];
                        anyNonZero = true;
                    }
                    if (data32[i] !== nextPx) {
                        data32[i] = nextPx;
                        if (px < dirtyMinX) dirtyMinX = px;
                        if (px > dirtyMaxX) dirtyMaxX = px;
                        if (py < dirtyMinY) dirtyMinY = py;
                        if (py > dirtyMaxY) dirtyMaxY = py;
                    }
                } else {
                    const outOff = i * 4;
                    if (rate <= 0.06) {
                        if (data[outOff + 3] !== 0) {
                            data[outOff] = 0;
                            data[outOff + 1] = 0;
                            data[outOff + 2] = 0;
                            data[outOff + 3] = 0;
                            if (px < dirtyMinX) dirtyMinX = px;
                            if (px > dirtyMaxX) dirtyMaxX = px;
                            if (py < dirtyMinY) dirtyMinY = py;
                            if (py > dirtyMaxY) dirtyMaxY = py;
                        }
                    } else {
                        const norm = rate >= LUT_MAX_MMH ? 1 : Math.sqrt(rate * invMax);
                        const lutOff = Math.round(norm * lutMaxIdx) * 4;
                        anyNonZero = true;
                        if (data[outOff] !== lut[lutOff] || data[outOff + 1] !== lut[lutOff + 1]
                            || data[outOff + 2] !== lut[lutOff + 2] || data[outOff + 3] !== lut[lutOff + 3]) {
                            data[outOff] = lut[lutOff];
                            data[outOff + 1] = lut[lutOff + 1];
                            data[outOff + 2] = lut[lutOff + 2];
                            data[outOff + 3] = lut[lutOff + 3];
                            if (px < dirtyMinX) dirtyMinX = px;
                            if (px > dirtyMaxX) dirtyMaxX = px;
                            if (py < dirtyMinY) dirtyMinY = py;
                            if (py > dirtyMaxY) dirtyMaxY = py;
                        }
                    }
                }
            }
        }

        renderer.hasRenderedPixels = anyNonZero;
        commitDirtyRect(renderer, ctx, dirtyMinX, dirtyMinY, dirtyMaxX, dirtyMaxY, canvasResized && anyNonZero);
    }

    /**
     * Path 1: Raw numeric grid renderer (DWD / GeoSphere) with advection morphing & dirty-rect uploads.
     */
    class RadarGridRenderer {
        constructor(config) {
            this.mode = "grid";
            this.config = config;
            this.projection = "dwd";
            this.radarBbox = null;
            this.gridRows = 0;
            this.gridCols = 0;
            this.gridScale = 1;
            this.radarFrames = [];
            this.motionVectors = [];
            this.precipType = "rain";
            this.colorLut = buildColorLut(config.radarOpacity, config.darkMode !== false, this.precipType);
            this.colorLut32 = new Uint32Array(this.colorLut.buffer, this.colorLut.byteOffset, LUT_SIZE);
            this.canvasWidth = 0;
            this.canvasHeight = 0;
            this.pixelToCol = null;
            this.pixelToRow = null;
            this.imageData = null;
            this.imageData32 = null;
            this.hasRenderedPixels = false;
            this.lastRenderStats = { uploaded: false, cleared: false, dirtyRatio: 0 };
        }

        setPrecipType(precipType) {
            const nextType = precipType === "snow" ? "snow" : "rain";
            if (nextType === this.precipType) return false;
            this.precipType = nextType;
            this.colorLut = buildColorLut(this.config.radarOpacity, this.config.darkMode !== false, this.precipType);
            this.colorLut32 = new Uint32Array(this.colorLut.buffer, this.colorLut.byteOffset, LUT_SIZE);
            return true;
        }

        onResize(canvasEl, mapContainer) {
            if (this.radarBbox) {
                this.buildProjectionLut(canvasEl, mapContainer);
            }
        }

        buildProjectionLut(canvasEl, mapContainer) {
            if (!canvasEl || !this.radarBbox || this.gridRows <= 0 || this.gridCols <= 0) {
                return false;
            }

            const { cssW, cssH } = getCssViewportDimensions(this.config, mapContainer);
            if (cssW <= 0 || cssH <= 0) return false;

            const scale = Math.min(1, MAX_CANVAS_DIM / Math.max(cssW, cssH));
            const canvasW = Math.max(1, Math.round(cssW * scale));
            const canvasH = Math.max(1, Math.round(cssH * scale));
            const buffers = allocateCanvasBuffers(canvasEl, canvasW, canvasH, Boolean(this.hasRenderedPixels));

            this.canvasWidth = canvasW;
            this.canvasHeight = canvasH;
            this.pixelToCol = new Float32Array(canvasW * canvasH);
            this.pixelToRow = new Float32Array(canvasW * canvasH);
            this.imageData = buffers.imageData;
            this.imageData32 = buffers.imageData32;
            this.hasRenderedPixels = false;

            const centerLon = parseFiniteNumber(this.config.lon, 9.9937, -180, 180);
            const centerLat = parseFiniteNumber(this.config.lat, 53.5511, -85.0511, 85.0511);
            const zoom = parseFiniteNumber(this.config.zoomLevel, 9, 1, 18);

            const cx = (centerLon / 180) * MERCATOR_HALF_WORLD;
            const cy = Math.log(Math.tan(((90 + centerLat) * Math.PI) / 360)) * DWD_A;
            const resCss = MERCATOR_RES_Z0 / (2 ** zoom);
            const isLatLon = this.projection === "latlon";
            const bboxTop = this.radarBbox[0];
            const bboxLeft = this.radarBbox[1];
            const latSpan = isLatLon ? Math.max(1e-6, this.radarBbox[2] - this.radarBbox[0]) : 1;
            const lonSpan = isLatLon ? Math.max(1e-6, this.radarBbox[3] - this.radarBbox[1]) : 1;
            const maxRowIdx = Math.max(1, this.gridRows - 1);
            const maxColIdx = Math.max(1, this.gridCols - 1);
            const safeScale = Math.max(1, this.gridScale);
            const invGridScale = 1 / safeScale;
            const scaleOffset = (safeScale - 1) * 0.5;

            let idx = 0;
            for (let py = 0; py < canvasH; py++) {
                const dyCss = ((py + 0.5) / canvasH - 0.5) * cssH;
                const my = cy - dyCss * resCss;
                const latDeg = (2 * Math.atan(Math.exp(my / DWD_A)) - Math.PI / 2) * (180 / Math.PI);
                for (let px = 0; px < canvasW; px++) {
                    const dxCss = ((px + 0.5) / canvasW - 0.5) * cssW;
                    const mx = cx + dxCss * resCss;
                    const lonDeg = (mx / MERCATOR_HALF_WORLD) * 180;
                    if (isLatLon) {
                        this.pixelToCol[idx] = ((lonDeg - this.radarBbox[1]) / lonSpan) * maxColIdx;
                        this.pixelToRow[idx] = ((this.radarBbox[2] - latDeg) / latSpan) * maxRowIdx;
                    } else {
                        const dwd = lonLatToDwdPixel(lonDeg, latDeg);
                        this.pixelToCol[idx] = (dwd.col - bboxLeft - scaleOffset) * invGridScale;
                        this.pixelToRow[idx] = (dwd.row - bboxTop - scaleOffset) * invGridScale;
                    }
                    idx++;
                }
            }
            return true;
        }

        ingestPayload(payload, canvasEl, mapContainer) {
            if (!payload || !Array.isArray(payload.frames) || payload.frames.length === 0) return false;
            const { bbox, rows, cols, scale = 1, frames, projection = "dwd" } = payload;
            const projMode = projection === "latlon" ? "latlon" : "dwd";
            const validBbox = projMode === "latlon" ? isValidLatLonBbox(bbox) : isValidDwdBbox(bbox);
            if (!validBbox
                || !Number.isInteger(rows) || rows <= 0 || rows > MAX_GRID_ROWS
                || !Number.isInteger(cols) || cols <= 0 || cols > MAX_GRID_COLS) {
                return false;
            }
            const validFrames = frames
                .slice(0, MAX_GRID_FRAMES)
                .filter(f => f && Number.isFinite(new Date(f.timestamp).getTime()) && Number.isFinite(Number(f.mins)));
            if (validFrames.length === 0) return false;

            const expectedLen = rows * cols;
            const prevBbox = this.radarBbox;
            const rawScale = Number(scale);
            const safeScale = Number.isFinite(rawScale)
                ? Math.max(1, Math.min(Math.floor(rawScale), MAX_GRID_ROWS))
                : 1;
            const bboxChanged = !prevBbox
                || this.projection !== projMode
                || this.gridRows !== rows || this.gridCols !== cols
                || prevBbox[0] !== bbox[0] || prevBbox[1] !== bbox[1]
                || prevBbox[2] !== bbox[2] || prevBbox[3] !== bbox[3]
                || this.gridScale !== safeScale;

            this.projection = projMode;
            this.radarBbox = bbox;
            this.gridRows = rows;
            this.gridCols = cols;
            this.gridScale = safeScale;
            this.colorLut = buildColorLut(this.config.radarOpacity, this.config.darkMode !== false, this.precipType);
            this.colorLut32 = new Uint32Array(this.colorLut.buffer, this.colorLut.byteOffset, LUT_SIZE);

            const useDiscreteStep = !this.config.smoothAnimation;
            const rawStep = parseFiniteNumber(this.config.frameStep, 10, 5, 60);
            const stepMins = Math.min(60, Math.max(5, Math.round(rawStep / 5) * 5));
            const selectedFrames = useDiscreteStep
                ? validFrames.filter((f, idx) => idx === 0 || idx === validFrames.length - 1 || Number(f.mins) % stepMins === 0)
                : validFrames;

            const effectiveBlur = this.gridScale > 1
                ? Math.max(0, (Number(this.config.cloudBlur) || 0) / (this.gridScale * this.gridScale))
                : this.config.cloudBlur;

            this.radarFrames = selectedFrames.map(frame => {
                const decoded = decodeByteRleToMmH(frame.b64, expectedLen);
                const smoothed = smoothGridInValueSpace(decoded, rows, cols, effectiveBlur);
                return {
                    time: new Date(frame.timestamp),
                    mins: Number(frame.mins),
                    grid: smoothed,
                    bounds: computeGridBounds(smoothed, rows, cols)
                };
            });

            this.motionVectors = [];
            if (this.config.smoothAnimation && this.radarFrames.length > 1) {
                const rawVectors = [];
                for (let i = 0; i < this.radarFrames.length - 1; i++) {
                    const mv = estimateMotionVector(this.radarFrames[i].grid, this.radarFrames[i + 1].grid, rows, cols);
                    const dtMs = this.radarFrames[i + 1].time.getTime() - this.radarFrames[i].time.getTime();
                    mv.dtScale = Number.isFinite(dtMs) && dtMs > 0 ? Math.max(0.2, Math.min(12, dtMs / 300000)) : 1;
                    rawVectors.push(mv);
                }
                this.motionVectors = smoothMotionVectors(rawVectors);
            }

            const canvasDimMismatch = canvasEl && (canvasEl.width !== this.canvasWidth || canvasEl.height !== this.canvasHeight);
            if (canvasEl && (bboxChanged || !this.pixelToCol || canvasDimMismatch)) {
                this.buildProjectionLut(canvasEl, mapContainer);
            }

            return this.radarFrames.length > 0;
        }

        renderAtProgress(progressFloat, canvasEl) {
            if (this.radarFrames.length === 0) return null;
            const { idxA, idxB, frac, rounded } = resolveProgressFrameIndices(progressFloat, this.radarFrames.length);

            const ctx = canvasEl && typeof canvasEl.getContext === "function" ? canvasEl.getContext("2d") : null;
            if (ctx && this.pixelToCol && this.pixelToRow && this.imageData) {
                const w = this.canvasWidth;
                const h = this.canvasHeight;
                const canvasResized = w > 0 && h > 0 && (canvasEl.width !== w || canvasEl.height !== h);
                if (canvasResized) {
                    canvasEl.width = w;
                    canvasEl.height = h;
                }
                const frameA = this.radarFrames[idxA];
                const frameB = this.radarFrames[idxB];
                const isMorphed = frac > 0.001 && idxA !== idxB;
                renderNumericAdvectedField(this, ctx, {
                    gridA: frameA.grid,
                    gridB: frameB.grid,
                    bA: frameA.bounds,
                    bB: isMorphed ? frameB.bounds : null,
                    rows: this.gridRows,
                    cols: this.gridCols,
                    isMorphed,
                    idxA,
                    frac,
                    pCol: this.pixelToCol,
                    pRow: this.pixelToRow,
                    normalizeEdges: false,
                    canvasResized
                });
            }
            return rounded;
        }

        dispose() {
            this.radarBbox = null;
            this.gridRows = 0;
            this.gridCols = 0;
            this.gridScale = 1;
            this.radarFrames = [];
            this.motionVectors = [];
            this.pixelToCol = null;
            this.pixelToRow = null;
            this.imageData = null;
            this.imageData32 = null;
            this.hasRenderedPixels = false;
            this.lastRenderStats = { uploaded: false, cleared: false, dirtyRatio: 0 };
        }
    }

    /**
     * Path 2: Advection-Morphed Image/Tile Canvas Renderer for WMS (KNMI, ECCC, IEM) and XYZ-Tile
     * providers (MET Norway, JMA, LibreWXR, MET Norway Global).
     * - For MET Norway (`yr-chroma`): decodes RGB palette to true numeric mm/h, smooths in value space,
     *   estimates cloud velocity vectors, and renders with DWD-grade smooth advection & Dark/Light LUT.
     * - For RGBA providers: estimates 2D optical-flow motion vectors and performs zero-flicker
     *   premultiplied bilinear advection morphing with dirty-rect uploads (no ghosting, no opacity dip).
     */
    class RadarImageRenderer {
        constructor(config) {
            this.mode = "image";
            this.config = config;
            this.renderMode = "wms";
            this.tilePixelMode = "rgba";
            this.sourceBbox3857 = null;
            this.tileZoom = 7;
            this.radarFrames = [];
            this.modelSourceFrames = [];
            this.motionVectors = [];
            this.precipType = "rain";
            this.colorLut = buildColorLut(config.radarOpacity, config.darkMode !== false, this.precipType);
            this.colorLut32 = new Uint32Array(this.colorLut.buffer, this.colorLut.byteOffset, LUT_SIZE);
            this.canvasWidth = 0;
            this.canvasHeight = 0;
            this.gridPad = 0;
            this.gridWidth = 0;
            this.gridHeight = 0;
            this.cssWidth = 350;
            this.cssHeight = 350;
            this.viewportBbox3857 = null;
            this.imageData = null;
            this.imageData32 = null;
            this.hasRenderedPixels = false;
            this.ingestSeq = 0;
            this.motionRecomputeTimer = null;
            this.onFrameReady = null;
            this.scratchCanvas = null;
            this.scratchCtx = null;
            this.lastRenderStats = { uploaded: false, cleared: false, dirtyRatio: 0 };
        }

        setPrecipType(precipType) {
            const nextType = precipType === "snow" ? "snow" : "rain";
            if (nextType === this.precipType) return false;
            this.precipType = nextType;
            this.colorLut = buildColorLut(this.config.radarOpacity, this.config.darkMode !== false, this.precipType);
            this.colorLut32 = new Uint32Array(this.colorLut.buffer, this.colorLut.byteOffset, LUT_SIZE);
            return true;
        }

        syncCanvasDimensions(canvasEl, mapContainer) {
            const { cssW, cssH } = getCssViewportDimensions(this.config, mapContainer);
            if (cssW <= 0 || cssH <= 0) return false;

            const isNumeric = isNumericPixelMode(this.tilePixelMode);
            const maxDim = isNumeric ? MAX_CANVAS_DIM : MAX_IMAGE_CANVAS_DIM;
            const scale = Math.min(1, maxDim / Math.max(cssW, cssH));
            const canvasW = Math.max(1, Math.round(cssW * scale));
            const canvasH = Math.max(1, Math.round(cssH * scale));

            const sameCanvasDims = this.canvasWidth === canvasW
                && this.canvasHeight === canvasH
                && Boolean(this.imageData)
                && (!canvasEl || (canvasEl.width === canvasW && canvasEl.height === canvasH));

            this.cssWidth = cssW;
            this.cssHeight = cssH;
            this.canvasWidth = canvasW;
            this.canvasHeight = canvasH;
            this.gridPad = OVERSCAN_PAD;
            this.gridWidth = canvasW + 2 * OVERSCAN_PAD;
            this.gridHeight = canvasH + 2 * OVERSCAN_PAD;
            this.viewportBbox3857 = computeViewportMercatorBbox(this.config, cssW, cssH);

            if (!sameCanvasDims) {
                const buffers = allocateCanvasBuffers(canvasEl, canvasW, canvasH, Boolean(this.hasRenderedPixels));
                this.imageData = buffers.imageData;
                this.imageData32 = buffers.imageData32;
                this.hasRenderedPixels = false;
            }
            return true;
        }

        onResize(canvasEl, mapContainer) {
            this.syncCanvasDimensions(canvasEl, mapContainer);
            for (const frame of this.radarFrames) {
                const kind = frame.sourceKind || this.renderMode;
                if (kind === "wms" && frame.img) {
                    this.processFramePixels(frame);
                } else if (kind === "tiles" && frame.loadedTiles && frame.loadedTiles.length > 0) {
                    this.processFramePixels(frame);
                }
            }
            for (const src of this.modelSourceFrames) {
                if (src.img) this.processFramePixels(src);
            }
            this.recomputeMotionVectors();
        }

        loadBrowserImage(url, seq, onLoad, onError = null) {
            const safeUrl = sanitizeLocalFrameUrl(url);
            if (!safeUrl || typeof Image === "undefined") {
                if (typeof onError === "function") onError();
                return;
            }
            const img = new Image();
            img.decoding = "async";
            img.onload = () => {
                if (seq !== this.ingestSeq) return;
                onLoad(img);
            };
            img.onerror = () => {
                if (seq !== this.ingestSeq) return;
                if (typeof onError === "function") onError();
            };
            img.src = safeUrl;
        }

        scheduleMotionRecompute(seq) {
            const needsModelBlend = isNumericPixelMode(this.tilePixelMode)
                && (this.modelSourceFrames.length > 0 || this.radarFrames.some(f => f.isModelForecast));
            if ((!this.config.smoothAnimation && !needsModelBlend) || this.radarFrames.length <= 1) return;
            const allReady = this.radarFrames.every(f => f.sourceKind === "resampled-model" || f.ready)
                && this.modelSourceFrames.every(f => f.ready);
            if (allReady) {
                if (this.motionRecomputeTimer) {
                    clearTimeout(this.motionRecomputeTimer);
                    this.motionRecomputeTimer = null;
                }
                this.recomputeMotionVectors();
                if (typeof this.onFrameReady === "function") this.onFrameReady();
                return;
            }
            if (this.motionRecomputeTimer) return;
            if (typeof setTimeout !== "function") {
                this.recomputeMotionVectors();
                return;
            }
            this.motionRecomputeTimer = setTimeout(() => {
                this.motionRecomputeTimer = null;
                if (seq !== this.ingestSeq) return;
                this.recomputeMotionVectors();
                if (typeof this.onFrameReady === "function") this.onFrameReady();
            }, 100);
        }

        computeWmsDrawRect() {
            const w = this.canvasWidth;
            const h = this.canvasHeight;
            if (!this.sourceBbox3857 || !this.viewportBbox3857) {
                return { dx: 0, dy: 0, dw: w, dh: h };
            }
            const [sMinX, sMinY, sMaxX, sMaxY] = this.sourceBbox3857;
            const [vMinX, vMinY, vMaxX, vMaxY] = this.viewportBbox3857;
            const vSpanX = Math.max(1e-6, vMaxX - vMinX);
            const vSpanY = Math.max(1e-6, vMaxY - vMinY);
            const dx = ((sMinX - vMinX) / vSpanX) * w;
            const dy = ((vMaxY - sMaxY) / vSpanY) * h;
            const dw = ((sMaxX - sMinX) / vSpanX) * w;
            const dh = ((sMaxY - sMinY) / vSpanY) * h;
            return { dx, dy, dw, dh };
        }

        /**
         * Renders a loaded WMS image or set of XYZ tiles into the aligned viewport buffer,
         * extracts numeric mm/h (for MET Norway) or premultiplied RGBA (for all other providers),
         * and prepares its 48x48 motion estimation grid.
         */
        processFramePixels(frame) {
            if (typeof document === "undefined" || this.canvasWidth <= 0 || this.canvasHeight <= 0) {
                return;
            }
            // Reuse a single CPU-backed offscreen canvas across frames to avoid 24x DOM allocations & GPU readback stalls
            let off = this.scratchCanvas;
            let ctx = this.scratchCtx;
            if (!off || !ctx) {
                off = document.createElement("canvas");
                ctx = typeof off.getContext === "function"
                    ? (off.getContext("2d", { willReadFrequently: true }) || off.getContext("2d"))
                    : null;
                if (!ctx || typeof ctx.drawImage !== "function") return;
                this.scratchCanvas = off;
                this.scratchCtx = ctx;
            }
            const pad = this.gridPad || 0;
            const gw = this.canvasWidth + 2 * pad;
            const gh = this.canvasHeight + 2 * pad;
            if (off.width !== gw || off.height !== gh) {
                off.width = gw;
                off.height = gh;
            } else if (typeof ctx.clearRect === "function") {
                ctx.clearRect(0, 0, off.width, off.height);
            }

            const frameKind = frame.sourceKind || this.renderMode;
            const pixelMode = frame.pixelMode || this.tilePixelMode;
            const isYr = pixelMode === "yr-chroma";
            const isDbzRaw = pixelMode === "dbz-raw";
            const isIemN0q = pixelMode === "iem-n0q";
            const isJmaHrpns = pixelMode === "jma-hrpns";
            const isEccc = pixelMode === "eccc-radar";
            const isKnmi = pixelMode === "knmi-radar";
            const isNumeric = isYr || isDbzRaw || isIemN0q || isJmaHrpns || isEccc || isKnmi;
            // CRITICAL for palette/dBZ tiles: disable smoothing before decoding exact pixel values so no edge halos appear
            ctx.imageSmoothingEnabled = !isNumeric;

            if (frameKind === "wms") {
                if (!frame.img) return;
                const rect = this.computeWmsDrawRect();
                ctx.drawImage(frame.img, rect.dx + pad, rect.dy + pad, rect.dw, rect.dh);
            } else {
                const loadedTiles = frame.loadedTiles;
                if (!loadedTiles || loadedTiles.length === 0) return;

                const { scaledTileSize: scaledTileCss, centerTileX, centerTileY } = computeTileOrigin(this.config, this.tileZoom);
                const ratioX = this.canvasWidth / Math.max(1, this.cssWidth);
                const ratioY = this.canvasHeight / Math.max(1, this.cssHeight);

                for (const item of loadedTiles) {
                    if (!item || !item.img) continue;
                    const tx = Number.isFinite(item.tx) ? item.tx : item.x;
                    const leftCss = (this.cssWidth / 2) + (tx - centerTileX) * scaledTileCss;
                    const topCss = (this.cssHeight / 2) + (item.y - centerTileY) * scaledTileCss;
                    const dx = leftCss * ratioX + pad;
                    const dy = topCss * ratioY + pad;
                    const dw = scaledTileCss * ratioX + (isNumeric ? 0.25 : 0.75);
                    const dh = scaledTileCss * ratioY + (isNumeric ? 0.25 : 0.75);
                    ctx.drawImage(item.img, dx, dy, dw, dh);
                }
            }

            if (typeof ctx.getImageData !== "function") {
                frame.composite = off;
                frame.ready = true;
                return;
            }

            try {
                const imgData = ctx.getImageData(0, 0, off.width, off.height);
                frame.gridW = off.width;
                frame.gridH = off.height;
                frame.gridPad = pad;
                if (isNumeric) {
                    const rawGrid = isYr
                        ? decodeYrImageDataToMmH(imgData)
                        : (isDbzRaw
                            ? decodeDbzRawImageDataToMmH(imgData)
                            : (isJmaHrpns
                                ? decodeJmaHrpnsImageDataToMmH(imgData)
                                : (isEccc
                                    ? decodeEcccRadarImageDataToMmH(imgData)
                                    : (isKnmi ? decodeKnmiRadarImageDataToMmH(imgData) : decodeIemN0qImageDataToMmH(imgData)))));
                    const zoomDiff = frameKind === "tiles"
                        ? Math.max(0, parseFiniteNumber(this.config.zoomLevel, 8, 1, 18) - this.tileZoom)
                        : 0;
                    const baseBlur = Number(this.config.cloudBlur);
                    const safeBlur = Number.isFinite(baseBlur) ? Math.max(0, baseBlur) : 12;
                    let numBlur;
                    if (isYr) {
                        numBlur = Math.max(safeBlur, 10 + zoomDiff * 6);
                    } else if (isJmaHrpns) {
                        // Soften JMA's discrete 8-tier quantized contours into organic smooth clouds
                        numBlur = safeBlur > 0 ? Math.max(safeBlur, 10 + zoomDiff * 4) : 0;
                    } else if (isEccc) {
                        // Soften ECCC 1 km rain/snow WMS contours into organic smooth clouds
                        numBlur = safeBlur > 0 ? Math.max(safeBlur, 10) : 0;
                    } else if (isKnmi) {
                        // Gently smooth KNMI bilinear WMS contours into unified organic clouds
                        numBlur = safeBlur > 0 ? Math.max(safeBlur, 8) : 0;
                    } else if (isIemN0q) {
                        // Smooth 3 km HRRR model grid & sharp NEXRAD pixels in value space into organic contours
                        numBlur = safeBlur > 0 ? Math.max(safeBlur, frame.isModelForecast ? 14 : 8) : 0;
                    } else {
                        numBlur = Math.max(safeBlur, 6 + zoomDiff * 4);
                    }
                    const smoothed = smoothGridInValueSpace(rawGrid, off.height, off.width, numBlur);
                    frame.rawNumericGrid = frame.isModelForecast ? smoothed : null;
                    frame.numericGrid = smoothed;
                    frame.gridBounds = computeGridBounds(smoothed, off.height, off.width);
                    frame.motionGrid = frame.gridBounds
                        ? downsampleNumericToMotionGrid(smoothed, off.height, off.width)
                        : null;
                    frame.premul = null;
                    frame.pixelBounds = null;
                } else {
                    const extracted = extractPremultipliedFrameData(imgData);
                    const zoomDiff = this.renderMode === "tiles"
                        ? Math.max(0, parseFiniteNumber(this.config.zoomLevel, 8, 1, 18) - this.tileZoom)
                        : 1;
                    const blurPasses = (Number(this.config.cloudBlur) > 0 && zoomDiff > 0) ? 1 : 0;
                    frame.premul = extracted.bounds && blurPasses > 0
                        ? smoothPremultipliedRgba(extracted.premul, off.width, off.height, blurPasses)
                        : extracted.premul;
                    frame.pixelBounds = extracted.bounds
                        ? {
                            minX: Math.max(0, extracted.bounds.minX - blurPasses),
                            maxX: Math.min(off.width - 1, extracted.bounds.maxX + blurPasses),
                            minY: Math.max(0, extracted.bounds.minY - blurPasses),
                            maxY: Math.min(off.height - 1, extracted.bounds.maxY + blurPasses)
                        }
                        : null;
                    frame.motionGrid = extracted.bounds ? extracted.motionGrid : null;
                    frame.numericGrid = null;
                    frame.gridBounds = null;
                }
                frame.composite = null;
                frame.ready = true;
            } catch {
                frame.ready = true;
            }
        }

        /**
         * Advection-resamples 15-min HRRR source frames onto the exact uniform radar cadence
         * (e.g. +70, +80, +90, +100, +110, +120 min for 10-min LibreWXR, or +10..+120 for IEM)
         * so there is zero step-size jump, zero odd timestamps, and constant animation speed.
         */
        resampleModelFramesToCadence() {
            if (!this.modelSourceFrames || this.modelSourceFrames.length === 0) return false;
            const readySources = this.modelSourceFrames
                .filter(s => s && s.numericGrid)
                .sort((a, b) => a.mins - b.mins);
            if (readySources.length === 0) return false;

            let anchor = null;
            for (let i = this.radarFrames.length - 1; i >= 0; i--) {
                const f = this.radarFrames[i];
                if (!f.isModelForecast && f.numericGrid) {
                    anchor = f;
                    break;
                }
            }

            const chain = (anchor && anchor.mins < readySources[0].mins)
                ? [anchor, ...readySources]
                : readySources;
            const w = readySources[0].gridW || this.gridWidth || this.canvasWidth;
            const h = readySources[0].gridH || this.gridHeight || this.canvasHeight;
            const pad = Number.isFinite(readySources[0].gridPad) ? readySources[0].gridPad : (this.gridPad || 0);
            if (w <= 0 || h <= 0) return false;
            const maxX = w - 1;
            const maxY = h - 1;
            const scaleX = w / MOTION_GRID_DIM;
            const scaleY = h / MOTION_GRID_DIM;

            // Precompute motion vectors between consecutive chain frames
            const chainMvs = [];
            for (let i = 0; i < chain.length - 1; i++) {
                const a = chain[i];
                const b = chain[i + 1];
                if (a.motionGrid && b.motionGrid) {
                    const mv = estimateMotionVector(a.motionGrid, b.motionGrid, MOTION_GRID_DIM, MOTION_GRID_DIM, 10);
                    chainMvs.push(mv.confidence > 0.2
                        ? { dx: mv.dx * scaleX, dy: mv.dy * scaleY }
                        : { dx: 0, dy: 0 });
                } else {
                    chainMvs.push({ dx: 0, dy: 0 });
                }
            }

            let didResample = false;
            for (const target of this.radarFrames) {
                if (target.sourceKind !== "resampled-model") continue;
                const tm = target.mins;
                let segIdx = -1;
                let exactSrc = null;

                for (let i = 0; i < chain.length; i++) {
                    if (Math.abs(chain[i].mins - tm) <= 1) {
                        exactSrc = chain[i];
                        break;
                    }
                    if (i < chain.length - 1 && chain[i].mins < tm && chain[i + 1].mins > tm) {
                        segIdx = i;
                        break;
                    }
                }

                let outGrid;
                if (exactSrc) {
                    outGrid = exactSrc.rawNumericGrid || exactSrc.numericGrid;
                } else if (segIdx >= 0) {
                    const srcA = chain[segIdx];
                    const srcB = chain[segIdx + 1];
                    const gA = srcA.rawNumericGrid || srcA.numericGrid;
                    const gB = srcB.rawNumericGrid || srcB.numericGrid;
                    const span = Math.max(1, srcB.mins - srcA.mins);
                    const frac = (tm - srcA.mins) / span;
                    const invFrac = 1 - frac;
                    const mv = chainMvs[segIdx] || { dx: 0, dy: 0 };
                    const shiftAx = -frac * mv.dx;
                    const shiftAy = -frac * mv.dy;
                    const shiftBx = invFrac * mv.dx;
                    const shiftBy = invFrac * mv.dy;

                    outGrid = new Float32Array(w * h);
                    for (let py = 0; py < h; py++) {
                        const rowOff = py * w;
                        const ra = py + shiftAy;
                        const rb = py + shiftBy;
                        const raC = ra < 0 ? 0 : (ra > maxY ? maxY : ra);
                        const rbC = rb < 0 ? 0 : (rb > maxY ? maxY : rb);
                        for (let px = 0; px < w; px++) {
                            const ca = px + shiftAx;
                            const cb = px + shiftBx;
                            const caC = ca < 0 ? 0 : (ca > maxX ? maxX : ca);
                            const cbC = cb < 0 ? 0 : (cb > maxX ? maxX : cb);
                            const va = sampleGridBilinear(gA, w, maxX, maxY, caC, raC);
                            const vb = sampleGridBilinear(gB, w, maxX, maxY, cbC, rbC);
                            const val = invFrac * va + frac * vb;
                            outGrid[rowOff + px] = val > 0.05 ? val : 0;
                        }
                    }
                } else {
                    const fallbackSrc = tm < chain[0].mins ? chain[0] : chain[chain.length - 1];
                    outGrid = fallbackSrc.rawNumericGrid || fallbackSrc.numericGrid;
                }

                target.rawNumericGrid = outGrid;
                target.numericGrid = outGrid;
                target.gridW = w;
                target.gridH = h;
                target.gridPad = pad;
                target.gridBounds = computeGridBounds(outGrid, h, w);
                target.motionGrid = target.gridBounds ? downsampleNumericToMotionGrid(outGrid, h, w) : null;
                target.ready = true;
                didResample = true;
            }
            return didResample;
        }

        /**
         * DWD-style radar-to-NWP value-space blending for hybrid NEXRAD/LibreWXR -> HRRR timelines:
         * smoothly advects the last live/nowcast radar frame forward using its optical-flow velocity
         * and blends it with early HRRR model frames so clouds never abruptly vanish at NOW or +60m.
         */
        applyRadarToModelBlend() {
            if (this.radarFrames.length < 2) return false;

            let lastRadarIdx = -1;
            let hasModelFrames = false;
            for (let i = 0; i < this.radarFrames.length; i++) {
                const f = this.radarFrames[i];
                if (f.isModelForecast) {
                    if (f.rawNumericGrid) hasModelFrames = true;
                } else if (f.numericGrid) {
                    lastRadarIdx = i;
                }
            }
            if (lastRadarIdx < 0 || !hasModelFrames) return false;

            const anchor = this.radarFrames[lastRadarIdx];
            const w = anchor.gridW || this.gridWidth || this.canvasWidth;
            const h = anchor.gridH || this.gridHeight || this.canvasHeight;
            if (w <= 0 || h <= 0) return false;
            // Estimate cloud velocity (pixels per minute) from the radar transition leading into the anchor
            let vxPerMin = 0;
            let vyPerMin = 0;
            if (lastRadarIdx >= 1 && anchor.motionGrid) {
                const prev = this.radarFrames[lastRadarIdx - 1];
                const dtMin = Math.max(1, anchor.mins - prev.mins);
                if (prev.motionGrid) {
                    const mv = estimateMotionVector(prev.motionGrid, anchor.motionGrid, MOTION_GRID_DIM, MOTION_GRID_DIM, 10);
                    if (mv.confidence > 0.25) {
                        const scaleX = w / MOTION_GRID_DIM;
                        const scaleY = h / MOTION_GRID_DIM;
                        vxPerMin = Math.max(-1.2, Math.min(1.2, (mv.dx * scaleX) / dtMin));
                        vyPerMin = Math.max(-1.2, Math.min(1.2, (mv.dy * scaleY) / dtMin));
                    }
                }
            }

            const isHourTwoSplice = anchor.mins >= 45;
            const maxX = w - 1;
            const maxY = h - 1;
            const anchorGrid = anchor.numericGrid;
            const anchorHasRain = Boolean(anchor.gridBounds);
            let didBlend = false;

            for (let i = lastRadarIdx + 1; i < this.radarFrames.length; i++) {
                const f = this.radarFrames[i];
                if (!f.isModelForecast || !f.rawNumericGrid) continue;
                const dtMin = f.mins - anchor.mins;
                let wRadar = 0;
                if (dtMin > 0) {
                    if (isHourTwoSplice) {
                        // LibreWXR (+60m) -> IEM HRRR (+70..+120m): continuous linear fade over 30 min
                        if (dtMin < 30) wRadar = 0.50 * (1 - dtMin / 30);
                    } else {
                        // Standalone IEM NEXRAD (0m) -> HRRR (+10..+120m): continuous DWD-style ramp over 55 min
                        if (dtMin < 55) wRadar = 0.80 * (1 - dtMin / 55);
                    }
                }

                if (wRadar <= 0) {
                    if (f.numericGrid !== f.rawNumericGrid) {
                        f.numericGrid = f.rawNumericGrid;
                        f.gridBounds = computeGridBounds(f.numericGrid, h, w);
                        f.motionGrid = f.gridBounds ? downsampleNumericToMotionGrid(f.numericGrid, h, w) : null;
                        didBlend = true;
                    }
                    continue;
                }

                const modelGrid = f.rawNumericGrid;
                const blended = new Float32Array(w * h);
                const shiftX = -vxPerMin * dtMin;
                const shiftY = -vyPerMin * dtMin;
                const edgeFeather = Math.min(16, Math.max(1, Math.min(w, h) * 0.1));

                for (let py = 0; py < h; py++) {
                    const rowOff = py * w;
                    const sy = py + shiftY;
                    const inY = anchorHasRain && sy >= 0 && sy <= maxY;
                    const fy = !inY
                        ? 0
                        : (shiftY > 0.01
                            ? Math.min(1, (maxY - sy) / edgeFeather)
                            : (shiftY < -0.01 ? Math.min(1, sy / edgeFeather) : 1));
                    for (let px = 0; px < w; px++) {
                        const idx = rowOff + px;
                        const mVal = modelGrid[idx];
                        let combined = mVal;
                        if (fy > 0) {
                            const sx = px + shiftX;
                            if (sx >= 0 && sx <= maxX) {
                                const fx = shiftX > 0.01
                                    ? Math.min(1, (maxX - sx) / edgeFeather)
                                    : (shiftX < -0.01 ? Math.min(1, sx / edgeFeather) : 1);
                                const localWRadar = wRadar * fx * fy;
                                if (localWRadar > 0) {
                                    const rVal = sampleGridBilinear(anchorGrid, w, maxX, maxY, sx, sy);
                                    combined = localWRadar * rVal + (1 - localWRadar) * mVal;
                                }
                            }
                        }
                        blended[idx] = combined > 0.05 ? combined : 0;
                    }
                }

                f.numericGrid = blended;
                f.gridBounds = computeGridBounds(blended, h, w);
                f.motionGrid = f.gridBounds ? downsampleNumericToMotionGrid(blended, h, w) : null;
                didBlend = true;
            }
            return didBlend;
        }

        recomputeMotionVectors() {
            const isNumeric = isNumericPixelMode(this.tilePixelMode);
            if (isNumeric) {
                this.resampleModelFramesToCadence();
                this.applyRadarToModelBlend();
            }
            if (!this.config.smoothAnimation || this.radarFrames.length <= 1) {
                this.motionVectors = [];
                return;
            }
            const refW = this.gridWidth || this.canvasWidth;
            const refH = this.gridHeight || this.canvasHeight;
            const scaleX = refW / MOTION_GRID_DIM;
            const scaleY = refH / MOTION_GRID_DIM;
            const half = Math.floor(MOTION_GRID_DIM / 2);
            const rawGlobal = [];
            const rawQuads = isNumeric ? null : [[], [], [], []];
            const quadRegions = isNumeric
                ? null
                : [
                    [0, half, 0, half],
                    [0, half, half, MOTION_GRID_DIM],
                    [half, MOTION_GRID_DIM, 0, half],
                    [half, MOTION_GRID_DIM, half, MOTION_GRID_DIM]
                ];

            for (let i = 0; i < this.radarFrames.length - 1; i++) {
                const fA = this.radarFrames[i];
                const fB = this.radarFrames[i + 1];
                const dtMs = fB.time.getTime() - fA.time.getTime();
                const dtScale = Number.isFinite(dtMs) && dtMs > 0 ? Math.max(0.2, Math.min(12, dtMs / 300000)) : 1;
                if (!fA.motionGrid || !fB.motionGrid) {
                    const zero = { dx: 0, dy: 0, confidence: 0, dtScale };
                    rawGlobal.push(zero);
                    if (rawQuads) {
                        for (let q = 0; q < 4; q++) rawQuads[q].push(zero);
                    }
                    continue;
                }
                const gmv = estimateMotionVector(fA.motionGrid, fB.motionGrid, MOTION_GRID_DIM, MOTION_GRID_DIM, 10);
                gmv.dx *= scaleX;
                gmv.dy *= scaleY;
                gmv.dtScale = dtScale;
                rawGlobal.push(gmv);

                if (rawQuads) {
                    for (let q = 0; q < 4; q++) {
                        const [r0, r1, c0, c1] = quadRegions[q];
                        const qmv = estimateMotionVectorRegion(fA.motionGrid, fB.motionGrid, MOTION_GRID_DIM, MOTION_GRID_DIM, r0, r1, c0, c1, 10);
                        if (qmv.confidence > 0.25) {
                            // Blend quadrant flow gently with global flow and clamp divergence to prevent edge shear
                            const w = Math.min(0.55, qmv.confidence);
                            const rawDx = (qmv.dx * scaleX) * w + gmv.dx * (1 - w);
                            const rawDy = (qmv.dy * scaleY) * w + gmv.dy * (1 - w);
                            const maxDelta = 3.0;
                            rawQuads[q].push({
                                dx: gmv.dx + Math.max(-maxDelta, Math.min(maxDelta, rawDx - gmv.dx)),
                                dy: gmv.dy + Math.max(-maxDelta, Math.min(maxDelta, rawDy - gmv.dy)),
                                confidence: qmv.confidence,
                                dtScale
                            });
                        } else {
                            rawQuads[q].push({ dx: gmv.dx, dy: gmv.dy, confidence: gmv.confidence * 0.5, dtScale });
                        }
                    }
                }
            }

            const smGlobal = smoothMotionVectors(rawGlobal);
            if (isNumeric) {
                this.motionVectors = smGlobal;
                return;
            }
            const smQuads = rawQuads.map(smoothMotionVectors);
            this.motionVectors = smGlobal.map((g, i) => ({
                dx: g.dx,
                dy: g.dy,
                q00: smQuads[0][i] || g,
                q10: smQuads[1][i] || g,
                q01: smQuads[2][i] || g,
                q11: smQuads[3][i] || g
            }));
        }

        ingestPayload(payload, canvasEl, mapContainer) {
            if (!payload || !Array.isArray(payload.frames) || payload.frames.length === 0) {
                return false;
            }
            const mode = payload.renderMode === "tiles" ? "tiles" : "wms";
            this.renderMode = mode;
            this.tilePixelMode = isNumericPixelMode(payload.tilePixelMode)
                ? payload.tilePixelMode
                : "rgba";
            this.sourceBbox3857 = Array.isArray(payload.bbox3857) && payload.bbox3857.length === 4 && payload.bbox3857.every(Number.isFinite)
                ? payload.bbox3857
                : null;
            this.tileZoom = Number.isInteger(payload.tileZoom)
                ? payload.tileZoom
                : Math.min(payload.maxZoom || 9, Math.round(parseFiniteNumber(this.config.zoomLevel, 9, 1, 18)));
            this.colorLut = buildColorLut(this.config.radarOpacity, this.config.darkMode !== false, this.precipType);
            this.colorLut32 = new Uint32Array(this.colorLut.buffer, this.colorLut.byteOffset, LUT_SIZE);
            this.syncCanvasDimensions(canvasEl, mapContainer);

            if (this.motionRecomputeTimer) {
                clearTimeout(this.motionRecomputeTimer);
                this.motionRecomputeTimer = null;
            }
            const seq = ++this.ingestSeq;
            const validFrames = payload.frames
                .slice(0, MAX_GRID_FRAMES)
                .filter(f => f && Number.isFinite(new Date(f.timestamp).getTime()) && Number.isFinite(Number(f.mins)));
            if (validFrames.length === 0) return false;

            this.motionVectors = [];
            this.modelSourceFrames = [];

            const radarRaw = validFrames.filter(f => !f.isModelForecast);
            const modelRaw = validFrames.filter(f => f.isModelForecast);
            const shouldUnifyModelCadence = isNumericPixelMode(this.tilePixelMode)
                && radarRaw.length >= 1
                && modelRaw.length >= 1;

            const createLoadableEntry = (frame) => {
                const frameKind = (frame.sourceKind === "wms" || frame.sourceKind === "tiles") ? frame.sourceKind : mode;
                const framePixelMode = (isNumericPixelMode(frame.pixelMode) || frame.pixelMode === "rgba")
                    ? frame.pixelMode
                    : this.tilePixelMode;
                const entry = {
                    time: new Date(frame.timestamp),
                    mins: Number(frame.mins),
                    sourceKind: frameKind,
                    pixelMode: framePixelMode,
                    isModelForecast: Boolean(frame.isModelForecast),
                    img: null,
                    loadedTiles: [],
                    composite: null,
                    rawNumericGrid: null,
                    numericGrid: null,
                    gridBounds: null,
                    premul: null,
                    pixelBounds: null,
                    motionGrid: null,
                    ready: false
                };

                if (frameKind === "wms") {
                    this.loadBrowserImage(
                        frame.frameUrl,
                        seq,
                        (img) => {
                            entry.img = img;
                            this.processFramePixels(entry);
                            this.scheduleMotionRecompute(seq);
                            if (typeof this.onFrameReady === "function") this.onFrameReady();
                        },
                        () => {
                            entry.ready = true;
                            this.scheduleMotionRecompute(seq);
                        }
                    );
                } else if (Array.isArray(frame.tiles) && frame.tiles.length > 0) {
                    const expected = frame.tiles.length;
                    let completed = 0;
                    const onTileSettled = () => {
                        completed++;
                        if (completed === expected) {
                            if (entry.loadedTiles.length > 0) {
                                this.processFramePixels(entry);
                            } else {
                                entry.ready = true;
                            }
                            this.scheduleMotionRecompute(seq);
                            if (typeof this.onFrameReady === "function") this.onFrameReady();
                        }
                    };
                    for (const t of frame.tiles) {
                        this.loadBrowserImage(
                            t.url,
                            seq,
                            (img) => {
                                entry.loadedTiles.push({ x: t.x, y: t.y, tx: t.tx, img });
                                onTileSettled();
                            },
                            onTileSettled
                        );
                    }
                } else {
                    entry.ready = true;
                }
                return entry;
            };

            if (shouldUnifyModelCadence) {
                const radarEntries = radarRaw.map(createLoadableEntry);
                this.modelSourceFrames = modelRaw.map(createLoadableEntry);

                // Match the live radar's actual step interval (respecting frameStep config: 10, 15, 20, 30 min...)
                let cadenceMin = parseFiniteNumber(this.config.frameStep, 10, 5, 60);
                if (radarEntries.length >= 2) {
                    const deltas = [];
                    for (let i = 1; i < radarEntries.length; i++) {
                        const d = Math.round(radarEntries[i].mins - radarEntries[i - 1].mins);
                        if (d > 0) deltas.push(d);
                    }
                    if (deltas.length > 0) {
                        deltas.sort((a, b) => a - b);
                        cadenceMin = Math.max(5, Math.min(60, deltas[Math.floor(deltas.length / 2)]));
                    }
                }

                const lastRadar = radarEntries[radarEntries.length - 1];
                const anchorTimeMs = lastRadar.time.getTime() - lastRadar.mins * 60000;
                const configuredFuture = parseFiniteNumber(this.config.timeFuture, 120, 0, 120);
                const maxModelMin = Math.max(...this.modelSourceFrames.map(f => f.mins));
                const maxReachable = Math.min(configuredFuture, maxModelMin);
                const targetMaxMin = Math.floor(maxReachable / cadenceMin) * cadenceMin;

                const uniformModelSlots = [];
                for (let m = lastRadar.mins + cadenceMin; m <= targetMaxMin; m += cadenceMin) {
                    uniformModelSlots.push({
                        time: new Date(anchorTimeMs + m * 60000),
                        mins: m,
                        sourceKind: "resampled-model",
                        pixelMode: this.tilePixelMode,
                        isModelForecast: true,
                        img: null,
                        loadedTiles: [],
                        composite: null,
                        rawNumericGrid: null,
                        numericGrid: null,
                        gridBounds: null,
                        premul: null,
                        pixelBounds: null,
                        motionGrid: null,
                        ready: false
                    });
                }

                this.radarFrames = [...radarEntries, ...uniformModelSlots];
            } else {
                this.radarFrames = validFrames.map(createLoadableEntry);
            }

            return this.radarFrames.length > 0;
        }

        renderNumericAdvected(ctx, frameA, frameB, idxA, idxB, frac) {
            const sameDims = frameA.gridW === frameB.gridW && frameA.gridH === frameB.gridH;
            const isMorphed = Boolean(this.config.smoothAnimation) && frac > 0.002 && idxA !== idxB && Boolean(frameB.numericGrid) && sameDims;
            const gw = frameA.gridW || this.canvasWidth;
            const gh = frameA.gridH || this.canvasHeight;
            const pad = Number.isFinite(frameA.gridPad) ? frameA.gridPad : 0;
            renderNumericAdvectedField(this, ctx, {
                gridA: frameA.numericGrid,
                gridB: frameB.numericGrid,
                bA: frameA.gridBounds,
                bB: isMorphed ? frameB.gridBounds : null,
                rows: gh,
                cols: gw,
                padX: pad,
                padY: pad,
                isMorphed,
                idxA,
                frac,
                normalizeEdges: true
            });
        }

        renderRgbaAdvected(ctx, frameA, frameB, idxA, idxB, frac) {
            const w = this.canvasWidth;
            const h = this.canvasHeight;
            const gw = frameA.gridW || w;
            const gh = frameA.gridH || h;
            const pad = Number.isFinite(frameA.gridPad) ? frameA.gridPad : 0;
            const sameDims = frameA.gridW === frameB.gridW && frameA.gridH === frameB.gridH;
            const isMorphed = Boolean(this.config.smoothAnimation) && frac > 0.002 && idxA !== idxB && Boolean(frameB.premul) && sameDims;
            const bA = frameA.pixelBounds;
            const bB = isMorphed ? frameB.pixelBounds : null;

            if (!bA && !bB) {
                clearRendererIfNeeded(this, ctx);
                return;
            }

            const pA = frameA.premul;
            const pB = frameB.premul;
            const out = this.imageData.data;
            const opacity = clampOpacity(this.config.radarOpacity, 0.75);

            const zeroFlow = { dx: 0, dy: 0 };
            const mv = isMorphed && this.motionVectors[idxA]
                ? this.motionVectors[idxA]
                : { dx: 0, dy: 0, q00: zeroFlow, q10: zeroFlow, q01: zeroFlow, q11: zeroFlow };
            const q00 = mv.q00 || mv;
            const q10 = mv.q10 || mv;
            const q01 = mv.q01 || mv;
            const q11 = mv.q11 || mv;
            const maxShiftX = Math.max(Math.abs(q00.dx), Math.abs(q10.dx), Math.abs(q01.dx), Math.abs(q11.dx));
            const maxShiftY = Math.max(Math.abs(q00.dy), Math.abs(q10.dy), Math.abs(q01.dy), Math.abs(q11.dy));
            const blendT = (maxShiftX < 0.75 && maxShiftY < 0.75) ? smoothstep(0, 1, frac) : frac;
            const invBlendT = 1 - blendT;
            const invFrac = 1 - frac;
            const maxX = gw - 1;
            const maxY = gh - 1;
            const invW = 1 / Math.max(1, w - 1);
            const invH = 1 / Math.max(1, h - 1);

            let minX = gw;
            let maxXActive = -1;
            let minY = gh;
            let maxYActive = -1;
            if (bA) {
                const padX = isMorphed ? Math.ceil(frac * maxShiftX) + 2 : 1;
                const padY = isMorphed ? Math.ceil(frac * maxShiftY) + 2 : 1;
                minX = Math.min(minX, bA.minX === 0 ? 0 : bA.minX - padX);
                maxXActive = Math.max(maxXActive, bA.maxX === maxX ? maxX : bA.maxX + padX);
                minY = Math.min(minY, bA.minY === 0 ? 0 : bA.minY - padY);
                maxYActive = Math.max(maxYActive, bA.maxY === maxY ? maxY : bA.maxY + padY);
            }
            if (bB) {
                const padX = Math.ceil(invFrac * maxShiftX) + 2;
                const padY = Math.ceil(invFrac * maxShiftY) + 2;
                minX = Math.min(minX, bB.minX === 0 ? 0 : bB.minX - padX);
                maxXActive = Math.max(maxXActive, bB.maxX === maxX ? maxX : bB.maxX + padX);
                minY = Math.min(minY, bB.minY === 0 ? 0 : bB.minY - padY);
                maxYActive = Math.max(maxYActive, bB.maxY === maxY ? maxY : bB.maxY + padY);
            }

            let dirtyMinX = w;
            let dirtyMinY = h;
            let dirtyMaxX = -1;
            let dirtyMaxY = -1;
            let anyNonZero = false;
            const acc = { pr: 0, pg: 0, pb: 0, pa: 0 };

            for (let py = 0; py < h; py++) {
                const rowBase = py * w;
                const gy = py + pad;
                const inY = gy >= minY && gy <= maxYActive;
                const uy = py * invH;
                const dxTop = q00.dx + (q01.dx - q00.dx) * uy;
                const dxBot = q10.dx + (q11.dx - q10.dx) * uy;
                const dyTop = q00.dy + (q01.dy - q00.dy) * uy;
                const dyBot = q10.dy + (q11.dy - q10.dy) * uy;
                for (let px = 0; px < w; px++) {
                    const outOff = (rowBase + px) * 4;
                    const gx = px + pad;
                    acc.pr = 0;
                    acc.pg = 0;
                    acc.pb = 0;
                    acc.pa = 0;

                    if (inY && gx >= minX && gx <= maxXActive) {
                        if (isMorphed) {
                            const ux = px * invW;
                            const localDx = dxTop + (dxBot - dxTop) * ux;
                            const localDy = dyTop + (dyBot - dyTop) * ux;
                            const xa = gx - frac * localDx;
                            const ya = gy - frac * localDy;
                            const xaC = xa < 0 ? 0 : (xa > maxX ? maxX : xa);
                            const yaC = ya < 0 ? 0 : (ya > maxY ? maxY : ya);
                            if (bA && pA) addPremulBilinearSample(pA, gw, maxX, maxY, xaC, yaC, invBlendT, acc);

                            const xb = gx + invFrac * localDx;
                            const yb = gy + invFrac * localDy;
                            const xbC = xb < 0 ? 0 : (xb > maxX ? maxX : xb);
                            const ybC = yb < 0 ? 0 : (yb > maxY ? maxY : yb);
                            if (bB && pB) addPremulBilinearSample(pB, gw, maxX, maxY, xbC, ybC, blendT, acc);
                        } else if (pA) {
                            const srcOff = (gy * gw + gx) * 4;
                            if (pA[srcOff + 3] > 1) {
                                acc.pr = pA[srcOff];
                                acc.pg = pA[srcOff + 1];
                                acc.pb = pA[srcOff + 2];
                                acc.pa = pA[srcOff + 3];
                            }
                        }
                    }

                    if (acc.pa <= 2) {
                        if (out[outOff + 3] !== 0) {
                            out[outOff] = 0;
                            out[outOff + 1] = 0;
                            out[outOff + 2] = 0;
                            out[outOff + 3] = 0;
                            if (px < dirtyMinX) dirtyMinX = px;
                            if (px > dirtyMaxX) dirtyMaxX = px;
                            if (py < dirtyMinY) dirtyMinY = py;
                            if (py > dirtyMaxY) dirtyMaxY = py;
                        }
                    } else {
                        anyNonZero = true;
                        const invA = 255 / acc.pa;
                        const nr = Math.min(255, Math.round(acc.pr * invA));
                        const ng = Math.min(255, Math.round(acc.pg * invA));
                        const nb = Math.min(255, Math.round(acc.pb * invA));
                        const na = Math.min(255, Math.round(acc.pa * opacity));
                        if (out[outOff] !== nr || out[outOff + 1] !== ng || out[outOff + 2] !== nb || out[outOff + 3] !== na) {
                            out[outOff] = nr;
                            out[outOff + 1] = ng;
                            out[outOff + 2] = nb;
                            out[outOff + 3] = na;
                            if (px < dirtyMinX) dirtyMinX = px;
                            if (px > dirtyMaxX) dirtyMaxX = px;
                            if (py < dirtyMinY) dirtyMinY = py;
                            if (py > dirtyMaxY) dirtyMaxY = py;
                        }
                    }
                }
            }

            this.hasRenderedPixels = anyNonZero;
            commitDirtyRect(this, ctx, dirtyMinX, dirtyMinY, dirtyMaxX, dirtyMaxY);
        }

        renderAtProgress(progressFloat, canvasEl) {
            if (this.radarFrames.length === 0) return null;
            const { idxA, idxB, frac, rounded } = resolveProgressFrameIndices(progressFloat, this.radarFrames.length);

            const ctx = canvasEl && typeof canvasEl.getContext === "function" ? canvasEl.getContext("2d") : null;
            if (ctx && this.canvasWidth > 0 && this.canvasHeight > 0) {
                if (canvasEl.width !== this.canvasWidth || canvasEl.height !== this.canvasHeight) {
                    canvasEl.width = this.canvasWidth;
                    canvasEl.height = this.canvasHeight;
                    zeroImageData(this);
                    this.hasRenderedPixels = false;
                }
                const frameA = this.radarFrames[idxA];
                const frameB = this.radarFrames[idxB];

                const isNumeric = isNumericPixelMode(this.tilePixelMode);
                if (isNumeric && (frameA.numericGrid || frameB.numericGrid) && this.imageData) {
                    const useA = frameA.numericGrid ? frameA : frameB;
                    const useB = frameB.numericGrid ? frameB : useA;
                    const sameFrame = useA === useB;
                    this.renderNumericAdvected(ctx, useA, useB, idxA, sameFrame ? idxA : idxB, sameFrame ? 0 : frac);
                    return rounded;
                }

                if ((frameA.premul || frameB.premul) && this.imageData) {
                    const useA = frameA.premul ? frameA : frameB;
                    const useB = frameB.premul ? frameB : useA;
                    const sameFrame = useA === useB;
                    this.renderRgbaAdvected(ctx, useA, useB, idxA, sameFrame ? idxA : idxB, sameFrame ? 0 : frac);
                    return rounded;
                }

                // Fallback direct draw when getImageData is unavailable (e.g. minimal mock environments)
                const srcA = frameA.composite || frameA.img;
                const srcB = frameB.composite || frameB.img;
                if (srcA || srcB) {
                    if (typeof ctx.clearRect === "function") ctx.clearRect(0, 0, this.canvasWidth, this.canvasHeight);
                    zeroImageData(this);
                    this.hasRenderedPixels = false;
                    if (typeof ctx.drawImage === "function") {
                        const opacity = clampOpacity(this.config.radarOpacity, 0.75);
                        ctx.globalAlpha = opacity;
                        ctx.drawImage(srcA || srcB, 0, 0, this.canvasWidth, this.canvasHeight);
                        ctx.globalAlpha = 1;
                        this.lastRenderStats = { uploaded: true, cleared: false, dirtyRatio: 1 };
                    }
                }
            }
            return rounded;
        }

        dispose() {
            this.ingestSeq++;
            if (this.motionRecomputeTimer) {
                clearTimeout(this.motionRecomputeTimer);
                this.motionRecomputeTimer = null;
            }
            this.radarFrames = [];
            this.modelSourceFrames = [];
            this.motionVectors = [];
            this.sourceBbox3857 = null;
            this.viewportBbox3857 = null;
            this.imageData = null;
            this.imageData32 = null;
            this.hasRenderedPixels = false;
            this.scratchCanvas = null;
            this.scratchCtx = null;
            this.onFrameReady = null;
            this.lastRenderStats = { uploaded: false, cleared: false, dirtyRatio: 0 };
        }
    }

    function createRadarRenderer(renderMode, config) {
        return renderMode === "grid" ? new RadarGridRenderer(config) : new RadarImageRenderer(config);
    }

    const api = {
        DEFAULT_MAP_TILE_URL,
        DWD_GRID_MAX_ROW,
        DWD_GRID_MAX_COL,
        MAX_GRID_ROWS,
        MAX_GRID_COLS,
        QUANT_MAX_MMH,
        clampOpacity,
        parsePixelDimension,
        parseFiniteNumber,
        isValidDwdBbox,
        isValidLatLonBbox,
        sanitizeTileUrlTemplate,
        sanitizeLocalFrameUrl,
        computeViewportMercatorBbox,
        lonLatToDwdPixel,
        SNOW_LEGEND_GRADIENT,
        getIntensityColor,
        decodeByteRleToMmH,
        smoothGridInValueSpace,
        applyYrChromaKey,
        decodeYrImageDataToMmH,
        decodeDbzRawImageDataToMmH,
        decodeIemN0qImageDataToMmH,
        decodeJmaHrpnsImageDataToMmH,
        decodeEcccRadarImageDataToMmH,
        decodeKnmiRadarImageDataToMmH,
        extractPremultipliedFrameData,
        renderOsmBasemap,
        RadarGridRenderer,
        RadarImageRenderer,
        createRadarRenderer
    };

    if (typeof module === "object" && module.exports) {
        module.exports = api;
    }
    if (typeof window !== "undefined" || typeof module !== "object" || !module.exports) {
        globalThis.MMMUniversalRainRadar = api;
    }
})();
