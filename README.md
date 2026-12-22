# Tranqui

Calm bike routes for Barcelona and Copenhagen. Tranqui is a progressive web app. Everything runs on the phone, and it works with no internet connection: the map, place search, route calculation and navigation. It uses no API keys and no outside services.

For each trip it compares three routes:

| Mode | What it does |
|---|---|
| Calm | Keeps away from busy roads, traffic lights and high NO₂. Accepts a longer ride. |
| Balanced | Quick and pleasant. Avoids the worst roads, but does not make long detours. |
| Fast | Most direct. Traffic lights count only for the time they cost. |

Where a one-way street would force a loop round the block, a route can tell you to walk your bike a short way on the pavement against the one-way street. Calm and Balanced prefer a short walk to a loop in traffic. Fast walks only when walking is quicker. Walking sections are dotted on the map, and the instructions say where to get off and on again.

## Using it on a phone

- **City:** on first use, the app opens the city you are in, or asks. To change city, tap its name on the start sheet. Each city you open is saved on the phone (Barcelona 40 MB, Copenhagen 25 MB) and works offline.
- **Choose a destination:** type in "Where to?", tap the map and choose "Go here", or press and hold the map.
- **Recent destinations** and "My location" appear when you tap a search field.
- **The bottom sheet** shows the route choice and Start. Swipe it up, or tap the handle, for details: lanes, busy roads, NO₂, data sources.
- **Lanes and Air** draw the cycle network and the NO₂ map. A filled button means the layer is on.
- **Navigation:** the screen stays on, the voice reads each turn, and Android phones vibrate before a turn. Each turn is announced twice: about 25 seconds before it, and at the turn. Phones give a GPS fix about once a second at best, and each fix arrives late. So between fixes, the app moves you on along the route at your measured speed, for up to 4 seconds. The dot, the map, the distance to the turn and the announcements use this position. If you leave the route, a new route comes within a few seconds. It starts on the street you are on, in the direction you ride. Where the street is two-way, it can tell you to turn around. Keep the app open on the screen: browsers stop the GPS when the screen is off or another app is in front (see Limits).
- **Install:** iOS Safari: Share > Add to Home Screen. Android Chrome: menu > Install app.

## How it works

A build script prepares four static files for each city, in `data/<city>/`. The app loads them once and keeps them on the phone.

| File | Contents | Source |
|---|---|---|
| `streets.<hash>.json` | Street network: road types, lanes, speed limits, truck tags, cycle lanes, traffic lights, and the yearly NO₂ value of each street segment | OpenStreetMap (daily Geofabrik extracts of Catalonia and Denmark); NO₂ map of the city |
| `places.<hash>.json` | Search index: street names, addresses, named places | OpenStreetMap |
| `map.<hash>.pmtiles` | Vector map, drawn on the phone | Protomaps daily build of OpenStreetMap |
| `manifest.json` | File names, data dates, area | Build script |

A file name changes when its content changes. The app reads the `manifest.json` of the open city each time it opens with a connection, and downloads only files that changed.

## Publish on GitHub Pages (recommended)

1. Put this folder in a GitHub repository, on the `main` branch.
2. In the repository: Settings > Pages > Build and deployment > Source: **GitHub Actions**.
3. Push. The workflow `.github/workflows/pages.yml` builds the data and publishes the site. It runs again every Monday, so the data is never more than a week old.

If deployment reports `Get Pages site failed`, enable Pages and select **GitHub Actions** as the source in the repository settings, then rerun the workflow.

A build takes a few minutes. Most of the time is the download of the OpenStreetMap extracts (Catalonia 270 MB, Denmark 500 MB) and the maps.

## Build and test on your computer

Needs Node 20 or newer.

```
node build/build.mjs          # downloads and builds data/ for all cities (a few minutes)
                              # keeps the OpenStreetMap download in build/.cache for 20 hours
node build/serve.mjs          # http://localhost:8000
```

To test navigation at your desk, open `http://localhost:8000/?sim`. A simulated GPS rides the route at 18 km/h, with one fix each second. `?sim=3` gives one fix each 3 seconds, to see the position between fixes. During navigation, press and hold the map (right-click on a computer) to put the rider somewhere else, for example one block off the route. You then see and hear the new route.

Use `build/serve.mjs` for local tests. The map file is read in parts (HTTP range requests), and `python -m http.server` does not support these. GitHub Pages and most static hosts do.

The script downloads the `pmtiles` tool from GitHub when it is not on your PATH.

Options:

- `--city copenhagen`: build only this city.
- `--update-no2`: download the air maps again. The build normally uses the copies in `build/no2/`, because the Barcelona server refuses downloads from GitHub. When Barcelona publishes a new year, run this on your computer and commit the changed file.
- `--bbox minLon,minLat,maxLon,maxLat`: another area, together with `--city`. The default areas are in `cities.js`. Barcelona: also L'Hospitalet, Esplugues, Sant Adrià and parts of Badalona and Cornellà. Copenhagen: also Frederiksberg, the airport, Hellerup and parts of Gentofte, Rødovre and Hvidovre. A larger area makes all files larger.
- `--maxzoom 15`: most detailed map level. Each level up roughly doubles the map file.

### Add a city

1. Add an entry to `cities.js`: name, area, air values, and the words and postcode format for search.
2. Add its sources to `SOURCES` in `build/build.mjs`: the OpenStreetMap extract, and a function that reads its air map.
3. Add a test ride to `test/cities.test.js`.

## NO₂ data

| | Barcelona | Copenhagen |
|---|---|---|
| Source | City air map | Copenhagen Air View |
| Method | Model, yearly mean 2024 | Measured by a car on every street, November 2018 to March 2020; long-term mean |
| Air colours: green, amber, red | ≤ 30, 30–40, > 40 µg/m³ | ≤ 20, 20–30, > 30 µg/m³ |
| Fumes factor 0 and 1 at | 20 and 40 µg/m³ | 10 and 30 µg/m³ |
| Estimate with no map value | 25, up to about 55 on a main road | 11, up to about 34 on a main road |

Copenhagen has cleaner air: half of its street segments are at 17 µg/m³ or less. With the Barcelona limits, almost all of its streets would be green, and the route would ignore the differences. So the same colour means a different value in each city. The Copenhagen values are also older, from before and at the start of 2020, so the air is probably cleaner now. The difference between streets matters more for the route than the exact value.

- Barcelona: "Mapes d'immissió de la qualitat de l'aire de la ciutat de Barcelona", Barcelona City Council and the Barcelona Public Health Agency (ASPB), CC BY 4.0. The saved copy is the newest year in the catalogue (2024 in December 2026).
- Copenhagen: "Copenhagen Air View", City of Copenhagen open data, Utrecht University & Google 2021, CC BY 4.0. 28 499 street sections of about 30 m with a value.
- The Barcelona file gives a range of yearly mean NO₂ for each street section, for example 40–45 µg/m³. Tranqui uses the middle of the range.
- Each OpenStreetMap segment takes the value of the nearest street section within 20 m that runs in the same direction (within 35°). A cycle path beside an avenue gets the value of the avenue.
- The maps cover the city only. Outside it, Tranqui estimates NO₂ from the road type (see the table).
- The route sheet shows the mean NO₂ along each route, and how much of the route has a value from the map.
- The Air button shows the map. The EU yearly limit is 40 µg/m³, and 20 from 2030. The WHO guideline is 10.

## How a route is scored

`router.js` gives each street segment a cost:

```
cost = seconds × (1 + S × stress + P × fumes − I × infra) + SIG × signalled junctions
```

- **stress**: traffic. It comes from the road class, the number of lanes, the speed limit and truck tags (`hgv`, `maxweight`). A protected cycle track cuts it to 25 %. A painted lane cuts it to 60 %.
- **fumes**: (NO₂ − 20) / 20 in Barcelona, (NO₂ − 10) / 20 in Copenhagen, from 0 to 2.5.
- **cycle path beside the road**: where OpenStreetMap says that bikes must use it (`bicycle=use_sidepath`), the road counts as slow (9 km/h), so that the route takes the path. A path with no name gets the name of the street beside it, for the instructions.
- **infra**: bonus for cycle paths, cycle tracks, living streets and pedestrian streets where cycling is allowed.
- **walking**: against a one-way street with no contraflow for bikes, you can walk your bike on the pavement at 4.5 km/h. Not on trunk roads, or where OpenStreetMap says there is no pavement (`sidewalk=no`) or no pedestrians (`foot=no`). The walking cost is multiplied by `W`, and each time you get off adds `DIS` seconds. The time estimate adds 10 s for each stop to get off.
- **signalled junctions**: signal nodes closer than 30 m are one junction. The time estimate adds 14 s for each.

The weights `S`, `P`, `I`, `SIG`, `W`, `DIS` for each mode are in the `MODES` table at the top of `router.js`.

## Files

| File | Job |
|---|---|
| `router.js` | Route engine: graph, cost model, A* search, turn instructions, new route from a moving rider |
| `nav.js` | Navigation: progress along the route, when to announce a turn, when you are off the route |
| `cities.js` | What differs between cities: area, air values, search words |
| `data.js` | Data file format: write (build) and read (app) |
| `search.js` | Place search and naming of a tapped point |
| `worker.js` | Loads the data and runs the engine and search away from the screen thread |
| `app.js`, `app.css`, `index.html` | Map, search box, route comparison, navigation |
| `sw.js`, `manifest.webmanifest`, `icons/` | Install and offline support |
| `build/build.mjs`, `build/osm.mjs`, `build/serve.mjs` | Data build, OpenStreetMap file reader (.osm.pbf, plain Node), local test server |
| `vendor/`, `fonts/` | Leaflet 1.9.4 (BSD-2), protomaps-leaflet 5.1.0 (BSD-3), Barlow (OFL) |
| `test/` | `node test/router.test.js`, `node test/nav.test.js` (simulated rides: GPS noise, missed turn, wrong way, sparse fixes, position between fixes), `node test/search.test.js`, `node test/cities.test.js data` (the built data of each city); for the data build test, see the top of `test/data.test.js` |

When you change app files, raise the number in `version.js`. Phones then load the new files and reload the app once. The start screen shows the app version. Data updates need no change.

## Limits

- **Download size:** the first visit downloads all data files. The map file is the largest.
- **Area:** only the build area. Search finds nothing outside it, and routes cannot start or end outside it.
- **NO₂ data:** it is a long-term mean, not today's air. It does not show daily or hourly changes.
- **Search:** finds what is in OpenStreetMap: streets, addresses, and named places. It accepts full addresses with postcode and district, short forms such as "c/" or "Ptge.", Spanish or Catalan spelling, and one or two wrong letters. In Copenhagen it accepts "Gl." and "Kgs.", floors ("2. tv"), and "oe" and "aa" for ø and å. A place that is not in OpenStreetMap cannot be found; you can add it at openstreetmap.org, and the next weekly build picks it up.
- **Left turns in Denmark:** a bike must cross the junction straight on, wait at the far corner, and then cross to the left. The instruction says only "Turn left".
- **Street names in the voice:** the English voice reads Catalan and Danish names with English sounds.
- **Hills:** not in the route cost. Barcelona slopes up from the sea, so a calm route can be a climb.
- **Traffic lights:** the delay is a fixed mean. The engine does not know signal timing.
- **Snapping:** start and end snap to the nearest street node, which can be up to about 60 m away.
- **Map direction:** the map does not turn to your direction of travel.
- **Screen off:** a web app gets no GPS while the screen is off or another app is in front. Navigation then stops until you come back. On iOS, the screen stays on during navigation only on iOS 16.4 or newer (18.4 or newer for an app added to the Home Screen).
- **Vibration:** iPhones do not let web apps vibrate.
- **Off the route:** the app needs two good GPS fixes away from the route (25 to 50 m, more when the signal is weak) before it finds a new route. Fixes less accurate than ± 60 m never start a new route.

## Licences and credits

Map data © OpenStreetMap contributors (ODbL). Map tiles: Protomaps (ODbL produced work). NO₂ data: Ajuntament de Barcelona and ASPB (CC BY 4.0); Copenhagen Air View, Utrecht University & Google 2021 (CC BY 4.0). The app shows these credits on the map.
