# Changelog

All notable changes to `MMM-UniversalRainRadar` are documented in this file.

## [0.1.0] - 2026-12-21

### Added
- Initial standalone release of **MMM-UniversalRainRadar** with zero runtime dependencies, zero CDN scripts, and zero API keys required.
- Extensible provider architecture under `providers/` with automatic geo-routing (`provider: "auto"`) and explicit manual selection (`provider: "<id>"`):
  - **DWD / Bright Sky (`dwd`)**: Raw 1×1 km grid, smooth advection morphing, precipitation classification, and official DWD weather alerts for Germany, Switzerland, Czechia, Luxembourg, Eastern France & Western Poland.
  - **GeoSphere Austria (`geosphere`)**: Official 1×1 km INCA nowcast grid (`nowcast-v1-15min-1km`, CC BY 4.0) with `latlon` grid projection & smooth advection morphing for Austria, Slovenia, Western Slovakia, Northern Croatia, Western Hungary, and South Tyrol / NE Italy.
  - **KNMI ADAGUC (`knmi`)**: Smooth bilinear past + 2h 5-minute nowcast WMS for the Netherlands & Belgium core, protected by a strict 1 req/s per-IP backend queue and frame budget.
  - **MET Norway / Yr (`metno`)**: Official Nordic radar observations + 2h 5-minute nowcast tiles (`tiles.yr.no`, CC BY 4.0) decoded into numeric mm/h with DWD-grade value-space smoothing & advection morphing for Norway, Sweden, Finland, and Denmark.
  - **ECCC MSC GeoMet (`eccc`)**: 1 km Canadian radar + 6-minute extrapolation nowcast with automatic rain/snow layer switching (`RADAR_1KM_RRAI`/`RSNO` + extrapolation) and piecewise US/Canada border routing.
  - **IEM NEXRAD + HRRR (`iem`)**: US CONUS NEXRAD WMS-T past frames paired with dynamic `model_init_utc`-aligned 15-minute HRRR forecast reflectivity layers (with graceful NEXRAD fallback).
  - **JMA Bosai Nowcast (`jma`)**: Official 5-minute high-resolution precipitation nowcast tiles for Japan up to zoom 10.
  - **LibreWXR (`librewxr`)**: Worldwide forecast-capable fallback (`-2h .. +1h`), supporting `customApiUrl` for self-hosted instances.
  - **MET Norway Global (`metno-global`)**: Worldwide institutional precipitation forecast fallback (`precipitation-amount`, CC BY 4.0).
- **Worldwide Hybrid Open-Meteo Integration:** Provides 15-minute point forecasts (with hourly fallback) for non-DWD providers so Auto-Hide (`alwaysVisible: false`), 2h sparkline, countdown, rain/snow/sleet/hail detection, and `displayMode: "chartOnly"` work globally.
- **Dual-Path Zero-Dependency Renderer (`radarRenderer.js`):** Native OSM XYZ basemap combined with `RadarGridRenderer` (raw numeric grids supporting both DWD polar-stereographic and GeoSphere `latlon` projections) and `RadarImageRenderer` (EPSG:3857-aligned WMS & XYZ tile overlays with optical-flow advection morphing and premultiplied RGBA Gaussian feathering).
- **Dynamic Sparkline Horizon & 36 Languages:** Footer forecast sparkline duration automatically aligns to the active radar's actual forecast horizon; includes full translations for 36 worldwide languages (`ar`, `bg`, `cs`, `da`, `de`, `el`, `en`, `es`, `et`, `fi`, `fr`, `hi`, `hr`, `hu`, `id`, `is`, `it`, `ja`, `ko`, `lt`, `lv`, `nb`, `nl`, `pl`, `pt`, `ro`, `ru`, `sk`, `sl`, `sv`, `th`, `tr`, `uk`, `vi`, `zh-cn`, `zh-tw`).
- **Security & Performance:** Token-only Express frame cache route (zero SSRF, zero CORS issues), `redirect: "error"`, streaming byte limits, retry backoff, PIR/screen-off GPU pause, `@container` compact scaling, dynamic provider legend gradients & attribution.
- Full Draft-07 `config.schema.json`, ESLint flat config, GitHub Actions CI, unit tests, and repository Wiki under `wiki/` (including complete 195+ worldwide country coverage table and European API audit).
