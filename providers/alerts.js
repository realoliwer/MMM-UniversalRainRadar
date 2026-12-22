"use strict";

const {
    createRateLimiter,
    fetchSafeJson,
    fetchSafeText,
    isInsideCanada,
    isInsideUsConus
} = require("./base.js");

const ALERTS_CACHE_TTL_MS = 10 * 60 * 1000;
const NOMINATIM_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
// Only show currently active warnings or imminent warnings starting within the 2-hour radar window
const MAX_ALERT_LEAD_MS = 2 * 60 * 60 * 1000;
const MAX_ALERT_JSON_BYTES = 2 * 1024 * 1024;
const MAX_ALERT_XML_BYTES = 1024 * 1024;
const ALERT_SEVERITY_RANK = { minor: 1, moderate: 2, severe: 3, extreme: 4 };

// Strict 1 req/s rate limiter per OpenStreetMap Nominatim Usage Policy (cached 24h per coordinate)
const nominatimLimiter = createRateLimiter(1100);

const GEOSPHERE_WTYPE_LABELS = {
    1: { de: "Sturm", en: "Wind / Gale" },
    2: { de: "Regen", en: "Heavy Rain" },
    3: { de: "Schnee", en: "Snowfall" },
    4: { de: "Glatteis", en: "Glaze / Ice" },
    5: { de: "Gewitter", en: "Thunderstorm" },
    6: { de: "Hitze", en: "Heat" },
    7: { de: "Kälte", en: "Extreme Cold" }
};

// Allowlist mapping ISO-3166-1 alpha-2 country codes -> official MeteoAlarm Atom feed slugs
const COUNTRY_CODE_TO_METEOALARM = {
    ba: { slug: "bosnia-herzegovina", name: "MeteoAlarm / Bosnia-Herzegovina" },
    be: { slug: "belgium", name: "MeteoAlarm / RMI" },
    bg: { slug: "bulgaria", name: "MeteoAlarm / NIMH" },
    ch: { slug: "switzerland", name: "MeteoAlarm / MeteoSwiss" },
    cy: { slug: "cyprus", name: "MeteoAlarm / Cyprus" },
    cz: { slug: "czechia", name: "MeteoAlarm / CHMI" },
    dk: { slug: "denmark", name: "MeteoAlarm / DMI" },
    ee: { slug: "estonia", name: "MeteoAlarm / Estonia" },
    es: { slug: "spain", name: "MeteoAlarm / AEMET" },
    fi: { slug: "finland", name: "MeteoAlarm / FMI" },
    fr: { slug: "france", name: "MeteoAlarm / Météo-France" },
    gb: { slug: "united-kingdom", name: "MeteoAlarm / Met Office" },
    gr: { slug: "greece", name: "MeteoAlarm / HNMS" },
    hr: { slug: "croatia", name: "MeteoAlarm / DHMZ" },
    hu: { slug: "hungary", name: "MeteoAlarm / HungaroMet" },
    ie: { slug: "ireland", name: "MeteoAlarm / Met Éireann" },
    il: { slug: "israel", name: "MeteoAlarm / IMS" },
    is: { slug: "iceland", name: "MeteoAlarm / IMO" },
    it: { slug: "italy", name: "MeteoAlarm / Italy" },
    lt: { slug: "lithuania", name: "MeteoAlarm / LHMT" },
    lu: { slug: "luxembourg", name: "MeteoAlarm / MeteoLux" },
    lv: { slug: "latvia", name: "MeteoAlarm / LVĢMC" },
    md: { slug: "moldova", name: "MeteoAlarm / Moldova" },
    me: { slug: "montenegro", name: "MeteoAlarm / Montenegro" },
    mt: { slug: "malta", name: "MeteoAlarm / Malta" },
    nl: { slug: "netherlands", name: "MeteoAlarm / KNMI" },
    pl: { slug: "poland", name: "MeteoAlarm / IMGW" },
    pt: { slug: "portugal", name: "MeteoAlarm / IPMA" },
    ro: { slug: "romania", name: "MeteoAlarm / ANM" },
    rs: { slug: "serbia", name: "MeteoAlarm / RHMZ" },
    si: { slug: "slovenia", name: "MeteoAlarm / ARSO" },
    sk: { slug: "slovakia", name: "MeteoAlarm / SHMÚ" },
    ua: { slug: "ukraine", name: "MeteoAlarm / Ukraine" }
};

// Generic administrative / geographic stop-words that must never trigger a loose areaDesc match on their own
const REGION_STOP_WORDS = new Set([
    "france", "spain", "espana", "italy", "italia", "poland", "polska", "belgium", "belgie", "belgique",
    "finland", "suomi", "denmark", "danmark", "ireland", "eire", "portugal", "greece", "ellada",
    "czechia", "slovakia", "croatia", "hrvatska", "hungary", "romania", "bulgaria", "lithuania",
    "serbia", "srbija", "switzerland", "netherlands", "nederland", "slovenia", "estonia", "latvia",
    "iceland", "ukraine", "israel", "metropolitan", "mainland", "region", "province", "county",
    "municipality", "district", "department", "voivodeship", "community", "comunidad", "capital",
    "north", "south", "east", "west", "central", "coastal", "zone", "area", "island", "islands"
]);

function cleanAlertText(text, maxLen = 64) {
    if (typeof text !== "string") return "";
    return text
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, "\"")
        .replace(/&#39;|&apos;/g, "'")
        .replace(/[\x00-\x1f\x7f]+/g, " ") // eslint-disable-line no-control-regex
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, maxLen);
}

function titleCaseIfLower(text) {
    if (!text) return "";
    if (text === text.toLowerCase()) {
        return text.replace(/(^|\s)\S/g, (ch) => ch.toUpperCase());
    }
    return text;
}

function normalizeSeverity(raw) {
    const s = String(raw || "").trim().toLowerCase();
    if (s === "extreme" || s === "red" || s === "4" || s.includes("red") || s.includes("extreme")) return "extreme";
    if (s === "severe" || s === "orange" || s === "amber" || s === "3" || s.includes("orange") || s.includes("severe")) return "severe";
    if (s === "moderate" || s === "yellow" || s === "2" || s.includes("yellow") || s.includes("moderate")) return "moderate";
    return "minor";
}

/**
 * Normalizes a geographic region name for accent- and punctuation-insensitive matching.
 */
function normalizeRegionName(text) {
    if (typeof text !== "string") return "";
    return text
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[łŁ]/g, "l")
        .replace(/[đĐ]/g, "d")
        .replace(/[øØ]/g, "o")
        .replace(/[æÆ]/g, "ae")
        .replace(/[ß]/g, "ss")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

/**
 * Strips common administrative prefixes/suffixes so e.g. "Community of Madrid" -> "madrid",
 * "Masovian Voivodeship" -> "masovian", "Copenhagen Municipality" -> "copenhagen".
 */
function stripAdminDecorations(normalized) {
    if (!normalized) return "";
    return normalized
        .replace(/\b(community of|comunidad de|comunidade de|comunitat de|province of|provincia de|provincia di|region of|region de|regione|municipality of|municipality|voivodeship|wojewodztwo|departement de|departement|sub region|metropolitan|capital region of|capital region|city of|county|kraj|okres|zupanija)\b/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

/**
 * Extracts normalized candidate region tokens from an OSM Nominatim reverse-geocode address object.
 */
function extractNominatimRegionTokens(address) {
    if (!address || typeof address !== "object") return [];
    const fields = [
        address.city,
        address.town,
        address.municipality,
        address.county,
        address.province,
        address.state_district,
        address.state,
        address.region
    ];
    const tokens = new Set();
    for (const raw of fields) {
        if (typeof raw !== "string" || !raw.trim()) continue;
        const norm = normalizeRegionName(raw);
        if (norm.length >= 4 && !REGION_STOP_WORDS.has(norm)) {
            tokens.add(norm);
        }
        const stripped = stripAdminDecorations(norm);
        if (stripped.length >= 4 && !REGION_STOP_WORDS.has(stripped)) {
            tokens.add(stripped);
        }
    }
    return [...tokens];
}

/**
 * Checks whether a MeteoAlarm <cap:areaDesc> matches a region query (from Option A Nominatim or Option C alertRegion).
 * Uses whole-segment or word-boundary matching to avoid false substring hits.
 */
function matchesAreaDesc(areaDesc, rawQuery, { strict = false } = {}) {
    if (typeof areaDesc !== "string" || !areaDesc.trim()) return false;
    const normQuery = normalizeRegionName(rawQuery);
    const strippedQuery = stripAdminDecorations(normQuery);
    const queries = new Set();
    if (normQuery.length >= (strict ? 2 : 4)) queries.add(normQuery);
    if (strippedQuery.length >= (strict ? 3 : 4)) queries.add(strippedQuery);
    if (queries.size === 0) return false;

    const segments = areaDesc.split(/[,;|/]+/).map(s => normalizeRegionName(s)).filter(Boolean);
    for (const q of queries) {
        if (!strict && REGION_STOP_WORDS.has(q)) continue;
        for (const seg of segments) {
            if (seg === q) return true;
            // Word-boundary match inside multi-word area descriptions (e.g. "madrid" in "sierra de madrid")
            if (q.length >= (strict ? 3 : 5)) {
                const paddedSeg = ` ${seg} `;
                if (paddedSeg.includes(` ${q} `)) return true;
            }
        }
    }
    return false;
}

function rankAlertCandidates(candidates) {
    if (!Array.isArray(candidates) || candidates.length === 0) return null;
    // Deduplicate identical (event, severity) alerts emitted across adjacent sub-polygons
    const deduped = new Map();
    for (const c of candidates) {
        const key = `${c.severity}|${cleanAlertText(c.eventEn || c.eventDe || "").toLowerCase()}`;
        const prev = deduped.get(key);
        if (!prev || c.onsetMs < prev.onsetMs) {
            deduped.set(key, c);
        }
    }
    const unique = [...deduped.values()];
    unique.sort((a, b) => (b.rank - a.rank) || (a.onsetMs - b.onsetMs));
    const top = unique[0];
    const eventEn = cleanAlertText(top.eventEn || top.eventDe || "");
    const eventDe = cleanAlertText(top.eventDe || top.eventEn || "");
    if (!eventEn && !eventDe) return null;

    const mapItem = (entry) => {
        const eEn = cleanAlertText(entry.eventEn || entry.eventDe || "");
        const eDe = cleanAlertText(entry.eventDe || entry.eventEn || "");
        const sev = Object.prototype.hasOwnProperty.call(ALERT_SEVERITY_RANK, entry.severity) ? entry.severity : "minor";
        const item = { severity: sev, eventDe: eDe, eventEn: eEn };
        if (entry.eventByLang && typeof entry.eventByLang === "object") {
            const cleaned = {};
            for (const [k, v] of Object.entries(entry.eventByLang)) {
                const c = cleanAlertText(v);
                if (c) cleaned[k] = c;
            }
            if (Object.keys(cleaned).length > 0) {
                item.eventByLang = cleaned;
            }
        }
        return item;
    };

    const items = unique.slice(0, 8).map(mapItem).filter(it => it.eventEn || it.eventDe);
    if (items.length === 0) return null;

    const out = {
        severity: items[0].severity,
        eventDe: items[0].eventDe,
        eventEn: items[0].eventEn,
        source: top.source || null,
        onset: typeof top.onset === "string" ? top.onset : null,
        expires: typeof top.expires === "string" ? top.expires : null,
        count: items.length,
        items
    };
    if (items[0].eventByLang) {
        out.eventByLang = items[0].eventByLang;
    }
    return out;
}

/**
 * Ray-casting point-in-ring test. Ring is array of [lon, lat] pairs.
 */
function pointInRing(lon, lat, ring) {
    if (!Array.isArray(ring) || ring.length < 3) return false;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < ring.length; i++) {
        const pt = ring[i];
        if (!Array.isArray(pt) || pt.length < 2) continue;
        const x = Number(pt[0]);
        const y = Number(pt[1]);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
    }
    if (lon < minX || lon > maxX || lat < minY || lat > maxY) return false;

    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const xi = Number(ring[i]?.[0]);
        const yi = Number(ring[i]?.[1]);
        const xj = Number(ring[j]?.[0]);
        const yj = Number(ring[j]?.[1]);
        if (!Number.isFinite(xi) || !Number.isFinite(yi) || !Number.isFinite(xj) || !Number.isFinite(yj)) continue;
        const intersects = ((yi > lat) !== (yj > lat))
            && (lon < ((xj - xi) * (lat - yi)) / ((yj - yi) || 1e-12) + xi);
        if (intersects) inside = !inside;
    }
    return inside;
}

function pointInGeoJsonPolygon(lon, lat, rings) {
    if (!Array.isArray(rings) || rings.length === 0) return false;
    if (!pointInRing(lon, lat, rings[0])) return false;
    for (let h = 1; h < rings.length; h++) {
        if (pointInRing(lon, lat, rings[h])) return false;
    }
    return true;
}

function pointInGeoJsonGeometry(lon, lat, geometry) {
    if (!geometry || typeof geometry !== "object") return false;
    if (geometry.type === "Polygon") {
        return pointInGeoJsonPolygon(lon, lat, geometry.coordinates);
    }
    if (geometry.type === "MultiPolygon" && Array.isArray(geometry.coordinates)) {
        for (let i = 0; i < geometry.coordinates.length; i++) {
            if (pointInGeoJsonPolygon(lon, lat, geometry.coordinates[i])) return true;
        }
    }
    return false;
}

/**
 * Parses an OASIS CAP 1.2 <cap:polygon> string ("lat1,lon1 lat2,lon2 ...") into [lon, lat] pairs.
 */
function parseCapPolygon(polyStr) {
    if (typeof polyStr !== "string" || polyStr.trim().length === 0) return [];
    const tokens = polyStr.trim().split(/\s+/);
    const ring = [];
    for (let i = 0; i < tokens.length; i++) {
        const parts = tokens[i].split(",");
        if (parts.length !== 2) continue;
        const lat = Number(parts[0]);
        const lon = Number(parts[1]);
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
            ring.push([lon, lat]);
        }
    }
    return ring;
}

// --- Geographic routing helpers for official keyless alert feeds ---

function isInsideUsAlertCoverage(lat, lon) {
    if (isInsideUsConus(lat, lon)) return true;
    // Alaska (including Aleutian chain)
    if (lat >= 51.0 && lat <= 71.6 && (lon <= -130.0 || lon >= 172.0)) return true;
    // Hawaii
    if (lat >= 18.8 && lat <= 22.4 && lon >= -160.5 && lon <= -154.7) return true;
    // Puerto Rico & US Virgin Islands
    if (lat >= 17.6 && lat <= 18.6 && lon >= -67.4 && lon <= -64.5) return true;
    // Guam & Northern Mariana Islands
    if (lat >= 13.2 && lat <= 15.3 && lon >= 144.6 && lon <= 145.9) return true;
    return false;
}

function isInsideAustria(lat, lon) {
    if (lat < 46.37 || lat > 49.02 || lon < 9.53 || lon > 17.16) return false;
    // Northern border separating Austria from Bavaria (Germany) & Czechia
    if (lon <= 10.15) return lat <= 47.52;
    if (lon <= 12.15) return lat <= 47.45;
    if (lon <= 13.05) return lat <= 47.82;
    if (lon <= 13.85) return lat <= 48.52;
    // Southern & eastern borders separating Austria from South Tyrol (Italy), Slovenia, and Bratislava (Slovakia)
    if (lon < 12.2 && lat < 46.85) return false;
    if (lon >= 13.7 && lat < 46.50) return false;
    if (lat > 48.05 && lon > 16.98) return false;
    return true;
}

function isInsideSwitzerland(lat, lon) {
    if (lat < 45.82 || lat > 47.81 || lon < 5.95 || lon > 10.49) return false;
    if (isInsideAustria(lat, lon)) return false;
    // Exclude Lake Constance / Baden-Wuerttemberg northern corners (Freiburg, Konstanz, Stuttgart)
    if (lon < 7.5 && lat > 47.56) return false;
    if (lon >= 7.5 && lon < 9.0 && lat > 47.70) return false;
    if (lon >= 9.0 && lat > 47.58) return false;
    return true;
}

function isInsideNetherlands(lat, lon) {
    if (lat < 50.75 || lat > 53.55 || lon < 3.35 || lon > 7.23) return false;
    // Exclude Belgium (south) and German Lower Saxony / NRW (east)
    if (lon < 5.0 && lat < 51.35) return false;
    if (lon >= 5.0 && lon < 5.6 && lat < 51.15) return false;
    if (lon > 6.15 && lat < 51.85) return false;
    if (lon > 7.08 && lat < 52.7) return false;
    return true;
}

function isInsideGermanyCore(lat, lon) {
    // Fast interior German polygon so German cities handled natively by DWD never call Nominatim
    if (lat < 47.60 || lat > 54.95 || lon < 6.20 || lon > 14.95) return false;
    if (isInsideAustria(lat, lon) || isInsideSwitzerland(lat, lon) || isInsideNetherlands(lat, lon)) return false;
    // Exclude Czechia (east of Bavarian Forest / south of Ore Mountains)
    if (lon > 12.2 && lat < 50.25) return false;
    if (lon > 13.9 && lat < 50.85) return false;
    // Exclude western Poland (east of Oder-Neisse)
    if (lon > 14.45 && lat > 51.3) return false;
    // Exclude Alsace / Lorraine (France) & Luxembourg
    if (lon < 7.55 && lat < 49.15) return false;
    if (lon < 6.50 && lat < 50.15) return false;
    return true;
}

function isInsideUnitedKingdom(lat, lon) {
    if (lat < 49.85 || lat > 60.9 || lon < -8.2 || lon > 1.8) return false;
    // Exclude Republic of Ireland (keep Northern Ireland: ~54.0..55.3N, -8.15..-5.4E)
    if (lon < -5.4 && lat < 54.05) return false;
    if (lon < -5.4 && lat > 55.35 && lat < 55.6) return false;
    return true;
}

function isInsideNorway(lat, lon) {
    if (lat >= 74.0 && lat <= 81.0 && lon >= 10.0 && lon <= 34.0) return true; // Svalbard
    if (lat < 57.95 || lat > 71.25 || lon < 4.5 || lon > 31.2) return false;
    // Piecewise Norway-Sweden border
    if (lat < 59.0) return lon < 11.45;
    if (lat < 61.5) return lon < 12.2;
    if (lat < 64.5) return lon < 13.8;
    if (lat < 67.5) return lon < 15.8;
    if (lat < 68.8) return lon < 18.2;
    return true;
}

function isInsideSweden(lat, lon) {
    if (lat < 55.33 || lat > 69.06 || lon < 10.95 || lon > 24.18) return false;
    if (isInsideNorway(lat, lon)) return false;
    // Exclude Denmark (Copenhagen / Zealand / Bornholm)
    if (lat < 56.1 && lon < 12.68) return false;
    // Exclude Finland east of the Gulf of Bothnia / Torne River
    if (lat < 63.5 && lon > 19.3) return false;
    if (lat >= 63.5 && lat < 65.5 && lon > 21.8) return false;
    return true;
}

function isInsideSlovenia(lat, lon) {
    if (lat < 45.42 || lat > 46.88 || lon < 13.38 || lon > 16.61) return false;
    if (isInsideAustria(lat, lon)) return false;
    return true;
}

function isInsideEstonia(lat, lon) {
    return lat >= 57.51 && lat <= 59.72 && lon >= 21.75 && lon <= 28.21;
}

function isInsideLatvia(lat, lon) {
    return lat >= 55.67 && lat <= 58.09 && lon >= 20.97 && lon <= 28.24 && !isInsideEstonia(lat, lon);
}

function isInsideIceland(lat, lon) {
    return lat >= 63.3 && lat <= 66.6 && lon >= -24.6 && lon <= -13.4;
}

function isInsideUkraine(lat, lon) {
    return lat >= 44.38 && lat <= 52.38 && lon >= 22.14 && lon <= 40.23;
}

function isInsideHongKong(lat, lon) {
    return lat >= 22.15 && lat <= 22.56 && lon >= 113.83 && lon <= 114.42;
}

function isInsideMeteoAlarmEuropeEnvelope(lat, lon) {
    // Covers Continental Europe + Canary Islands / Azores / Madeira + Cyprus / Israel
    if (lat >= 27.5 && lat <= 33.5 && lon >= -18.5 && lon <= -13.0) return true; // Canary Islands / Madeira
    if (lat >= 36.8 && lat <= 39.8 && lon >= -31.5 && lon <= -24.8) return true; // Azores
    if (lat >= 29.4 && lat <= 33.4 && lon >= 34.2 && lon <= 35.9) return true; // Israel
    return lat >= 34.5 && lat <= 70.5 && lon >= -10.8 && lon <= 35.0;
}

/**
 * Resolves the official keyless weather alert source covering (lat, lon), or null if none.
 * Note: Germany is handled natively by DWD / Bright Sky inside providers/dwd.js.
 */
function resolveAlertSource(lat, lon) {
    if (isInsideUsAlertCoverage(lat, lon)) return { id: "nws", name: "NOAA/NWS" };
    if (isInsideCanada(lat, lon)) return { id: "eccc", name: "ECCC" };
    if (isInsideAustria(lat, lon)) return { id: "geosphere", name: "GeoSphere Austria" };
    if (isInsideSwitzerland(lat, lon)) return { id: "meteoalarm", slug: "switzerland", name: "MeteoAlarm / MeteoSwiss" };
    if (isInsideNetherlands(lat, lon)) return { id: "meteoalarm", slug: "netherlands", name: "MeteoAlarm / KNMI" };
    if (isInsideUnitedKingdom(lat, lon)) return { id: "meteoalarm", slug: "united-kingdom", name: "MeteoAlarm / Met Office" };
    if (isInsideNorway(lat, lon)) return { id: "metno", name: "MET Norway" };
    if (isInsideSweden(lat, lon)) return { id: "smhi", name: "SMHI" };
    if (isInsideSlovenia(lat, lon)) return { id: "meteoalarm", slug: "slovenia", name: "MeteoAlarm / ARSO" };
    if (isInsideEstonia(lat, lon)) return { id: "meteoalarm", slug: "estonia", name: "MeteoAlarm / Estonia" };
    if (isInsideLatvia(lat, lon)) return { id: "meteoalarm", slug: "latvia", name: "MeteoAlarm / LVĢMC" };
    if (isInsideIceland(lat, lon)) return { id: "meteoalarm", slug: "iceland", name: "MeteoAlarm / IMO" };
    if (isInsideUkraine(lat, lon)) return { id: "meteoalarm", slug: "ukraine", name: "MeteoAlarm / Ukraine" };
    if (isInsideHongKong(lat, lon)) return { id: "hko", name: "HKO" };
    if (isInsideGermanyCore(lat, lon)) return null;
    if (isInsideMeteoAlarmEuropeEnvelope(lat, lon)) {
        return { id: "meteoalarm-geo", name: "MeteoAlarm" };
    }
    return null;
}

// --- Per-source parsers & fetchers ---

// Non-precipitation marine/beach/air-quality statements excluded from rain-radar alert badges
const IGNORED_NWS_EVENTS_RE = /\b(rip current|beach hazards?|small craft|marine weather statement|air quality|air stagnation|hydrologic outlook|child abduction|amber alert|test message)\b/i;

function parseNwsAlerts(data, nowMs) {
    const features = Array.isArray(data?.features) ? data.features : [];
    const active = [];
    for (const feat of features) {
        const props = feat?.properties;
        if (!props || typeof props !== "object") continue;
        if (typeof props.status === "string" && props.status.toLowerCase() !== "actual") continue;
        if (typeof props.messageType === "string" && props.messageType.toLowerCase() === "cancel") continue;
        const endIso = props.ends || props.expires || null;
        const endMs = endIso ? Date.parse(endIso) : NaN;
        if (Number.isFinite(endMs) && endMs <= nowMs) continue;

        const event = cleanAlertText(props.event);
        if (!event || IGNORED_NWS_EVENTS_RE.test(event)) continue;
        const severity = normalizeSeverity(props.severity);
        const onsetMs = props.onset ? Date.parse(props.onset) : nowMs;
        if (Number.isFinite(onsetMs) && onsetMs > nowMs + MAX_ALERT_LEAD_MS) continue;
        active.push({
            severity,
            rank: ALERT_SEVERITY_RANK[severity] || 1,
            onsetMs: Number.isFinite(onsetMs) ? onsetMs : nowMs,
            eventEn: event,
            eventDe: event,
            source: "NOAA/NWS",
            onset: typeof props.onset === "string" ? props.onset : null,
            expires: typeof endIso === "string" ? endIso : null
        });
    }
    return rankAlertCandidates(active);
}

function parseEcccAlerts(data, lat, lon, nowMs) {
    const features = Array.isArray(data?.features) ? data.features : [];
    const active = [];
    for (const feat of features) {
        const props = feat?.properties;
        if (!props || typeof props !== "object") continue;
        if (typeof props.status_en === "string" && props.status_en.toLowerCase() === "ended") continue;
        const endIso = props.event_end_datetime || props.expiration_datetime || null;
        const endMs = endIso ? Date.parse(endIso) : NaN;
        if (Number.isFinite(endMs) && endMs <= nowMs) continue;
        if (feat.geometry && !pointInGeoJsonGeometry(lon, lat, feat.geometry)) continue;

        const enRaw = props.alert_name_en || props.alert_short_name_en || "";
        const frRaw = props.alert_name_fr || props.alert_short_name_fr || "";
        const eventEn = titleCaseIfLower(cleanAlertText(enRaw));
        const eventFr = titleCaseIfLower(cleanAlertText(frRaw));
        if (!eventEn && !eventFr) continue;

        let severity = "minor";
        if (props.risk_colour_en) {
            severity = normalizeSeverity(props.risk_colour_en);
        } else {
            const alertType = String(props.alert_type || "").toLowerCase();
            if (alertType === "warning") severity = "severe";
            else if (alertType === "watch") severity = "moderate";
        }
        const onsetIso = props.validity_datetime || props.publication_datetime || null;
        const onsetMs = onsetIso ? Date.parse(onsetIso) : nowMs;
        if (Number.isFinite(onsetMs) && onsetMs > nowMs + MAX_ALERT_LEAD_MS) continue;
        active.push({
            severity,
            rank: ALERT_SEVERITY_RANK[severity] || 1,
            onsetMs: Number.isFinite(onsetMs) ? onsetMs : nowMs,
            eventEn: eventEn || eventFr,
            eventDe: eventEn || eventFr,
            eventByLang: {
                en: eventEn || eventFr,
                fr: eventFr || eventEn
            },
            source: "ECCC",
            onset: typeof onsetIso === "string" ? onsetIso : null,
            expires: typeof endIso === "string" ? endIso : null
        });
    }
    return rankAlertCandidates(active);
}

function parseGeoSphereAlerts(data, nowMs) {
    const warnings = Array.isArray(data?.properties?.warnings) ? data.properties.warnings : [];
    const active = [];
    for (const item of warnings) {
        const props = item?.properties || item;
        if (!props || typeof props !== "object") continue;
        const raw = props.rawinfo || {};
        const endEpochSec = Number(raw.end);
        const endMs = Number.isFinite(endEpochSec) && endEpochSec > 0 ? endEpochSec * 1000 : NaN;
        if (Number.isFinite(endMs) && endMs <= nowMs) continue;
        const startEpochSec = Number(raw.start);
        const onsetMs = Number.isFinite(startEpochSec) && startEpochSec > 0 ? startEpochSec * 1000 : nowMs;
        if (Number.isFinite(onsetMs) && onsetMs > nowMs + MAX_ALERT_LEAD_MS) continue;

        const wtype = Number(raw.wtype ?? props.warntypid);
        const labels = GEOSPHERE_WTYPE_LABELS[wtype] || null;
        const fallbackTitle = cleanAlertText(props.name || props.text || "");
        const eventDe = labels?.de || fallbackTitle;
        const eventEn = labels?.en || fallbackTitle;
        if (!eventDe && !eventEn) continue;

        const wlevel = Number(raw.wlevel ?? props.warnstufeid);
        const severity = wlevel >= 3 ? "extreme" : (wlevel === 2 ? "severe" : (wlevel === 1 ? "moderate" : "minor"));
        active.push({
            severity,
            rank: ALERT_SEVERITY_RANK[severity] || 1,
            onsetMs,
            eventDe,
            eventEn,
            source: "GeoSphere Austria",
            onset: Number.isFinite(onsetMs) ? new Date(onsetMs).toISOString() : null,
            expires: Number.isFinite(endMs) ? new Date(endMs).toISOString() : null
        });
    }
    return rankAlertCandidates(active);
}

function parseMetNoAlerts(data, nowMs) {
    const features = Array.isArray(data?.features) ? data.features : [];
    const active = [];
    for (const feat of features) {
        const props = feat?.properties;
        if (!props || typeof props !== "object") continue;
        if (typeof props.status === "string" && props.status.toLowerCase() !== "actual") continue;
        const interval = Array.isArray(feat?.when?.interval) ? feat.when.interval : [];
        const onsetIso = typeof interval[0] === "string" ? interval[0] : null;
        const endIso = typeof interval[1] === "string" ? interval[1] : null;
        const endMs = endIso ? Date.parse(endIso) : NaN;
        if (Number.isFinite(endMs) && endMs <= nowMs) continue;

        const awarenessRaw = String(props.awareness_level || "").toLowerCase();
        if (awarenessRaw.startsWith("1;") || awarenessRaw.includes("green")) continue;
        const severity = normalizeSeverity(awarenessRaw || props.severity);
        const eventLabel = titleCaseIfLower(cleanAlertText(props.eventAwarenessName || props.event || ""));
        if (!eventLabel) continue;
        const onsetMs = onsetIso ? Date.parse(onsetIso) : nowMs;
        if (Number.isFinite(onsetMs) && onsetMs > nowMs + MAX_ALERT_LEAD_MS) continue;
        active.push({
            severity,
            rank: ALERT_SEVERITY_RANK[severity] || 1,
            onsetMs: Number.isFinite(onsetMs) ? onsetMs : nowMs,
            eventEn: eventLabel,
            eventDe: eventLabel,
            source: "MET Norway",
            onset: onsetIso,
            expires: endIso
        });
    }
    return rankAlertCandidates(active);
}

function parseSmhiAlerts(data, lat, lon, nowMs) {
    const items = Array.isArray(data) ? data : [];
    const active = [];
    for (const warning of items) {
        if (!warning || typeof warning !== "object") continue;
        const areas = Array.isArray(warning.warningAreas) ? warning.warningAreas : [];
        for (const area of areas) {
            if (!area || typeof area !== "object") continue;
            const levelCode = String(area?.warningLevel?.code || "").toUpperCase();
            // Skip low-priority multi-month hydrological/informational "MESSAGE" notices
            if (!levelCode || levelCode === "MESSAGE") continue;
            const endIso = area.approximateEnd || null;
            const endMs = endIso ? Date.parse(endIso) : NaN;
            if (Number.isFinite(endMs) && endMs <= nowMs) continue;
            if (!pointInGeoJsonGeometry(lon, lat, area?.area?.geometry)) continue;

            const eventEn = cleanAlertText(warning?.event?.en || area?.eventDescription?.en || "");
            const eventSv = cleanAlertText(warning?.event?.sv || area?.eventDescription?.sv || "");
            if (!eventEn && !eventSv) continue;
            const severity = normalizeSeverity(levelCode);
            const onsetIso = area.approximateStart || area.published || null;
            const onsetMs = onsetIso ? Date.parse(onsetIso) : nowMs;
            if (Number.isFinite(onsetMs) && onsetMs > nowMs + MAX_ALERT_LEAD_MS) continue;
            active.push({
                severity,
                rank: ALERT_SEVERITY_RANK[severity] || 1,
                onsetMs: Number.isFinite(onsetMs) ? onsetMs : nowMs,
                eventEn: eventEn || eventSv,
                eventDe: eventEn || eventSv,
                eventByLang: {
                    en: eventEn || eventSv,
                    sv: eventSv || eventEn
                },
                source: "SMHI",
                onset: typeof onsetIso === "string" ? onsetIso : null,
                expires: typeof endIso === "string" ? endIso : null
            });
        }
    }
    return rankAlertCandidates(active);
}

function parseMeteoAlarmAtomEntries(xml) {
    if (typeof xml !== "string" || xml.length === 0) return [];
    const entries = [];
    const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
    const tagVal = (block, tag, maxLen = 128) => {
        const m = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
        return m ? cleanAlertText(m[1], maxLen) : "";
    };

    let match;
    while ((match = entryRe.exec(xml)) !== null) {
        const block = match[1];
        const status = tagVal(block, "cap:status").toLowerCase();
        if (status && status !== "actual") continue;
        const msgType = tagVal(block, "cap:message_type").toLowerCase();
        if (msgType === "cancel") continue;

        const polygons = [];
        const polyRe = /<cap:polygon\b[^>]*>([\s\S]*?)<\/cap:polygon>/gi;
        let pMatch;
        while ((pMatch = polyRe.exec(block)) !== null) {
            const ring = parseCapPolygon(pMatch[1]);
            if (ring.length >= 3) polygons.push(ring);
        }

        const geocodes = [];
        const geoRe = /<cap:geocode\b[^>]*>([\s\S]*?)<\/cap:geocode>/gi;
        let gMatch;
        while ((gMatch = geoRe.exec(block)) !== null) {
            const valMatch = gMatch[1].match(/<value\b[^>]*>([\s\S]*?)<\/value>/i);
            const val = valMatch ? cleanAlertText(valMatch[1], 32).toUpperCase() : "";
            if (val) geocodes.push(val);
        }

        const areaDesc = tagVal(block, "cap:areaDesc", 512);
        if (polygons.length === 0 && geocodes.length === 0 && !areaDesc) continue;

        const event = cleanAlertText(tagVal(block, "cap:event") || tagVal(block, "title"), 64);
        if (!event) continue;
        const severity = normalizeSeverity(tagVal(block, "cap:severity") || event);
        const onset = tagVal(block, "cap:onset") || tagVal(block, "cap:sent") || null;
        const expires = tagVal(block, "cap:expires") || null;
        entries.push({
            event,
            severity,
            rank: ALERT_SEVERITY_RANK[severity] || 1,
            onset,
            expires,
            polygons,
            geocodes,
            areaDesc
        });
    }
    return entries;
}

/**
 * Matches MeteoAlarm Atom entries against (lat, lon) via:
 * 1) Explicit user `alertRegion` override (Option C: exact EMMA/NUTS geocode or region name),
 * 2) Exact OASIS <cap:polygon> ray-casting whenever polygons are present,
 * 3) Automatic OSM Nominatim reverse-geocoded region tokens (Option A) for geocode-only entries.
 */
function matchMeteoAlarmEntries(entries, lat, lon, nowMs, sourceName = "MeteoAlarm", { alertRegion = null, regionTokens = [] } = {}) {
    if (!Array.isArray(entries) || entries.length === 0) return null;
    const explicitRegion = typeof alertRegion === "string" ? cleanAlertText(alertRegion, 64) : "";
    const explicitUpper = explicitRegion.toUpperCase();
    const active = [];

    for (const item of entries) {
        const endMs = item.expires ? Date.parse(item.expires) : NaN;
        if (Number.isFinite(endMs) && endMs <= nowMs) continue;

        let matched = false;
        if (explicitRegion) {
            const codeMatch = Array.isArray(item.geocodes) && item.geocodes.includes(explicitUpper);
            const nameMatch = matchesAreaDesc(item.areaDesc || "", explicitRegion, { strict: true });
            matched = codeMatch || nameMatch;
        } else if (Array.isArray(item.polygons) && item.polygons.length > 0) {
            matched = item.polygons.some(ring => pointInRing(lon, lat, ring));
        } else if (Array.isArray(regionTokens) && regionTokens.length > 0) {
            matched = regionTokens.some(tok => matchesAreaDesc(item.areaDesc || "", tok, { strict: false }));
        }

        if (!matched) continue;
        const onsetMs = item.onset ? Date.parse(item.onset) : nowMs;
        if (Number.isFinite(onsetMs) && onsetMs > nowMs + MAX_ALERT_LEAD_MS) continue;
        active.push({
            severity: item.severity,
            rank: item.rank,
            onsetMs: Number.isFinite(onsetMs) ? onsetMs : nowMs,
            eventEn: item.event,
            eventDe: item.event,
            source: sourceName,
            onset: item.onset,
            expires: item.expires
        });
    }
    return rankAlertCandidates(active);
}

function parseHkoAlerts(data, nowMs) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const active = [];
    for (const item of Object.values(data)) {
        if (!item || typeof item !== "object") continue;
        const action = String(item.actionCode || "").toUpperCase();
        if (action === "CANCEL") continue;
        const name = cleanAlertText(item.type ? `${item.type} (${item.name || ""})` : (item.name || ""));
        if (!name) continue;
        const sig = `${item.code || ""} ${item.type || ""}`.toUpperCase();
        let severity = "moderate";
        if (sig.includes("WRAINB") || sig.includes("BLACK") || /\b(?:TC|T)(?:8|9|10)\b/.test(sig) || /NO\.\s*(?:8|9|10)\b/.test(sig)) {
            severity = "extreme";
        } else if (sig.includes("WRAINR") || sig.includes("RED") || /\b(?:TC|T)3\b/.test(sig) || /NO\.\s*3\b/.test(sig)) {
            severity = "severe";
        } else if (sig.includes("WTS") || sig.includes("WFIREY")) {
            severity = "minor";
        }
        const onsetMs = item.issueTime ? Date.parse(item.issueTime) : nowMs;
        active.push({
            severity,
            rank: ALERT_SEVERITY_RANK[severity] || 1,
            onsetMs: Number.isFinite(onsetMs) ? onsetMs : nowMs,
            eventEn: name,
            eventDe: name,
            source: "HKO",
            onset: typeof item.issueTime === "string" ? item.issueTime : null,
            expires: null
        });
    }
    return rankAlertCandidates(active);
}

/**
 * 1x/day OSM Nominatim reverse-geocode lookup (strictly 1.1s rate-limited, cached 24h)
 * resolving exact country code + local administrative region names for EMMA-geocode MeteoAlarm feeds.
 */
async function resolveNominatimRegion(lat, lon, nowMs, metadataCache, log) {
    const rLat = (Math.round(Number(lat) * 50) / 50).toFixed(2);
    const rLon = (Math.round(Number(lon) * 50) / 50).toFixed(2);
    const cacheKey = `alerts:nominatim:${rLat},${rLon}`;

    const fetcher = async () => {
        const url = `https://nominatim.openstreetmap.org/reverse?lat=${Number(lat).toFixed(4)}&lon=${Number(lon).toFixed(4)}&format=jsonv2&zoom=10&addressdetails=1`;
        log("DEBUG", `[Alerts/Nominatim] Resolving region once (24h cache): ${url}`);
        const data = await nominatimLimiter(() => fetchSafeJson(url, 64 * 1024, "OSM Nominatim Reverse"));
        const addr = data?.address || {};
        const cc = typeof addr.country_code === "string" ? addr.country_code.trim().toLowerCase() : "";
        const maInfo = Object.prototype.hasOwnProperty.call(COUNTRY_CODE_TO_METEOALARM, cc)
            ? COUNTRY_CODE_TO_METEOALARM[cc]
            : null;
        const tokens = extractNominatimRegionTokens(addr);
        return {
            countryCode: cc,
            slug: maInfo ? maInfo.slug : null,
            sourceName: maInfo ? maInfo.name : null,
            tokens
        };
    };

    if (metadataCache && typeof metadataCache.getOrFetch === "function") {
        return metadataCache.getOrFetch(cacheKey, NOMINATIM_CACHE_TTL_MS, fetcher, nowMs);
    }
    return fetcher();
}

async function fetchExternalAlert(lat, lon, nowMs, { metadataCache = null, alertRegion = null, log = () => {} } = {}) {
    const source = resolveAlertSource(lat, lon);
    if (!source) return null;

    const rLat = (Math.round(Number(lat) * 50) / 50).toFixed(2);
    const rLon = (Math.round(Number(lon) * 50) / 50).toFixed(2);
    const getOrFetch = async (key, fetcher, ttlMs = ALERTS_CACHE_TTL_MS) => {
        if (metadataCache && typeof metadataCache.getOrFetch === "function") {
            return metadataCache.getOrFetch(key, ttlMs, fetcher, nowMs);
        }
        return fetcher();
    };
    const checkExpiry = (alert) => {
        if (!alert) return null;
        if (alert.expires) {
            const expMs = Date.parse(alert.expires);
            if (Number.isFinite(expMs) && expMs <= nowMs) return null;
        }
        if (alert.onset) {
            const onMs = Date.parse(alert.onset);
            if (Number.isFinite(onMs) && onMs > nowMs + MAX_ALERT_LEAD_MS) return null;
        }
        return alert;
    };

    try {
        if (source.id === "nws") {
            const cacheKey = `alerts:nws:${rLat},${rLon}`;
            const res = await getOrFetch(cacheKey, async () => {
                const url = `https://api.weather.gov/alerts/active?point=${Number(lat).toFixed(4)},${Number(lon).toFixed(4)}`;
                log("DEBUG", `[Alerts/NWS] URL: ${url}`);
                const data = await fetchSafeJson(url, MAX_ALERT_JSON_BYTES, "NOAA/NWS Alerts API");
                return { alert: parseNwsAlerts(data, nowMs) };
            });
            return checkExpiry(res?.alert || null);
        }

        if (source.id === "eccc") {
            const cacheKey = `alerts:eccc:${rLat},${rLon}`;
            const res = await getOrFetch(cacheKey, async () => {
                const d = 0.02;
                const bbox = `${(lon - d).toFixed(4)},${(lat - d).toFixed(4)},${(lon + d).toFixed(4)},${(lat + d).toFixed(4)}`;
                const url = `https://api.weather.gc.ca/collections/weather-alerts/items?bbox=${encodeURIComponent(bbox)}&f=json&limit=20`;
                log("DEBUG", `[Alerts/ECCC] URL: ${url}`);
                const data = await fetchSafeJson(url, MAX_ALERT_JSON_BYTES, "ECCC Alerts API");
                return { alert: parseEcccAlerts(data, lat, lon, nowMs) };
            });
            return checkExpiry(res?.alert || null);
        }

        if (source.id === "geosphere") {
            const cacheKey = `alerts:geosphere:${rLat},${rLon}`;
            const res = await getOrFetch(cacheKey, async () => {
                const url = `https://warnungen.zamg.at/wsapp/api/getWarningsForCoords?lon=${Number(lon).toFixed(4)}&lat=${Number(lat).toFixed(4)}&lang=en`;
                log("DEBUG", `[Alerts/GeoSphere] URL: ${url}`);
                const data = await fetchSafeJson(url, MAX_ALERT_JSON_BYTES, "GeoSphere Warnings API");
                return { alert: parseGeoSphereAlerts(data, nowMs) };
            });
            return checkExpiry(res?.alert || null);
        }

        if (source.id === "metno") {
            const cacheKey = `alerts:metno:${rLat},${rLon}`;
            const res = await getOrFetch(cacheKey, async () => {
                const url = `https://api.met.no/weatherapi/metalerts/2.0/current.json?lat=${Number(lat).toFixed(4)}&lon=${Number(lon).toFixed(4)}&lang=en`;
                log("DEBUG", `[Alerts/METNo] URL: ${url}`);
                const data = await fetchSafeJson(url, MAX_ALERT_JSON_BYTES, "MET Norway MetAlerts API");
                return { alert: parseMetNoAlerts(data, nowMs) };
            });
            return checkExpiry(res?.alert || null);
        }

        if (source.id === "smhi") {
            const feed = await getOrFetch("alerts:smhi:country", async () => {
                const url = "https://opendata-download-warnings.smhi.se/ibww/api/version/1/warning.json";
                log("DEBUG", `[Alerts/SMHI] URL: ${url}`);
                return fetchSafeJson(url, MAX_ALERT_JSON_BYTES, "SMHI Warnings API");
            });
            return parseSmhiAlerts(feed, lat, lon, nowMs);
        }

        if (source.id === "meteoalarm" && source.slug) {
            const entries = await getOrFetch(`alerts:ma:${source.slug}`, async () => {
                const url = `https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-${source.slug}`;
                log("DEBUG", `[Alerts/MeteoAlarm] URL: ${url}`);
                const xml = await fetchSafeText(url, MAX_ALERT_XML_BYTES, `MeteoAlarm (${source.slug})`);
                return parseMeteoAlarmAtomEntries(xml);
            });
            // If some entries in a mixed polygon/geocode feed lack polygons and no explicit alertRegion is set,
            // fall back lazily to 24h-cached Nominatim tokens so geocode-only alerts aren't missed.
            let regionTokens = [];
            if (!alertRegion && entries.some(e => e.polygons.length === 0)) {
                const nom = await resolveNominatimRegion(lat, lon, nowMs, metadataCache, log).catch(() => null);
                regionTokens = nom?.tokens || [];
            }
            return matchMeteoAlarmEntries(entries, lat, lon, nowMs, source.name, { alertRegion, regionTokens });
        }

        if (source.id === "meteoalarm-geo") {
            const nom = await resolveNominatimRegion(lat, lon, nowMs, metadataCache, log);
            if (!nom?.slug) return null;
            const entries = await getOrFetch(`alerts:ma:${nom.slug}`, async () => {
                const url = `https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-${nom.slug}`;
                log("DEBUG", `[Alerts/MeteoAlarm] URL: ${url}`);
                const xml = await fetchSafeText(url, MAX_ALERT_XML_BYTES, `MeteoAlarm (${nom.slug})`);
                return parseMeteoAlarmAtomEntries(xml);
            });
            return matchMeteoAlarmEntries(entries, lat, lon, nowMs, nom.sourceName || "MeteoAlarm", {
                alertRegion,
                regionTokens: nom.tokens || []
            });
        }

        if (source.id === "hko") {
            const data = await getOrFetch("alerts:hko:warnsum", async () => {
                const url = "https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=warnsum&lang=en";
                log("DEBUG", `[Alerts/HKO] URL: ${url}`);
                return fetchSafeJson(url, 256 * 1024, "HKO Warnings API");
            });
            return parseHkoAlerts(data, nowMs);
        }
    } catch (error) {
        const level = typeof error?.message === "string" && error.message.includes("status 404") ? "DEBUG" : "INFO";
        log(level, `[Alerts/${source.id}] Alert lookup failed (${error.message}).`);
        return null;
    }

    return null;
}

module.exports = {
    ALERTS_CACHE_TTL_MS,
    NOMINATIM_CACHE_TTL_MS,
    COUNTRY_CODE_TO_METEOALARM,
    resolveAlertSource,
    normalizeRegionName,
    extractNominatimRegionTokens,
    matchesAreaDesc,
    pointInRing,
    pointInGeoJsonGeometry,
    parseCapPolygon,
    parseNwsAlerts,
    parseEcccAlerts,
    parseGeoSphereAlerts,
    parseMetNoAlerts,
    parseSmhiAlerts,
    parseMeteoAlarmAtomEntries,
    matchMeteoAlarmEntries,
    parseHkoAlerts,
    resolveNominatimRegion,
    fetchExternalAlert
};
