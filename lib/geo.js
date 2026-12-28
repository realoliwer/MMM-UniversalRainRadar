"use strict";

const MERCATOR_HALF_WORLD = 20037508.342789244;
const MERCATOR_RES_Z0 = 156543.03392804097;
const EARTH_RADIUS = 6378137.0;
const TILE_SIZE = 256;
const MAX_WMS_DIM = 300;
const MAX_RADAR_TILE_CANVAS_DIM = 220;
const MAX_TILES_PER_FRAME = 16;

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
    return Number.isFinite(num) ? Math.max(min, Math.min(max, num)) : fallback;
}

function parsePixelDimension(value, fallback = 350, maxDim = 4096) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.min(value, maxDim);
    if (typeof value === "string") {
        const m = value.trim().match(/^(\d+(?:\.\d+)?)\s*px$/i);
        if (m) {
            const parsed = Number(m[1]);
            if (Number.isFinite(parsed) && parsed > 0) return Math.min(parsed, maxDim);
        }
    }
    return fallback;
}

function lonLatToMercator(lon, lat) {
    const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
    return {
        x: (lon / 180) * MERCATOR_HALF_WORLD,
        y: Math.log(Math.tan(((90 + clampedLat) * Math.PI) / 360)) * EARTH_RADIUS
    };
}

function computeViewportSpec(config) {
    const lat = parseValidCoordinate(config.lat, -85.0511, 85.0511) ?? 53.5511;
    const lon = parseValidCoordinate(config.lon, -180, 180) ?? 9.9937;
    const zoom = parseFiniteNumber(config.zoomLevel, 9, 1, 18);
    const cssW = Math.max(64, Math.round(parsePixelDimension(config.width, 350)));
    const cssH = Math.max(64, Math.round(parsePixelDimension(config.height, 350)));

    const pad = 1.18;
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

    return { lat, lon, zoom, cssW, cssH, wmsW, wmsH, bbox3857, bboxStr: bbox3857.join(",") };
}

function computeCenterTilePixel(viewport, tileZoom) {
    const numTiles = 2 ** tileZoom;
    const exactTileX = ((viewport.lon + 180) / 360) * numTiles;
    const latRad = (viewport.lat * Math.PI) / 180;
    const exactTileY = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * numTiles;
    return {
        numTiles,
        exactTileX,
        exactTileY,
        centerTileX: ((Math.floor(exactTileX) % numTiles) + numTiles) % numTiles,
        centerTileY: Math.max(0, Math.min(numTiles - 1, Math.floor(exactTileY))),
        centerPx: Math.max(0, Math.min(255, Math.floor((exactTileX - Math.floor(exactTileX)) * 256))),
        centerPy: Math.max(0, Math.min(255, Math.floor((exactTileY - Math.floor(exactTileY)) * 256)))
    };
}

function computeVisibleTiles(viewport, maxZoom = 18, minZoom = 0, allowedZooms = null) {
    const maxCssDim = Math.max(viewport.cssW || 350, viewport.cssH || 350);
    const zoomOffset = maxCssDim > MAX_RADAR_TILE_CANVAS_DIM
        ? Math.log2(maxCssDim / MAX_RADAR_TILE_CANVAS_DIM)
        : 0;
    const idealZoom = viewport.zoom - zoomOffset;
    let tileZoom = Math.max(minZoom, Math.min(maxZoom, Math.round(idealZoom)));
    if (Array.isArray(allowedZooms) && allowedZooms.length > 0) {
        let bestZoom = allowedZooms[0];
        let bestDiff = Infinity;
        for (const z of allowedZooms) {
            const diff = Math.abs(z - idealZoom);
            if (diff < bestDiff - 1e-6 || (Math.abs(diff - bestDiff) <= 1e-6 && z < bestZoom)) {
                bestDiff = diff;
                bestZoom = z;
            }
        }
        tileZoom = bestZoom;
    }
    const scaledTileSize = TILE_SIZE * (2 ** (viewport.zoom - tileZoom));
    const { numTiles, exactTileX, exactTileY } = computeCenterTilePixel(viewport, tileZoom);

    const overscanCss = 28;
    const halfTilesX = (viewport.cssW / 2 + overscanCss) / scaledTileSize;
    const halfTilesY = (viewport.cssH / 2 + overscanCss) / scaledTileSize;
    const minX = Math.floor(exactTileX - halfTilesX);
    const maxX = Math.floor(exactTileX + halfTilesX);
    const minY = Math.max(0, Math.floor(exactTileY - halfTilesY));
    const maxY = Math.min(numTiles - 1, Math.floor(exactTileY + halfTilesY));

    const tiles = [];
    for (let ty = minY; ty <= maxY && tiles.length < MAX_TILES_PER_FRAME; ty++) {
        for (let tx = minX; tx <= maxX && tiles.length < MAX_TILES_PER_FRAME; tx++) {
            tiles.push({ z: tileZoom, x: ((tx % numTiles) + numTiles) % numTiles, y: ty, tx });
        }
    }
    return { tileZoom, tiles };
}

// --- Centralized Region & Border Geometry (Single Source of Truth for Radar + Alert Routing) ---

function inBox(lat, lon, minLat, maxLat, minLon, maxLon) {
    return lat >= minLat && lat <= maxLat && lon >= minLon && lon <= maxLon;
}

function getUsCanadaBorderLat(lon) {
    const stops = [
        [-95.15, 49.0], [-89.5, 48.0], [-84.8, 46.5], [-83.5, 45.8], [-82.95, 42.36],
        [-82.4, 42.3], [-79.0, 42.8], [-76.2, 43.9], [-74.7, 45.0], [-71.5, 45.0],
        [-69.2, 47.4], [-67.8, 47.2]
    ];
    for (const [maxLon, lat] of stops) if (lon <= maxLon) return lat;
    return 45.1;
}

function getUsSouthernBorderLat(lon) {
    const stops = [
        [-114.7, 32.53], [-111.0, 31.33], [-106.5, 31.74], [-103.0, 29.0],
        [-99.5, 27.5], [-97.0, 25.85], [-83.0, 24.5], [-79.5, 24.4]
    ];
    for (const [maxLon, lat] of stops) if (lon <= maxLon) return lat;
    return 27.0;
}

function isInsideCanada(lat, lon) {
    return inBox(lat, lon, 41.6, 70.0, -141.0, -52.0) && lat >= getUsCanadaBorderLat(lon);
}

function isInsideUsConus(lat, lon) {
    return inBox(lat, lon, 24.0, 49.5, -125.5, -66.5)
        && lat >= getUsSouthernBorderLat(lon)
        && !isInsideCanada(lat, lon);
}

function isInsideUsAlertCoverage(lat, lon) {
    return isInsideUsConus(lat, lon)
        || (lat >= 51.0 && lat <= 71.6 && (lon <= -130.0 || lon >= 172.0)) // Alaska
        || inBox(lat, lon, 18.8, 22.4, -160.5, -154.7) // Hawaii
        || inBox(lat, lon, 17.6, 18.6, -67.4, -64.5)   // Puerto Rico & USVI
        || inBox(lat, lon, 13.2, 15.3, 144.6, 145.9);  // Guam & CNMI
}

function isInsideBeneluxKnmi(lat, lon) {
    return inBox(lat, lon, 49.5, 53.8, 0.5, 6.0);
}

function getAustriaNorthernBorderLat(lon) {
    if (lon <= 10.15) return 47.52;
    if (lon <= 12.15) return 47.45;
    if (lon <= 13.05) return 47.82;
    if (lon <= 13.85) return 48.52;
    return 49.02;
}

function isAutoRouteAlpine(lat, lon) {
    return inBox(lat, lon, 45.55, 49.02, 9.55, 17.70) && lat <= getAustriaNorthernBorderLat(lon);
}

function isInsideAustria(lat, lon) {
    if (!inBox(lat, lon, 46.37, 49.02, 9.53, 17.16)) return false;
    if (lat > getAustriaNorthernBorderLat(lon)) return false;
    if (lon < 12.2 && lat < 46.85) return false;
    if (lon >= 13.7 && lat < 46.50) return false;
    if (lat > 48.05 && lon > 16.98) return false;
    return true;
}

function isInsideSwitzerland(lat, lon) {
    if (!inBox(lat, lon, 45.82, 47.81, 5.95, 10.49) || isInsideAustria(lat, lon)) return false;
    if (lon < 7.5 && lat > 47.56) return false;
    if (lon >= 7.5 && lon < 9.0 && lat > 47.70) return false;
    if (lon >= 9.0 && lat > 47.58) return false;
    return true;
}

function isInsideNetherlands(lat, lon) {
    if (!inBox(lat, lon, 50.75, 53.55, 3.35, 7.23)) return false;
    if (lon < 5.0 && lat < 51.35) return false;
    if (lon >= 5.0 && lon < 5.6 && lat < 51.15) return false;
    if (lon > 6.15 && lat < 51.85) return false;
    if (lon > 7.08 && lat < 52.7) return false;
    return true;
}

function isInsideUnitedKingdom(lat, lon) {
    if (!inBox(lat, lon, 49.85, 60.9, -8.2, 1.85)) return false;
    if (lon < -5.3 && lat < 54.05) return false;
    if (lon < -6.2 && lat < 54.4) return false;
    return true;
}

function isInsideNorway(lat, lon) {
    if (!inBox(lat, lon, 57.9, 71.2, 4.5, 31.2)) return false;
    if (lat < 59.0 && lon > 11.4) return false;
    if (lat < 61.5 && lon > 12.5) return false;
    if (lat < 64.5 && lon > 14.3) return false;
    if (lat < 68.5 && lon > 18.2) return false;
    if (lat < 69.2 && lon > 20.6) return false;
    return true;
}

function isInsideSweden(lat, lon) {
    if (!inBox(lat, lon, 55.3, 69.1, 10.9, 24.2) || isInsideNorway(lat, lon)) return false;
    if (lat < 56.1 && lon < 12.7) return false;
    if (lat < 65.5 && lon > 21.5) return false;
    if (lat >= 65.5 && lon > 23.6) return false;
    return true;
}

function isInsideGermanyCore(lat, lon) {
    if (!inBox(lat, lon, 47.27, 55.08, 5.87, 15.05)) return false;
    if (isInsideAustria(lat, lon) || isInsideSwitzerland(lat, lon) || isInsideNetherlands(lat, lon)) return false;
    if (lat < 49.4 && lon < 7.45) return false;
    if (lat < 50.15 && lon < 6.15) return false;
    if (lat < 51.0 && lon > 13.75) return false;
    if (lat < 50.25 && lon > 12.35) return false;
    if (lat < 50.7 && lon > 14.7) return false;
    if (lon > 14.45 && lat > 52.0 && lat < 53.8) return false;
    return true;
}

function isAutoRouteNordics(lat, lon) {
    if (!inBox(lat, lon, 54.85, 72.5, 4.5, 32.0)) return false;
    if (lat < 55.06 && lon < 8.65) return false;
    if (lat < 59.75 && lon > 20.5) return false;
    if (lat < 60.5 && lon > 28.9) return false;
    return true;
}

function isAutoRouteJapan(lat, lon) {
    if (inBox(lat, lon, 24.0, 29.9999, 122.5, 132.0)) return true;
    if (!inBox(lat, lon, 30.0, 46.0, 128.5, 149.0)) return false;
    if (lat >= 34.5 && lon < 129.4) return false;
    if (lat >= 38.5 && lon < 136.0) return false;
    return true;
}

function isInsideMeteoAlarmEuropeEnvelope(lat, lon) {
    return inBox(lat, lon, 27.5, 33.5, -18.5, -13.0)
        || inBox(lat, lon, 36.8, 39.8, -31.5, -24.8)
        || inBox(lat, lon, 29.4, 33.4, 34.2, 35.9)
        || inBox(lat, lon, 34.5, 70.5, -10.8, 35.0);
}

// --- Polygon & CAP Geometry ---

function pointInRing(lon, lat, ring) {
    if (!Array.isArray(ring) || ring.length < 3) return false;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const pt of ring) {
        if (!Array.isArray(pt) || pt.length < 2) continue;
        const x = Number(pt[0]), y = Number(pt[1]);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
    }
    if (lon < minX || lon > maxX || lat < minY || lat > maxY) return false;

    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const xi = Number(ring[i]?.[0]), yi = Number(ring[i]?.[1]);
        const xj = Number(ring[j]?.[0]), yj = Number(ring[j]?.[1]);
        if (!Number.isFinite(xi) || !Number.isFinite(yi) || !Number.isFinite(xj) || !Number.isFinite(yj)) continue;
        if (((yi > lat) !== (yj > lat)) && (lon < ((xj - xi) * (lat - yi)) / ((yj - yi) || 1e-12) + xi)) {
            inside = !inside;
        }
    }
    return inside;
}

function pointInGeoJsonPolygon(lon, lat, rings) {
    if (!Array.isArray(rings) || rings.length === 0 || !pointInRing(lon, lat, rings[0])) return false;
    for (let h = 1; h < rings.length; h++) {
        if (pointInRing(lon, lat, rings[h])) return false;
    }
    return true;
}

function pointInGeoJsonGeometry(lon, lat, geometry) {
    if (!geometry || typeof geometry !== "object") return false;
    if (geometry.type === "Polygon") return pointInGeoJsonPolygon(lon, lat, geometry.coordinates);
    if (geometry.type === "MultiPolygon" && Array.isArray(geometry.coordinates)) {
        return geometry.coordinates.some(poly => pointInGeoJsonPolygon(lon, lat, poly));
    }
    return false;
}

function parseCapPolygon(polyStr) {
    if (typeof polyStr !== "string" || !polyStr.trim()) return [];
    const ring = [];
    for (const token of polyStr.trim().split(/\s+/)) {
        const parts = token.split(",");
        if (parts.length !== 2) continue;
        const lat = Number(parts[0]), lon = Number(parts[1]);
        if (Number.isFinite(lat) && Number.isFinite(lon)) ring.push([lon, lat]);
    }
    return ring;
}

// --- WMS Time Dimension Parsing & Frame Selection ---

function parseIsoDurationMs(isoStr) {
    if (typeof isoStr !== "string") return null;
    const m = isoStr.trim().match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
    if (!m) return null;
    const total = (Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0)) * 1000;
    return total > 0 ? total : null;
}

function formatWmsTimeIso(ms) {
    return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function parseWmsLayerDimensions(xml, layerName) {
    if (typeof xml !== "string" || xml.length === 0) return null;
    let targetChunk = xml;
    if (layerName) {
        const escaped = layerName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const layerMatch = xml.match(new RegExp(`<Name>\\s*${escaped}\\s*</Name>([\\s\\S]*?)</Layer>`, "i"));
        if (layerMatch) targetChunk = layerMatch[1];
    }

    const result = { timeDefaultMs: null, referenceTimeDefaultMs: null, timestampsMs: [], stepMs: null };
    const dimRe = /<Dimension\b([^>]*)>([\s\S]*?)<\/Dimension>/gi;
    let match;
    while ((match = dimRe.exec(targetChunk)) !== null) {
        const attrs = match[1] || "";
        const body = (match[2] || "").trim();
        const dimName = (attrs.match(/\bname=["']([^"']+)["']/i)?.[1] || "").toLowerCase();
        const defStr = attrs.match(/\bdefault=["']([^"']+)["']/i)?.[1];
        const defMs = defStr ? Date.parse(defStr) : NaN;

        if (dimName === "reference_time") {
            if (Number.isFinite(defMs)) result.referenceTimeDefaultMs = defMs;
            continue;
        }
        if (dimName !== "time") continue;
        if (Number.isFinite(defMs)) result.timeDefaultMs = defMs;

        const expanded = [];
        for (const token of body.split(",").map(s => s.trim()).filter(Boolean)) {
            if (token.includes("/")) {
                const [startStr, endStr, periodStr] = token.split("/");
                const startMs = Date.parse(startStr), endMs = Date.parse(endStr);
                const stepMs = parseIsoDurationMs(periodStr);
                if (Number.isFinite(startMs) && Number.isFinite(endMs) && stepMs) {
                    result.stepMs = stepMs;
                    const minKeep = endMs - 12 * 3600000;
                    const clampedStart = Math.max(startMs, endMs - Math.floor((endMs - minKeep) / stepMs) * stepMs);
                    for (let t = clampedStart; t <= endMs; t += stepMs) expanded.push(t);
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

function selectFrameTimestamps({ availableMs, nowMs, timePast = 60, timeFuture = 120, stepMin = 10, maxFrames = 24 }) {
    if (!Array.isArray(availableMs) || availableMs.length === 0) return [];
    const sorted = [...new Set(availableMs.filter(Number.isFinite))].sort((a, b) => a - b);
    if (sorted.length === 0) return [];

    let anchorMs = sorted[0];
    let bestDiff = Infinity;
    for (const ts of sorted) {
        const diff = Math.abs(ts - nowMs);
        if (ts <= nowMs + 60000 && diff <= bestDiff) {
            bestDiff = diff;
            anchorMs = ts;
        }
    }

    const startMs = anchorMs - Math.max(0, timePast) * 60000;
    const endMs = anchorMs + Math.max(0, timeFuture) * 60000;
    const inWindow = sorted.filter(ts => ts >= startMs - 60000 && ts <= endMs + 60000);
    if (inWindow.length === 0) return [];

    const pickWithStep = (list, stepMs) => {
        const out = [];
        let lastTs = -Infinity;
        for (let i = 0; i < list.length; i++) {
            const ts = list[i];
            if (i === 0 || i === list.length - 1 || ts === anchorMs || ts - lastTs >= stepMs - 30000) {
                out.push(ts);
                lastTs = ts;
            }
        }
        return out;
    };

    let stepMs = Math.max(5, stepMin) * 60000;
    let candidate = pickWithStep(inWindow, stepMs);
    while (candidate.length > maxFrames && stepMs < 60 * 60000) {
        stepMs += 5 * 60000;
        candidate = pickWithStep(inWindow, stepMs);
    }
    if (candidate.length <= maxFrames) return candidate;

    const mustKeep = new Set([candidate[0], candidate[candidate.length - 1]]);
    if (inWindow.includes(anchorMs)) mustKeep.add(anchorMs);
    const kept = [...mustKeep].sort((a, b) => a - b);
    if (kept.length >= maxFrames) return kept.slice(0, maxFrames);

    const remaining = maxFrames - kept.length;
    const pool = candidate.filter(ts => !mustKeep.has(ts));
    const stride = pool.length / remaining;
    const picked = [];
    for (let i = 0; i < remaining && i < pool.length; i++) {
        picked.push(pool[Math.min(pool.length - 1, Math.floor(i * stride))]);
    }
    return [...new Set([...kept, ...picked])].sort((a, b) => a - b);
}

module.exports = {
    MERCATOR_HALF_WORLD,
    MERCATOR_RES_Z0,
    EARTH_RADIUS,
    TILE_SIZE,
    MAX_WMS_DIM,
    MAX_RADAR_TILE_CANVAS_DIM,
    MAX_TILES_PER_FRAME,
    parseValidCoordinate,
    parseFiniteNumber,
    parsePixelDimension,
    lonLatToMercator,
    computeViewportSpec,
    computeCenterTilePixel,
    computeVisibleTiles,
    inBox,
    getUsCanadaBorderLat,
    isInsideCanada,
    isInsideUsConus,
    isInsideUsAlertCoverage,
    isInsideBeneluxKnmi,
    isAutoRouteAlpine,
    isInsideAustria,
    isInsideSwitzerland,
    isInsideNetherlands,
    isInsideUnitedKingdom,
    isInsideNorway,
    isInsideSweden,
    isInsideGermanyCore,
    isAutoRouteNordics,
    isAutoRouteJapan,
    isInsideMeteoAlarmEuropeEnvelope,
    pointInRing,
    pointInGeoJsonPolygon,
    pointInGeoJsonGeometry,
    parseCapPolygon,
    parseIsoDurationMs,
    formatWmsTimeIso,
    parseWmsLayerDimensions,
    selectFrameTimestamps
};
