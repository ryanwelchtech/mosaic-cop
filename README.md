# MOSAIC — Multi-Source Common Operating Picture

A forward-deployed data-integration console that fuses heterogeneous feeds — radar tracks, ADS-B, AIS, and free-text intelligence reporting, plus one **live external source** — into a single correlated common operating picture, then runs a geofence/watchlist rule engine over it to raise operator alerts. This is the Forward Deployed Engineering pattern in miniature: take messy, differently-shaped sources and turn them into one decision-ready picture with provenance and workflow.

**Live demo:** https://mosaic-cop.vercel.app

![MOSAIC demo](docs/demo.gif)

> Synthetic, unclassified scenario with one real live feed (Open-Meteo METOC). Portfolio demonstration only.

---

## Why this exists

The hard part of an operational picture is rarely the map — it's the integration: every sensor and reporting channel speaks a different format, uses a different identifier (or none), and disagrees about position and identity. A Forward Deployed Engineer's job is to build the pipeline that reconciles all of that into typed, correlated objects an operator can act on. MOSAIC implements that whole path — ingest → normalize → correlate → rule engine → operator UI — including the two things that make it real: fusing a non-cooperative radar track with a cooperative ADS-B contact, and enriching an anonymous track's identity from an unstructured intel report until it trips a watchlist.

## High-level architecture

```mermaid
flowchart LR
    subgraph Sources["Heterogeneous sources"]
        R[Radar<br/>JSON track feed]
        A[ADS-B<br/>CSV 1090ES]
        S[AIS<br/>JSON NMEA]
        I[Intel reports<br/>free text]
        M[Open-Meteo METOC<br/>LIVE REST]
    end
    subgraph Adapters["Source adapters"]
        R --> N[Normalize to<br/>Observation schema]
        A --> N
        S --> N
        I --> EX[Regex entity<br/>extraction]
        EX --> N
    end
    subgraph Fusion["Integration engine"]
        N --> RES[Identity resolution<br/>keys + spatial gating]
        RES --> ENT[(Correlated<br/>entities + provenance)]
        N --> LINK[Report link +<br/>identity enrichment]
        LINK --> ENT
        ENT --> RULES[Rule engine<br/>geofence · watchlist ·<br/>non-cooperative · lost]
        RULES --> AL[(Alerts)]
    end
    subgraph UI["Operator console (React + Canvas)"]
        ENT --> MAP[Common operating picture]
        ENT --> TAB[Track table + entity detail]
        AL --> FEED[Alert feed]
        M --> HEALTH[Source health panel]
    end
```

### Module map

| Module | Responsibility |
|---|---|
| [`src/sim/ontology.ts`](src/sim/ontology.ts) | Shared entity/observation/alert schema, AO geography, projection, geofence polygon, watchlists |
| [`src/sim/scenario.ts`](src/sim/scenario.ts) | Scripted multi-track scenario serialized into each source's native wire format |
| [`src/sim/adapters.ts`](src/sim/adapters.ts) | Per-source parsers (JSON/CSV/free-text) → normalized observations; live Open-Meteo METOC adapter |
| [`src/sim/fusion.ts`](src/sim/fusion.ts) | Identity resolution, source fusion, report link/enrichment, staleness, rule/alert engine |
| [`src/App.tsx`](src/App.tsx) | Map, track table, entity-detail/provenance, alert feed, source-health panel, time controls |

## Low-level technical detail

### 1. Heterogeneous ingest — real parsing, not a shared mock

Each source emits its *own* wire format and the adapters do real parsing:

- **Radar** → JSON array of tracks with a track number, flight level, and kinematics — but **no identity**.
- **ADS-B** → CSV lines (`hex,callsign,lat,lon,alt,gs,trk`) — cooperative identity, civil.
- **AIS** → JSON vessel records keyed by MMSI.
- **Intel reports** → free text, run through regex extractors that pull out callsigns, track numbers, and MMSIs.

They all normalize to one `Observation` schema, which is the only thing the fusion engine sees. Swapping the scripted scenario for a real live feed is a matter of writing one more adapter.

### 2. Entity resolution and source fusion

Every observation is correlated into an entity two ways:

1. **Identity keys** — callsign, hex, MMSI, and track number are resolved through an index. This is how a radar plot and an ADS-B contact for the same airliner collapse into **one** entity whose provenance shows `radar + adsb`.
2. **Spatial-kinematic gating** — when an observation carries no matching identity (a radar-only track), it's associated to the nearest existing entity of the same type within a distance gate, or seeds a new "unknown" entity.

The result is a de-duplicated object model where each entity records exactly which sources contributed to it — the provenance an operator needs to trust the picture.

### 3. Unstructured-report enrichment — the payoff

The scenario includes a non-cooperative military track seen *only* by radar, so it starts as an anonymous "Unknown air contact." When a HUMINT report arrives — *"correlates track TRK7731 to PLAAF41, hostile intent probable"* — the engine:

1. links the report to the radar-track entity (via the track number it references),
2. **enriches that entity's identity** with the callsign the report supplies (`PLAAF41`),
3. re-checks the watchlist, which `PLAAF41` is on, and
4. reclassifies the entity as hostile and fires a watchlist alert.

Watch the yellow "unknown" contact turn red the moment the report lands — an anonymous radar blip becoming a named, watchlisted, hostile track purely from fusing structured and unstructured sources.

### 4. Rule engine

A small forward-chaining rule engine runs each tick over the entities and raises deduplicated alerts:

- **Geofence** — entity position inside the restricted-zone polygon (point-in-polygon).
- **Watchlist** — resolved identity matches a callsign/MMSI watchlist.
- **Non-cooperative** — an aircraft held by radar but not ADS-B inside the AO (a track that isn't squawking).
- **Went dark** — a previously cooperative track that stops updating past a timeout (AIS switched off / track lost).

### 5. Live external integration

The source-health panel includes a genuinely **live** feed: current METOC (temperature and wind) for the AO pulled from the public, keyless, CORS-enabled Open-Meteo API, refreshed on an interval and degrading gracefully if unreachable. It's a small thing, but it proves the console integrates real external data, not just the scripted scenario.

## Running locally

```bash
npm install
npm run dev
npm run build
```

**Things to try:** watch the unknown radar track turn hostile when the HUMINT report lands · click an airliner and see `radar + adsb` under FUSED SOURCES · click the military track to follow its links to the reports that named it · toggle the ADS-B source off and watch cooperative aircraft lose their identity · watch a vessel "go dark" and trip the lost-track alert.

## Honest scope

Deliberate simplifications with clear upgrade paths: a scripted scenario rather than persistent live tactical feeds (the adapter interface is where real ADS-B/AIS APIs slot in), a greedy nearest-neighbor associator rather than a full multi-hypothesis tracker, rule-based rather than learned classification, and an in-memory store rather than a streaming backbone. The ingest → ontology → fusion → rules boundaries are drawn so each of those is a contained replacement.

## License

MIT — © Ryan Welch
