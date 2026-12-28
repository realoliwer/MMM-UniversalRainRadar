# Providers & Coverage

`MMM-UniversalRainRadar` uses a modular provider architecture (`providers/`) where **every single built-in provider supports animated precipitation forecasting (nowcasting)**, requires **zero API keys**, and is **free for personal use**.

For a complete country-by-country lookup of all 195+ countries worldwide, see **[Worldwide Country Coverage](Worldwide-Country-Coverage.md)**.

---

## 1. Automatic Geo-Routing (`provider: "auto"`)

When `provider` is left at `"auto"` (the default), `providers/index.js` selects the highest-quality local forecast provider for your configured `lat`/`lon` in the following priority order:

| Priority | Provider ID | Name | Auto-Route Region | Manual Coverage (`isAvailable`) | Render Mode & Resolution | Past / Forecast Window | Automatic Resilience Fallback |
|---:|---|---|---|---|---|---|---|
| 1 | `knmi` | **KNMI ADAGUC** | Netherlands & Belgium core (`49.5–53.8°N`, `0.5–6.0°E`) | `48.9–55.97°N`, `0.0–10.85°E` | WMS 1.3.0 (`EPSG:3857`), bilinear smooth, 10–15 min budget | `-60 .. +120 min` | `dwd` (where inside grid) or `librewxr` |
| 2 | `metno` | **MET Norway / Yr** | Core Nordics: Norway, Sweden, Finland, Denmark (`54.85–72.5°N`, `4.5–32.0°E`, excl. Baltics & NW Russia) | `53.15–74.0°N`, `-7.98–40.61°E` | XYZ PNG tiles (`z ≤ 6`) decoded to numeric mm/h + DWD-grade advection | `-90 .. +115 min` (5 min) | `dwd` (where inside grid) or `librewxr` |
| 3 | `geosphere` | **GeoSphere Austria (INCA)** | Austria, Slovenia, Western Slovakia (Bratislava), Northern Croatia (Zagreb), Western Hungary, South Tyrol / NE Italy | `45.51–49.47°N`, `8.10–17.74°E` | Raw 1×1 km numeric grid (`latlon` projection) + smooth advection | `-60 .. +120 min` (15 min; up to `+180 min`) | `dwd` (where inside grid) or `librewxr` |
| 4 | `dwd` | **DWD / Bright Sky** | Germany, Switzerland, Liechtenstein, Czechia, Luxembourg, Eastern France, Western Poland (interior margin of DWD RV grid) | Full `1200×1100` DWD RV polar-stereographic grid | Raw 1×1 km numeric grid + `/weather` + `/alerts` | `-120 .. +120 min` (5 min) | `geosphere` (where inside grid) or `librewxr` |
| 5 | `eccc` | **ECCC MSC GeoMet** | Canada (separated from US CONUS via piecewise border curve) | `20.0–70.0°N`, `-165.0..-50.0°E` | WMS 1.3.0 (`EPSG:3857`), 1 km rain/snow + extrapolation | `-60 .. +72 min` (6 min) | `librewxr` |
| 6 | `librewxr` | **LibreWXR** *(+ IEM HRRR in US)* | USA CONUS (`24.0–49.5°N`, `-125.5..-66.5°E`, south of CA border) & Worldwide | Worldwide (`-85..85°N`, `-180..180°E`) | XYZ PNG tiles (`z ≤ 9`, raw dBZ scheme `0` decoded to mm/h) + blended IEM HRRR Hour-2 WMS in US CONUS | `-120 .. +120 min` (USA) / `-120 .. +60 min` (global) | `iem` (USA CONUS) or `metno-global` (rest of world) |
| 7 | `jma` | **JMA Bosai Nowcast** | Japan (`24.0–46.0°N`, `122.0–149.0°E`) | `20.0–48.0°N`, `120.0–154.0°E` | XYZ PNG tiles (`z ≤ 10`, high-res nowcast `hrpns`) | `-60 .. +60 min` (5 min; default past 30 min) | `librewxr` |
| 8 | `iem` | **IEM NEXRAD + HRRR** | USA CONUS institutional fallback / manual (`provider: "iem"`) | `24.0–50.0°N`, `-126.0..-66.0°E` | WMS 1.3.0 (`n0q-t` + `hrrr/refd`) decoded via official N0Q palette to numeric mm/h + optical-flow NOW-blend | `-60 .. +120 min` | `librewxr` |
| 9 | `metno-global` | **MET Norway Global** | Automatic institutional fallback if LibreWXR is unreachable (or selectable manually) | Worldwide (`-85..85°N`, `-180..180°E`) | XYZ PNG tiles (`z ≤ 5`, `precipitation-amount`) | `-1h .. +6h` (1h) | — |

### Companion Point-Forecast API: Open-Meteo
- **Used with:** All non-DWD providers (`knmi`, `metno`, `geosphere`, `eccc`, `iem`, `jma`, `librewxr`, `metno-global`) and `displayMode: "chartOnly"`.
- **Endpoint:** `https://api.open-meteo.com/v1/forecast` (free non-commercial tier, 10,000 req/day, CC BY 4.0, no API key).
- **Role:** Provides `minutely_15` (with `hourly` fallback) quantitative precipitation (`mm/h`), rain/snow/sleet/hail classification, smart Auto-Hide (`alwaysVisible: false`), footer countdown, and intensity sparkline dynamically trimmed to the active radar's forecast horizon.

---

## 2. Detailed Provider Reference

### `dwd` — DWD / Bright Sky (Germany & Central Europe)
- **Agency / Source:** Deutscher Wetterdienst (DWD) via [Bright Sky](https://brightsky.dev/) (`api.brightsky.dev`).
- **License / Attribution:** Open Data DWD (CC BY 4.0) · Displayed as `DWD`.
- **Protocol:** Compressed 1×1 km RV precipitation grid JSON (`/radar`) + point precipitation condition (`/weather`) + official DWD severe weather warnings (`/alerts`).
- **Time Window:** Up to `-120 .. +120 min` in 5-minute steps.
- **Why it is special:** The only provider with `nativePrecipitationData: true` — no Open-Meteo call required, supports `rainSearchRadius` area scanning up to 50 km, and includes native German DWD warning badges (additional countries receive official warning badges via `providers/alerts.js` below).
- **Auto-Route Note:** Uses a 35 km interior margin in `provider: "auto"` so border cities don't receive half-sliced radar edges; manual `provider: "dwd"` unlocks the entire `1200×1100` DWD RV grid.

### `geosphere` — GeoSphere Austria (INCA Nowcast — Austria & Alpine Central Europe)
- **Agency / Source:** [GeoSphere Austria Data Hub](https://data.hub.geosphere.at/) (formerly ZAMG).
- **Endpoint:** `https://dataset.api.hub.geosphere.at/v1/grid/forecast/nowcast-v1-15min-1km` (`parameters=rr`, `output_format=geojson`).
- **License / Attribution:** CC BY 4.0 · Displayed as `GeoSphere Austria`.
- **Protocol:** Raw 1×1 km numeric INCA nowcast grid combining radar, ground stations, and numerical weather models. Rasterized onto a regular `latlon` grid and rendered via `RadarGridRenderer` with full DWD-grade smooth advection morphing and Dark/Light color palette.
- **Time Window:** `-60 .. +120 min` (up to `+180 min` available) in 15-minute steps (past history retrieved via `forecast_offset`).
- **Rate Limits & Fair-Use:** Official limit is **5 req/s**, **240 req/h**, max **1,000,000 datapoints** per JSON request. `providers/geosphere.js` caps query span (`≤ 1.4° × 2.0°`), caches grids for 4 minutes, paces requests (`250 ms`), and falls back automatically to `dwd` or `librewxr` on HTTP 429.
- **Auto-Route Note:** Piecewise northern border keeps all of Germany (incl. Munich, Garmisch, Passau) and Switzerland on `dwd` (5-min + DWD alerts) while routing Austria, Slovenia, Western Slovakia (Bratislava), Northern Croatia (Zagreb), Western Hungary, and South Tyrol / NE Italy to `geosphere`.

### `knmi` — KNMI ADAGUC (Netherlands & Belgium)
- **Agency / Source:** [KNMI Data Platform](https://dataplatform.knmi.nl/) anonymous ADAGUC WMS gateway (`anonymous.api.dataplatform.knmi.nl/wms/adaguc-server`).
- **License / Attribution:** CC BY 4.0 · Displayed as `KNMI`.
- **Protocol:** Dual-dataset WMS 1.3.0 (`EPSG:3857`) with smooth bilinear styling (`precip-smooth-white-to-purple/bilinear`):
  - Past observations: `DATASET=radar_reflectivity_composites`, `LAYERS=precipitation`
  - Live + 2-hour nowcast: `DATASET=radar_forecast`, `LAYERS=precipitationfc` (+ `DIM_REFERENCE_TIME`)
- **Time Window:** `-60 .. +120 min` (5-minute native, automatically stepped to 10–15 min to respect budget).
- **Rate Limits & Fair-Use:** Enforces a strict **1 req/s per IP** limit plus a **shared anonymous hourly pool (`5,000 req/h`)**. `providers/knmi.js` uses a global `1100 ms` start-paced queue, caps cold-start loads to 14 frames, caches unchanged frames for 45 min, and automatically falls back to `dwd` (or `librewxr`) if HTTP 403/429 occurs.

### `metno` — MET Norway / Yr (Nordics: Norway, Sweden, Finland, Denmark)
- **Agency / Source:** [MET Norway / Yr](https://tiles.yr.no/) (`precipitation-observations` + `precipitation-nowcast`).
- **License / Attribution:** CC BY 4.0 · Displayed as `MET Norway (Yr)`.
- **Protocol:** XYZ PNG tiles (`z ≤ 6`) served as 8-color RGB images (`#000000` dry, `#FFFFFF` no-data). `RadarImageRenderer` disables browser smoothing on ingestion, decodes exact RGB palette values back to numeric `mm/h`, applies value-space Gaussian smoothing + optical-flow advection, and renders with the module's Dark/Light LUT.
- **Time Window:** `-90 .. +115 min` in native 5-minute steps (up to 36 frames).
- **Auto-Route Note:** Explicitly scoped to Norway, Sweden, Finland, and Denmark (including Copenhagen, preventing DWD northern-edge clipping) while excluding the Baltic states and NW Russia where MET Norway's radar composite has no coverage.

### `eccc` — ECCC MSC GeoMet (Canada)
- **Agency / Source:** Environment and Climate Change Canada ([MSC GeoMet](https://geo.weather.gc.ca/geomet)).
- **License / Attribution:** Open Government Licence – Canada · Displayed as `ECCC GeoMet`.
- **Protocol:** WMS 1.3.0 (`EPSG:3857`) with strict ISO8601 timestamps (no milliseconds):
  - Rain: `RADAR_1KM_RRAI` (past/live) + `Radar_1km_RainPrecipRate-Extrapolation` (forecast)
  - Snow (auto-switched when Open-Meteo detects snow): `RADAR_1KM_RSNO` + `Radar_1km_SnowPrecipRate-Extrapolation`
- **Time Window:** `-60 .. +72 min` in Canada's native **6-minute radar scan cadence** (`PT6M` = 10 scans/hour; ECCC provides 12 extrapolation steps × 6 min = `+72 min`, up to 24 frames). If the extrapolation `GetCapabilities` document times out, `+6 .. +72 min` timestamps are synthesized automatically so forecast frames still load.
- **Auto-Route Note:** Separated from US CONUS using a piecewise US–Canada border curve (`getUsCanadaBorderLat`) so Toronto, Ottawa, Montreal, Vancouver, and Halifax route cleanly to `eccc`.

### `iem` — IEM NEXRAD + HRRR (USA CONUS Institutional Fallback & Manual 2h Option)
- **Agency / Source:** Iowa Environmental Mesonet ([mesonet.agron.iastate.edu](https://mesonet.agron.iastate.edu/ogc/)).
- **License / Attribution:** Public Domain (NOAA/NWS NEXRAD & NCEP HRRR via IEM) · Displayed as `IEM / NOAA NEXRAD & HRRR`.
- **Protocol:** WMS 1.3.0 (`EPSG:3857`) combining past/live NEXRAD base reflectivity (`nexrad-n0q-wmst`) with 15-minute HRRR simulated reflectivity forecast (`hrrr/refd`, layers `refd_XXXX`).
- **Numeric Decoding & Optical-Flow NOW-Blend:** Both NEXRAD and HRRR share IEM's official 0.5-dBZ N0Q color table. `RadarImageRenderer` decodes every pixel back to numeric `mm/h` (`tilePixelMode: "iem-n0q"`), strips clear-air radar clutter (`< 5 dBZ`), smooths the 3 km HRRR grid in value space (`cloudBlur`), renders through the unified Dark/Light LUT, and blends the advected live NEXRAD frame smoothly into early HRRR frames (`65%` at `+15m`, `35%` at `+30m`, `15%` at `+45m`, `0%` from `+60m`) so precipitation never vanishes abruptly at `NOW`.
- **Role in `auto`:** Acts as the automatic Hour-2 extension (`+65/+75..+120 min`) for US CONUS `librewxr` and as full institutional fallback (or selectable standalone via `provider: "iem"`).

### `jma` — JMA Bosai Nowcast (Japan)
- **Agency / Source:** Japan Meteorological Agency ([JMA Bosai](https://www.jma.go.jp/bosai/nowc/)).
- **License / Attribution:** JMA Public Data · Displayed as `JMA`.
- **Protocol:** XYZ PNG tiles (`z ≤ 10`, high-resolution precipitation nowcast `hrpns`) discovered via `targetTimes_N1.json` (observed) and `targetTimes_N2.json` (forecast).
- **Time Window:** Up to `-60 .. +60 min` in native 5-minute steps (default `timePast: 30` keeps the loop snappy and forecast-focused).

### `librewxr` — LibreWXR (Global Forecast Fallback & US CONUS 2h Hybrid)
- **Agency / Source:** [LibreWXR](https://librewxr.net/) (`https://api.librewxr.net/public/weather-maps.json`), automatically paired with [IEM HRRR](https://mesonet.agron.iastate.edu/ogc/) for Hour 2 in US CONUS.
- **License / Attribution:** CC BY 4.0 (community-hosted open-source RainViewer-v2-compatible radar + nowcast service) · Displayed as `LibreWXR` globally and `LibreWXR & IEM/NOAA HRRR` when US Hour-2 HRRR frames are attached.
- **Protocol:** XYZ PNG tiles (`z ≤ 9`, raw dBZ color scheme `0` / `0_0`, ~6× smaller than pre-colored PNGs), start-paced at `120 ms` and cached for 30 min. `RadarImageRenderer` decodes `dBZ = R - 32` to numeric `mm/h` via Marshall-Palmer (`Z = 200·R^1.6`) for DWD-grade value-space smoothing, advection morphing, and unified Dark/Light colors. Simultaneously, `providers/librewxr.js` samples the center 3×3 neighborhood at your GPS coordinates so the footer sparkline and countdown match the live radar map 1-to-1.
- **Seamless 2-Hour US CONUS Hybrid:** Inside the contiguous United States (`timeFuture > 60`), `providers/librewxr.js` fetches IEM HRRR WMS frames (`+65/+75..+120 min`) in parallel, decodes them into the exact same numeric `mm/h` scale, advection-resamples Hour 2 onto the exact radar step cadence (e.g. uniform 10-min steps through `+120 min`), blends the Hour-1→Hour-2 transition smoothly, and keeps the radar-synced footer sparkline aligned 1:1 with every forecast step. If IEM HRRR is temporarily unreachable, LibreWXR continues seamlessly with `-30..+60 min`.
- **Time Window:** Up to `-120 .. +120 min` in US CONUS (`10-min` LibreWXR + `15-min` HRRR) and `-120 .. +60 min` globally (default `timePast: 30`).
- **Self-Hosting (`customApiUrl`):** Point to your own HTTPS LibreWXR instance at any time:
  ```js
  config: {
      lat: 51.5074,
      lon: -0.1278,
      provider: "librewxr",
      customApiUrl: "https://your-librewxr.example.com/public/weather-maps.json"
  }
  ```

### `metno-global` — MET Norway Global (Institutional Resilience Backup)
- **Agency / Source:** [MET Norway / Yr](https://tiles.yr.no/) (`precipitation-amount`).
- **License / Attribution:** CC BY 4.0 · Displayed as `MET Norway`.
- **Protocol:** Global XYZ PNG tiles (`z ≤ 5`), `-1h .. +6h` in 1-hour steps. Activated automatically if `librewxr` is unreachable, or selectable manually via `provider: "metno-global"`.

---

## 3. Official Severe Weather Warning Badges (`showAlerts`)

When `showAlerts: true` (default) and the module is visible, `MMM-UniversalRainRadar` displays a compact, severity-colored warning badge (`minor` / `moderate` / `severe` / `extreme`) in the header whenever an official national weather warning is active at your exact coordinates.

All warning feeds are **100% free, keyless**, cached for **10 minutes**, and strictly matched by **exact coordinate query or polygon ray-casting** (so warnings for another region of the same country never trigger false badges):

| Region / Country | Official Warning Source | Endpoint / Protocol | Location Matching | Languages |
|---|---|---|---|---|
| **Germany** | **DWD via Bright Sky** | `api.brightsky.dev/alerts` (JSON, native on `dwd`) | Server-side DWD warn cell | DE, EN |
| **USA** *(all 50 states incl. AK/HI + PR/VI/GU)* | **NOAA / NWS** | `api.weather.gov/alerts/active?point={lat},{lon}` (GeoJSON, Public Domain) | Server-side exact point query | EN |
| **Canada** *(all provinces & territories)* | **ECCC MSC GeoMet** | `api.weather.gc.ca/collections/weather-alerts/items` (OGC GeoJSON) | Server `bbox` + local GeoJSON polygon check | EN, FR |
| **Austria** | **GeoSphere Austria (ZAMG)** | `warnungen.zamg.at/wsapp/api/getWarningsForCoords` (JSON, CC BY 4.0) | Server-side municipal lookup | DE, EN |
| **Norway** *(+ Svalbard)* | **MET Norway MetAlerts 2.0** | `api.met.no/weatherapi/metalerts/2.0/current.json` (GeoJSON, CC BY 4.0) | Server-side exact point query | EN |
| **Sweden** | **SMHI (IBWW)** | `opendata-download-warnings.smhi.se/ibww/api/version/1/warning.json` (JSON, CC BY 4.0) | Local GeoJSON polygon check | SV, EN |
| **UK, Switzerland, Netherlands, Slovenia, Estonia, Latvia, Iceland, Ukraine** | **MeteoAlarm (EUMETNET)** | `feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-{country}` (CAP Atom, CC BY 4.0) | Local OASIS `<cap:polygon>` ray-casting (+ `alertRegion` / Nominatim fallback) | EN |
| **25 European & Mediterranean EMMA/NUTS countries** *(FR, ES, IT, BE, LU, IE, PT, DK, FI, PL, CZ, SK, HR, HU, GR, RO, BG, LT, RS, BA, ME, MD, CY, MT, IL)* | **MeteoAlarm (EUMETNET)** | `feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-{country}` (CAP Atom, CC BY 4.0) | Automatic 1×/day OSM Nominatim reverse-geocoding (`areaDesc` match) **or** exact `alertRegion` override (name or EMMA/NUTS code) | EN / local |
| **Hong Kong** | **Hong Kong Observatory (HKO)** | `data.weather.gov.hk/.../weather.php?dataType=warnsum` (JSON) | City-state exact bbox | EN |

> **Tip — Exact Matching in EMMA/NUTS Countries (`alertRegion`):**
> In countries whose MeteoAlarm feeds use EMMA/NUTS geocodes instead of polygons (such as France, Spain, Italy, Poland, Belgium, Finland, or Denmark), `MMM-UniversalRainRadar` resolves your local administrative region automatically once per 24 hours via OpenStreetMap Nominatim. For meteorological sub-zones whose name differs from your city or province (e.g., `"Sierra norte de Sevilla"` / `"ES096"` in Spain, or `"FR522"` in France), you can set `alertRegion` in `config.js` to either the exact region name or EMMA/NUTS geocode for 100% precision:
> ```js
> config: {
>     lat: 48.8566,
>     lon: 2.3522,
>     alertRegion: "Paris" // or an EMMA/NUTS geocode such as "FR522" or "ES096"
> }
> ```

---

## 4. Manual Provider Override

Override auto-routing at any time in your MagicMirror² `config.js`:

```js
config: {
    lat: 52.3676,
    lon: 4.9041,
    provider: "dwd" // Force DWD instead of KNMI
}
```

If your coordinates lie outside a manually chosen regional provider's coverage (e.g., `provider: "jma"` in Berlin), the module immediately reports `OUT_OF_COVERAGE` and stops polling.

---

## 5. European National Weather Radar API Audit

Every European national meteorological service was evaluated against our strict v0.1 criteria (**free, zero API key, animated map forecast/nowcast included, zero runtime dependencies**):

| Country / Agency | Evaluated Service / Endpoint | Forecast on Map? | Keyless? | Direct Format | Module Decision |
|---|---|---|---|---|---|
| **Germany (DWD)** | Bright Sky (`/radar`) | Yes (`+120 min`, 5m) | Yes | Compressed JSON grid | **Included (`dwd`)** |
| **Austria (GeoSphere / ZAMG)** | Data Hub `nowcast-v1-15min-1km` | Yes (`+180 min`, 15m) | Yes | GeoJSON 1 km grid | **Included (`geosphere`)** |
| **Netherlands (KNMI)** | ADAGUC WMS (`radar_forecast`) | Yes (`+120 min`, 5m) | Yes | WMS 1.3.0 PNG | **Included (`knmi`)** |
| **Norway / Sweden / Finland / Denmark (MET Norway)** | `tiles.yr.no` (`precipitation-nowcast`) | Yes (`+115 min`, 5m) | Yes | XYZ PNG tiles | **Included (`metno`)** |
| **Belgium (KMI / RMI)** | `opendata.meteo.be/service/radar/wms` | **No (past-only)** | Yes | WMS 1.3.0 PNG | Covered w/ forecast by **`knmi`** & **`dwd`** |
| **Finland (FMI)** | `openwms.fmi.fi/geoserver/wms` | **No (past-only)** | Yes | WMS PNG | Covered w/ forecast by **`metno`** |
| **Sweden (SMHI)** | `opendata-download-radar.smhi.se` | **No (past-only)** | Yes | PNG / HDF5 | Covered w/ forecast by **`metno`** |
| **Denmark (DMI)** | `opendataapi.dmi.dk` | **No (past-only)** | Yes | Raw HDF5 files | Covered w/ forecast by **`metno`** & **`dwd`** |
| **Switzerland (MeteoSwiss)** | `data.geo.admin.ch` STAC / WMS | No live WMS radar tiles | Yes | Bulk NetCDF | Covered w/ forecast by **`dwd`** & **`geosphere`** |
| **Italy (Protezione Civile DPC)** | `radar-geowebcache.protezionecivile.it` | **No (past-only)**; REST API returns 403 | Yes (WMS) | WMS PNG | North/South Tyrol → **`geosphere`**, Rest → **`librewxr`** |
| **United Kingdom (Met Office)** | Weather DataHub | Yes | **No (API key required)** | REST / Tiles | Covered w/ forecast by **`librewxr`** |
| **France (Météo-France)** | Portail API Météo-France / `data.gouv.fr` | Bulk is past-only; API needs OAuth2 | **No (OAuth2 / key)** | GRIB / WMS | East (Alsace/Lorraine) → **`dwd`**, Rest → **`librewxr`** |
| **Spain (AEMET)** | AEMET OpenData | **No (past-only)** | **No (API key required)** | REST / PNG | Covered w/ forecast by **`librewxr`** |
| **Portugal (IPMA)** | `api.ipma.pt` | No public forecast radar WMS | Yes (stations) | JSON | Covered w/ forecast by **`librewxr`** |
| **Ireland (Met Éireann)** | `data.gov.ie` / Open Data | **No (past-only)** | Yes | Raw HDF5 files | Covered w/ forecast by **`librewxr`** |
| **Czechia (CHMI)** | `open.data.chmi.cz` | **No (past-only)** | Yes | Raw HDF5 files | Bohemia/Prague → **`dwd`**, South → **`geosphere`** |
| **Poland (IMGW-PIB)** | `danepubliczne.imgw.pl` | No public forecast radar WMS | Yes (stations) | REST JSON | West → **`dwd`**, Central/East → **`librewxr`** |
| **Slovakia (SHMÚ)** | `shmu.sk` | No public forecast WMS | — | Internal web tiles | West (Bratislava) → **`geosphere`**, East → **`librewxr`** |
| **Slovenia (ARSO)** | `arso.gov.si` | No public forecast radar WMS | Yes (JSON) | JSON point data | 100% covered w/ forecast by **`geosphere`** |
| **Croatia (DHMZ)** | OGC EDR polar volumes | No public forecast WMS | — | Polar HDF5/EDR | North (Zagreb/Istria) → **`geosphere`**, South → **`librewxr`** |
| **Hungary (HungaroMet)** | `met.hu` | No public forecast radar WMS | — | Internal portal | West → **`geosphere`**, Central/East → **`librewxr`** |
| **Estonia / Latvia / Lithuania** | KAIA / LVĢMC / Meteo.lt | No public forecast radar WMS | Mixed | Bulk / internal | Covered w/ forecast by **`librewxr`** |
| **Iceland (IMO)** | `api.vedur.is` | No public forecast radar WMS | Yes (obs) | JSON | Covered w/ forecast by **`librewxr`** |
| **Romania / Bulgaria / Greece / Balkans / Ukraine** | ANM / NIMH / HNMS / RHMZ | No public keyless forecast radar WMS | Mixed | INSPIRE / portal | Covered w/ forecast by **`librewxr`** |
