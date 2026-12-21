# Adding New Providers

`MMM-UniversalRainRadar` is designed so new regional or global radar providers can be plugged into `providers/` without modifying the frontend module or core animation loop.

---

## 1. Provider Contract

Create a new CommonJS file under `providers/<id>.js` exporting:

```js
module.exports = {
    id: "example",                     // Lowercase unique identifier
    name: "Example Met Service",       // Human-readable name
    attribution: "Example Met",        // Short attribution string shown on the map
    attributionUrl: "https://...",     // Documentation / agency URL
    renderMode: "wms",                 // "grid" | "wms" | "tiles"
    tilePixelMode: "rgba",             // Optional for "tiles": "rgba" | "yr-chroma"
    supportsForecast: true,            // Must be true for forecast-capable providers
    supportsAlerts: false,             // True only if provider returns activeAlert objects
    nativePrecipitationData: false,    // True only if provider supplies raw mm/h analysis + timeline
    maxZoom: 18,                       // Native tile maxZoom (tiles upscale cleanly above this)
    legendGradient: {
        dark: "linear-gradient(to right, #00e5ff, #00ff55, #ffee00, #ff8800, #ff1744)",
        light: "linear-gradient(to right, #0077ff, #00b844, #e6b800, #f06400, #d50032)"
    },

    isAvailable(lat, lon) {
        return lat >= 40 && lat <= 55 && lon >= -5 && lon <= 10;
    },

    async fetchData({ lat, lon, config, nowMs, viewport, precipType, frameCache, metadataCache, log }) {
        // Fetch & cache PNGs via providers/base.js helpers:
        //   fetchSafeJson / fetchSafeText / fetchCachedImageUrl / createRateLimiter
        // Return either:
        //   { renderMode: "wms", bbox3857: viewport.bbox3857, frames: [{ timestamp, mins, frameUrl }] }
        // or:
        //   { renderMode: "tiles", tilePixelMode: "rgba", tileZoom, maxZoom, frames: [{ timestamp, mins, tiles: [{ z, x, y, tx, url }] }] }
    }
};
```

---

## 2. Registering the Provider

1. Import and register your provider in `providers/index.js`:
   ```js
   const example = require("./example.js");
   // Add to registerProvider(...) loop and optionally to resolveProvider() auto-routing.
   ```
2. Add the provider ID to `properties.provider.enum` in `config.schema.json`.
3. Add unit tests in `tests/providers.test.js` covering:
   - `isAvailable(lat, lon)` boundaries
   - `fetchData(...)` happy path, caching, and error handling
   - Auto-routing & manual override behavior
4. Document coverage, forecast horizon, attribution, and rate limits in `wiki/Providers-and-Coverage.md` and `README.md`.

---

## 3. Security & Performance Checklist

- **Always use `providers/base.js` helpers** (`fetchSafeJson`, `fetchSafeText`, `fetchCachedImageUrl`) so every request automatically enforces:
  - `redirect: "error"` (SSRF protection)
  - 15-second `AbortSignal.timeout`
  - Descriptive `User-Agent` header
  - Streaming byte limits & PNG/WebP signature verification
- **Never pass external image URLs directly to the browser** — always store fetched buffers in `frameCache` so the frontend loads only token-validated `/MMM-UniversalRainRadar/frame/:token` URLs.
- **Respect upstream rate limits** using `createRateLimiter(minIntervalMs)` and cap frame counts sensibly for cold-start responsiveness.
