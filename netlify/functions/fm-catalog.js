// fm-catalog.js — SatOps Console N0XRG / EL29ot
// Builds the live list of amateur FM *voice* satellites that an IC-9700 can work
// (2 m / 70 cm only, V/U or U/V, full-duplex FM repeater/transceiver).
//
//   Core birds   : hand-verified frequencies/tones (CURATED). Always listed unless
//                  SatNOGS says the satellite has re-entered or is not yet launched.
//   Discovered   : any other in-orbit satellite with an ACTIVE FM voice transceiver
//                  in SatNOGS DB, both legs inside 144-148 / 430-440 MHz, whose
//                  transmitter record was updated in the last 120 days.
//                  These are flagged "discovered" so the UI can mark them UNCONFIRMED
//                  until AMSAT observer reports exist.
//
// Excluded automatically: re-entered/future sats, inactive transmitters, uplinks
// outside 2 m/70 cm (e.g. SO-132's 10 m uplink), crew-voice-only channels,
// digipeater / AFSK / SSTV / telemetry / CW entries.
//
// Route: /api/fm-catalog

const SATNOGS = "https://db.satnogs.org/api";
const UA = { "User-Agent": "SatOps-N0XRG/1.0 EL29ot" };
const DISCOVERY_MAX_AGE_DAYS = 120;

// ── Core birds (verified frequencies; tones from AMSAT / SatNOGS) ───────────
const CURATED = {
  27607: { name: "SO-50",    amsat: "SO-50",  csn: "SO-50",  dn: 436.795, up: 145.850, tone: "67.0 Hz",  notes: "Most active, always try first" },
  43017: { name: "AO-91",    amsat: "AO-91",  csn: "AO-91",  dn: 145.960, up: 435.250, tone: "NONE",     notes: "No tone needed. Sunlight only, weak battery" },
  40931: { name: "IO-86",    amsat: "IO-86",  csn: "IO-86",  dn: 435.880, up: 145.880, tone: "88.5 Hz",  notes: "LAPAN-A2 — active OSCAR" },
  25544: { name: "ISS (FM)", amsat: "ISS",    csn: "ISS",    dn: 437.800, up: 145.990, tone: "67.0 Hz",  notes: "V/U FM voice repeater, CTCSS 67.0 Hz" },
  43678: { name: "PO-101",   amsat: "PO-101", csn: "PO-101", dn: 145.900, up: 437.500, tone: "141.3 Hz", notes: "Diwata-2, check schedule" },
  61781: { name: "AO-123",   amsat: "AO-123", csn: "AO-123", dn: 435.400, up: 145.850, tone: "NONE",     notes: "ASRTU-1 FM transceiver" },
  67291: { name: "RS95S",    amsat: "RS95S",  csn: "RS95S",  dn: 436.950, up: 145.920, tone: "67.0 Hz",  notes: "QMR-KWT 2 — intermittent, often telemetry only" },
};

// Per-satellite notes for discovered birds (operating schedules etc.)
const DISCOVERED_NOTES = {
  101101: "UNNE-1B. No tone. AFSK-only on Wednesdays (UTC) since Nov 25",
};

const NOT_VOICE = /afsk|sstv|aprs|digipeat|telem|tlm|beacon|crew|dtmf|\bcw\b|bpsk|gmsk|fsk|lora|imaging/i;
const band = (f) => f != null && ((f >= 144e6 && f <= 148e6) || (f >= 430e6 && f <= 440e6));
const isFM = (m) => ["FM", "FMN"].includes(String(m || "").toUpperCase());

async function getJson(url, ms = 12000) {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}

function parseTone(desc) {
  const d = String(desc || "");
  if (/no\s+ctcss|no\s+tone|no\s+pl\b/i.test(d)) return "NONE";
  const m = d.match(/(\d{2,3}\.\d)\s*(?:hz|pl)/i) || d.match(/(?:pl|ctcss)\s*(\d{2,3}\.\d)/i);
  return m ? `${m[1]} Hz` : "—";
}

function displayName(sat) {
  const names = String(sat.names || "").split(/[,\r\n;]+/).map((s) => s.trim()).filter(Boolean);
  const oscar = names.find((n) => /^(AO|SO|IO|PO|FO|CO|LO|NO|MO|EO|HO|DO|TO|UO|XO|RS)-?\d+[A-Z]?$/i.test(n));
  return (oscar || sat.name || String(sat.norad_cat_id)).toUpperCase();
}

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Content-Type": "application/json",
  "Cache-Control": "public, max-age=3600",
};

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers, body: "" };

  const excluded = [];
  try {
    // Active transmitters only (single request, ~2 MB)
    const tx = await getJson(`${SATNOGS}/transmitters/?format=json&status=active`, 15000);

    // Group candidate FM voice transceivers by satellite
    const byNorad = {};
    for (const t of tx) {
      if (!isFM(t.mode)) continue;
      if (!band(t.uplink_low) || !band(t.downlink_low)) continue;
      if (NOT_VOICE.test(t.description || "")) continue;
      (byNorad[t.norad_cat_id] = byNorad[t.norad_cat_id] || []).push(t);
    }

    const cutoff = Date.now() - DISCOVERY_MAX_AGE_DAYS * 86400000;
    const wanted = new Set(Object.keys(CURATED).map(Number));
    for (const [n, list] of Object.entries(byNorad)) {
      const fresh = list.some((t) => Date.parse(t.updated || 0) >= cutoff);
      if (fresh) wanted.add(Number(n));
    }

    // Check orbital status of every wanted satellite
    const sats = {};
    await Promise.all([...wanted].map(async (n) => {
      try {
        const r = await getJson(`${SATNOGS}/satellites/?format=json&norad_cat_id=${n}`, 10000);
        if (r && r[0]) sats[n] = r[0];
      } catch (e) { /* leave undefined */ }
    }));

    const out = [];
    for (const n of wanted) {
      const sat = sats[n];
      const cur = CURATED[n];
      const status = sat ? String(sat.status).toLowerCase() : "unknown";
      if (sat && (status.includes("re-entered") || status.includes("future") || sat.decayed)) {
        excluded.push({ norad: n, name: cur ? cur.name : displayName(sat), reason: `satellite ${status}` });
        continue;
      }
      const txs = byNorad[n] || [];

      if (cur) {
        // Core bird: kept unless the satellite itself has re-entered (checked above)
        out.push({ norad: n, mode: "FM", origin: "core", ...cur });
        continue;
      }
      if (!sat) { excluded.push({ norad: n, reason: "no satellite record" }); continue; }

      // Discovered: prefer the transmitter with the freshest update and a voice-like description
      txs.sort((a, b) => Date.parse(b.updated || 0) - Date.parse(a.updated || 0));
      const t = txs.find((x) => /voice|repeater|transceiver|transponder/i.test(x.description || "")) || txs[0];
      out.push({
        norad: n,
        name: displayName(sat),
        amsat: displayName(sat),
        csn: displayName(sat),
        dn: t.downlink_low / 1e6,
        up: t.uplink_low / 1e6,
        tone: parseTone(t.description),
        mode: "FM",
        origin: "discovered",
        notes: DISCOVERED_NOTES[n] || `SatNOGS active · ${t.description || "FM voice"}`,
        citation: t.citation || null,
        txUpdated: t.updated || null,
      });
    }

    // Also report near-misses so the user can see why a bird isn't listed
    for (const [n, list] of Object.entries(byNorad)) {
      if (wanted.has(Number(n))) continue;
      const newest = list.map((t) => t.updated).sort().pop();
      excluded.push({ norad: Number(n), reason: `SatNOGS FM entry not updated in ${DISCOVERY_MAX_AGE_DAYS}d (last ${String(newest).slice(0, 10)})` });
    }

    out.sort((a, b) => (a.origin === b.origin ? a.name.localeCompare(b.name) : a.origin === "core" ? -1 : 1));

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        timestamp: new Date().toISOString(),
        count: out.length,
        sats: out,
        excluded,
      }),
    };
  } catch (err) {
    return {
      statusCode: 502,
      headers: { ...headers, "Cache-Control": "no-store" },
      body: JSON.stringify({ error: err.message }),
    };
  }
};
