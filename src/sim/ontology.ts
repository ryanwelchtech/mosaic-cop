/**
 * MOSAIC ontology — the shared object model every source is normalized into.
 *
 * The whole point of a common operating picture is that heterogeneous feeds
 * (radar, ADS-B, AIS, free-text reporting, live geophysical data) stop being
 * separate stovepipes and become one set of typed, correlated Entities with
 * provenance back to the sources that contributed to them. This file defines
 * that object model plus the area-of-interest geography used to project it.
 */

export type EntityType = 'aircraft' | 'vessel' | 'seismic' | 'report';
export type Affiliation = 'friendly' | 'civil' | 'unknown' | 'hostile';
export type TrackStatus = 'active' | 'stale' | 'lost';

export interface LatLon {
  lat: number;
  lon: number;
}

/** A single normalized observation emitted by a source adapter. */
export interface Observation {
  sourceId: string;
  t: number;
  type: EntityType;
  /** Correlation keys the fusion engine can resolve on. */
  keys: { callsign?: string; mmsi?: string; trackId?: string; hex?: string; extId?: string };
  pos?: LatLon;
  altFt?: number;
  speedKts?: number;
  headingDeg?: number;
  name?: string;
  affiliation?: Affiliation;
  /** For report observations: raw text + extracted references. */
  text?: string;
  refs?: { callsigns: string[]; mmsis: string[] };
  props?: Record<string, string | number>;
}

export interface Entity {
  id: string;
  type: EntityType;
  name: string;
  affiliation: Affiliation;
  pos?: LatLon;
  altFt?: number;
  speedKts?: number;
  headingDeg?: number;
  callsign?: string;
  mmsi?: string;
  /** Which source feeds have contributed to this entity (provenance/fusion). */
  sources: Set<string>;
  /** Ids of related entities (e.g. a report that mentions this track). */
  links: Set<string>;
  watchlisted: boolean;
  cooperative: boolean; // squawking / broadcasting identity
  status: TrackStatus;
  firstSeen: number;
  lastSeen: number;
  trail: LatLon[];
  props: Record<string, string | number>;
  text?: string;
}

export type Severity = 'info' | 'warning' | 'critical';

export interface Alert {
  id: string;
  t: number;
  rule: string;
  severity: Severity;
  entityId: string;
  text: string;
}

export interface SourceHealth {
  id: string;
  label: string;
  kind: string;
  live: boolean;
  enabled: boolean;
  status: 'nominal' | 'degraded' | 'offline';
  recordsTotal: number;
  recordsLastTick: number;
  lastUpdate: number;
}

/* ----------------------------- Geography ------------------------------ */

/** Area of interest: a contested maritime strait (bounding box, lon×lat). */
export const AO = {
  lonW: 118.0,
  lonE: 122.4,
  latS: 22.9,
  latN: 26.1,
  label: 'AO SABLE — Strait Approaches',
};

export function aoCenter(): LatLon {
  return { lat: (AO.latS + AO.latN) / 2, lon: (AO.lonW + AO.lonE) / 2 };
}

/** Project lat/lon to normalized [0,1] canvas coordinates (equirectangular). */
export function project(p: LatLon): { x: number; y: number } {
  return {
    x: (p.lon - AO.lonW) / (AO.lonE - AO.lonW),
    y: 1 - (p.lat - AO.latS) / (AO.latN - AO.latS),
  };
}

export function inAO(p: LatLon): boolean {
  return p.lon >= AO.lonW && p.lon <= AO.lonE && p.lat >= AO.latS && p.lat <= AO.latN;
}

/** Restricted / exclusion zone (no-fly) polygon — a geofence rule target. */
export const RESTRICTED_ZONE: LatLon[] = [
  { lat: 24.9, lon: 119.4 },
  { lat: 25.2, lon: 120.3 },
  { lat: 24.7, lon: 120.7 },
  { lat: 24.3, lon: 119.9 },
];

export function pointInPolygon(p: LatLon, poly: LatLon[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].lon;
    const yi = poly[i].lat;
    const xj = poly[j].lon;
    const yj = poly[j].lat;
    const intersect = yi > p.lat !== yj > p.lat && p.lon < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** Great-circle-ish distance in nautical miles (good enough at this scale). */
export function distanceNm(a: LatLon, b: LatLon): number {
  const R = 3440.065;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const la1 = (a.lat * Math.PI) / 180;
  const la2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Watchlists the rule engine checks incoming identities against. */
export const WATCHLIST = {
  callsigns: new Set<string>(['PLAAF41']),
  mmsis: new Set<string>(['412700931']),
};
