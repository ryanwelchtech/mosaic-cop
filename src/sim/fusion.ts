import {
  Alert,
  Entity,
  Observation,
  distanceNm,
  pointInPolygon,
  RESTRICTED_ZONE,
  Severity,
  WATCHLIST,
  inAO,
} from './ontology';

/**
 * The integration engine. Turns a stream of normalized observations from many
 * sources into a single set of correlated entities, then runs a rule engine
 * over them to raise operator alerts.
 *
 * Correlation happens two ways:
 *   1. Identity keys (callsign, hex, MMSI, track number) resolved through an
 *      index — this is how a radar plot and an ADS-B contact for the same
 *      aircraft collapse into one entity carrying both sources.
 *   2. Spatial-kinematic gating when identity is missing — a radar-only track
 *      with no callsign is matched to a nearby cooperative contact, or seeds a
 *      new "unknown" entity.
 * Free-text reports additionally enrich identity (a HUMINT report can name a
 * previously-anonymous radar track) and create explicit entity links.
 */

const AIRCRAFT_GATE_NM = 9;
const VESSEL_GATE_NM = 4;
const STALE_S = 8;
const LOST_S = 16;

export class Fusion {
  entities = new Map<string, Entity>();
  alerts: Alert[] = [];
  private idIndex = new Map<string, string>(); // key → entityId
  private firedAlerts = new Set<string>();
  private seq = 0;
  private alertSeq = 0;
  /** Per-source running record counts for the health panel. */
  sourceCounts = new Map<string, number>();

  private keyStrs(o: Observation): string[] {
    const k = o.keys;
    const out: string[] = [];
    if (k.callsign) out.push(`cs:${k.callsign}`);
    if (k.hex) out.push(`hex:${k.hex}`);
    if (k.mmsi) out.push(`mmsi:${k.mmsi}`);
    if (k.trackId) out.push(`trk:${k.trackId}`);
    if (k.extId) out.push(`ext:${k.extId}`);
    return out;
  }

  private resolveByKeys(keys: string[]): Entity | null {
    for (const ks of keys) {
      const id = this.idIndex.get(ks);
      if (id) return this.entities.get(id) ?? null;
    }
    return null;
  }

  private spatialMatch(o: Observation): Entity | null {
    if (!o.pos) return null;
    const gate = o.type === 'aircraft' ? AIRCRAFT_GATE_NM : VESSEL_GATE_NM;
    let best: Entity | null = null;
    let bestD = gate;
    for (const e of this.entities.values()) {
      if (e.type !== o.type || !e.pos) continue;
      const d = distanceNm(e.pos, o.pos);
      if (d < bestD) {
        bestD = d;
        best = e;
      }
    }
    return best;
  }

  private bindKeys(e: Entity, keys: string[]) {
    for (const ks of keys) this.idIndex.set(ks, e.id);
  }

  private applyWatchlist(e: Entity) {
    if (
      (e.callsign && WATCHLIST.callsigns.has(e.callsign)) ||
      (e.mmsi && WATCHLIST.mmsis.has(e.mmsi))
    ) {
      if (!e.watchlisted) {
        e.watchlisted = true;
        e.affiliation = 'hostile';
      }
    }
  }

  /** Ingest one tick's observations, correlating each into an entity. */
  ingest(obs: Observation[], t: number) {
    for (const o of obs) {
      this.sourceCounts.set(o.sourceId, (this.sourceCounts.get(o.sourceId) ?? 0) + 1);
      if (o.type === 'report') {
        this.ingestReport(o, t);
        continue;
      }
      const keys = this.keyStrs(o);
      let e = this.resolveByKeys(keys) ?? this.spatialMatch(o);
      if (!e) {
        e = this.newEntity(o, t);
        this.entities.set(e.id, e);
      }
      // Update state from the observation.
      this.bindKeys(e, keys);
      e.sources.add(o.sourceId);
      if (o.keys.callsign && !e.callsign) e.callsign = o.keys.callsign;
      if (o.keys.mmsi && !e.mmsi) e.mmsi = o.keys.mmsi;
      if (o.name && (e.name === 'Unknown air contact' || !e.name)) e.name = o.name;
      if (o.pos) {
        e.pos = o.pos;
        e.trail.push(o.pos);
        if (e.trail.length > 60) e.trail.shift();
      }
      if (o.altFt !== undefined) e.altFt = o.altFt;
      if (o.speedKts !== undefined) e.speedKts = o.speedKts;
      if (o.headingDeg !== undefined) e.headingDeg = o.headingDeg;
      e.lastSeen = t;
      e.status = 'active';
      e.cooperative =
        e.sources.has('adsb') || (e.type === 'vessel' && e.sources.has('ais'));
      if (o.affiliation === 'civil' && e.affiliation === 'unknown' && e.cooperative) {
        e.affiliation = 'civil';
      }
      Object.assign(e.props, o.props ?? {});
      this.applyWatchlist(e);
    }
    this.updateStaleness(t);
    this.runRules(t);
  }

  private newEntity(o: Observation, t: number): Entity {
    return {
      id: `${o.type[0].toUpperCase()}${(++this.seq).toString().padStart(3, '0')}`,
      type: o.type,
      name: o.name ?? (o.type === 'aircraft' ? 'Unknown air contact' : 'Unknown vessel'),
      affiliation: o.affiliation ?? 'unknown',
      pos: o.pos,
      altFt: o.altFt,
      speedKts: o.speedKts,
      headingDeg: o.headingDeg,
      callsign: o.keys.callsign,
      mmsi: o.keys.mmsi,
      sources: new Set([o.sourceId]),
      links: new Set(),
      watchlisted: false,
      cooperative: o.sourceId === 'adsb' || (o.type === 'vessel' && o.sourceId === 'ais'),
      status: 'active',
      firstSeen: t,
      lastSeen: t,
      trail: o.pos ? [o.pos] : [],
      props: { ...(o.props ?? {}) },
    };
  }

  private ingestReport(o: Observation, t: number) {
    const id = `R${(++this.seq).toString().padStart(3, '0')}`;
    const report: Entity = {
      id,
      type: 'report',
      name: (o.text ?? 'Report').slice(0, 42) + '…',
      affiliation: 'unknown',
      sources: new Set(['reports']),
      links: new Set(),
      watchlisted: false,
      cooperative: false,
      status: 'active',
      firstSeen: t,
      lastSeen: t,
      trail: [],
      props: {},
      text: o.text,
    };
    this.entities.set(id, report);

    // Resolve references to existing entities and enrich identity.
    const refs = o.refs ?? { callsigns: [], mmsis: [] };
    // A track number (TRK####) is a reference, not a callsign identity.
    const namedCallsigns = refs.callsigns.filter((c) => /^[A-Z]{2,6}\d{2,4}$/.test(c) && !/^TRK/.test(c));
    const trackRefs = refs.callsigns.filter((c) => /^TRK\d+/.test(c));

    const targets: Entity[] = [];
    for (const trk of trackRefs) {
      const e = this.entities.get(this.idIndex.get(`trk:${trk}`) ?? '');
      if (e) targets.push(e);
    }
    for (const m of refs.mmsis) {
      const e = this.entities.get(this.idIndex.get(`mmsi:${m}`) ?? '');
      if (e) targets.push(e);
    }
    for (const cs of namedCallsigns) {
      const e = this.entities.get(this.idIndex.get(`cs:${cs}`) ?? '');
      if (e) targets.push(e);
    }

    // Identity enrichment: a report that ties a track number to a callsign
    // names the previously-anonymous radar track (HUMINT → track fusion).
    for (const e of targets) {
      if (!e.callsign && namedCallsigns.length) {
        e.callsign = namedCallsigns[0];
        this.idIndex.set(`cs:${namedCallsigns[0]}`, e.id);
        if (e.name === 'Unknown air contact') e.name = `${namedCallsigns[0]} (assessed)`;
        this.applyWatchlist(e);
      }
      if (/hostile/i.test(o.text ?? '') && e.affiliation !== 'hostile') e.affiliation = 'hostile';
      report.links.add(e.id);
      e.links.add(report.id);
    }
  }

  private updateStaleness(t: number) {
    for (const e of this.entities.values()) {
      if (e.type === 'report') continue;
      const age = t - e.lastSeen;
      const prev = e.status;
      if (age > LOST_S) e.status = 'lost';
      else if (age > STALE_S) e.status = 'stale';
      else e.status = 'active';
      if (prev !== 'lost' && e.status === 'lost' && (e.cooperative || e.watchlisted)) {
        this.fire(t, 'went-dark', 'warning', e.id, `${this.label(e)} lost — track dropped / went dark`);
      }
    }
  }

  private runRules(t: number) {
    for (const e of this.entities.values()) {
      if (e.type === 'report' || !e.pos || e.status === 'lost') continue;
      // Geofence: penetration of the restricted zone.
      if (pointInPolygon(e.pos, RESTRICTED_ZONE)) {
        this.fire(t, `geofence:${e.id}`, 'critical', e.id, `${this.label(e)} penetrated RESTRICTED ZONE`);
      }
      // Watchlist identification.
      if (e.watchlisted) {
        this.fire(t, `watchlist:${e.id}`, 'critical', e.id, `Watchlisted contact identified: ${this.label(e)}`);
      }
      // Non-cooperative air contact inside the AO (radar, no ADS-B).
      if (e.type === 'aircraft' && e.sources.has('radar') && !e.sources.has('adsb') && inAO(e.pos)) {
        this.fire(t, `noncoop:${e.id}`, 'warning', e.id, `Non-cooperative air contact (no ADS-B): ${this.label(e)}`);
      }
    }
  }

  private fire(t: number, key: string, severity: Severity, entityId: string, text: string) {
    if (this.firedAlerts.has(key)) return;
    this.firedAlerts.add(key);
    this.alerts.unshift({ id: `A${++this.alertSeq}`, t, rule: key.split(':')[0], severity, entityId, text });
    if (this.alerts.length > 40) this.alerts.pop();
  }

  private label(e: Entity): string {
    return e.callsign || e.name || e.mmsi || e.id;
  }

  /** Snapshot for rendering, tracks/vessels first, then reports. */
  list(): Entity[] {
    return [...this.entities.values()].sort((a, b) => {
      const order = { aircraft: 0, vessel: 1, seismic: 2, report: 3 };
      return order[a.type] - order[b.type] || a.id.localeCompare(b.id);
    });
  }
}
