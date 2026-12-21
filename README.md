# MMM-UniversalRainRadar

A **zero-config, worldwide Rain & Snow Radar** module for [MagicMirror²](https://magicmirror.builders/) with **real forecast nowcasting everywhere** — built with **zero runtime dependencies**, **zero external CDNs**, and **zero API keys**.

Inspired by and engineered on the same Raspberry-Pi-optimized architecture as [MMM-RainRadarDWD](https://github.com/realoliwer/MMM-RainRadarDWD), `MMM-UniversalRainRadar` automatically routes your GPS coordinates to the best free, forecast-capable meteorological radar provider for your region — or lets you choose any provider manually via `config.js`.

---

## Highlights

- **100% Forecast-Capable (No Past-Only Providers):** Every single built-in radar provider delivers both recent radar history **and** animated precipitation forecast/nowcast frames on the map.
- **Zero API Keys & Zero Runtime Dependencies:** Just clone the repository — no `npm install`, no Leaflet/OpenLayers, no `cdn.jsdelivr.net`, no API sign-ups.
- **Automatic Geo-Routing + Manual Provider Selection:** Works out of the box anywhere on Earth (`provider: "auto"`), or force any specific provider via `provider: "dwd" | "geosphere" | "knmi" | "metno" | "eccc" | "iem" | "jma" | "librewxr" | "metno-global"`.
- **Worldwide Smart Auto-Hide, Dynamic Sparkline & Countdown:** Uses native raw radar grids in DWD coverage and pairs all other providers with free, keyless [Open-Meteo](https://open-meteo.com/) point forecasts so `alwaysVisible: false`, radar-horizon-matched intensity bar charts, rain/snow/sleet/hail detection, and `displayMode: "chartOnly"` work reliably everywhere on Earth.
- **36 Built-In Languages:** Covers Europe, the Americas, Asia, Oceania, and the Middle East (`ar`, `bg`, `cs`, `da`, `de`, `el`, `en`, `es`, `et`, `fi`, `fr`, `hi`, `hr`, `hu`, `id`, `is`, `it`, `ja`, `ko`, `lt`, `lv`, `nb`, `nl`, `pl`, `pt`, `ro`, `ru`, `sk`, `sl`, `sv`, `th`, `tr`, `uk`, `vi`, `zh-cn`, `zh-tw`).
- **Raspberry Pi & PIR-Friendly:** Drift-compensated FPS timer (`animationFps`), GPU-friendly Canvas rendering (advection morphing for DWD, smooth crossfade for WMS/tile providers), CSS `contain: layout style paint`, and automatic 0%-GPU pause on `USER_PRESENCE`, `SCREEN_OFF`, `MONITOR_OFF`, `MONITOR_STATUS`, and `visibilitychange`.
- **Secure Backend Caching & Rate-Limit Protection:** All upstream WMS/tile requests are fetched, validated, rate-limited, and cached in `node_helper.js` and served via a token-only local route (zero CORS issues, zero SSRF surface, strict 1 req/s throttling for KNMI).

---

## Supported Providers (v0.1.0)

| Provider ID | Agency / Service | Auto-Routed Region | Map Forecast Horizon | Notes |
|---|---|---|---|---|
| `dwd` | **DWD / Bright Sky** | Germany, Switzerland, Liechtenstein, Czechia, Luxembourg, Eastern France, Western Poland | `+120 min` (5 min) | Raw 1×1 km grid, smooth advection morphing, official DWD weather alerts |
| `geosphere` | **GeoSphere Austria (INCA)** | Austria, Slovenia, Western Slovakia (Bratislava), Northern Croatia (Zagreb), Western Hungary, South Tyrol / NE Italy | `+120 min` (15 min; up to `+180 min`) | Official 1×1 km raw numeric INCA nowcast grid (`latlon`), smooth advection morphing (CC BY 4.0) |
| `knmi` | **KNMI ADAGUC WMS** | Netherlands & Belgium core (`lon ≤ 6.0°E`) | `+120 min` (10–15 min) | Smooth bilinear WMS + strict 1 req/s backend queue + LRU frame cache |
| `metno` | **MET Norway / Yr** | Scandinavia / Nordics (NO, SE, FI, DK) | `+115 min` (5 min) | Official Yr observations + nowcast decoded to numeric mm/h with DWD-grade advection (CC BY 4.0) |
| `eccc` | **ECCC MSC GeoMet** | Canada (separated via US/CA border curve) | `+72 min` (6 min) | 1 km radar + extrapolation; auto-switches rain/snow layer |
| `iem` | **IEM NEXRAD + HRRR** | USA (CONUS) | `+120 min` (15 min HRRR) | Dynamic `model_init_utc` alignment + NEXRAD fallback |
| `jma` | **JMA Bosai Nowcast** | Japan | `+60 min` (5 min) | High-resolution Japan nowcast tiles up to zoom 10 |
| `librewxr` | **LibreWXR** | Worldwide fallback (UK, IE, FR, ES, PT, IT, Baltics, AU, BR, …) | `+60 min` (10 min) | Raw dBZ (`scheme=0`) decoded to mm/h with DWD-grade advection & radar-synced sparkline; supports `customApiUrl` |
| `metno-global` | **MET Norway Global** | Worldwide resilience fallback / manual | `+3h+` (1h) | Official MET Norway global precipitation forecast backup |

> For full technical details, European API audit, and a complete 195+ country lookup table, see the **[Wiki: Providers & Coverage](wiki/Providers-and-Coverage.md)**, **[Wiki: Worldwide Country Coverage](wiki/Worldwide-Country-Coverage.md)**, and **[Wiki: FAQ](wiki/FAQ.md)**.

---

## Installation

Navigate to your MagicMirror² `modules` directory and clone this repository:

```bash
cd ~/MagicMirror/modules
git clone https://github.com/realoliwer/MMM-UniversalRainRadar.git
```

No `npm install` is required to run the module (runtime `dependencies` is completely empty).

---

## Quick Configuration

### Minimal Zero-Config Example (Auto-Routing)

```js
{
    module: "MMM-UniversalRainRadar",
    position: "top_right",
    config: {
        lat: 53.5511,
        lon: 9.9937
    }
}
```

### Selecting a Provider Explicitly & Showing Always

```js
{
    module: "MMM-UniversalRainRadar",
    position: "top_right",
    config: {
        lat: 52.3676,
        lon: 4.9041,
        provider: "knmi",          // "auto" or any supported provider ID
        locationLabel: "Amsterdam",
        alwaysVisible: true,
        zoomLevel: 8,
        darkMode: true,
        legendPosition: "bottom",
        language: "auto"
    }
}
```

### Compact Chart-Only Mode (Zero Map / Zero GPU Load)

```js
{
    module: "MMM-UniversalRainRadar",
    position: "top_left",
    config: {
        lat: 35.6895,
        lon: 139.6917,
        displayMode: "chartOnly",
        alwaysVisible: true,
        locationLabel: "Tokyo",
        width: "260px"
    }
}
```

---

## Configuration Options

All options are validated against [config.schema.json](config.schema.json).

| Option | Type | Default | Description |
|---|---|---|---|
| `lat` | `number` | `53.5511` | Latitude (`-85.0511` to `85.0511`) |
| `lon` | `number` | `9.9937` | Longitude (`-180` to `180`) |
| `provider` | `string` | `"auto"` | `"auto"`, `"dwd"`, `"geosphere"`, `"knmi"`, `"metno"`, `"eccc"`, `"iem"`, `"jma"`, `"librewxr"`, `"metno-global"` |
| `customApiUrl` | `string \| null` | `null` | Optional HTTPS URL to a self-hosted LibreWXR `weather-maps.json` endpoint |
| `zoomLevel` | `number` | `9` | Initial Web Mercator zoom (`1`–`18`; tiles with lower `maxZoom` upscale cleanly) |
| `updateInterval` | `integer` | `600000` | Poll interval in ms (`60000`–`86400000`; capped at 5 min while visible) |
| `showIfRainWithin` | `integer` | `120` | Minutes ahead to check for precipitation when `alwaysVisible: false` (`5`–`120`) |
| `rainSearchRadius` | `number` | `0` | Area scan radius in km for raw-grid providers like DWD (`0`–`50`) |
| `minPrecipitation` | `number` | `0.1` | Minimum rate in mm/h required to show the module when `alwaysVisible: false` |
| `alwaysVisible` | `boolean` | `false` | Always display the module, even when dry |
| `displayMode` | `string` | `"map"` | `"map"` or `"chartOnly"` |
| `locationLabel` | `string \| null` | `null` | Optional short label in the header and PM2 logs (ideal for multi-instance setups) |
| `timePast` | `integer` | `30` | Minutes of radar history to animate (`0`–`120`) |
| `timeFuture` | `integer` | `120` | Minutes of forecast nowcast to animate (`0`–`120`) |
| `frameStep` | `integer` | `10` | Target minute interval between frames (`5`–`60`) |
| `smoothAnimation` | `boolean` | `true` | Advection morphing (DWD) / smooth crossfade (WMS & tiles); `false` for discrete steps |
| `animationFps` | `integer` | `15` | Target FPS when `smoothAnimation: true` (`1`–`30`) |
| `animationSpeed` | `integer` | `2000` | Milliseconds per `frameStep` interval (`200`–`60000`) |
| `nowFrameDelay` | `integer` | `0` | Extra pause in ms on the NOW (`0 Min`) frame (`0`–`60000`) |
| `loopEndDelay` | `integer` | `1500` | Extra pause in ms on the final forecast frame before looping (`0`–`60000`) |
| `width` / `height` | `string` | `"350px"` | CSS container dimensions (automatic `@container` compact scaling `< 280px` & `< 220px`) |
| `border` | `string` | `"none"` | CSS border around the module container |
| `markerSymbol` | `string \| null` | `"fa-home"` | FontAwesome icon class (`null` or `""` hides the marker) |
| `markerColor` | `string` | `"#ff0000"` | CSS color of the center marker |
| `cloudBlur` | `number` | `12` | Value-space Gaussian smoothing for DWD raw grids (`0` disables) |
| `darkMode` | `boolean` | `true` | `true` for two-way mirrors (dark inverted map), `false` for bright dashboards |
| `mapOpacity` | `number \| null` | `null` | Base map opacity (`null` → `0.4` dark / `1.0` bright) |
| `radarOpacity` | `number` | `0.75` | Radar precipitation overlay opacity (`0.0`–`1.0`) |
| `mapTileUrl` | `string` | OSM DE | Custom XYZ basemap tile URL template (`{z}`, `{x}`, `{y}`, optional `{s}`) |
| `showLegend` | `boolean` | `true` | Show the provider-aware color intensity legend |
| `legendPosition` | `string` | `"bottom"` | `"bottom"`, `"top"` (docked outside map), `"left"`, `"right"` (vertical overlay) |
| `showCountdown` | `boolean` | `true` | Show precipitation start/duration countdown |
| `showRainChart` | `boolean` | `true` | Show the 2-hour sparkline intensity chart below the map |
| `showTimeline` | `boolean` | `true` | Show top progress bar with NOW marker |
| `showAlerts` | `boolean` | `true` | Show active weather warning badge (supported by DWD) |
| `showSearchRadius` | `boolean` | `false` | Draw dashed search radius circle on map |
| `showErrorStatus` | `boolean` | `true` | Show localized outage / stale-data warning after repeated failures |
| `language` | `string` | `"auto"` | `"auto"` or any of the 36 built-in ISO language codes (see `translations/` & `config.schema.json`) |
| `logLevel` | `string` | `"ERROR"` | `"NONE"`, `"ERROR"`, `"INFO"`, `"DEBUG"` |

---

## Wiki & Documentation

- **[Wiki Home](wiki/Home.md)** — Documentation overview
- **[Providers & Coverage](wiki/Providers-and-Coverage.md)** — Full provider reference, rate limits, European national API audit, fallback chain, and self-hosting
- **[Worldwide Country Coverage](wiki/Worldwide-Country-Coverage.md)** — Complete list of all 195+ countries worldwide and their automatic provider routing
- **[FAQ & Troubleshooting](wiki/FAQ.md)** — Open-Meteo hybrid model, PIR power saving, multi-instance setups, and debugging
- **[Adding New Providers](wiki/Adding-Providers.md)** — Developer guide for extending `providers/`

---

## Data Sources & Licenses

All upstream data providers are credited dynamically on-screen and adhere to their respective open-data licenses and usage terms (identifying `User-Agent`, rate-limit pacing, and caching):

- **Base Map:** Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) ([ODbL](https://opendatacommons.org/licenses/odbl/))
- **Global Point Forecasts:** Weather data by [Open-Meteo.com](https://open-meteo.com/) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), non-commercial free tier)
- **DWD / Bright Sky:** Deutscher Wetterdienst Open Data ([GeoNutzV](https://www.dwd.de/EN/service/copyright/copyright_node.html)) via [Bright Sky](https://brightsky.dev/)
- **GeoSphere Austria:** Data source: [GeoSphere Austria](https://data.hub.geosphere.at/) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/))
- **KNMI:** Data source: [KNMI Data Platform](https://dataplatform.knmi.nl/) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/))
- **MET Norway / Yr:** Data source: [MET Norway](https://www.met.no/en/free-meteorological-data/Licensing-and-crediting) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/))
- **ECCC MSC GeoMet:** Data source: Environment and Climate Change Canada ([Data Services End-use Licence](https://eccc-msc.github.io/open-data/licence/readme_en/))
- **IEM NEXRAD & HRRR:** Public Domain NOAA/NWS NEXRAD & NCEP HRRR via [Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu/ogc/)
- **JMA Bosai Nowcast:** Source: [Japan Meteorological Agency](https://www.jma.go.jp/jma/en/copyright.html) ([Public Data License 1.0](https://www.digital.go.jp/en/resources/open_data/public_data_license_v1.0) / CC BY 4.0 compatible)
- **LibreWXR:** Data source: [LibreWXR](https://librewxr.net/) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/))

---

## Development & Testing

```bash
npm install        # installs devDependencies only (ESLint, Ajv)
node --run lint    # ESLint static checks
node --run test    # Node built-in test runner + Ajv schema validation
```

---

## Data Attribution & License

Radar and forecast data are automatically attributed in the UI according to the active provider (DWD/Bright Sky, KNMI, MET Norway/Yr CC BY 4.0, ECCC MSC GeoMet, IEM/NOAA, JMA, LibreWXR CC BY 4.0, Open-Meteo CC BY 4.0, and `© OpenStreetMap contributors`).

Licensed under the [MIT License](LICENSE).
