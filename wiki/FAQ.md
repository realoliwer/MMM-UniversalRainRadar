# FAQ & Troubleshooting

## Frequently Asked Questions

### 1. What does Open-Meteo do, and why is it combined with some radar providers?
**Open-Meteo does not provide radar map images.** It provides free, keyless, global **numerical weather data (JSON)** at your exact GPS coordinates (`minutely_15` precipitation, rain, snowfall, and WMO weather codes, with `hourly` fallback).

Here is why it is paired with all non-DWD providers:
- **DWD / Bright Sky** returns raw numeric 1×1 km precipitation grids (`mm/h` per pixel) plus `/weather` and `/alerts`, so everything can be calculated directly from DWD data.
- **Image/WMS/Tile & hybrid grid providers** (`geosphere`, `knmi`, `metno`, `eccc`, `iem`, `jma`, `librewxr`, `metno-global`) are paired with Open-Meteo so point-level `mm/h` analysis, rain/snow/sleet/hail detection, smart Auto-Hide, and footer sparklines work consistently worldwide.
- Pairing them with Open-Meteo unlocks all smart features **worldwide**:
  1. **Smart Auto-Hide (`alwaysVisible: false`) & Radar-First Optimization:** Checks Open-Meteo first (~1 KB JSON) when hidden so dry periods download **zero radar map images**. Conversely, when `alwaysVisible: true` on live-analysis providers (`geosphere`, `metno`, US `librewxr`+HRRR), dry polls skip Open-Meteo completely to minimize API traffic.
  2. **Radar-Aligned Intensity Sparkline:** Bar heights in the footer automatically match your active radar's forecast horizon and step cadence (e.g., 1h for global LibreWXR/JMA, 72m for ECCC, 2h for DWD/GeoSphere/KNMI/MET Norway/US LibreWXR+HRRR/IEM).
  3. **Precipitation Countdown:** Exact start time and duration (e.g., `Rain in ~15 Min (~45 Min)`).
  4. **Precipitation Type:** Distinguishes Rain, Snow, Sleet, and Hail (and even switches ECCC to its snow radar layer automatically).
  5. **`displayMode: "chartOnly"`:** Renders a lightweight 2-hour chart card anywhere on Earth without downloading any map tiles.

---

### 2. Why are RainViewer and FMI not used as defaults?
`MMM-UniversalRainRadar` enforces a **no past-only policy** — every default provider must display animated **future precipitation forecasts** on the map:
- **RainViewer's free public API** removed `radar.nowcast` in January 2026 and restricted free tiles to zoom 7 (past-only). **LibreWXR** provides a free, keyless, RainViewer-v2-compatible global alternative **with 60-minute nowcast** and zoom up to 9 (backed by **MET Norway Global** as an institutional backup).
- **FMI OpenWMS (Finland)** only exposes historical/current radar composites over WMS (no forecast WMS layer). **MET Norway / Yr (`tiles.yr.no`)** covers **all of Finland, Sweden, Norway, and Denmark** with official 5-minute radar observations **plus 115 minutes of 5-minute nowcast**, free under CC BY 4.0.

---

### 3. Why is there no `npm install` needed to run the module?
The module has **zero runtime npm dependencies** (`dependencies` is empty) and loads **zero external CDN libraries** (no Leaflet, no OpenLayers, no `cdn.jsdelivr.net`). Both the OSM Slippy-Tile basemap and the dual-path radar canvas renderer (raw grids + EPSG:3857 WMS/XYZ overlays) are implemented natively in `radarRenderer.js` using standard browser APIs. `npm install` is only needed for contributors running ESLint and unit tests.

---

### 4. How does it behave on a Raspberry Pi with a PIR motion sensor?
The module is specifically tuned for low-power devices like Raspberry Pi 3/4/5:
- Default `animationFps: 15` caps canvas repaints with a drift-compensated timer.
- No CSS `filter` or `box-shadow` transitions on animated elements; `contain: layout style paint` isolates repaints.
- Listening for `USER_PRESENCE`, `SCREEN_OFF`, `SCREEN_ON`, `MONITOR_OFF`, `MONITOR_ON`, `MONITOR_STATUS`, and `document.visibilitychange` pauses animation immediately when the screen turns off (**0% GPU usage** while idle) and resumes cleanly when you walk up to the mirror.

---

### 5. Can I show multiple locations at the same time (or with `MMM-pages` / `MMM-Carousel`)?
Yes! Add multiple `MMM-UniversalRainRadar` entries to `config.js`. Every instance is strictly isolated by its MagicMirror² `identifier`, and setting `locationLabel` (e.g. `"Home"`, `"Office"`, `"Tokyo"`) labels both the zero-overlay cockpit header and PM2 log lines. When combined with `MMM-pages` or `MMM-Carousel`, hidden slides automatically suspend animations (0% GPU) and defer background polls until visible again:

```js
{
    module: "MMM-UniversalRainRadar",
    position: "top_left",
    config: { lat: 53.5511, lon: 9.9937, locationLabel: "Hamburg", alwaysVisible: true }
},
{
    module: "MMM-UniversalRainRadar",
    position: "top_right",
    config: { lat: 43.6532, lon: -79.3832, locationLabel: "Toronto", alwaysVisible: true }
}
```

---

### 6. Why does KNMI take ~10–15 seconds on the very first load?
KNMI's anonymous WMS gateway enforces a strict **1 request per second per IP** limit. To avoid HTTP 429 blocks, `providers/knmi.js` queues uncached WMS requests at 1.1-second intervals and limits the loop to at most 14 frames. After the initial warm-up, frames are cached in memory so subsequent 5–10 minute updates only fetch 1–3 new frames!

---

### 7. Why is a local weather warning missing or showing a neighboring zone (`alertRegion`)?
Most alert feeds (Germany/DWD, USA/NOAA-NWS, Canada/ECCC, Austria/GeoSphere, Norway/MET Norway, Sweden/SMHI, Hong Kong/HKO, and polygon-based MeteoAlarm countries) match your exact `lat`/`lon` coordinates directly.

However, several European MeteoAlarm countries publish warnings by **EMMA/NUTS geocode** instead of exact polygons (including France, Spain, Italy, Poland, Belgium, Finland, and Denmark). In those countries, `MMM-UniversalRainRadar` resolves your administrative region automatically once every 24 hours via OpenStreetMap Nominatim. If your national weather service uses a meteorological sub-zone whose name differs from your city or province (for example `"Sierra norte de Sevilla"` / `"ES096"` in Spain, or `"FR522"` in France), set `alertRegion` in `config.js` to either the exact zone name or its EMMA/NUTS geocode for 100% precision:

```js
config: {
    lat: 48.8566,
    lon: 2.3522,
    alertRegion: "Paris" // or an EMMA/NUTS geocode such as "FR522" or "ES096"
}
```

See [Providers & Coverage — Official Severe Weather Warning Badges](Providers-and-Coverage.md#3-official-severe-weather-warning-badges-showalerts) for the full list of 40 supported countries and matching methods.

---

## Troubleshooting

### Module stays hidden
- By default, `alwaysVisible` is `false` — the module only appears when precipitation `>= minPrecipitation` (default `0.1 mm/h`) is expected within `showIfRainWithin` (default `120 min`).
- To test your setup on a dry day, temporarily set `alwaysVisible: true`.

### "Location outside selected provider coverage" (`OUT_OF_COVERAGE`)
- You manually configured a regional `provider` (e.g., `dwd`, `geosphere`, `knmi`, `iem`, `eccc`, `jma`, `metno`) that does not cover your `lat`/`lon`.
- Fix: Change `provider: "auto"` or choose a provider covering your region (see [Providers & Coverage](Providers-and-Coverage.md) and [Worldwide Country Coverage](Worldwide-Country-Coverage.md)).

### Enabling detailed diagnostic logs
Set `logLevel: "DEBUG"` in your module config and inspect MagicMirror² / PM2 logs (`pm2 logs mm`). Debug mode logs:
- Selected provider & fallback decisions
- Exact upstream API URLs (sanitized)
- Frame counts, cache behavior, PIR pause/resume events, and 60-second client FPS/render performance summaries.
