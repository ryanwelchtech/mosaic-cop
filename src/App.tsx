import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchMetoc, Metoc, normalizeTick } from './sim/adapters';
import { Fusion } from './sim/fusion';
import { LOOP, scenarioTick } from './sim/scenario';
import {
  Affiliation,
  AO,
  Entity,
  project,
  RESTRICTED_ZONE,
} from './sim/ontology';

const AFFIL_COLOR: Record<Affiliation, string> = {
  friendly: '#38bdf8',
  civil: '#4ade80',
  unknown: '#facc15',
  hostile: '#f87171',
};

const SOURCES = [
  { id: 'radar', label: 'AN/TPS-80 Radar', kind: 'JSON track feed' },
  { id: 'adsb', label: 'ADS-B Receiver', kind: 'CSV 1090ES' },
  { id: 'ais', label: 'AIS Coastal', kind: 'JSON NMEA' },
  { id: 'reports', label: 'Intel Reporting', kind: 'Free text' },
];

const STEP = 0.5; // sim seconds per ingest step

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fusionRef = useRef<Fusion>(new Fusion());
  const tRef = useRef(0);
  const reportSeq = useRef({ n: 0 });
  const acc = useRef(0);
  const enabled = useRef<Record<string, boolean>>({ radar: true, adsb: true, ais: true, reports: true });

  const [, setTick] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(3);
  const [selected, setSelected] = useState<string | null>(null);
  const [metoc, setMetoc] = useState<Metoc>({ ok: false });
  const [srcOn, setSrcOn] = useState<Record<string, boolean>>({ radar: true, adsb: true, ais: true, reports: true });

  useEffect(() => {
    enabled.current = srcOn;
  }, [srcOn]);

  // Live real-data integration: METOC from Open-Meteo.
  useEffect(() => {
    let alive = true;
    const load = () => fetchMetoc().then((m) => alive && setMetoc(m));
    load();
    const id = setInterval(load, 120000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  const reset = () => {
    fusionRef.current = new Fusion();
    tRef.current = 0;
    reportSeq.current = { n: 0 };
    setSelected(null);
    setTick((x) => x + 1);
  };

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (playing) {
        acc.current += dt * speed;
        while (acc.current >= STEP) {
          acc.current -= STEP;
          tRef.current += STEP;
          if (tRef.current > LOOP) {
            // Loop the scenario cleanly.
            fusionRef.current = new Fusion();
            reportSeq.current = { n: 0 };
            tRef.current = 0;
          }
          const raw = scenarioTick(tRef.current);
          const en = enabled.current;
          const filtered = {
            radarJson: en.radar ? raw.radarJson : null,
            adsbCsv: en.adsb ? raw.adsbCsv : null,
            aisJson: en.ais ? raw.aisJson : null,
            reports: en.reports ? raw.reports : [],
          };
          const obs = normalizeTick(filtered, tRef.current, reportSeq.current);
          fusionRef.current.ingest(obs, tRef.current);
        }
      }
      draw();
      raf = requestAnimationFrame(loop);
    };

    const draw = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.parentElement!.clientWidth;
      const h = Math.round((w * (AO.latN - AO.latS)) / (AO.lonE - AO.lonW));
      if (canvas.width !== w * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
      }
      const ctx = canvas.getContext('2d')!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const px = (p: { lat: number; lon: number }) => {
        const q = project(p);
        return { x: q.x * w, y: q.y * h };
      };

      ctx.fillStyle = '#04121c';
      ctx.fillRect(0, 0, w, h);
      // grid (0.5°)
      ctx.strokeStyle = 'rgba(56,120,150,0.12)';
      ctx.lineWidth = 1;
      for (let lon = Math.ceil(AO.lonW); lon <= AO.lonE; lon += 0.5) {
        const x = ((lon - AO.lonW) / (AO.lonE - AO.lonW)) * w;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
      }
      for (let lat = Math.ceil(AO.latS); lat <= AO.latN; lat += 0.5) {
        const y = (1 - (lat - AO.latS) / (AO.latN - AO.latS)) * h;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }

      // restricted zone
      ctx.beginPath();
      RESTRICTED_ZONE.forEach((p, i) => {
        const q = px(p);
        i === 0 ? ctx.moveTo(q.x, q.y) : ctx.lineTo(q.x, q.y);
      });
      ctx.closePath();
      ctx.fillStyle = 'rgba(248,113,113,0.08)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(248,113,113,0.5)';
      ctx.setLineDash([6, 5]);
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.setLineDash([]);
      const zc = px(RESTRICTED_ZONE[0]);
      ctx.fillStyle = 'rgba(248,113,113,0.7)';
      ctx.font = '10px ui-monospace, monospace';
      ctx.fillText('RESTRICTED ZONE', zc.x + 6, zc.y - 4);

      const ents = fusionRef.current.list();

      // link lines for selected entity
      const sel = selected ? fusionRef.current.entities.get(selected) : null;
      if (sel && sel.pos) {
        for (const lid of sel.links) {
          const le = fusionRef.current.entities.get(lid);
          if (le?.pos) {
            const a = px(sel.pos);
            const b = px(le.pos);
            ctx.strokeStyle = 'rgba(148,163,184,0.5)';
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
            ctx.setLineDash([]);
          }
        }
      }

      for (const e of ents) {
        if (!e.pos || e.type === 'report') continue;
        const color = AFFIL_COLOR[e.affiliation];
        // trail
        if (e.trail.length > 1) {
          ctx.beginPath();
          e.trail.forEach((p, i) => {
            const q = px(p);
            i === 0 ? ctx.moveTo(q.x, q.y) : ctx.lineTo(q.x, q.y);
          });
          ctx.strokeStyle = color + '44';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        const q = px(e.pos);
        const lost = e.status === 'lost';
        const stale = e.status === 'stale';
        ctx.globalAlpha = lost ? 0.4 : stale ? 0.7 : 1;
        drawSymbol(ctx, q.x, q.y, e, color, selected === e.id);
        ctx.globalAlpha = 1;
      }
    };

    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, selected]);

  // 6 Hz panel refresh
  useEffect(() => {
    const id = setInterval(() => setTick((x) => x + 1), 160);
    return () => clearInterval(id);
  }, []);

  const fusion = fusionRef.current;
  const ents = fusion.list();
  const tracks = ents.filter((e) => e.type !== 'report');
  const activeTracks = tracks.filter((e) => e.status === 'active').length;
  const selEnt = selected ? fusion.entities.get(selected) : null;
  const clock = fmtClock(tRef.current);

  const counts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const [k, v] of fusion.sourceCounts) m[k] = v;
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fusion.sourceCounts.size, tRef.current]);

  return (
    <div className="app">
      <header>
        <div>
          <h1>MOSAIC</h1>
          <span className="subtitle">Multi-Source Common Operating Picture — {AO.label}</span>
        </div>
        <div className="hstat">
          <Stat label="CLOCK" value={clock} />
          <Stat label="ENTITIES" value={String(tracks.length)} />
          <Stat label="ACTIVE" value={String(activeTracks)} />
          <Stat label="ALERTS" value={String(fusion.alerts.length)} highlight={fusion.alerts.length > 0} />
        </div>
      </header>

      <div className="layout">
        <div className="left">
          <div className="map-wrap">
            <canvas ref={canvasRef} onClick={() => setSelected(null)} />
          </div>
          <div className="controls">
            <button onClick={() => setPlaying((p) => !p)}>{playing ? '⏸ Pause' : '▶ Play'}</button>
            <label>
              Speed
              <input type="range" min={1} max={8} step={1} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} />
              {speed}×
            </label>
            <button onClick={reset}>↻ Restart scenario</button>
            <span className="legend">
              <i style={{ background: AFFIL_COLOR.civil }} /> civil
              <i style={{ background: AFFIL_COLOR.unknown }} /> unknown
              <i style={{ background: AFFIL_COLOR.hostile }} /> hostile
            </span>
          </div>

          <section className="alerts">
            <h2>Alert feed — geofence · watchlist · non-cooperative · lost</h2>
            <ul>
              {fusion.alerts.length === 0 && <li className="empty">No alerts — picture nominal</li>}
              {fusion.alerts.map((a) => (
                <li
                  key={a.id}
                  className={a.severity}
                  onClick={() => setSelected(a.entityId)}
                  role="button"
                >
                  <span className="ts">{fmtClock(a.t)}</span>
                  <span className="rule">{a.rule.toUpperCase()}</span>
                  {a.text}
                </li>
              ))}
            </ul>
          </section>
        </div>

        <aside>
          <section>
            <h2>Source integration</h2>
            <ul className="sources">
              {SOURCES.map((s) => (
                <li key={s.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={srcOn[s.id]}
                      onChange={(e) => setSrcOn((o) => ({ ...o, [s.id]: e.target.checked }))}
                    />
                    <span className={`dot ${srcOn[s.id] ? 'on' : 'off'}`} />
                    <span className="src-label">{s.label}</span>
                  </label>
                  <span className="src-meta">
                    {s.kind} · {counts[s.id] ?? 0} rec
                  </span>
                </li>
              ))}
              <li className="metoc">
                <label>
                  <span className={`dot ${metoc.ok ? 'live' : 'off'}`} />
                  <span className="src-label">METOC (Open-Meteo)</span>
                </label>
                <span className="src-meta">
                  {metoc.ok
                    ? `LIVE · ${Math.round(metoc.tempC ?? 0)}°C · wind ${Math.round(metoc.windKts ?? 0)}kt @ ${Math.round(
                        metoc.windDir ?? 0,
                      )}°`
                    : 'connecting…'}
                </span>
              </li>
            </ul>
          </section>

          {selEnt ? (
            <EntityDetail e={selEnt} fusion={fusion} onSelect={setSelected} />
          ) : (
            <section>
              <h2>Track table ({tracks.length})</h2>
              <table className="tracks">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Name</th>
                    <th>Src</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {tracks.map((e) => (
                    <tr key={e.id} onClick={() => setSelected(e.id)} className={e.watchlisted ? 'wl' : ''}>
                      <td>{e.id}</td>
                      <td style={{ color: AFFIL_COLOR[e.affiliation] }}>{e.callsign || e.name}</td>
                      <td>{[...e.sources].map((s) => s[0].toUpperCase()).join('')}</td>
                      <td className={`st-${e.status}`}>{e.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="hint">Click a track (or an alert) to inspect its provenance and links.</p>
            </section>
          )}
        </aside>
      </div>
      <footer>
        Synthetic, unclassified scenario with one live external feed (Open-Meteo METOC). Forward-deployed data-
        integration demonstration. Built by Ryan Welch.
      </footer>
    </div>
  );
}

function EntityDetail({
  e,
  fusion,
  onSelect,
}: {
  e: Entity;
  fusion: Fusion;
  onSelect: (id: string | null) => void;
}) {
  return (
    <section className="detail">
      <div className="detail-head">
        <h2>Entity — {e.id}</h2>
        <button onClick={() => onSelect(null)}>← table</button>
      </div>
      <div className="detail-name" style={{ color: AFFIL_COLOR[e.affiliation] }}>
        {e.callsign || e.name} {e.watchlisted && <span className="wl-badge">WATCHLIST</span>}
      </div>
      {e.text && <p className="report-text">{e.text}</p>}
      <table className="kv">
        <tbody>
          <tr><td>Type</td><td>{e.type}</td></tr>
          <tr><td>Affiliation</td><td>{e.affiliation}</td></tr>
          {e.callsign && <tr><td>Callsign</td><td>{e.callsign}</td></tr>}
          {e.mmsi && <tr><td>MMSI</td><td>{e.mmsi}</td></tr>}
          {e.pos && <tr><td>Position</td><td>{e.pos.lat.toFixed(3)}°, {e.pos.lon.toFixed(3)}°</td></tr>}
          {e.altFt !== undefined && <tr><td>Altitude</td><td>{Math.round(e.altFt).toLocaleString()} ft</td></tr>}
          {e.speedKts !== undefined && <tr><td>Speed</td><td>{Math.round(e.speedKts)} kts</td></tr>}
          <tr><td>Cooperative</td><td>{e.cooperative ? 'yes (broadcasting ID)' : 'no'}</td></tr>
          <tr><td>Status</td><td className={`st-${e.status}`}>{e.status}</td></tr>
        </tbody>
      </table>
      <div className="prov">
        <span className="prov-label">FUSED SOURCES</span>
        <div className="chips">
          {[...e.sources].map((s) => (
            <span key={s} className="chip">{s}</span>
          ))}
        </div>
      </div>
      {e.links.size > 0 && (
        <div className="prov">
          <span className="prov-label">LINKED ({e.links.size})</span>
          <div className="links">
            {[...e.links].map((lid) => {
              const le = fusion.entities.get(lid);
              if (!le) return null;
              return (
                <button key={lid} className="link" onClick={() => onSelect(lid)}>
                  {le.type === 'report' ? '📄 ' : ''}
                  {le.callsign || le.name || le.id}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

function drawSymbol(ctx: CanvasRenderingContext2D, x: number, y: number, e: Entity, color: string, sel: boolean) {
  ctx.save();
  ctx.translate(x, y);
  if (sel) {
    ctx.beginPath();
    ctx.arc(0, 0, 12, 0, Math.PI * 2);
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  if (e.type === 'aircraft') {
    ctx.rotate(((e.headingDeg ?? 0) * Math.PI) / 180);
    ctx.beginPath();
    ctx.moveTo(0, -7);
    ctx.lineTo(5, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-5, 6);
    ctx.closePath();
    e.cooperative ? ctx.fill() : ctx.stroke();
  } else {
    // vessel: rounded square
    ctx.beginPath();
    ctx.rect(-4, -4, 8, 8);
    e.cooperative ? ctx.fill() : ctx.stroke();
  }
  ctx.restore();
  ctx.fillStyle = color;
  ctx.font = '9px ui-monospace, monospace';
  ctx.fillText(e.callsign || e.id, x + 9, y + 3);
}

function Stat({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value" style={highlight ? { color: '#f87171' } : undefined}>{value}</span>
    </div>
  );
}

function fmtClock(t: number): string {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
