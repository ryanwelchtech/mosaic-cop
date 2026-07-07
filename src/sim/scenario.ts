import { LatLon } from './ontology';

/**
 * Scripted multi-source scenario. Rather than hand-listing every tick, tracks
 * are defined by timed waypoints and interpolated; each track declares which
 * *source* observes it and whether it broadcasts a cooperative identity. The
 * scenario then serializes each tick into the raw wire format that source
 * actually uses — JSON for radar, CSV for ADS-B, JSON for AIS, free text for
 * intel reports — so the adapters downstream do real parsing, not cheating.
 *
 * The narrative (loops every LOOP seconds):
 *  - Two airliners squawk ADS-B and are also painted by radar (source fusion).
 *  - A military flight is radar-only and non-cooperative; it penetrates the
 *    restricted zone (geofence + non-cooperative alerts).
 *  - Two vessels report AIS; one is on the watchlist, one goes dark mid-run.
 *  - Intel reports arrive referencing a callsign and an MMSI (link resolution).
 */

export const LOOP = 150; // seconds

interface Waypoint extends LatLon {
  t: number;
  altFt?: number;
}

interface TrackDef {
  id: string;
  source: 'radar' | 'adsb' | 'ais';
  type: 'aircraft' | 'vessel';
  name: string;
  callsign?: string;
  mmsi?: string;
  hex?: string;
  cooperative: boolean;
  alsoRadar?: boolean; // aircraft additionally painted by radar
  dropAt?: number; // stops emitting after this time (goes dark)
  startAt?: number;
  waypoints: Waypoint[];
}

const TRACKS: TrackDef[] = [
  {
    id: 'AWE118',
    source: 'adsb',
    type: 'aircraft',
    name: 'AWE118 (A321)',
    callsign: 'AWE118',
    hex: 'A1B2C3',
    cooperative: true,
    alsoRadar: true,
    waypoints: [
      // civil airway routed clear (south) of the restricted zone
      { t: 0, lat: 23.1, lon: 118.3, altFt: 35000 },
      { t: 150, lat: 24.0, lon: 122.2, altFt: 37000 },
    ],
  },
  {
    id: 'CPA254',
    source: 'adsb',
    type: 'aircraft',
    name: 'CPA254 (B77W)',
    callsign: 'CPA254',
    hex: 'B4D5E6',
    cooperative: true,
    alsoRadar: true,
    waypoints: [
      // civil airway routed clear (north) of the restricted zone
      { t: 0, lat: 26.0, lon: 118.5, altFt: 39000 },
      { t: 150, lat: 25.5, lon: 122.2, altFt: 39000 },
    ],
  },
  {
    // Non-cooperative military flight: radar only, penetrates restricted zone.
    id: 'TRK7731',
    source: 'radar',
    type: 'aircraft',
    name: 'Unknown air contact',
    cooperative: false,
    callsign: 'PLAAF41', // ground truth id (never broadcast; used for watchlist demo via report)
    waypoints: [
      { t: 10, lat: 24.1, lon: 118.6, altFt: 28000 },
      { t: 80, lat: 24.95, lon: 120.05, altFt: 26000 }, // enters restricted zone
      { t: 150, lat: 25.6, lon: 121.4, altFt: 24000 },
    ],
  },
  {
    id: 'MV-HAIYANG',
    source: 'ais',
    type: 'vessel',
    name: 'HAI YANG 09',
    mmsi: '412700931', // on watchlist
    cooperative: true,
    waypoints: [
      { t: 0, lat: 23.6, lon: 119.9 },
      { t: 150, lat: 24.4, lon: 120.6 },
    ],
  },
  {
    id: 'MV-EVERGREEN',
    source: 'ais',
    type: 'vessel',
    name: 'EVER GIVEN 2',
    mmsi: '353136000',
    cooperative: true,
    dropAt: 95, // goes dark ("AIS off") mid-scenario
    waypoints: [
      { t: 0, lat: 25.4, lon: 120.9 },
      { t: 150, lat: 24.2, lon: 119.2 },
    ],
  },
];

const REPORTS: Array<{ t: number; text: string }> = [
  {
    t: 30,
    text: 'SIGACT 0430Z: Non-squawking air contact detected vicinity 24.1N 118.7E on approach vector. No filed flight plan. Correlate to track TRK7731.',
  },
  {
    t: 62,
    text: 'INTREP 0502Z: HUMINT correlates track TRK7731 to PLAAF41, fast-jet, hostile intent probable. Advise CAP.',
  },
  {
    t: 88,
    text: 'MARINT 0528Z: Vessel HAI YANG 09 (MMSI 412700931) maneuvering erratically near restricted approaches; flagged for monitoring.',
  },
  {
    t: 120,
    text: 'SIGACT 0600Z: EVER GIVEN 2 ceased AIS transmission at 0559Z; last known 24.6N 120.1E. Possible spoofing or intentional dark.',
  },
];

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function posAt(track: TrackDef, t: number): (LatLon & { altFt?: number }) | null {
  const wps = track.waypoints;
  if (t < wps[0].t || t > wps[wps.length - 1].t) return null;
  for (let i = 1; i < wps.length; i++) {
    if (t <= wps[i].t) {
      const a = wps[i - 1];
      const b = wps[i];
      const f = (t - a.t) / (b.t - a.t);
      return {
        lat: lerp(a.lat, b.lat, f),
        lon: lerp(a.lon, b.lon, f),
        altFt: a.altFt !== undefined && b.altFt !== undefined ? lerp(a.altFt, b.altFt, f) : undefined,
      };
    }
  }
  return null;
}

/**
 * Heading is derived from motion; speed is a realistic per-platform value
 * rather than the position derivative — the scenario is a time-compressed
 * replay (150 s represents a much longer window), so a literal
 * position/second speed would read as thousands of knots.
 */
function headingOf(track: TrackDef, t: number): number {
  const p0 = posAt(track, t);
  const p1 = posAt(track, t + 1);
  if (!p0 || !p1) return 0;
  const dLon = (p1.lon - p0.lon) * Math.cos((p0.lat * Math.PI) / 180);
  const dLat = p1.lat - p0.lat;
  return ((Math.atan2(dLon, dLat) * 180) / Math.PI + 360) % 360;
}

function speedOf(track: TrackDef, t: number): number {
  if (track.type === 'vessel') return Math.round(13 + Math.sin(t * 0.2 + track.id.length) * 2);
  const base = track.cooperative ? 458 : 496; // airliner vs fast-jet
  return Math.round(base + Math.sin(t * 0.3 + track.id.length) * 14);
}

export interface RawFeeds {
  radarJson: string | null;
  adsbCsv: string | null;
  aisJson: string | null;
  reports: string[];
}

/**
 * Serialize the scenario state at time t into raw, source-native payloads.
 * Each source only carries the fields that source really provides — the ADS-B
 * feed has no ground-truth identity for the military track, the radar feed has
 * no callsign, etc. Correlating across that gap is the fusion engine's job.
 */
export function scenarioTick(t: number): RawFeeds {
  const radar: object[] = [];
  const adsb: string[] = [];
  const ais: object[] = [];

  for (const trk of TRACKS) {
    const start = trk.startAt ?? trk.waypoints[0].t;
    if (t < start) continue;
    if (trk.dropAt !== undefined && t > trk.dropAt) continue;
    const p = posAt(trk, t);
    if (!p) continue;
    const heading = headingOf(trk, t);
    const speed = speedOf(trk, t);
    // jitter to make correlation non-trivial
    const jlat = (Math.sin(t * 1.7 + trk.id.length) * 0.004);
    const jlon = (Math.cos(t * 1.3 + trk.id.length) * 0.004);

    if (trk.source === 'adsb') {
      // CSV: hex,callsign,lat,lon,altFt,gs,trk
      adsb.push(
        `${trk.hex},${trk.callsign},${(p.lat + jlon).toFixed(4)},${(p.lon + jlat).toFixed(4)},${Math.round(
          p.altFt ?? 0,
        )},${Math.round(speed)},${Math.round(heading)}`,
      );
    }
    if (trk.source === 'ais') {
      // JSON record
      ais.push({
        mmsi: trk.mmsi,
        name: trk.name,
        lat: +(p.lat + jlat * 0.5).toFixed(4),
        lon: +(p.lon + jlon * 0.5).toFixed(4),
        sog: +speed.toFixed(1),
        cog: Math.round(heading),
      });
    }
    // Radar paints radar-source tracks AND cooperative aircraft (fusion demo),
    // but with only a track number — no identity.
    if (trk.source === 'radar' || (trk.type === 'aircraft' && trk.alsoRadar)) {
      radar.push({
        trk: trk.source === 'radar' ? trk.id : `R${trk.hex?.slice(-4)}`,
        lat: +(p.lat - jlat * 0.6).toFixed(4),
        lon: +(p.lon - jlon * 0.6).toFixed(4),
        fl: Math.round((p.altFt ?? 0) / 100),
        gs: Math.round(speed),
        hdg: Math.round(heading),
      });
    }
  }

  const reports = REPORTS.filter((r) => Math.floor(t) === r.t).map((r) => r.text);

  return {
    radarJson: radar.length ? JSON.stringify(radar) : null,
    adsbCsv: adsb.length ? adsb.join('\n') : null,
    aisJson: ais.length ? JSON.stringify(ais) : null,
    reports,
  };
}
