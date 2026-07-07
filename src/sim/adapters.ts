import { Observation } from './ontology';
import { RawFeeds } from './scenario';
import { aoCenter } from './ontology';

/**
 * Source adapters: each takes a raw, source-native payload and normalizes it
 * into the shared Observation schema. This is where the messy-format wrangling
 * lives — parsing CSV lines, JSON records, and free text into one object model.
 */

export function parseRadar(raw: string, t: number): Observation[] {
  const arr = JSON.parse(raw) as Array<{ trk: string; lat: number; lon: number; fl: number; gs: number; hdg: number }>;
  return arr.map((r) => ({
    sourceId: 'radar',
    t,
    type: 'aircraft' as const,
    keys: { trackId: r.trk },
    pos: { lat: r.lat, lon: r.lon },
    altFt: r.fl * 100,
    speedKts: r.gs,
    headingDeg: r.hdg,
    affiliation: 'unknown' as const,
    props: { flightLevel: `FL${r.fl}` },
  }));
}

export function parseAdsb(raw: string, t: number): Observation[] {
  // CSV: hex,callsign,lat,lon,altFt,gs,trk
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [hex, callsign, lat, lon, alt, gs, trk] = line.split(',');
      return {
        sourceId: 'adsb',
        t,
        type: 'aircraft' as const,
        keys: { hex, callsign },
        pos: { lat: +lat, lon: +lon },
        altFt: +alt,
        speedKts: +gs,
        headingDeg: +trk,
        name: callsign,
        affiliation: 'civil' as const,
        props: { hex },
      };
    });
}

export function parseAis(raw: string, t: number): Observation[] {
  const arr = JSON.parse(raw) as Array<{ mmsi: string; name: string; lat: number; lon: number; sog: number; cog: number }>;
  return arr.map((r) => ({
    sourceId: 'ais',
    t,
    type: 'vessel' as const,
    keys: { mmsi: r.mmsi },
    pos: { lat: r.lat, lon: r.lon },
    speedKts: r.sog,
    headingDeg: r.cog,
    name: r.name,
    affiliation: 'civil' as const,
    props: { mmsi: r.mmsi },
  }));
}

/** Free-text intel report → observation with regex-extracted entity refs. */
export function parseReport(text: string, t: number, seq: number): Observation {
  const callsigns = Array.from(text.matchAll(/\b([A-Z]{2,6}\d{2,4})\b/g)).map((m) => m[1]);
  const trackIds = Array.from(text.matchAll(/\bTRK\d{3,5}\b/g)).map((m) => m[0]);
  const mmsis = Array.from(text.matchAll(/\bMMSI\s+(\d{9})\b/g)).map((m) => m[1]);
  return {
    sourceId: 'reports',
    t,
    type: 'report',
    keys: { extId: `RPT-${seq}` },
    text,
    refs: { callsigns: [...callsigns, ...trackIds], mmsis },
    affiliation: 'unknown',
  };
}

/** Normalize a whole scenario tick across all replay adapters. */
export function normalizeTick(raw: RawFeeds, t: number, reportSeq: { n: number }): Observation[] {
  const obs: Observation[] = [];
  if (raw.radarJson) obs.push(...parseRadar(raw.radarJson, t));
  if (raw.adsbCsv) obs.push(...parseAdsb(raw.adsbCsv, t));
  if (raw.aisJson) obs.push(...parseAis(raw.aisJson, t));
  for (const r of raw.reports) obs.push(parseReport(r, t, reportSeq.n++));
  return obs;
}

/* --------------------------- Live real source -------------------------- */

export interface Metoc {
  ok: boolean;
  tempC?: number;
  windKts?: number;
  windDir?: number;
  fetchedAt?: number;
  error?: string;
}

/**
 * Live METOC (meteorology/oceanography) from the Open-Meteo public API — a
 * real, keyless, CORS-enabled feed. This demonstrates integrating an actual
 * external data source into the picture; if it's unreachable the console
 * degrades gracefully rather than breaking the demo.
 */
export async function fetchMetoc(): Promise<Metoc> {
  const c = aoCenter();
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${c.lat.toFixed(2)}&longitude=${c.lon.toFixed(
    2,
  )}&current=temperature_2m,wind_speed_10m,wind_direction_10m&wind_speed_unit=kn`;
  try {
    const res = await fetch(url);
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const j = await res.json();
    const cur = j.current ?? {};
    return {
      ok: true,
      tempC: cur.temperature_2m,
      windKts: cur.wind_speed_10m,
      windDir: cur.wind_direction_10m,
      fetchedAt: Date.now(),
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'fetch failed' };
  }
}
