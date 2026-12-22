(() => {
    "use strict";

    const DEFAULT_MAP_TILE_URL = "https://tile.openstreetmap.de/{z}/{x}/{y}.png";
    const MAX_CANVAS_DIM = 180;
    const MAX_IMAGE_CANVAS_DIM = 220;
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

    function sanitizeLocalFrameUrl(url) {
        if (typeof url !== "string") return null;
        const trimmed = url.trim();
        if (/^\/MMM-UniversalRainRadar\/frame\/[a-f0-9]{24}$/.test(trimmed)) {
            return trimmed;
        }
        return null;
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

    function sampleColorStop(mmh, darkMode = true) {
        const stops = darkMode === false ? COLOR_STOPS_LIGHT : COLOR_STOPS_DARK;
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

    function getIntensityColor(rateMmH, darkMode = true) {
        const { r, g, b } = sampleColorStop(rateMmH, darkMode);
        return `rgb(${r}, ${g}, ${b})`;
    }

    function buildColorLut(radarOpacity, darkMode = true) {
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
            const c = sampleColorStop(mmh, darkMode);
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

    /**
     * Native lightweight OSM XYZ Slippy-Tile renderer (zero Leaflet/OpenLayers/CDN dependencies).
     */
    function renderOsmBasemap(container, config) {
        if (!container) return 0;

        const cssW = Math.min(MAX_CSS_DIM, container.clientWidth || parsePixelDimension(config.width, 350));
        const cssH = Math.min(MAX_CSS_DIM, container.clientHeight || parsePixelDimension(config.height, 350));
        if (cssW <= 0 || cssH <= 0) return 0;

        const lat = parseFiniteNumber(config.lat, 53.5511, -85.0511, 85.0511);
        const lon = parseFiniteNumber(config.lon, 9.9937, -180, 180);
        const zoom = parseFiniteNumber(config.zoomLevel, 9, 1, 18);
        const tileZoom = Math.max(1, Math.min(18, Math.round(zoom)));
        const scale = 2 ** (zoom - tileZoom);
        const scaledTileSize = TILE_SIZE * scale;
        const numTiles = 2 ** tileZoom;

        const latRad = (lat * Math.PI) / 180;
        const centerTileX = ((lon + 180) / 360) * numTiles;
        const centerTileY = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * numTiles;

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

    /**
     * Path 1: Raw numeric grid renderer (DWD / Bright Sky) with advection morphing & dirty-rect uploads.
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
            this.colorLut = buildColorLut(config.radarOpacity, config.darkMode !== false);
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

        onResize(canvasEl, mapContainer) {
            if (this.radarBbox) {
                this.buildProjectionLut(canvasEl, mapContainer);
            }
        }

        buildProjectionLut(canvasEl, mapContainer) {
            if (!canvasEl || !this.radarBbox || this.gridRows <= 0 || this.gridCols <= 0) {
                return false;
            }

            const cssW = Math.min(MAX_CSS_DIM, (mapContainer && mapContainer.clientWidth) || parsePixelDimension(this.config.width, 350));
            const cssH = Math.min(MAX_CSS_DIM, (mapContainer && mapContainer.clientHeight) || parsePixelDimension(this.config.height, 350));
            if (cssW <= 0 || cssH <= 0) return false;

            const scale = Math.min(1, MAX_CANVAS_DIM / Math.max(cssW, cssH));
            const canvasW = Math.max(1, Math.round(cssW * scale));
            const canvasH = Math.max(1, Math.round(cssH * scale));

            canvasEl.width = canvasW;
            canvasEl.height = canvasH;
            this.canvasWidth = canvasW;
            this.canvasHeight = canvasH;

            const totalPixels = canvasW * canvasH;
            this.pixelToCol = new Float32Array(totalPixels);
            this.pixelToRow = new Float32Array(totalPixels);

            const ctx = typeof canvasEl.getContext === "function" ? canvasEl.getContext("2d") : null;
            this.imageData = ctx && typeof ctx.createImageData === "function"
                ? ctx.createImageData(canvasW, canvasH)
                : { width: canvasW, height: canvasH, data: new Uint8ClampedArray(totalPixels * 4) };
            this.imageData32 = this.imageData && this.imageData.data && this.imageData.data.buffer
                && (this.imageData.data.byteOffset % 4 === 0)
                ? new Uint32Array(this.imageData.data.buffer, this.imageData.data.byteOffset, totalPixels)
                : null;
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
            this.colorLut = buildColorLut(this.config.radarOpacity, this.config.darkMode !== false);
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
            const total = this.radarFrames.length;
            const safeProgress = Number.isFinite(progressFloat) ? progressFloat : 0;
            const clamped = Math.max(0, Math.min(safeProgress, total - 1));
            const idxA = Math.floor(clamped);
            const idxB = Math.min(idxA + 1, total - 1);
            const frac = clamped - idxA;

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
                const bA = frameA.bounds;
                const bB = isMorphed ? frameB.bounds : null;

                if (!bA && !bB) {
                    this.lastRenderStats = { uploaded: false, cleared: false, dirtyRatio: 0 };
                    if (this.hasRenderedPixels) {
                        if (this.imageData32) this.imageData32.fill(0);
                        else this.imageData.data.fill(0);
                        if (!canvasResized && typeof ctx.clearRect === "function") {
                            ctx.clearRect(0, 0, w, h);
                            this.lastRenderStats.cleared = true;
                        }
                        this.hasRenderedPixels = false;
                    }
                    return Math.min(Math.round(clamped), total - 1);
                }

                const gridA = frameA.grid;
                const gridB = frameB.grid;
                const rows = this.gridRows;
                const cols = this.gridCols;
                const data = this.imageData.data;
                const data32 = this.imageData32;
                const lut = this.colorLut;
                const lut32 = this.colorLut32;
                const invMax = 1 / LUT_MAX_MMH;
                const lutMaxIdx = LUT_SIZE - 1;

                const mv = isMorphed && this.motionVectors[idxA] ? this.motionVectors[idxA] : { dx: 0, dy: 0 };
                const shiftAx = -frac * mv.dx;
                const shiftAy = -frac * mv.dy;
                const shiftBx = (1 - frac) * mv.dx;
                const shiftBy = (1 - frac) * mv.dy;
                const invFrac = 1 - frac;
                const maxCol = cols - 1;
                const maxRow = rows - 1;
                const pCol = this.pixelToCol;
                const pRow = this.pixelToRow;

                let activeMinCol = Infinity;
                let activeMaxCol = -Infinity;
                let activeMinRow = Infinity;
                let activeMaxRow = -Infinity;
                if (bA) {
                    const sX = isMorphed ? shiftAx : 0;
                    const sY = isMorphed ? shiftAy : 0;
                    activeMinCol = Math.min(activeMinCol, bA.minCol - 1 - sX);
                    activeMaxCol = Math.max(activeMaxCol, bA.maxCol + 1 - sX);
                    activeMinRow = Math.min(activeMinRow, bA.minRow - 1 - sY);
                    activeMaxRow = Math.max(activeMaxRow, bA.maxRow + 1 - sY);
                }
                if (bB) {
                    activeMinCol = Math.min(activeMinCol, bB.minCol - 1 - shiftBx);
                    activeMaxCol = Math.max(activeMaxCol, bB.maxCol + 1 - shiftBx);
                    activeMinRow = Math.min(activeMinRow, bB.minRow - 1 - shiftBy);
                    activeMaxRow = Math.max(activeMaxRow, bB.maxRow + 1 - shiftBy);
                }

                let dirtyMinX = w;
                let dirtyMinY = h;
                let dirtyMaxX = -1;
                let dirtyMaxY = -1;
                let anyNonZero = false;

                for (let py = 0; py < h; py++) {
                    const rowBase = py * w;
                    for (let px = 0; px < w; px++) {
                        const i = rowBase + px;
                        const col = pCol[i];
                        const row = pRow[i];
                        let rate = 0;

                        if (col >= activeMinCol && col <= activeMaxCol && row >= activeMinRow && row <= activeMaxRow) {
                            if (isMorphed) {
                                let va = 0;
                                if (bA) {
                                    const ca = col + shiftAx;
                                    const ra = row + shiftAy;
                                    if (ca >= 0 && ra >= 0 && ca <= maxCol && ra <= maxRow) {
                                        const c0 = ca | 0;
                                        const r0 = ra | 0;
                                        const c1 = c0 < maxCol ? c0 + 1 : c0;
                                        const r1 = r0 < maxRow ? r0 + 1 : r0;
                                        const fc = ca - c0;
                                        const fr = ra - r0;
                                        const row0 = r0 * cols;
                                        const row1 = r1 * cols;
                                        const v00 = gridA[row0 + c0];
                                        const v10 = gridA[row0 + c1];
                                        const v01 = gridA[row1 + c0];
                                        const v11 = gridA[row1 + c1];
                                        if (v00 > 0 || v10 > 0 || v01 > 0 || v11 > 0) {
                                            va = (v00 + (v10 - v00) * fc) * (1 - fr) + (v01 + (v11 - v01) * fc) * fr;
                                        }
                                    }
                                }
                                let vb = 0;
                                if (bB) {
                                    const cb = col + shiftBx;
                                    const rb = row + shiftBy;
                                    if (cb >= 0 && rb >= 0 && cb <= maxCol && rb <= maxRow) {
                                        const c0 = cb | 0;
                                        const r0 = rb | 0;
                                        const c1 = c0 < maxCol ? c0 + 1 : c0;
                                        const r1 = r0 < maxRow ? r0 + 1 : r0;
                                        const fc = cb - c0;
                                        const fr = rb - r0;
                                        const row0 = r0 * cols;
                                        const row1 = r1 * cols;
                                        const v00 = gridB[row0 + c0];
                                        const v10 = gridB[row0 + c1];
                                        const v01 = gridB[row1 + c0];
                                        const v11 = gridB[row1 + c1];
                                        if (v00 > 0 || v10 > 0 || v01 > 0 || v11 > 0) {
                                            vb = (v00 + (v10 - v00) * fc) * (1 - fr) + (v01 + (v11 - v01) * fc) * fr;
                                        }
                                    }
                                }
                                rate = invFrac * va + frac * vb;
                            } else if (col >= 0 && row >= 0 && col <= maxCol && row <= maxRow) {
                                const c0 = col | 0;
                                const r0 = row | 0;
                                const c1 = c0 < maxCol ? c0 + 1 : c0;
                                const r1 = r0 < maxRow ? r0 + 1 : r0;
                                const fc = col - c0;
                                const fr = row - r0;
                                const row0 = r0 * cols;
                                const row1 = r1 * cols;
                                const v00 = gridA[row0 + c0];
                                const v10 = gridA[row0 + c1];
                                const v01 = gridA[row1 + c0];
                                const v11 = gridA[row1 + c1];
                                if (v00 > 0 || v10 > 0 || v01 > 0 || v11 > 0) {
                                    rate = (v00 + (v10 - v00) * fc) * (1 - fr) + (v01 + (v11 - v01) * fc) * fr;
                                }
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

                this.hasRenderedPixels = anyNonZero;
                this.lastRenderStats = { uploaded: false, cleared: false, dirtyRatio: 0 };
                if (typeof ctx.putImageData === "function") {
                    if (canvasResized && anyNonZero) {
                        ctx.putImageData(this.imageData, 0, 0);
                        this.lastRenderStats.uploaded = true;
                        this.lastRenderStats.dirtyRatio = 1;
                    } else if (dirtyMaxX >= dirtyMinX) {
                        const dw = dirtyMaxX - dirtyMinX + 1;
                        const dh = dirtyMaxY - dirtyMinY + 1;
                        ctx.putImageData(this.imageData, 0, 0, dirtyMinX, dirtyMinY, dw, dh);
                        this.lastRenderStats.uploaded = true;
                        this.lastRenderStats.dirtyRatio = (w > 0 && h > 0) ? (dw * dh) / (w * h) : 1;
                    }
                }
            }
            return Math.min(Math.round(clamped), total - 1);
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
            this.motionVectors = [];
            this.colorLut = buildColorLut(config.radarOpacity, config.darkMode !== false);
            this.colorLut32 = new Uint32Array(this.colorLut.buffer, this.colorLut.byteOffset, LUT_SIZE);
            this.canvasWidth = 0;
            this.canvasHeight = 0;
            this.cssWidth = 350;
            this.cssHeight = 350;
            this.viewportBbox3857 = null;
            this.imageData = null;
            this.imageData32 = null;
            this.hasRenderedPixels = false;
            this.ingestSeq = 0;
            this.motionRecomputeTimer = null;
            this.onFrameReady = null;
            this.lastDrawnKey = null;
            this.lastRenderStats = { uploaded: false, cleared: false, dirtyRatio: 0 };
        }

        syncCanvasDimensions(canvasEl, mapContainer) {
            const cssW = Math.min(MAX_CSS_DIM, (mapContainer && mapContainer.clientWidth) || parsePixelDimension(this.config.width, 350));
            const cssH = Math.min(MAX_CSS_DIM, (mapContainer && mapContainer.clientHeight) || parsePixelDimension(this.config.height, 350));
            if (cssW <= 0 || cssH <= 0) return false;

            const isNumeric = this.tilePixelMode === "yr-chroma" || this.tilePixelMode === "dbz-raw";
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
            this.viewportBbox3857 = computeViewportMercatorBbox(this.config, cssW, cssH);

            if (!sameCanvasDims) {
                if (canvasEl && (canvasEl.width !== canvasW || canvasEl.height !== canvasH)) {
                    canvasEl.width = canvasW;
                    canvasEl.height = canvasH;
                }
                const ctx = canvasEl && typeof canvasEl.getContext === "function" ? canvasEl.getContext("2d") : null;
                this.imageData = ctx && typeof ctx.createImageData === "function"
                    ? ctx.createImageData(canvasW, canvasH)
                    : { width: canvasW, height: canvasH, data: new Uint8ClampedArray(canvasW * canvasH * 4) };
                this.imageData32 = this.imageData && this.imageData.data && this.imageData.data.buffer
                    && (this.imageData.data.byteOffset % 4 === 0)
                    ? new Uint32Array(this.imageData.data.buffer, this.imageData.data.byteOffset, canvasW * canvasH)
                    : null;
                this.hasRenderedPixels = false;
            }
            this.lastDrawnKey = null;
            return true;
        }

        onResize(canvasEl, mapContainer) {
            this.syncCanvasDimensions(canvasEl, mapContainer);
            for (const frame of this.radarFrames) {
                if (this.renderMode === "wms" && frame.img) {
                    this.processFramePixels(frame);
                } else if (this.renderMode === "tiles" && frame.loadedTiles && frame.loadedTiles.length > 0) {
                    this.processFramePixels(frame);
                }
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
            if (!this.config.smoothAnimation || this.radarFrames.length <= 1) return;
            const allReady = this.radarFrames.every(f => f.ready);
            if (allReady) {
                if (this.motionRecomputeTimer) {
                    clearTimeout(this.motionRecomputeTimer);
                    this.motionRecomputeTimer = null;
                }
                this.recomputeMotionVectors();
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
                this.lastDrawnKey = null;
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
            const off = document.createElement("canvas");
            off.width = this.canvasWidth;
            off.height = this.canvasHeight;
            const ctx = typeof off.getContext === "function" ? off.getContext("2d") : null;
            if (!ctx || typeof ctx.drawImage !== "function") return;

            const isYr = this.tilePixelMode === "yr-chroma";
            const isDbzRaw = this.tilePixelMode === "dbz-raw";
            const isNumeric = isYr || isDbzRaw;
            // CRITICAL for palette/dBZ tiles: disable smoothing before decoding exact pixel values so no edge halos appear
            ctx.imageSmoothingEnabled = !isNumeric;

            if (this.renderMode === "wms") {
                if (!frame.img) return;
                const rect = this.computeWmsDrawRect();
                ctx.drawImage(frame.img, rect.dx, rect.dy, rect.dw, rect.dh);
            } else {
                const loadedTiles = frame.loadedTiles;
                if (!loadedTiles || loadedTiles.length === 0) return;

                const lat = parseFiniteNumber(this.config.lat, 53.5511, -85.0511, 85.0511);
                const lon = parseFiniteNumber(this.config.lon, 9.9937, -180, 180);
                const zoom = parseFiniteNumber(this.config.zoomLevel, 9, 1, 18);
                const tileZoom = this.tileZoom;
                const scale = 2 ** (zoom - tileZoom);
                const scaledTileCss = TILE_SIZE * scale;
                const numTiles = 2 ** tileZoom;

                const latRad = (lat * Math.PI) / 180;
                const centerTileX = ((lon + 180) / 360) * numTiles;
                const centerTileY = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * numTiles;
                const ratioX = this.canvasWidth / Math.max(1, this.cssWidth);
                const ratioY = this.canvasHeight / Math.max(1, this.cssHeight);

                for (const item of loadedTiles) {
                    if (!item || !item.img) continue;
                    const tx = Number.isFinite(item.tx) ? item.tx : item.x;
                    const leftCss = (this.cssWidth / 2) + (tx - centerTileX) * scaledTileCss;
                    const topCss = (this.cssHeight / 2) + (item.y - centerTileY) * scaledTileCss;
                    const dx = leftCss * ratioX;
                    const dy = topCss * ratioY;
                    const dw = scaledTileCss * ratioX + (isNumeric ? 0.25 : 0.75);
                    const dh = scaledTileCss * ratioY + (isNumeric ? 0.25 : 0.75);
                    ctx.drawImage(item.img, dx, dy, dw, dh);
                }
            }

            frame.composite = off;

            if (typeof ctx.getImageData !== "function") {
                frame.ready = true;
                return;
            }

            try {
                const imgData = ctx.getImageData(0, 0, off.width, off.height);
                if (isNumeric) {
                    const rawGrid = isYr
                        ? decodeYrImageDataToMmH(imgData)
                        : decodeDbzRawImageDataToMmH(imgData);
                    const zoomDiff = Math.max(0, parseFiniteNumber(this.config.zoomLevel, 8, 1, 18) - this.tileZoom);
                    const numBlur = isYr
                        ? Math.max(Number(this.config.cloudBlur) || 12, 10 + zoomDiff * 6)
                        : Math.max(Number(this.config.cloudBlur) || 8, 6 + zoomDiff * 4);
                    const smoothed = smoothGridInValueSpace(rawGrid, off.height, off.width, numBlur);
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

        recomputeMotionVectors() {
            if (!this.config.smoothAnimation || this.radarFrames.length <= 1) {
                this.motionVectors = [];
                return;
            }
            const scaleX = this.canvasWidth / MOTION_GRID_DIM;
            const scaleY = this.canvasHeight / MOTION_GRID_DIM;
            const half = Math.floor(MOTION_GRID_DIM / 2);
            const rawGlobal = [];
            const rawQuads = [[], [], [], []];
            const quadRegions = [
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
                    for (let q = 0; q < 4; q++) rawQuads[q].push(zero);
                    continue;
                }
                const gmv = estimateMotionVector(fA.motionGrid, fB.motionGrid, MOTION_GRID_DIM, MOTION_GRID_DIM, 10);
                gmv.dx *= scaleX;
                gmv.dy *= scaleY;
                gmv.dtScale = dtScale;
                rawGlobal.push(gmv);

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

            const smGlobal = smoothMotionVectors(rawGlobal);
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
            this.tilePixelMode = (payload.tilePixelMode === "yr-chroma" || payload.tilePixelMode === "dbz-raw")
                ? payload.tilePixelMode
                : "rgba";
            this.sourceBbox3857 = Array.isArray(payload.bbox3857) && payload.bbox3857.length === 4 && payload.bbox3857.every(Number.isFinite)
                ? payload.bbox3857
                : null;
            this.tileZoom = Number.isInteger(payload.tileZoom)
                ? payload.tileZoom
                : Math.min(payload.maxZoom || 9, Math.round(parseFiniteNumber(this.config.zoomLevel, 9, 1, 18)));
            this.colorLut = buildColorLut(this.config.radarOpacity, this.config.darkMode !== false);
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
            this.radarFrames = validFrames.map(frame => {
                const entry = {
                    time: new Date(frame.timestamp),
                    mins: Number(frame.mins),
                    img: null,
                    loadedTiles: [],
                    composite: null,
                    numericGrid: null,
                    gridBounds: null,
                    premul: null,
                    pixelBounds: null,
                    motionGrid: null,
                    ready: false
                };

                if (mode === "wms") {
                    this.loadBrowserImage(
                        frame.frameUrl,
                        seq,
                        (img) => {
                            entry.img = img;
                            this.processFramePixels(entry);
                            this.scheduleMotionRecompute(seq);
                            this.lastDrawnKey = null;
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
                            this.lastDrawnKey = null;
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
            });

            this.lastDrawnKey = null;
            return this.radarFrames.length > 0;
        }

        renderNumericAdvected(ctx, frameA, frameB, idxA, idxB, frac) {
            const w = this.canvasWidth;
            const h = this.canvasHeight;
            const isMorphed = Boolean(this.config.smoothAnimation) && frac > 0.002 && idxA !== idxB && Boolean(frameB.numericGrid);
            const bA = frameA.gridBounds;
            const bB = isMorphed ? frameB.gridBounds : null;

            if (!bA && !bB) {
                this.lastRenderStats = { uploaded: false, cleared: false, dirtyRatio: 0 };
                if (this.hasRenderedPixels) {
                    if (this.imageData32) this.imageData32.fill(0);
                    else this.imageData.data.fill(0);
                    if (typeof ctx.clearRect === "function") {
                        ctx.clearRect(0, 0, w, h);
                        this.lastRenderStats.cleared = true;
                    }
                    this.hasRenderedPixels = false;
                }
                return;
            }

            const gridA = frameA.numericGrid;
            const gridB = frameB.numericGrid;
            const data = this.imageData.data;
            const data32 = this.imageData32;
            const lut = this.colorLut;
            const lut32 = this.colorLut32;
            const invMax = 1 / LUT_MAX_MMH;
            const lutMaxIdx = LUT_SIZE - 1;

            const mv = isMorphed && this.motionVectors[idxA] ? this.motionVectors[idxA] : { dx: 0, dy: 0 };
            const shiftAx = -frac * mv.dx;
            const shiftAy = -frac * mv.dy;
            const shiftBx = (1 - frac) * mv.dx;
            const shiftBy = (1 - frac) * mv.dy;
            const invFrac = 1 - frac;
            const maxX = w - 1;
            const maxY = h - 1;

            let minX = w;
            let maxXActive = -1;
            let minY = h;
            let maxYActive = -1;
            if (bA) {
                const sX = isMorphed ? shiftAx : 0;
                const sY = isMorphed ? shiftAy : 0;
                minX = Math.min(minX, Math.floor(bA.minCol - 1 - sX));
                maxXActive = Math.max(maxXActive, Math.ceil(bA.maxCol + 1 - sX));
                minY = Math.min(minY, Math.floor(bA.minRow - 1 - sY));
                maxYActive = Math.max(maxYActive, Math.ceil(bA.maxRow + 1 - sY));
            }
            if (bB) {
                minX = Math.min(minX, Math.floor(bB.minCol - 1 - shiftBx));
                maxXActive = Math.max(maxXActive, Math.ceil(bB.maxCol + 1 - shiftBx));
                minY = Math.min(minY, Math.floor(bB.minRow - 1 - shiftBy));
                maxYActive = Math.max(maxYActive, Math.ceil(bB.maxRow + 1 - shiftBy));
            }

            let dirtyMinX = w;
            let dirtyMinY = h;
            let dirtyMaxX = -1;
            let dirtyMaxY = -1;
            let anyNonZero = false;

            for (let py = 0; py < h; py++) {
                const rowBase = py * w;
                const inY = py >= minY && py <= maxYActive;
                for (let px = 0; px < w; px++) {
                    const i = rowBase + px;
                    let rate = 0;

                    if (inY && px >= minX && px <= maxXActive) {
                        if (isMorphed) {
                            let va = 0;
                            const ca = px + shiftAx;
                            const ra = py + shiftAy;
                            const inA = ca >= 0 && ra >= 0 && ca <= maxX && ra <= maxY;
                            if (inA && bA && gridA) {
                                const c0 = ca | 0;
                                const r0 = ra | 0;
                                const c1 = c0 < maxX ? c0 + 1 : c0;
                                const r1 = r0 < maxY ? r0 + 1 : r0;
                                const fc = ca - c0;
                                const fr = ra - r0;
                                const r0Off = r0 * w;
                                const r1Off = r1 * w;
                                va = (gridA[r0Off + c0] + (gridA[r0Off + c1] - gridA[r0Off + c0]) * fc) * (1 - fr)
                                    + (gridA[r1Off + c0] + (gridA[r1Off + c1] - gridA[r1Off + c0]) * fc) * fr;
                            }
                            let vb = 0;
                            const cb = px + shiftBx;
                            const rb = py + shiftBy;
                            const inB = cb >= 0 && rb >= 0 && cb <= maxX && rb <= maxY;
                            if (inB && bB && gridB) {
                                const c0 = cb | 0;
                                const r0 = rb | 0;
                                const c1 = c0 < maxX ? c0 + 1 : c0;
                                const r1 = r0 < maxY ? r0 + 1 : r0;
                                const fc = cb - c0;
                                const fr = rb - r0;
                                const r0Off = r0 * w;
                                const r1Off = r1 * w;
                                vb = (gridB[r0Off + c0] + (gridB[r0Off + c1] - gridB[r0Off + c0]) * fc) * (1 - fr)
                                    + (gridB[r1Off + c0] + (gridB[r1Off + c1] - gridB[r1Off + c0]) * fc) * fr;
                            }
                            const wSum = (inA ? invFrac : 0) + (inB ? frac : 0);
                            rate = wSum > 0 ? (invFrac * va + frac * vb) / wSum : 0;
                        } else if (gridA) {
                            rate = gridA[i];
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

            this.hasRenderedPixels = anyNonZero;
            this.lastRenderStats = { uploaded: false, cleared: false, dirtyRatio: 0 };
            if (typeof ctx.putImageData === "function" && dirtyMaxX >= dirtyMinX) {
                const dw = dirtyMaxX - dirtyMinX + 1;
                const dh = dirtyMaxY - dirtyMinY + 1;
                ctx.putImageData(this.imageData, 0, 0, dirtyMinX, dirtyMinY, dw, dh);
                this.lastRenderStats.uploaded = true;
                this.lastRenderStats.dirtyRatio = (dw * dh) / (w * h);
            }
        }

        renderRgbaAdvected(ctx, frameA, frameB, idxA, idxB, frac) {
            const w = this.canvasWidth;
            const h = this.canvasHeight;
            const isMorphed = Boolean(this.config.smoothAnimation) && frac > 0.002 && idxA !== idxB && Boolean(frameB.premul);
            const bA = frameA.pixelBounds;
            const bB = isMorphed ? frameB.pixelBounds : null;

            if (!bA && !bB) {
                this.lastRenderStats = { uploaded: false, cleared: false, dirtyRatio: 0 };
                if (this.hasRenderedPixels) {
                    if (this.imageData32) this.imageData32.fill(0);
                    else this.imageData.data.fill(0);
                    if (typeof ctx.clearRect === "function") {
                        ctx.clearRect(0, 0, w, h);
                        this.lastRenderStats.cleared = true;
                    }
                    this.hasRenderedPixels = false;
                }
                return;
            }

            const pA = frameA.premul;
            const pB = frameB.premul;
            const out = this.imageData.data;
            const opacity = clampOpacity(this.config.radarOpacity, 0.75);

            const mv = isMorphed && this.motionVectors[idxA]
                ? this.motionVectors[idxA]
                : { dx: 0, dy: 0, q00: { dx: 0, dy: 0 }, q10: { dx: 0, dy: 0 }, q01: { dx: 0, dy: 0 }, q11: { dx: 0, dy: 0 } };
            const q00 = mv.q00 || mv;
            const q10 = mv.q10 || mv;
            const q01 = mv.q01 || mv;
            const q11 = mv.q11 || mv;
            const maxShiftX = Math.max(Math.abs(q00.dx), Math.abs(q10.dx), Math.abs(q01.dx), Math.abs(q11.dx));
            const maxShiftY = Math.max(Math.abs(q00.dy), Math.abs(q10.dy), Math.abs(q01.dy), Math.abs(q11.dy));
            const lowFlow = maxShiftX < 0.75 && maxShiftY < 0.75;
            const blendT = lowFlow ? smoothstep(0, 1, frac) : frac;
            const invBlendT = 1 - blendT;
            const invFrac = 1 - frac;
            const maxX = w - 1;
            const maxY = h - 1;
            const invW = 1 / Math.max(1, maxX);
            const invH = 1 / Math.max(1, maxY);

            let minX = w;
            let maxXActive = -1;
            let minY = h;
            let maxYActive = -1;
            if (bA) {
                const padX = isMorphed ? Math.ceil(frac * maxShiftX) + 2 : 1;
                const padY = isMorphed ? Math.ceil(frac * maxShiftY) + 2 : 1;
                minX = Math.min(minX, bA.minX - padX);
                maxXActive = Math.max(maxXActive, bA.maxX + padX);
                minY = Math.min(minY, bA.minY - padY);
                maxYActive = Math.max(maxYActive, bA.maxY + padY);
            }
            if (bB) {
                const padX = Math.ceil(invFrac * maxShiftX) + 2;
                const padY = Math.ceil(invFrac * maxShiftY) + 2;
                minX = Math.min(minX, bB.minX - padX);
                maxXActive = Math.max(maxXActive, bB.maxX + padX);
                minY = Math.min(minY, bB.minY - padY);
                maxYActive = Math.max(maxYActive, bB.maxY + padY);
            }

            let dirtyMinX = w;
            let dirtyMinY = h;
            let dirtyMaxX = -1;
            let dirtyMaxY = -1;
            let anyNonZero = false;

            for (let py = 0; py < h; py++) {
                const rowBase = py * w;
                const inY = py >= minY && py <= maxYActive;
                const uy = py * invH;
                const dxTop = q00.dx + (q01.dx - q00.dx) * uy;
                const dxBot = q10.dx + (q11.dx - q10.dx) * uy;
                const dyTop = q00.dy + (q01.dy - q00.dy) * uy;
                const dyBot = q10.dy + (q11.dy - q10.dy) * uy;
                for (let px = 0; px < w; px++) {
                    const outOff = (rowBase + px) * 4;
                    let pr = 0;
                    let pg = 0;
                    let pb = 0;
                    let pa = 0;

                    if (inY && px >= minX && px <= maxXActive) {
                        if (isMorphed) {
                            const ux = px * invW;
                            const localDx = dxTop + (dxBot - dxTop) * ux;
                            const localDy = dyTop + (dyBot - dyTop) * ux;
                            const xa = px - frac * localDx;
                            const ya = py - frac * localDy;
                            const inA = xa >= 0 && ya >= 0 && xa <= maxX && ya <= maxY;
                            if (inA && bA && pA) {
                                const x0 = xa | 0;
                                const y0 = ya | 0;
                                const x1 = x0 < maxX ? x0 + 1 : x0;
                                const y1 = y0 < maxY ? y0 + 1 : y0;
                                const fx = xa - x0;
                                const fy = ya - y0;
                                const w00 = (1 - fx) * (1 - fy);
                                const w10 = fx * (1 - fy);
                                const w01 = (1 - fx) * fy;
                                const w11 = fx * fy;
                                const o00 = (y0 * w + x0) * 4;
                                const o10 = (y0 * w + x1) * 4;
                                const o01 = (y1 * w + x0) * 4;
                                const o11 = (y1 * w + x1) * 4;
                                const aa = pA[o00 + 3] * w00 + pA[o10 + 3] * w10 + pA[o01 + 3] * w01 + pA[o11 + 3] * w11;
                                if (aa > 1) {
                                    pr += invBlendT * (pA[o00] * w00 + pA[o10] * w10 + pA[o01] * w01 + pA[o11] * w11);
                                    pg += invBlendT * (pA[o00 + 1] * w00 + pA[o10 + 1] * w10 + pA[o01 + 1] * w01 + pA[o11 + 1] * w11);
                                    pb += invBlendT * (pA[o00 + 2] * w00 + pA[o10 + 2] * w10 + pA[o01 + 2] * w01 + pA[o11 + 2] * w11);
                                    pa += invBlendT * aa;
                                }
                            }
                            const xb = px + invFrac * localDx;
                            const yb = py + invFrac * localDy;
                            const inB = xb >= 0 && yb >= 0 && xb <= maxX && yb <= maxY;
                            if (inB && bB && pB) {
                                const x0 = xb | 0;
                                const y0 = yb | 0;
                                const x1 = x0 < maxX ? x0 + 1 : x0;
                                const y1 = y0 < maxY ? y0 + 1 : y0;
                                const fx = xb - x0;
                                const fy = yb - y0;
                                const w00 = (1 - fx) * (1 - fy);
                                const w10 = fx * (1 - fy);
                                const w01 = (1 - fx) * fy;
                                const w11 = fx * fy;
                                const o00 = (y0 * w + x0) * 4;
                                const o10 = (y0 * w + x1) * 4;
                                const o01 = (y1 * w + x0) * 4;
                                const o11 = (y1 * w + x1) * 4;
                                const ab = pB[o00 + 3] * w00 + pB[o10 + 3] * w10 + pB[o01 + 3] * w01 + pB[o11 + 3] * w11;
                                if (ab > 1) {
                                    pr += blendT * (pB[o00] * w00 + pB[o10] * w10 + pB[o01] * w01 + pB[o11] * w11);
                                    pg += blendT * (pB[o00 + 1] * w00 + pB[o10 + 1] * w10 + pB[o01 + 1] * w01 + pB[o11 + 1] * w11);
                                    pb += blendT * (pB[o00 + 2] * w00 + pB[o10 + 2] * w10 + pB[o01 + 2] * w01 + pB[o11 + 2] * w11);
                                    pa += blendT * ab;
                                }
                            }
                            // Normalize near viewport borders when one advected coordinate falls off-canvas
                            const wSum = (inA ? invBlendT : 0) + (inB ? blendT : 0);
                            if (wSum > 0 && wSum < 0.999) {
                                const invWSum = 1 / wSum;
                                pr *= invWSum;
                                pg *= invWSum;
                                pb *= invWSum;
                                pa *= invWSum;
                            }
                        } else if (pA) {
                            pa = pA[outOff + 3];
                            if (pa > 1) {
                                pr = pA[outOff];
                                pg = pA[outOff + 1];
                                pb = pA[outOff + 2];
                            }
                        }
                    }

                    if (pa <= 2) {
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
                        const invA = 255 / pa;
                        const nr = Math.min(255, Math.round(pr * invA));
                        const ng = Math.min(255, Math.round(pg * invA));
                        const nb = Math.min(255, Math.round(pb * invA));
                        const na = Math.min(255, Math.round(pa * opacity));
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
            this.lastRenderStats = { uploaded: false, cleared: false, dirtyRatio: 0 };
            if (typeof ctx.putImageData === "function" && dirtyMaxX >= dirtyMinX) {
                const dw = dirtyMaxX - dirtyMinX + 1;
                const dh = dirtyMaxY - dirtyMinY + 1;
                ctx.putImageData(this.imageData, 0, 0, dirtyMinX, dirtyMinY, dw, dh);
                this.lastRenderStats.uploaded = true;
                this.lastRenderStats.dirtyRatio = (dw * dh) / (w * h);
            }
        }

        renderAtProgress(progressFloat, canvasEl) {
            if (this.radarFrames.length === 0) return null;
            const total = this.radarFrames.length;
            const safeProgress = Number.isFinite(progressFloat) ? progressFloat : 0;
            const clamped = Math.max(0, Math.min(safeProgress, total - 1));
            const idxA = Math.floor(clamped);
            const idxB = Math.min(idxA + 1, total - 1);
            const frac = clamped - idxA;

            const ctx = canvasEl && typeof canvasEl.getContext === "function" ? canvasEl.getContext("2d") : null;
            if (ctx && this.canvasWidth > 0 && this.canvasHeight > 0) {
                if (canvasEl.width !== this.canvasWidth || canvasEl.height !== this.canvasHeight) {
                    canvasEl.width = this.canvasWidth;
                    canvasEl.height = this.canvasHeight;
                    if (this.imageData32) this.imageData32.fill(0);
                    else if (this.imageData && this.imageData.data) this.imageData.data.fill(0);
                    this.hasRenderedPixels = false;
                }
                const frameA = this.radarFrames[idxA];
                const frameB = this.radarFrames[idxB];

                const isNumeric = this.tilePixelMode === "yr-chroma" || this.tilePixelMode === "dbz-raw";
                if (isNumeric && (frameA.numericGrid || frameB.numericGrid) && this.imageData) {
                    const useA = frameA.numericGrid ? frameA : frameB;
                    const useB = frameB.numericGrid ? frameB : useA;
                    const sameFrame = useA === useB;
                    this.renderNumericAdvected(ctx, useA, useB, idxA, sameFrame ? idxA : idxB, sameFrame ? 0 : frac);
                    return Math.min(Math.round(clamped), total - 1);
                }

                if ((frameA.premul || frameB.premul) && this.imageData) {
                    const useA = frameA.premul ? frameA : frameB;
                    const useB = frameB.premul ? frameB : useA;
                    const sameFrame = useA === useB;
                    this.renderRgbaAdvected(ctx, useA, useB, idxA, sameFrame ? idxA : idxB, sameFrame ? 0 : frac);
                    return Math.min(Math.round(clamped), total - 1);
                }

                // Fallback direct draw when getImageData is unavailable (e.g. minimal mock environments)
                const srcA = frameA.composite || frameA.img;
                const srcB = frameB.composite || frameB.img;
                if (srcA || srcB) {
                    if (typeof ctx.clearRect === "function") ctx.clearRect(0, 0, this.canvasWidth, this.canvasHeight);
                    if (this.imageData32) this.imageData32.fill(0);
                    else if (this.imageData && this.imageData.data) this.imageData.data.fill(0);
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
            return Math.min(Math.round(clamped), total - 1);
        }

        dispose() {
            this.ingestSeq++;
            if (this.motionRecomputeTimer) {
                clearTimeout(this.motionRecomputeTimer);
                this.motionRecomputeTimer = null;
            }
            this.radarFrames = [];
            this.motionVectors = [];
            this.sourceBbox3857 = null;
            this.viewportBbox3857 = null;
            this.imageData = null;
            this.imageData32 = null;
            this.hasRenderedPixels = false;
            this.lastDrawnKey = null;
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
        getIntensityColor,
        decodeByteRleToMmH,
        smoothGridInValueSpace,
        applyYrChromaKey,
        decodeYrImageDataToMmH,
        decodeDbzRawImageDataToMmH,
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
