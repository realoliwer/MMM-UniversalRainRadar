"use strict";

const {
    createRateLimiter,
    fetchSafeJson,
    fetchSafeText,
    fetchWithMetaCache,
    inBox,
    isInsideCanada,
    isInsideUsAlertCoverage,
    isInsideAustria,
    isInsideSwitzerland,
    isInsideNetherlands,
    isInsideUnitedKingdom,
    isInsideNorway,
    isInsideSweden,
    isInsideGermanyCore,
    isInsideMeteoAlarmEuropeEnvelope,
    pointInRing,
    pointInGeoJsonGeometry,
    parseCapPolygon,
    ALERT_SEVERITY_RANK,
    MAX_ALERT_LEAD_MS,
    cleanAlertText,
    rankAndDedupeAlerts
} = require("./base.js");

const ALERTS_CACHE_TTL_MS = 10 * 60 * 1000;
const ALERTS_ERROR_COOLDOWN_MS = 2 * 60 * 1000;
const ALERT_TIMEOUT_MS = 6000;
const NOMINATIM_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ALERT_JSON_BYTES = 2 * 1024 * 1024;
const MAX_ALERT_XML_BYTES = 1024 * 1024;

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

const REGION_STOP_WORDS = new Set([
    "france", "spain", "espana", "italy", "italia", "poland", "polska", "belgium", "belgie", "belgique",
    "finland", "suomi", "denmark", "danmark", "ireland", "eire", "portugal", "greece", "ellada",
    "czechia", "slovakia", "croatia", "hrvatska", "hungary", "romania", "bulgaria", "lithuania",
    "serbia", "srbija", "switzerland", "netherlands", "nederland", "slovenia", "estonia", "latvia",
    "iceland", "ukraine", "israel", "metropolitan", "mainland", "region", "province", "county",
    "municipality", "district", "department", "voivodeship", "community", "comunidad", "capital",
    "north", "south", "east", "west", "central", "coastal", "zone", "area", "island", "islands"
]);

// Compact data-driven routing rules for official keyless alert feeds (Germany stays null -> handled natively by DWD)
const ALERT_SOURCE_RULES = [
    { match: isInsideUsAlertCoverage, source: { id: "nws", name: "NOAA/NWS" } },
    { match: isInsideCanada, source: { id: "eccc", name: "ECCC" } },
    { match: isInsideAustria, source: { id: "geosphere", name: "GeoSphere Austria" } },
    { match: isInsideSwitzerland, source: { id: "meteoalarm", slug: "switzerland", name: "MeteoAlarm / MeteoSwiss" } },
    { match: isInsideNetherlands, source: { id: "meteoalarm", slug: "netherlands", name: "MeteoAlarm / KNMI" } },
    { match: isInsideUnitedKingdom, source: { id: "meteoalarm", slug: "united-kingdom", name: "MeteoAlarm / Met Office" } },
    { match: isInsideNorway, source: { id: "metno", name: "MET Norway" } },
    { match: isInsideSweden, source: { id: "smhi", name: "SMHI" } },
    { match: (lat, lon) => inBox(lat, lon, 45.42, 46.88, 13.38, 16.61) && !(lon > 15.65 && lat < 46.15) && !(lon < 13.85 && lat < 45.75), source: { id: "meteoalarm", slug: "slovenia", name: "MeteoAlarm / ARSO" } },
    { match: (lat, lon) => inBox(lat, lon, 57.5, 59.7, 21.7, 28.2), source: { id: "meteoalarm", slug: "estonia", name: "MeteoAlarm / Estonia" } },
    { match: (lat, lon) => inBox(lat, lon, 55.67, 57.5, 20.95, 28.24) && !(lat < 56.4 && lon < 25.0), source: { id: "meteoalarm", slug: "latvia", name: "MeteoAlarm / LVĢMC" } },
    { match: (lat, lon) => inBox(lat, lon, 63.3, 66.6, -24.6, -13.4), source: { id: "meteoalarm", slug: "iceland", name: "MeteoAlarm / IMO" } },
    { match: (lat, lon) => inBox(lat, lon, 44.38, 52.38, 22.14, 40.23) && !(lat < 47.9 && lon < 28.2) && !(lat < 48.4 && lon < 29.5) && !(lat > 49.0 && lon < 23.85), source: { id: "meteoalarm", slug: "ukraine", name: "MeteoAlarm / Ukraine" } },
    { match: (lat, lon) => inBox(lat, lon, 22.15, 22.56, 113.83, 114.42), source: { id: "hko", name: "HKO" } },
    { match: isInsideGermanyCore, source: null },
    { match: isInsideMeteoAlarmEuropeEnvelope, source: { id: "meteoalarm-geo", name: "MeteoAlarm" } }
];

const IGNORED_NWS_EVENTS_RE = /\b(rip current|beach hazards?|small craft|marine weather statement|air quality|air stagnation|hydrologic outlook|child abduction|amber alert|test message)\b/i;

function resolveAlertSource(lat, lon) {
    for (const rule of ALERT_SOURCE_RULES) {
        if (rule.match(lat, lon)) return rule.source;
    }
    return null;
}

function titleCaseIfLower(text) {
    return text && text === text.toLowerCase()
        ? text.replace(/(^|\s)\S/g, (ch) => ch.toUpperCase())
        : (text || "");
}

function normalizeSeverity(raw) {
    const s = String(raw || "").trim().toLowerCase();
    if (s === "extreme" || s === "red" || s === "4" || s.includes("red") || s.includes("extreme")) return "extreme";
    if (s === "severe" || s === "orange" || s === "amber" || s === "3" || s.includes("orange") || s.includes("severe")) return "severe";
    if (s === "moderate" || s === "yellow" || s === "2" || s.includes("yellow") || s.includes("moderate")) return "moderate";
    return "minor";
}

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

function stripAdminDecorations(normalized) {
    if (!normalized) return "";
    return normalized
        .replace(/\b(community of|comunidad de|comunidade de|comunitat de|province of|provincia de|provincia di|region of|region de|regione|municipality of|municipality|voivodeship|wojewodztwo|departement de|departement|sub region|metropolitan|capital region of|capital region|city of|county|kraj|okres|zupanija)\b/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function extractNominatimRegionTokens(address) {
    if (!address || typeof address !== "object") return [];
    const fields = [address.city, address.town, address.municipality, address.county, address.province, address.state_district, address.state, address.region];
    const tokens = new Set();
    for (const raw of fields) {
        if (typeof raw !== "string" || !raw.trim()) continue;
        const norm = normalizeRegionName(raw);
        if (norm.length >= 4 && !REGION_STOP_WORDS.has(norm)) tokens.add(norm);
        const stripped = stripAdminDecorations(norm);
        if (stripped.length >= 4 && !REGION_STOP_WORDS.has(stripped)) tokens.add(stripped);
    }
    return [...tokens];
}

function matchesAreaDesc(areaDesc, rawQuery, { strict = false } = {}) {
    if (typeof areaDesc !== "string" || !areaDesc.trim()) return false;
    const normQuery = normalizeRegionName(rawQuery);
    const strippedQuery = stripAdminDecorations(normQuery);
    const queries = new Set();
    if (normQuery.length >= (strict ? 2 : 4)) queries.add(normQuery);
    if (strippedQuery.length >= (strict ? 3 : 4)) queries.add(strippedQuery);
    if (queries.size === 0) return false;

    const segments = areaDesc.split(/[,;|/]+/).map(normalizeRegionName).filter(Boolean);
    for (const q of queries) {
        if (!strict && REGION_STOP_WORDS.has(q)) continue;
        for (const seg of segments) {
            if (seg === q) return true;
            if (q.length >= (strict ? 3 : 5) && ` ${seg} `.includes(` ${q} `)) return true;
        }
    }
    return false;
}

function isWithinActiveWindow(onsetMs, endMs, nowMs) {
    if (Number.isFinite(endMs) && endMs <= nowMs) return false;
    if (Number.isFinite(onsetMs) && onsetMs > nowMs + MAX_ALERT_LEAD_MS) return false;
    return true;
}

function parseNwsAlerts(data, nowMs) {
    const active = [];
    for (const feat of (Array.isArray(data?.features) ? data.features : [])) {
        const props = feat?.properties;
        if (!props || typeof props !== "object") continue;
        if (typeof props.status === "string" && props.status.toLowerCase() !== "actual") continue;
        if (typeof props.messageType === "string" && props.messageType.toLowerCase() === "cancel") continue;
        const endIso = props.ends || props.expires || null;
        const onsetMs = props.onset ? Date.parse(props.onset) : nowMs;
        if (!isWithinActiveWindow(onsetMs, endIso ? Date.parse(endIso) : NaN, nowMs)) continue;

        const event = cleanAlertText(props.event);
        if (!event || IGNORED_NWS_EVENTS_RE.test(event)) continue;
        const severity = normalizeSeverity(props.severity);
        active.push({
            severity, rank: ALERT_SEVERITY_RANK[severity] || 1,
            onsetMs: Number.isFinite(onsetMs) ? onsetMs : nowMs,
            eventEn: event, eventDe: event, source: "NOAA/NWS",
            onset: typeof props.onset === "string" ? props.onset : null,
            expires: typeof endIso === "string" ? endIso : null
        });
    }
    return rankAndDedupeAlerts(active);
}

function parseEcccAlerts(data, lat, lon, nowMs) {
    const active = [];
    for (const feat of (Array.isArray(data?.features) ? data.features : [])) {
        const props = feat?.properties;
        if (!props || typeof props !== "object") continue;
        if (typeof props.status_en === "string" && props.status_en.toLowerCase() === "ended") continue;
        const endIso = props.event_end_datetime || props.expiration_datetime || null;
        const onsetIso = props.validity_datetime || props.publication_datetime || null;
        const onsetMs = onsetIso ? Date.parse(onsetIso) : nowMs;
        if (!isWithinActiveWindow(onsetMs, endIso ? Date.parse(endIso) : NaN, nowMs)) continue;
        if (feat.geometry && !pointInGeoJsonGeometry(lon, lat, feat.geometry)) continue;

        const eventEn = titleCaseIfLower(cleanAlertText(props.alert_name_en || props.alert_short_name_en || ""));
        const eventFr = titleCaseIfLower(cleanAlertText(props.alert_name_fr || props.alert_short_name_fr || ""));
        if (!eventEn && !eventFr) continue;

        const alertType = String(props.alert_type || "").toLowerCase();
        const severity = props.risk_colour_en
            ? normalizeSeverity(props.risk_colour_en)
            : (alertType === "warning" ? "severe" : (alertType === "watch" ? "moderate" : "minor"));
        active.push({
            severity, rank: ALERT_SEVERITY_RANK[severity] || 1,
            onsetMs: Number.isFinite(onsetMs) ? onsetMs : nowMs,
            eventEn: eventEn || eventFr, eventDe: eventEn || eventFr,
            eventByLang: { en: eventEn || eventFr, fr: eventFr || eventEn },
            source: "ECCC",
            onset: typeof onsetIso === "string" ? onsetIso : null,
            expires: typeof endIso === "string" ? endIso : null
        });
    }
    return rankAndDedupeAlerts(active);
}

function parseGeoSphereAlerts(data, nowMs) {
    const active = [];
    for (const item of (Array.isArray(data?.properties?.warnings) ? data.properties.warnings : [])) {
        const props = item?.properties || item;
        if (!props || typeof props !== "object") continue;
        const raw = props.rawinfo || {};
        const startSec = Number(raw.start), endSec = Number(raw.end);
        const onsetMs = Number.isFinite(startSec) && startSec > 0 ? startSec * 1000 : nowMs;
        const endMs = Number.isFinite(endSec) && endSec > 0 ? endSec * 1000 : NaN;
        if (!isWithinActiveWindow(onsetMs, endMs, nowMs)) continue;

        const wlevel = Number(raw.wlevel ?? props.warnstufeid);
        if (!Number.isFinite(wlevel) || wlevel <= 0) continue;
        const labels = GEOSPHERE_WTYPE_LABELS[Number(raw.wtype ?? props.warntypid)] || null;
        const fallbackTitle = cleanAlertText(props.name || props.text || "");
        const eventDe = labels?.de || fallbackTitle;
        const eventEn = labels?.en || fallbackTitle;
        if (!eventDe && !eventEn) continue;

        const severity = wlevel >= 3 ? "extreme" : (wlevel === 2 ? "severe" : "moderate");
        active.push({
            severity, rank: ALERT_SEVERITY_RANK[severity] || 1, onsetMs,
            eventDe, eventEn, source: "GeoSphere Austria",
            onset: Number.isFinite(onsetMs) ? new Date(onsetMs).toISOString() : null,
            expires: Number.isFinite(endMs) ? new Date(endMs).toISOString() : null
        });
    }
    return rankAndDedupeAlerts(active);
}

function parseMetNoAlerts(data, nowMs) {
    const active = [];
    for (const feat of (Array.isArray(data?.features) ? data.features : [])) {
        const props = feat?.properties;
        if (!props || typeof props !== "object") continue;
        if (typeof props.status === "string" && props.status.toLowerCase() !== "actual") continue;
        const [onsetIso = null, endIso = null] = Array.isArray(feat?.when?.interval) ? feat.when.interval : [];
        const onsetMs = typeof onsetIso === "string" ? Date.parse(onsetIso) : nowMs;
        if (!isWithinActiveWindow(onsetMs, typeof endIso === "string" ? Date.parse(endIso) : NaN, nowMs)) continue;

        const awarenessRaw = String(props.awareness_level || "").toLowerCase();
        if (awarenessRaw.startsWith("1;") || awarenessRaw.includes("green")) continue;
        const eventLabel = titleCaseIfLower(cleanAlertText(props.eventAwarenessName || props.event || ""));
        if (!eventLabel) continue;
        const severity = normalizeSeverity(awarenessRaw || props.severity);
        active.push({
            severity, rank: ALERT_SEVERITY_RANK[severity] || 1,
            onsetMs: Number.isFinite(onsetMs) ? onsetMs : nowMs,
            eventEn: eventLabel, eventDe: eventLabel, source: "MET Norway",
            onset: typeof onsetIso === "string" ? onsetIso : null,
            expires: typeof endIso === "string" ? endIso : null
        });
    }
    return rankAndDedupeAlerts(active);
}

function parseSmhiAlerts(data, lat, lon, nowMs) {
    const active = [];
    for (const warning of (Array.isArray(data) ? data : [])) {
        if (!warning || typeof warning !== "object") continue;
        for (const area of (Array.isArray(warning.warningAreas) ? warning.warningAreas : [])) {
            if (!area || typeof area !== "object") continue;
            const levelCode = String(area?.warningLevel?.code || "").toUpperCase();
            if (!levelCode || levelCode === "MESSAGE") continue;
            const endIso = area.approximateEnd || null;
            const onsetIso = area.approximateStart || area.published || null;
            const onsetMs = onsetIso ? Date.parse(onsetIso) : nowMs;
            if (!isWithinActiveWindow(onsetMs, endIso ? Date.parse(endIso) : NaN, nowMs)) continue;
            if (!pointInGeoJsonGeometry(lon, lat, area?.area?.geometry)) continue;

            const eventEn = cleanAlertText(warning?.event?.en || area?.eventDescription?.en || "");
            const eventSv = cleanAlertText(warning?.event?.sv || area?.eventDescription?.sv || "");
            if (!eventEn && !eventSv) continue;
            const severity = normalizeSeverity(levelCode);
            active.push({
                severity, rank: ALERT_SEVERITY_RANK[severity] || 1,
                onsetMs: Number.isFinite(onsetMs) ? onsetMs : nowMs,
                eventEn: eventEn || eventSv, eventDe: eventEn || eventSv,
                eventByLang: { en: eventEn || eventSv, sv: eventSv || eventEn },
                source: "SMHI",
                onset: typeof onsetIso === "string" ? onsetIso : null,
                expires: typeof endIso === "string" ? endIso : null
            });
        }
    }
    return rankAndDedupeAlerts(active);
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
        if (tagVal(block, "cap:message_type").toLowerCase() === "cancel") continue;

        const polygons = [];
        for (const pMatch of block.matchAll(/<cap:polygon\b[^>]*>([\s\S]*?)<\/cap:polygon>/gi)) {
            const ring = parseCapPolygon(pMatch[1]);
            if (ring.length >= 3) polygons.push(ring);
        }
        const geocodes = [];
        for (const gMatch of block.matchAll(/<cap:geocode\b[^>]*>([\s\S]*?)<\/cap:geocode>/gi)) {
            const valMatch = gMatch[1].match(/<value\b[^>]*>([\s\S]*?)<\/value>/i);
            const val = valMatch ? cleanAlertText(valMatch[1], 32).toUpperCase() : "";
            if (val) geocodes.push(val);
        }

        const areaDesc = tagVal(block, "cap:areaDesc", 512);
        if (polygons.length === 0 && geocodes.length === 0 && !areaDesc) continue;

        const event = cleanAlertText(tagVal(block, "cap:event") || tagVal(block, "title"), 64);
        if (!event || /\b(green|no particular awareness|no warnings?)\b/i.test(event)) continue;
        const rawSev = tagVal(block, "cap:severity");
        if (/^(?:none|unknown)$/i.test(rawSev)) continue;
        const severity = normalizeSeverity(rawSev || event);
        entries.push({
            event, severity, rank: ALERT_SEVERITY_RANK[severity] || 1,
            onset: tagVal(block, "cap:onset") || tagVal(block, "cap:sent") || null,
            expires: tagVal(block, "cap:expires") || null,
            polygons, geocodes, areaDesc
        });
    }
    return entries;
}

function matchMeteoAlarmEntries(entries, lat, lon, nowMs, sourceName = "MeteoAlarm", { alertRegion = null, regionTokens = [] } = {}) {
    if (!Array.isArray(entries) || entries.length === 0) return null;
    const explicitRegion = typeof alertRegion === "string" ? cleanAlertText(alertRegion, 64) : "";
    const explicitUpper = explicitRegion.toUpperCase();
    const active = [];

    for (const item of entries) {
        const onsetMs = item.onset ? Date.parse(item.onset) : nowMs;
        if (!isWithinActiveWindow(onsetMs, item.expires ? Date.parse(item.expires) : NaN, nowMs)) continue;

        let matched = false;
        if (explicitRegion) {
            matched = (Array.isArray(item.geocodes) && item.geocodes.includes(explicitUpper))
                || matchesAreaDesc(item.areaDesc || "", explicitRegion, { strict: true });
        } else if (Array.isArray(item.polygons) && item.polygons.length > 0) {
            matched = item.polygons.some(ring => pointInRing(lon, lat, ring));
        } else if (Array.isArray(regionTokens) && regionTokens.length > 0) {
            matched = regionTokens.some(tok => matchesAreaDesc(item.areaDesc || "", tok, { strict: false }));
        }
        if (!matched) continue;

        active.push({
            severity: item.severity, rank: item.rank,
            onsetMs: Number.isFinite(onsetMs) ? onsetMs : nowMs,
            eventEn: item.event, eventDe: item.event, source: sourceName,
            onset: item.onset, expires: item.expires
        });
    }
    return rankAndDedupeAlerts(active);
}

function parseHkoAlerts(data, nowMs) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const active = [];
    for (const item of Object.values(data)) {
        if (!item || typeof item !== "object" || String(item.actionCode || "").toUpperCase() === "CANCEL") continue;
        const name = cleanAlertText(item.type ? `${item.type} (${item.name || ""})` : (item.name || ""));
        if (!name) continue;
        const sig = `${item.code || ""} ${item.type || ""}`.toUpperCase();
        const severity = (sig.includes("WRAINB") || sig.includes("BLACK") || /\b(?:TC|T)(?:8|9|10)\b/.test(sig) || /NO\.\s*(?:8|9|10)\b/.test(sig))
            ? "extreme"
            : ((sig.includes("WRAINR") || sig.includes("RED") || /\b(?:TC|T)3\b/.test(sig) || /NO\.\s*3\b/.test(sig))
                ? "severe"
                : ((sig.includes("WTS") || sig.includes("WFIREY")) ? "minor" : "moderate"));
        const onsetMs = item.issueTime ? Date.parse(item.issueTime) : nowMs;
        active.push({
            severity, rank: ALERT_SEVERITY_RANK[severity] || 1,
            onsetMs: Number.isFinite(onsetMs) ? onsetMs : nowMs,
            eventEn: name, eventDe: name, source: "HKO",
            onset: typeof item.issueTime === "string" ? item.issueTime : null,
            expires: null
        });
    }
    return rankAndDedupeAlerts(active);
}

async function resolveNominatimRegion(lat, lon, nowMs, metadataCache, log) {
    const rLat = (Math.round(Number(lat) * 50) / 50).toFixed(2);
    const rLon = (Math.round(Number(lon) * 50) / 50).toFixed(2);
    return fetchWithMetaCache(metadataCache, `alerts:nominatim:${rLat},${rLon}`, NOMINATIM_CACHE_TTL_MS, async () => {
        const url = `https://nominatim.openstreetmap.org/reverse?lat=${Number(lat).toFixed(4)}&lon=${Number(lon).toFixed(4)}&format=jsonv2&zoom=10&addressdetails=1`;
        log("DEBUG", `[Alerts/Nominatim] Resolving region once (24h cache): ${url}`);
        const data = await nominatimLimiter(() => fetchSafeJson(url, 64 * 1024, "OSM Nominatim Reverse", ALERT_TIMEOUT_MS));
        const addr = data?.address || {};
        const cc = typeof addr.country_code === "string" ? addr.country_code.trim().toLowerCase() : "";
        const maInfo = Object.prototype.hasOwnProperty.call(COUNTRY_CODE_TO_METEOALARM, cc) ? COUNTRY_CODE_TO_METEOALARM[cc] : null;
        return {
            countryCode: cc,
            slug: maInfo ? maInfo.slug : null,
            sourceName: maInfo ? maInfo.name : null,
            tokens: extractNominatimRegionTokens(addr)
        };
    }, nowMs);
}

async function fetchExternalAlert(lat, lon, nowMs, { metadataCache = null, alertRegion = null, log = () => {} } = {}) {
    const source = resolveAlertSource(lat, lon);
    if (!source) return null;

    const rLat = (Math.round(Number(lat) * 50) / 50).toFixed(2);
    const rLon = (Math.round(Number(lon) * 50) / 50).toFixed(2);
    const cachedFetch = async (key, fn) => {
        const res = await fetchWithMetaCache(
            metadataCache,
            key,
            (val) => (val?.__alertFailed ? ALERTS_ERROR_COOLDOWN_MS : ALERTS_CACHE_TTL_MS),
            async () => {
                try {
                    return await fn();
                } catch (error) {
                    const level = typeof error?.message === "string" && error.message.includes("status 404") ? "DEBUG" : "INFO";
                    log(level, `[Alerts/${source.id}] Alert lookup failed (${error.message}).`);
                    return { __alertFailed: true };
                }
            },
            nowMs
        );
        return res?.__alertFailed ? null : res;
    };

    try {
        if (source.id === "nws") {
            const data = await cachedFetch(`alerts:nws:${rLat},${rLon}`, () => {
                const url = `https://api.weather.gov/alerts/active?point=${Number(lat).toFixed(4)},${Number(lon).toFixed(4)}`;
                log("DEBUG", `[Alerts/NWS] URL: ${url}`);
                return fetchSafeJson(url, MAX_ALERT_JSON_BYTES, "NOAA/NWS Alerts API", ALERT_TIMEOUT_MS);
            });
            return data ? parseNwsAlerts(data, nowMs) : null;
        }
        if (source.id === "eccc") {
            const data = await cachedFetch(`alerts:eccc:${rLat},${rLon}`, () => {
                const d = 0.02;
                const bbox = `${(lon - d).toFixed(4)},${(lat - d).toFixed(4)},${(lon + d).toFixed(4)},${(lat + d).toFixed(4)}`;
                const url = `https://api.weather.gc.ca/collections/weather-alerts/items?bbox=${encodeURIComponent(bbox)}&f=json&limit=20`;
                log("DEBUG", `[Alerts/ECCC] URL: ${url}`);
                return fetchSafeJson(url, MAX_ALERT_JSON_BYTES, "ECCC Alerts API", ALERT_TIMEOUT_MS);
            });
            return data ? parseEcccAlerts(data, lat, lon, nowMs) : null;
        }
        if (source.id === "geosphere") {
            const data = await cachedFetch(`alerts:geosphere:${rLat},${rLon}`, () => {
                const url = `https://warnungen.zamg.at/wsapp/api/getWarningsForCoords?lon=${Number(lon).toFixed(4)}&lat=${Number(lat).toFixed(4)}&lang=en`;
                log("DEBUG", `[Alerts/GeoSphere] URL: ${url}`);
                return fetchSafeJson(url, MAX_ALERT_JSON_BYTES, "GeoSphere Warnings API", ALERT_TIMEOUT_MS);
            });
            return data ? parseGeoSphereAlerts(data, nowMs) : null;
        }
        if (source.id === "metno") {
            const data = await cachedFetch(`alerts:metno:${rLat},${rLon}`, () => {
                const url = `https://api.met.no/weatherapi/metalerts/2.0/current.json?lat=${Number(lat).toFixed(4)}&lon=${Number(lon).toFixed(4)}&lang=en`;
                log("DEBUG", `[Alerts/METNo] URL: ${url}`);
                return fetchSafeJson(url, MAX_ALERT_JSON_BYTES, "MET Norway MetAlerts API", ALERT_TIMEOUT_MS);
            });
            return data ? parseMetNoAlerts(data, nowMs) : null;
        }
        if (source.id === "smhi") {
            const feed = await cachedFetch("alerts:smhi:country", () => {
                const url = "https://opendata-download-warnings.smhi.se/ibww/api/version/1/warning.json";
                log("DEBUG", `[Alerts/SMHI] URL: ${url}`);
                return fetchSafeJson(url, MAX_ALERT_JSON_BYTES, "SMHI Warnings API", ALERT_TIMEOUT_MS);
            });
            return feed ? parseSmhiAlerts(feed, lat, lon, nowMs) : null;
        }
        if (source.id === "meteoalarm" && source.slug) {
            const entries = await cachedFetch(`alerts:ma:${source.slug}`, async () => {
                const url = `https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-${source.slug}`;
                log("DEBUG", `[Alerts/MeteoAlarm] URL: ${url}`);
                return parseMeteoAlarmAtomEntries(await fetchSafeText(url, MAX_ALERT_XML_BYTES, `MeteoAlarm (${source.slug})`, ALERT_TIMEOUT_MS));
            });
            if (!Array.isArray(entries)) return null;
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
            const entries = await cachedFetch(`alerts:ma:${nom.slug}`, async () => {
                const url = `https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-${nom.slug}`;
                log("DEBUG", `[Alerts/MeteoAlarm] URL: ${url}`);
                return parseMeteoAlarmAtomEntries(await fetchSafeText(url, MAX_ALERT_XML_BYTES, `MeteoAlarm (${nom.slug})`, ALERT_TIMEOUT_MS));
            });
            if (!Array.isArray(entries)) return null;
            return matchMeteoAlarmEntries(entries, lat, lon, nowMs, nom.sourceName || "MeteoAlarm", {
                alertRegion, regionTokens: nom.tokens || []
            });
        }
        if (source.id === "hko") {
            const data = await cachedFetch("alerts:hko:warnsum", () => {
                const url = "https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=warnsum&lang=en";
                log("DEBUG", `[Alerts/HKO] URL: ${url}`);
                return fetchSafeJson(url, 256 * 1024, "HKO Warnings API", ALERT_TIMEOUT_MS);
            });
            return data ? parseHkoAlerts(data, nowMs) : null;
        }
    } catch (error) {
        const level = typeof error?.message === "string" && error.message.includes("status 404") ? "DEBUG" : "INFO";
        log(level, `[Alerts/${source.id}] Alert lookup failed (${error.message}).`);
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
    fetchExternalAlert
};
