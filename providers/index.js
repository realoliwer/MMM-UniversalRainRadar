"use strict";

const { isInsideBeneluxKnmi, isInsideCanada, isInsideUsConus } = require("./base.js");
const dwd = require("./dwd.js");
const geosphere = require("./geosphere.js");
const knmi = require("./knmi.js");
const metno = require("./metno.js");
const eccc = require("./eccc.js");
const iem = require("./iem.js");
const jma = require("./jma.js");
const librewxr = require("./librewxr.js");
const metnoGlobal = require("./metnoGlobal.js");

const providerRegistry = new Map();

function registerProvider(provider) {
    if (!provider || typeof provider.id !== "string" || typeof provider.fetchData !== "function") {
        throw new Error("Invalid provider definition");
    }
    providerRegistry.set(provider.id.toLowerCase(), provider);
}

for (const p of [knmi, geosphere, dwd, metno, eccc, iem, jma, librewxr, metnoGlobal]) {
    registerProvider(p);
}

function getProvider(id) {
    if (typeof id !== "string") return null;
    return providerRegistry.get(id.trim().toLowerCase()) || null;
}

function listProviders() {
    return [...providerRegistry.values()].map(p => ({
        id: p.id,
        name: p.name,
        renderMode: p.renderMode,
        supportsForecast: Boolean(p.supportsForecast),
        supportsAlerts: Boolean(p.supportsAlerts),
        nativePrecipitationData: Boolean(p.nativePrecipitationData),
        maxZoom: p.maxZoom
    }));
}

/**
 * Resolves the active provider for a given config & coordinate pair.
 * Supports explicit user override (`provider: "<id>"`) and automatic geo-routing (`provider: "auto"`).
 */
function resolveProvider(config, lat, lon) {
    const requested = typeof config?.provider === "string"
        ? config.provider.trim().toLowerCase()
        : "auto";

    if (requested && requested !== "auto") {
        const chosen = getProvider(requested);
        if (!chosen) {
            return {
                provider: null,
                fallbackProvider: null,
                errorCode: "INVALID_PROVIDER",
                requestedId: requested
            };
        }
        if (!chosen.isAvailable(lat, lon)) {
            return {
                provider: chosen,
                fallbackProvider: null,
                errorCode: "OUT_OF_COVERAGE",
                requestedId: requested
            };
        }
        return {
            provider: chosen,
            fallbackProvider: null,
            errorCode: null,
            requestedId: requested
        };
    }

    // Automatic Geo-Routing priority (all forecast-capable, zero past-only!)
    if (isInsideBeneluxKnmi(lat, lon) && knmi.isAvailable(lat, lon)) {
        return { provider: knmi, fallbackProvider: dwd.isAvailable(lat, lon) ? dwd : librewxr, errorCode: null, requestedId: "auto" };
    }
    if (metno.isAutoRouteNordics(lat, lon)) {
        return { provider: metno, fallbackProvider: dwd.isAvailable(lat, lon) ? dwd : librewxr, errorCode: null, requestedId: "auto" };
    }
    if (geosphere.isAutoRouteAlpine(lat, lon)) {
        return { provider: geosphere, fallbackProvider: dwd.isAvailable(lat, lon) ? dwd : librewxr, errorCode: null, requestedId: "auto" };
    }
    if (dwd.isAutoRouteDwd(lat, lon)) {
        return { provider: dwd, fallbackProvider: geosphere.isAvailable(lat, lon) ? geosphere : librewxr, errorCode: null, requestedId: "auto" };
    }
    if (isInsideCanada(lat, lon) && eccc.isAvailable(lat, lon)) {
        return { provider: eccc, fallbackProvider: librewxr, errorCode: null, requestedId: "auto" };
    }
    // In US CONUS, route auto to LibreWXR (seamless NOAA NEXRAD mosaic + smooth dBZ radar extrapolation
    // with zero NOW-frame discontinuity) backed by institutional IEM NEXRAD+HRRR as fallback/manual option.
    if (isInsideUsConus(lat, lon) && iem.isAvailable(lat, lon)) {
        return { provider: librewxr, fallbackProvider: iem, errorCode: null, requestedId: "auto" };
    }
    if (jma.isAutoRouteJapan(lat, lon)) {
        return { provider: jma, fallbackProvider: librewxr, errorCode: null, requestedId: "auto" };
    }
    return { provider: librewxr, fallbackProvider: metnoGlobal, errorCode: null, requestedId: "auto" };
}

function getProviderPublicMeta(provider, usesOpenMeteo, hasExternalAlerts = false, overrides = null) {
    if (!provider) return null;
    return {
        id: provider.id,
        name: overrides?.name || provider.name,
        attribution: overrides?.attribution || provider.attribution,
        attributionUrl: overrides?.attributionUrl || provider.attributionUrl || null,
        renderMode: provider.renderMode,
        supportsForecast: Boolean(provider.supportsForecast),
        supportsAlerts: Boolean(provider.supportsAlerts || hasExternalAlerts),
        usesOpenMeteo: Boolean(usesOpenMeteo),
        maxZoom: provider.maxZoom || 18,
        legendGradient: provider.legendGradient || null
    };
}

module.exports = {
    registerProvider,
    getProvider,
    listProviders,
    resolveProvider,
    getProviderPublicMeta
};
