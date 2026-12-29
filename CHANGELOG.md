# Changelog

All notable changes to `MMM-UniversalRainRadar` are documented in this file.

## [1.0.2] - 2026-12-29

### Fixed & Improved
- Addressed all automated MagicMirror² 3rd-party module check suggestions (Issue #1):
  - Replaced ASCII control-character regular expressions in `lib/analysis.js` and `node_helper.js` with a shared `stripControlChars()` helper (zero `no-control-regex` warnings even with ESLint `--no-inline-config`, zero inline `eslint-disable` comments remaining).
  - Added `.github/dependabot.yaml` for monthly `github-actions` and `npm` update checks.
  - Added a dedicated `## Update` section and standardized `## Configuration` examples with copy-pasteable trailing commas in `README.md`.

## [1.0.1] - 2026-12-28

### Improved & Fixed
- **JMA Bosai Nowcast (`jma`) — Unified Numeric Clouds & Even-Zoom Fix:**
  - Added the official 8-color JMA `hrpns` palette decoder (`tilePixelMode: "jma-hrpns"`) in `lib/analysis.js`, `providers/jma.js`, and `radarRenderer.js`, decoding Japanese radar tiles into numeric `mm/h` for DWD-grade value-space cloud smoothing (`cloudBlur`), optical-flow advection morphing, unified Dark/Light LUT colors, and 1:1 radar-to-sparkline synchronization (plus dry radar-first Open-Meteo skipping).
  - Fixed JMA tile zoom selection by snapping `tileZoom` to JMA's populated even zoom levels (`4, 6, 8, 10`), preventing blank 334-byte PNG responses at odd zooms (`zoomLevel: 7` / `9`).
- **ECCC MSC GeoMet (`eccc`) & KNMI (`knmi`) — 9/9 Providers Unified Numerically:**
  - Added the official ECCC GeoMet 1 km rain & snow WMS RGB decoder (`tilePixelMode: "eccc-radar"`) and the official KNMI ADAGUC WMS RGB decoder (`tilePixelMode: "knmi-radar"`) in `lib/analysis.js`, `providers/eccc.js`, `providers/knmi.js`, and `radarRenderer.js`. All 9 built-in providers worldwide now share the exact same DWD-grade value-space cloud smoothing, smooth transparent-to-colored cloud edges, unified Dark/Light LUT, and 1:1 radar-to-sparkline synchronization.
- **Dedicated Ice-Blue Snow Color Palette (`precipType === "snow"`):**
  - Automatically switches radar clouds, sparkline bars, and the legend bar to a distinct icy-blue → royal-blue → indigo-violet snow palette (in both Dark and Bright Mode) whenever snow is detected, clearly distinguishing snow from rain's cyan → green → yellow → red → magenta palette.
- **README Previews:**
  - Delta-optimized all 4 preview GIFs (`-33%` total size, ~1.9 MB saved at identical visual quality and calm playback speed) and added a Dark & Bright Chart-Only preview image (`assets/demo-chart-only.png`).

## [1.0.0] - 2026-12-28

### Added
- Initial standalone release of **MMM-UniversalRainRadar** with zero runtime dependencies, zero CDN scripts, and zero API keys required.
- Extensible provider architecture under `providers/` (shared core in `lib/http.js`, `lib/cache.js`, `lib/geo.js`, `lib/analysis.js`) with automatic geo-routing (`provider: "auto"`) and explicit manual selection (`provider: "<id>"`):
  - **DWD / Bright Sky (`dwd`)**: Raw 1×1 km grid, smooth advection morphing, precipitation classification, and official DWD weather alerts for Germany, Switzerland, Czechia, Luxembourg, Eastern France & Western Poland.
  - **GeoSphere Austria (`geosphere`)**: Official 1×1 km INCA nowcast grid (`nowcast-v1-15min-1km`, CC BY 4.0) with `latlon` grid projection & smooth advection morphing for Austria, Slovenia, Western Slovakia, Northern Croatia, Western Hungary, and South Tyrol / NE Italy.
  - **KNMI ADAGUC (`knmi`)**: Smooth bilinear past + 2h 5-minute nowcast WMS for the Netherlands & Belgium core, protected by a strict 1 req/s per-IP backend queue, frame budget, and 403/429 negative caching.
  - **MET Norway / Yr (`metno`)**: Official Nordic radar observations + 2h 5-minute nowcast tiles (`tiles.yr.no`, CC BY 4.0) decoded into numeric mm/h with DWD-grade value-space smoothing & advection morphing for Norway, Sweden, Finland, and Denmark.
  - **ECCC MSC GeoMet (`eccc`)**: 1 km Canadian radar + 6-minute extrapolation nowcast with automatic rain/snow layer switching (`RADAR_1KM_RRAI`/`RSNO` + extrapolation) and piecewise US/Canada border routing.
  - **Seamless 2-Hour US CONUS Hybrid (`librewxr` + IEM HRRR) & Upgraded Numeric `iem`**: In US CONUS, `auto` seamlessly pairs LibreWXR raw dBZ tiles (`-30..+60 min`) with parallel IEM HRRR Hour-2 WMS frames (`+65/+75..+120 min`) decoded via the official 0.5-dBZ N0Q color table into the exact same numeric `mm/h` scale, clutter-filtered (`< 5 dBZ`), advection-resampled onto a uniform step cadence (`10/15/20/30 min`), 1:1 synced with the footer sparkline, and smoothly blended across Hour 1 → Hour 2. Standalone `provider: "iem"` also decodes NEXRAD + HRRR numerically with optical-flow NOW-blending and multi-instance request pacing/retry recovery.
  - **JMA Bosai Nowcast (`jma`)**: Official 5-minute high-resolution precipitation nowcast tiles for Japan up to zoom 10 (with dry 404 transparent placeholder caching).
  - **LibreWXR (`librewxr`)**: Worldwide forecast-capable fallback (`-2h .. +1h` globally, `-2h .. +2h` in US CONUS), supporting `customApiUrl` for self-hosted instances.
  - **MET Norway Global (`metno-global`)**: Worldwide institutional precipitation forecast fallback (`precipitation-amount`, CC BY 4.0).
- **Zero-Overlay V2 Cockpit UI & Slim Sparkline Footer:**
  - All header details (location label, tabular-nums frame timestamp, countdown, and compact inline top legend) dock cleanly above the map with **0% radar occlusion** and full Bright Mode (`darkMode: false`) styling; active severe weather warnings appear in their own compact full-width docked strip directly above the cockpit so even long alerts stay 100% readable on narrow tiles (0 px overhead when inactive).
  - Preserves all legend placements (`legendPosition: "top" | "bottom" | "left" | "right"` and `showLegend: false`), minimalist headerless mode (`showHeader: false`), and countdown-only header (`showTimestamp: false`).
  - Slimmer sparkline footer with direct active-bar highlighting (no extra cursor track) and dynamic horizon alignment.
- **Official Severe Weather Warning Badges (40 Countries, `showAlerts`):** Keyless point, polygon, and MeteoAlarm CAP/EMMA feeds across Europe, USA (NOAA/NWS), Canada (ECCC EN/FR), Austria (GeoSphere), Norway (MET Norway MetAlerts), Sweden (SMHI), and Hong Kong (HKO), with 4-second multi-alert rotation and optional `alertRegion` override.
- **Worldwide Hybrid Open-Meteo Integration:** Provides 15-minute point forecasts (with hourly fallback and radar-first dry skip on live-analysis providers) so Auto-Hide (`alwaysVisible: false`), sparklines, countdowns, rain/snow/sleet/hail detection, and `displayMode: "chartOnly"` work globally.
- **Dual-Path Zero-Dependency Renderer (`radarRenderer.js`):** Native OSM XYZ basemap combined with `RadarGridRenderer` and `RadarImageRenderer` (14-px overscan halo + edge clamping for artifact-free diagonal advection, optical-flow motion estimation, and dirty-rect canvas uploads).
- **36 Built-In Languages, Lifecycle & Security:** Full translations (`ar`, `bg`, `cs`, `da`, `de`, `el`, `en`, `es`, `et`, `fi`, `fr`, `hi`, `hr`, `hu`, `id`, `is`, `it`, `ja`, `ko`, `lt`, `lv`, `nb`, `nl`, `pl`, `pt`, `ro`, `ru`, `sk`, `sl`, `sv`, `th`, `tr`, `uk`, `vi`, `zh-cn`, `zh-tw`), `MMM-pages`/`MMM-Carousel` suspend/resume poll deferral, PIR/screen-off 0% GPU pause, token-only Express frame proxy, `redirect: "error"`, streaming byte limits, Draft-07 `config.schema.json`, ESLint, CI, 48 unit tests, and full repository Wiki under `wiki/`.
