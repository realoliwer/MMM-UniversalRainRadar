# MMM-UniversalRainRadar

A worldwide rain and snow radar module for [MagicMirror²](https://magicmirror.builders/) that shows recent precipitation along with an animated short-term forecast.

Based on [MMM-RainRadarDWD](https://github.com/realoliwer/MMM-RainRadarDWD), it automatically picks a suitable free weather radar service for your coordinates — or lets you choose one manually in `config.js`. No API keys or extra packages are required.

---

## Features

- **Radar + short-term forecast everywhere:** All built-in weather services provide both recent precipitation and an animated forecast on the map (typically 1–2 hours ahead).
- **No API keys, no extra install:** Just clone the repository and enter your coordinates. No account sign-ups and no `npm install` needed.
- **Automatic region selection:** Uses a local weather service where available (such as DWD, GeoSphere Austria, KNMI, MET Norway, ECCC, IEM, or JMA) and falls back to global coverage elsewhere. You can also select a specific provider manually.
- **Auto-hide, forecast chart, countdown & weather alerts:** Can stay hidden while it is dry and appear automatically when rain or snow approaches, with a compact precipitation bar chart, countdown, and official severe weather warning badges across Europe, USA, Canada, and Hong Kong. Also supports a chart-only mode without a map.
- **Dark & bright mode:** Suitable for dark two-way mirrors as well as bright dashboards, with configurable legend placement and automatic layout scaling for narrow columns.
- **36 languages included:** Follows your MagicMirror² language setting automatically or can be configured per instance.
- **Light on resources:** Designed to run smoothly on a Raspberry Pi and pauses animations automatically when the screen or PIR sensor turns off.

## Previews

| Full Mirror Mode (Hannover, Germany · DWD) | Rotating Weather Alerts (Richmond, USA · 2h Hybrid) |
| :---: | :---: |
| ![Full Dark Mirror Mode — Hannover, Germany (DWD)](assets/demo-full-dark.gif) | ![Rotating Weather Alerts — Richmond, USA (2h Hybrid)](assets/demo-alerts.gif) |
| **Bright Dashboard + Sparkline (Bergen, Norway · MET Norway)** | **Minimalist / Headerless Mode (Fukuoka, Japan · JMA)** |
| ![Bright Dashboard Mode — Bergen, Norway (MET Norway)](assets/demo-bright-dashboard.gif) | ![Minimalist Headerless Mode — Fukuoka, Japan (JMA)](assets/demo-minimal-headerless.gif) |

<p align="center">
  <strong>Compact Chart-Only Mode — Dark &amp; Bright (<code>displayMode: "chartOnly"</code>)</strong><br/>
  <img src="assets/demo-chart-only.png" alt="Compact Chart-Only Mode — Dark (New York) and Bright (Zurich)" />
</p>

---

## Supported Providers (v1.0.2)

| Provider ID | Agency / Service | Auto-Routed Region | Map Forecast Horizon | Notes |
|---|---|---|---|---|
| `dwd` | **DWD / Bright Sky** | Germany, Switzerland, Liechtenstein, Czechia, Luxembourg, Eastern France, Western Poland | `+120 min` (5 min) | 1×1 km radar grid, smooth animation, official DWD weather warnings |
| `geosphere` | **GeoSphere Austria (INCA)** | Austria, Slovenia, Western Slovakia (Bratislava), Northern Croatia (Zagreb), Western Hungary, South Tyrol / NE Italy | `+120 min` (15 min; up to `+180 min`) | 1×1 km INCA nowcast grid, smooth animation (CC BY 4.0) |
| `knmi` | **KNMI** | Netherlands & Belgium core (`lon ≤ 6.0°E`) | `+120 min` (10–15 min) | Radar & forecast map with built-in request throttling and caching |
| `metno` | **MET Norway / Yr** | Scandinavia / Nordics (NO, SE, FI, DK) | `+115 min` (5 min) | Yr radar observations and nowcast, smooth animation (CC BY 4.0) |
| `eccc` | **ECCC MSC GeoMet** | Canada (separated via US/CA border curve) | `+72 min` (6 min) | 1 km radar and forecast; automatically switches between rain and snow |
| `iem` | **IEM NEXRAD + HRRR** | USA CONUS (fallback / manual) | `+120 min` (15 min HRRR) | Numeric NEXRAD + 2h HRRR with optical-flow NOW-blend (fallback or manual via `provider: "iem"`) |
| `jma` | **JMA Bosai Nowcast** | Japan | `+60 min` (5 min) | High-resolution Japan precipitation nowcast |
| `librewxr` | **LibreWXR** | USA CONUS (2h hybrid) & Worldwide fallback (UK, IE, FR, ES, PT, IT, Baltics, AU, BR, …) | `+120 min` (USA) / `+60 min` (global) | Seamless radar mosaic + optical-flow nowcast, extended to `+120 min` in US CONUS via blended IEM HRRR; supports `customApiUrl` |
| `metno-global` | **MET Norway Global** | Worldwide resilience fallback / manual | `+3h+` (1h) | Global precipitation forecast backup |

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

## Update

To update the module to the latest version, pull the latest changes in your module folder and restart MagicMirror²:

```bash
cd ~/MagicMirror/modules/MMM-UniversalRainRadar
git pull
```

---

## Configuration

Add the module entry to the `modules` array in your `config/config.js` file. All parameters except `lat` and `lon` are optional and fall back to defaults.

### Minimal Configuration (Automatic Provider Selection)

```js
{
    module: "MMM-UniversalRainRadar",
    position: "top_right",
    config: {
        lat: 53.5511,
        lon: 9.9937
    }
},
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
        legendPosition: "top",
        language: "auto"
    }
},
```

### Minimalist / Headerless Radar-Only Mode

```js
{
    module: "MMM-UniversalRainRadar",
    position: "top_right",
    config: {
        lat: 52.2297,
        lon: 21.0122,
        alwaysVisible: true,
        showHeader: false,
        showTimeline: true,   // optional top progress bar
        showRainChart: false,
        showLegend: false,
        showAlerts: false
    }
},
```

### Compact Chart-Only Mode (Without Map)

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
},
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
| `rainSearchRadius` | `number` | `0` | Area scan radius in km for raw-grid providers (`dwd`, `geosphere`; `0`–`50`) |
| `minPrecipitation` | `number` | `0.1` | Minimum rate in mm/h required to show the module when `alwaysVisible: false` |
| `alwaysVisible` | `boolean` | `false` | Always display the module, even when dry |
| `displayMode` | `string` | `"map"` | `"map"` or `"chartOnly"` |
| `locationLabel` | `string \| null` | `null` | Optional short label in the header and PM2 logs (ideal for multi-instance setups) |
| `timePast` | `integer` | `30` | Minutes of radar history to animate (`0`–`120`) |
| `timeFuture` | `integer` | `120` | Minutes of forecast nowcast to animate (`0`–`120`) |
| `frameStep` | `integer` | `10` | Target minute interval between frames (`5`–`60`) |
| `smoothAnimation` | `boolean` | `true` | Smooth transitions between radar frames; `false` for discrete steps |
| `animationFps` | `integer` | `15` | Target FPS when `smoothAnimation: true` (`1`–`30`) |
| `animationSpeed` | `integer` | `2000` | Milliseconds per `frameStep` interval (`200`–`60000`) |
| `nowFrameDelay` | `integer` | `0` | Extra pause in ms on the NOW (`0 Min`) frame (`0`–`60000`) |
| `loopEndDelay` | `integer` | `1500` | Extra pause in ms on the final forecast frame before looping (`0`–`60000`) |
| `width` / `height` | `string` | `"350px"` | CSS container dimensions (automatic `@container` compact scaling `< 280px` & `< 220px`) |
| `border` | `string` | `"none"` | CSS border around the module container |
| `markerSymbol` | `string \| null` | `"fa-home"` | FontAwesome icon class (`null` or `""` hides the marker) |
| `markerColor` | `string` | `"#ff0000"` | CSS color of the center marker |
| `cloudBlur` | `number` | `12` | Smoothing radius for raw-grid providers like DWD (`0` disables) |
| `darkMode` | `boolean` | `true` | `true` for two-way mirrors (dark inverted map), `false` for bright dashboards |
| `mapOpacity` | `number \| null` | `null` | Base map opacity (`null` → `0.4` dark / `1.0` bright) |
| `radarOpacity` | `number` | `0.75` | Radar precipitation overlay opacity (`0.0`–`1.0`) |
| `mapTileUrl` | `string` | OSM DE | Custom XYZ basemap tile URL template (`{z}`, `{x}`, `{y}`, optional `{s}`) |
| `showHeader` | `boolean` | `true` | Show the docked zero-overlay cockpit header above the map (set `false` for a minimalist radar-only view) |
| `showTimestamp` | `boolean` | `true` | Show the frame offset & clock inside the header (combine `false` with `showCountdown: true` for a countdown-only header) |
| `showLegend` | `boolean` | `true` | Show the provider-aware color intensity legend |
| `legendPosition` | `string` | `"top"` | `"top"` (compact inline in cockpit header), `"bottom"` (docked below sparkline), `"left"`, `"right"` (docked vertical side rail) |
| `showCountdown` | `boolean` | `true` | Show precipitation start/duration countdown |
| `showRainChart` | `boolean` | `true` | Show the 2-hour sparkline intensity chart below the map |
| `showTimeline` | `boolean` | `true` | Show top progress bar with NOW marker |
| `showAlerts` | `boolean` | `true` | Show active official weather warning badge (40 countries across Europe, USA, Canada & Hong Kong) |
| `alertRegion` | `string \| null` | `null` | Optional region name or EMMA/NUTS code (e.g. `"Paris"`, `"FR522"`, `"ES096"`) for exact MeteoAlarm matching |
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
- **Official Weather Warnings (`showAlerts`):** [DWD / Bright Sky](https://brightsky.dev/) (DE), [NOAA / NWS](https://www.weather.gov/documentation/services-web-api) (US, Public Domain), [ECCC MSC GeoMet](https://api.weather.gc.ca/) (CA), [GeoSphere Austria](https://warnungen.zamg.at/) (AT, CC BY 4.0), [MET Norway MetAlerts](https://api.met.no/weatherapi/metalerts/2.0/documentation) (NO, CC BY 4.0), [SMHI](https://opendata.smhi.se/) (SE, CC BY 4.0), [MeteoAlarm](https://meteoalarm.org/) (33 European & Mediterranean countries — CC BY 4.0, with 1×/day [OpenStreetMap Nominatim](https://nominatim.openstreetmap.org/) region lookup for geocode-only feeds), and [Hong Kong Observatory](https://data.weather.gov.hk/) (HK)

---

## Development & Testing

```bash
npm install        # installs devDependencies only (ESLint, Ajv)
node --run lint    # ESLint static checks
node --run test    # Node built-in test runner + Ajv schema validation
```

---

## Note on Development

Large parts of this module were developed with AI assistance and manually reviewed and tested against the live radar services.

---

## License

Licensed under the [MIT License](LICENSE).
