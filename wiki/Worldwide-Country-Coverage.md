# Worldwide Country Coverage (`provider: "auto"`)

This page lists **all 195 UN-recognized countries** (plus major territories) and shows which radar provider `MMM-UniversalRainRadar` selects automatically when `provider: "auto"` is configured.

- Every automatic provider is **free**, requires **zero API keys**, and includes **animated map forecast/nowcast**.
- All non-DWD providers are paired automatically with **Open-Meteo** for global 15-minute sparklines, countdowns, rain/snow/sleet/hail detection, Auto-Hide, and `chartOnly` mode.
- Full technical details (endpoints, protocols, forecast windows, rate limits, licenses) for every provider ID below are documented in **[Providers & Coverage](Providers-and-Coverage.md)**.

---

## Europe (46 Countries & Microstates)

| Country | Automatic Radar Provider (`auto`) | Companion / Resilience Fallback | Regional Notes |
|---|---|---|---|
| **Albania** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Andorra** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Austria** | `geosphere` | Open-Meteo / `dwd` → `librewxr` | Full 1 km GeoSphere Austria INCA nowcast (`-60..+120 min`); `dwd` selectable manually |
| **Belarus** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Belgium** | `knmi` (west/core) / `dwd` (far east) | Open-Meteo / `dwd` → `librewxr` | Brussels, Antwerp, Ghent, Bruges → `knmi`; Eupen/East Ardennes (`> 6.0°E`) → `dwd` |
| **Bosnia and Herzegovina** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Bulgaria** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Croatia** | `geosphere` (north) / `librewxr` (south) | Open-Meteo / `librewxr` | Zagreb, Rijeka, Istria (`≥ 45.55°N`) → `geosphere`; Dalmatia/Split/Dubrovnik → `librewxr` |
| **Cyprus** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Czechia (Czech Republic)** | `dwd` (west/central) / `geosphere` (south) / `librewxr` (far east) | Native (DWD) or Open-Meteo / `librewxr` | Prague, Plzeň, Ostrava-west → `dwd`; Brno/South Moravia → `geosphere` |
| **Denmark** | `metno` | Open-Meteo / `dwd` → `librewxr` | Copenhagen, Aarhus, Odense, Aalborg → `metno` (full Nordic 5-min composite) |
| **Estonia** | `librewxr` | Open-Meteo / `metno-global` | Excluded from `metno` auto-route (outside MET Norway radar mask) |
| **Finland** | `metno` | Open-Meteo / `librewxr` | Helsinki, Tampere, Turku, Oulu, Lapland → `metno` (5-min Nordic nowcast) |
| **France** | `librewxr` (most) / `dwd` (east) | Open-Meteo / `metno-global` | Alsace/Lorraine (Strasbourg, Metz, Mulhouse) → `dwd`; Paris, Lyon, Marseille, rest → `librewxr` |
| **Germany** | `dwd` | Native DWD (grid + weather + alerts) / `geosphere` or `librewxr` | 100% native 1 km 5-min DWD RV grid + official DWD severe weather warnings |
| **Greece** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Holy See (Vatican City)** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Hungary** | `geosphere` (west) / `librewxr` (central/east) | Open-Meteo / `librewxr` | Győr, Sopron, Szombathely (`≤ 17.70°E`) → `geosphere`; Budapest & east → `librewxr` |
| **Iceland** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Ireland** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Italy** | `librewxr` (most) / `geosphere` (far north) | Open-Meteo / `metno-global` | South Tyrol, Trentino, Friuli, Northern Veneto (`≥ 45.55°N`) → `geosphere`; Milan, Rome, Naples, rest → `librewxr` |
| **Kosovo** *(territory)* | `librewxr` | Open-Meteo / `metno-global` | — |
| **Latvia** | `librewxr` | Open-Meteo / `metno-global` | Excluded from `metno` auto-route (outside MET Norway radar mask) |
| **Liechtenstein** | `dwd` (north) / `geosphere` (east/manual) | Native (DWD) or Open-Meteo | Covered by both `dwd` and `geosphere` |
| **Lithuania** | `librewxr` | Open-Meteo / `metno-global` | Excluded from `metno` auto-route (outside MET Norway radar mask) |
| **Luxembourg** | `dwd` (east/city) / `knmi` (west) | Native (DWD) or Open-Meteo | Luxembourg City (`6.13°E`) → `dwd`; western border (`≤ 6.0°E`) → `knmi` |
| **Malta** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Moldova** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Monaco** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Montenegro** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Netherlands** | `knmi` (west/central) / `dwd` (far east) | Open-Meteo / `dwd` → `librewxr` | Amsterdam, Rotterdam, Utrecht, Eindhoven → `knmi`; far east (`> 6.0°E`, Groningen/Enschede) → `dwd` |
| **North Macedonia** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Norway** | `metno` | Open-Meteo / `librewxr` | Oslo, Bergen, Trondheim, Tromsø → `metno` (5-min Nordic nowcast) |
| **Poland** | `dwd` (west) / `librewxr` (central/east) | Native (DWD) or Open-Meteo | Szczecin, Poznań, Wrocław (western border) → `dwd`; Warsaw, Kraków, Gdańsk → `librewxr` |
| **Portugal** | `librewxr` | Open-Meteo / `metno-global` | Mainland, Madeira, Azores |
| **Romania** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Russia** | `librewxr` | Open-Meteo / `metno-global` | European & Asian Russia (St. Petersburg excluded from `metno`) |
| **San Marino** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Serbia** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Slovakia** | `geosphere` (west) / `librewxr` (central/east) | Open-Meteo / `librewxr` | Bratislava & western Slovakia (`≤ 17.70°E`) → `geosphere`; Košice & central/east → `librewxr` |
| **Slovenia** | `geosphere` | Open-Meteo / `dwd` → `librewxr` | 100% covered by GeoSphere Austria INCA 1 km nowcast (Ljubljana, Maribor, Koper) |
| **Spain** | `librewxr` | Open-Meteo / `metno-global` | Mainland, Balearic Islands, Canary Islands |
| **Sweden** | `metno` | Open-Meteo / `librewxr` | Stockholm, Gothenburg, Malmö, Umeå, Kiruna → `metno` (5-min Nordic nowcast) |
| **Switzerland** | `dwd` | Native DWD / `geosphere` or `librewxr` | Zurich, Bern, Basel, Geneva, Lucerne → `dwd` (5-min); `geosphere` also available in eastern CH |
| **Ukraine** | `librewxr` | Open-Meteo / `metno-global` | — |
| **United Kingdom** | `librewxr` | Open-Meteo / `metno-global` | England, Scotland, Wales, Northern Ireland (Met Office DataHub requires an API key) |
| **Faroe Islands** *(territory)* | `librewxr` | Open-Meteo / `metno-global` | — |

---

## North & Central America & Caribbean (23 Countries + Major Territories)

| Country | Automatic Radar Provider (`auto`) | Companion / Resilience Fallback | Regional Notes |
|---|---|---|---|
| **Antigua and Barbuda** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Bahamas** | `librewxr` | Open-Meteo / `metno-global` | Northern islands near Florida (`≥ 24°N, ≤ -66.5°W`) may route via `iem` |
| **Barbados** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Belize** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Canada** | `eccc` | Open-Meteo / `librewxr` | Toronto, Ottawa, Montreal, Vancouver, Calgary, Halifax → `eccc` (auto rain/snow layers) |
| **Costa Rica** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Cuba** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Dominica** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Dominican Republic** | `librewxr` | Open-Meteo / `metno-global` | — |
| **El Salvador** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Grenada** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Guatemala** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Haiti** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Honduras** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Jamaica** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Mexico** | `librewxr` (central/south) / `iem` (northern border) | Open-Meteo / `metno-global` | Northern border states (`≥ 24°N`) overlap NEXRAD/HRRR (`iem`); Mexico City & south → `librewxr` |
| **Nicaragua** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Panama** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Saint Kitts and Nevis** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Saint Lucia** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Saint Vincent and the Grenadines** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Trinidad and Tobago** | `librewxr` | Open-Meteo / `metno-global` | — |
| **United States** | `iem` (CONUS) / `librewxr` (AK, HI, territories) | Open-Meteo / `librewxr` → `metno-global` | Lower 48 states → `iem` (NEXRAD + HRRR 15-min forecast); Alaska, Hawaii, Puerto Rico → `librewxr` |
| **Greenland** *(territory)* | `librewxr` | Open-Meteo / `metno-global` | — |
| **Puerto Rico** *(territory)* | `librewxr` | Open-Meteo / `metno-global` | — |

---

## South America (12 Countries)

| Country | Automatic Radar Provider (`auto`) | Companion / Resilience Fallback | Regional Notes |
|---|---|---|---|
| **Argentina** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Bolivia** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Brazil** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Chile** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Colombia** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Ecuador** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Guyana** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Paraguay** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Peru** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Suriname** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Uruguay** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Venezuela** | `librewxr` | Open-Meteo / `metno-global` | — |

---

## Asia (48 Countries + Major Territories)

| Country | Automatic Radar Provider (`auto`) | Companion / Resilience Fallback | Regional Notes |
|---|---|---|---|
| **Afghanistan** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Armenia** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Azerbaijan** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Bahrain** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Bangladesh** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Bhutan** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Brunei** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Cambodia** | `librewxr` | Open-Meteo / `metno-global` | — |
| **China** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Georgia** | `librewxr` | Open-Meteo / `metno-global` | — |
| **India** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Indonesia** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Iran** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Iraq** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Israel** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Japan** | `jma` | Open-Meteo / `librewxr` | High-resolution JMA Bosai 5-min nowcast (`hrpns`, `z ≤ 10`, `-60..+60 min`) |
| **Jordan** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Kazakhstan** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Kuwait** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Kyrgyzstan** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Laos** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Lebanon** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Malaysia** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Maldives** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Mongolia** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Myanmar** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Nepal** | `librewxr` | Open-Meteo / `metno-global` | — |
| **North Korea** | `librewxr` | Open-Meteo / `metno-global` | Eastern coast near Sea of Japan falls inside `jma` manual box |
| **Oman** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Pakistan** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Palestine** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Philippines** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Qatar** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Saudi Arabia** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Singapore** | `librewxr` | Open-Meteo / `metno-global` | — |
| **South Korea** | `librewxr` (west) / `jma` (east) | Open-Meteo / `librewxr` | Busan/eastern coast overlaps `jma` (`≥ 122°E`); `librewxr` covers all of Korea |
| **Sri Lanka** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Syria** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Tajikistan** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Thailand** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Timor-Leste** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Turkey** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Turkmenistan** | `librewxr` | Open-Meteo / `metno-global` | — |
| **United Arab Emirates** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Uzbekistan** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Vietnam** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Yemen** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Hong Kong** *(territory)* | `librewxr` | Open-Meteo / `metno-global` | — |
| **Macau** *(territory)* | `librewxr` | Open-Meteo / `metno-global` | — |
| **Taiwan** *(territory)* | `librewxr` | Open-Meteo / `metno-global` | Northern tip overlaps `jma` manual box |

---

## Africa (54 Countries)

| Country | Automatic Radar Provider (`auto`) | Companion / Resilience Fallback | Regional Notes |
|---|---|---|---|
| **Algeria** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Angola** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Benin** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Botswana** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Burkina Faso** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Burundi** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Cabo Verde** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Cameroon** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Central African Republic** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Chad** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Comoros** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Congo (Republic of the)** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Côte d'Ivoire** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Democratic Republic of the Congo** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Djibouti** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Egypt** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Equatorial Guinea** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Eritrea** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Eswatini** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Ethiopia** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Gabon** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Gambia** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Ghana** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Guinea** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Guinea-Bissau** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Kenya** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Lesotho** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Liberia** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Libya** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Madagascar** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Malawi** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Mali** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Mauritania** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Mauritius** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Morocco** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Mozambique** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Namibia** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Niger** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Nigeria** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Rwanda** | `librewxr` | Open-Meteo / `metno-global` | — |
| **São Tomé and Príncipe** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Senegal** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Seychelles** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Sierra Leone** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Somalia** | `librewxr` | Open-Meteo / `metno-global` | — |
| **South Africa** | `librewxr` | Open-Meteo / `metno-global` | — |
| **South Sudan** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Sudan** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Tanzania** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Togo** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Tunisia** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Uganda** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Zambia** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Zimbabwe** | `librewxr` | Open-Meteo / `metno-global` | — |

---

## Oceania (14 Countries)

| Country | Automatic Radar Provider (`auto`) | Companion / Resilience Fallback | Regional Notes |
|---|---|---|---|
| **Australia** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Fiji** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Kiribati** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Marshall Islands** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Micronesia (Federated States of)** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Nauru** | `librewxr` | Open-Meteo / `metno-global` | — |
| **New Zealand** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Palau** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Papua New Guinea** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Samoa** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Solomon Islands** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Tonga** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Tuvalu** | `librewxr` | Open-Meteo / `metno-global` | — |
| **Vanuatu** | `librewxr` | Open-Meteo / `metno-global` | — |

---

> **Want to add a new free, keyless, forecast-capable regional radar provider?** See **[Adding New Providers](Adding-Providers.md)** for the step-by-step developer guide.
