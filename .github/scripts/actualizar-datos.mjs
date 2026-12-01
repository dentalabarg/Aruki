/*
  ARUKI — Tarea automática (GitHub Actions; v9.2: horarios abajo, en "Qué toca hacer")
  ------------------------------------------------------------
  Baja Clientes, Artículos y Facturas de YiQi a través del conector de Cloudflare
  (las mismas rutas que usa la página) y los deja guardados, comprimidos, en el conector
  (PUT /cache/<nombre>). Así, al abrir Aruki los datos ya están listos.

  Necesita el secreto ARUKI_CACHE_KEY (GitHub → Settings → Secrets and variables → Actions),
  igual al secreto CACHE_KEY del conector en Cloudflare.

  IMPORTANTE: el repositorio es público y los registros de las tareas también.
  Este script nunca imprime datos de YiQi: solo cantidades y tiempos.
*/
import { gzipSync, gunzipSync } from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const BASE = process.env.ARUKI_URL || "https://aruki.dentalabarg.workers.dev";
const KEY = process.env.ARUKI_CACHE_KEY || "";
const NAMES = ["clientes", "articulos"];   // v9.1: Facturas va aparte (ver más abajo)
const CONCURRENCY = 4;
const RETRIES = 3;
/* v7.9: cada pedido tiene un tiempo máximo. Antes, si YiQi no contestaba una página de Facturas, la tarea se
   quedaba esperando hasta que GitHub la cortaba a los 30 min (y Facturas nunca se guardaba). */
const PAGE_TIMEOUT_MS = 60 * 1000;
const PUT_TIMEOUT_MS = 120 * 1000;
const DATASET_MAX_MS = 12 * 60 * 1000;

if (KEY.length < 20) {
  console.error("Falta el secreto ARUKI_CACHE_KEY (o es muy corto). Cargalo en GitHub → Settings → Secrets and variables → Actions.");
  process.exit(1);
}

const headers = { "X-Aruki-Key": KEY, "Accept": "application/json" };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getPage(name, page, extra = "") {
  let last;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    try {
      const res = await fetch(`${BASE}/${name}?page=${page}${extra}`, { headers, signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) });
      let body;
      try { body = await res.json(); } catch { throw new Error(`respuesta inválida (HTTP ${res.status})`); }
      if (res.status === 401) throw Object.assign(new Error("el conector no aceptó la clave (revisá que CACHE_KEY y ARUKI_CACHE_KEY sean iguales)"), { fatal: true });
      if (!res.ok || body?.error) throw new Error(body?.error || `HTTP ${res.status}`);
      if (!Array.isArray(body?.data)) throw new Error("la respuesta no trae una lista");
      return body;
    } catch (error) {
      last = error?.name === "TimeoutError" ? new Error(`la página ${page} no contestó en ${PAGE_TIMEOUT_MS / 1000} s`) : error;
      if (error.fatal) throw error;
      if (attempt < RETRIES) await sleep(1500 * (attempt + 1));
    }
  }
  throw last;
}

async function getAll(name) {
  const first = await getPage(name, 1);
  const extra = first.modo ? `&modo=${encodeURIComponent(first.modo)}` : "";
  // Solo cantidades y el motivo de la lectura (sin datos de YiQi)
  console.log(`· ${name}: ${first.total} registros, lectura ${first.modo || "?"}${first.motivo ? ` (${String(first.motivo).slice(0, 400)})` : ""}`);
  const pageSize = first.data.length || 1;
  const total = Number(first.total) || first.data.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const pages = new Array(totalPages + 1);
  pages[1] = first.data;
  const failed = [];
  let lastError = "";
  const t0 = Date.now();
  let next = 2;
  const worker = async () => {
    while (true) {
      const p = next++;
      if (p > totalPages) return;
      if (Date.now() - t0 > DATASET_MAX_MS) { failed.push(p); continue; }   // se pasó del tiempo: no pide más
      try { pages[p] = (await getPage(name, p, extra)).data; }
      catch (error) { if (error.fatal) throw error; failed.push(p); lastError = error.message; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, totalPages - 1) }, worker));
  // Las que fallaron se prueban una vez más, de a una (YiQi a veces se traba con varias a la vez)
  for (const p of failed.splice(0)) {
    if (Date.now() - t0 > DATASET_MAX_MS) { failed.push(p); continue; }
    try { pages[p] = (await getPage(name, p, extra)).data; }
    catch (error) { if (error.fatal) throw error; failed.push(p); lastError = error.message; }
  }
  const rows = [];
  for (let p = 1; p <= totalPages; p++) if (pages[p]) rows.push(...pages[p]);
  return { rows, columns: first.columns, total, modo: first.modo || "", motivo: first.motivo || "", failed, totalPages, lastError };
}

/* v7.5 Cobranzas: 4 partes (facturas emitidas y entregadas con saldo, saldos a favor, últimos pagos) */
async function getParte(parte) {
  const extra = `&parte=${parte}`;
  const first = await getPage("cobranzas", 1, extra);
  const pageSize = Number(first.pageSize) || first.data.length || 1;
  const total = Number(first.total) || first.data.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const rows = [...first.data];
  for (let p = 2; p <= pages; p++) rows.push(...(await getPage("cobranzas", p, extra)).data);
  return rows;
}
async function getCobranzas(conPagos) {
  const emitidas = await getParte("emitidas"), entregadas = await getParte("entregadas"), saldos = await getParte("saldos");
  return { facturas: [...emitidas, ...entregadas], saldos, pagos: conPagos ? await getParte("pagos") : null };
}

/* ---------- v9.2 Qué toca hacer (hora de Argentina, UTC−3 todo el año) ----------
   Decidido con el usuario el 01/12/2026, después del mail de YiQi:
   - Saldos (Cuentas corrientes: facturas con pendiente y saldos a favor), Clientes y Artículos: cada 3 h → 1, 4, 7, 10, 13, 16, 19 y 22.
   - Facturas de venta (solo nuevas o modificadas) y "Último pago" de Cuentas corrientes: a las 7 y a las 13.
   - Lista completa de facturas (por tramos de fecha, sin el pendiente): a las 2; si falla, se reintenta en las corridas
     siguientes, nunca desde las 7.
   La tarea la despierta el conector de Cloudflare a esas horas (y GitHub la prueba cada hora por las dudas): cada parte se
   hace solo si desde su último horario no se actualizó (ni con un botón de Aruki). "Run workflow" a mano = todo menos la
   lista completa (con facturas = completa, también esa). */
const AR = 3 * 3600000;
const H_SALDOS = [1, 4, 7, 10, 13, 16, 19, 22];
const H_FACTURAS = [7, 13];
const H_COMPLETA = 2, COMPLETA_HASTA = 7;
const TOLERANCIA = 15 * 60000;
const INICIO = Date.now();
const AHORA = Number(process.env.ARUKI_AHORA) || INICIO;   // ARUKI_AHORA solo para pruebas
const reloj = () => AHORA + (Date.now() - INICIO);
const horaAR = new Date(AHORA - AR).getUTCHours();
/* El último momento (de hoy o de ayer) de esas horas que ya pasó */
function ultimoTurno(horas) {
  const ar = new Date(AHORA - AR);
  const medianoche = Date.UTC(ar.getUTCFullYear(), ar.getUTCMonth(), ar.getUTCDate()) + AR;
  let best = 0;
  for (const d of [0, -1]) for (const h of horas) {
    const t = medianoche + d * 86400000 + h * 3600000;
    if (t <= AHORA && t > best) best = t;
  }
  return best;
}
const FORZAR = process.env.FORZAR === "si";
const FACT_COMPLETA = process.env.FACTURAS === "completa";

let meta = {};
try {
  const r = await fetch(`${BASE}/cache`, { headers, signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) });
  meta = r.ok ? (await r.json()).datos || {} : {};
} catch { meta = {}; }
const ultima = n => Math.max(Number(meta[n]?.robot) || 0, Number(meta[n]?.fecha) || 0);
const toca = (n, horas) => ultima(n) < ultimoTurno(horas) - TOLERANCIA;

const hacerFacturas = FORZAR || FACT_COMPLETA || toca("facturas", H_FACTURAS);
const quizasCompleta = FACT_COMPLETA || !meta.facturas || (horaAR >= H_COMPLETA && horaAR < COMPLETA_HASTA);
const hacerSaldos = FORZAR || hacerFacturas || toca("cobranzas", H_SALDOS);
const hacerPagos = FORZAR || hacerFacturas;
const otros = NAMES.filter(n => FORZAR || toca(n, H_SALDOS));
if (!hacerSaldos && !otros.length && !hacerFacturas && !quizasCompleta) {
  console.log(`Nada para actualizar ahora (${horaAR} h de Argentina).`);
  process.exit(0);
}

async function bajarGuardado(name) {
  try {
    const r = await fetch(`${BASE}/cache/${name}`, { headers: { "X-Aruki-Key": KEY }, signal: AbortSignal.timeout(PUT_TIMEOUT_MS) });
    return r.ok ? JSON.parse(gunzipSync(Buffer.from(await r.arrayBuffer())).toString("utf8")) : null;
  } catch { return null; }
}
async function subir(name, payload, registros) {
  const gz = gzipSync(JSON.stringify(payload));
  const res = await fetch(`${BASE}/cache/${name}?registros=${registros}&fecha=${payload.fecha}`, {
    method: "PUT", headers: { ...headers, "Content-Type": "application/octet-stream" }, body: gz,
    signal: AbortSignal.timeout(PUT_TIMEOUT_MS)
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || out.error) throw new Error(out.error || `no se pudo guardar (HTTP ${res.status})`);
  return gz.length;
}

let errors = 0;
let prevCob = null;
let saldosFacturas = null;   // facturas con pendiente (de esta corrida o las guardadas): de acá sale el pendiente de Facturas
if (hacerSaldos) {
  const t0 = Date.now();
  try {
    if (!hacerPagos) prevCob = await bajarGuardado("cobranzas");
    const c = await getCobranzas(hacerPagos || !Array.isArray(prevCob?.pagos));
    const pagos = c.pagos || prevCob.pagos;
    const fecha = reloj();
    const kb = await subir("cobranzas", { rows: c.facturas, saldos: c.saldos, pagos, fecha, pagosFecha: c.pagos ? fecha : (prevCob.pagosFecha || prevCob.fecha || 0) }, c.facturas.length);
    saldosFacturas = c.facturas;
    console.log(`✔ cobranzas: ${c.facturas.length} facturas con saldo, ${c.saldos.length} saldos a favor, ${c.pagos ? `${pagos.length} últimos pagos` : "último pago sin cambios"}, ${Math.round(kb / 1024)} KB, ${Math.round((Date.now() - t0) / 1000)} s`);
  } catch (error) {
    errors++;
    console.error(`✘ cobranzas: ${error.message}`);
  }
}
for (const name of otros) {
  const t0 = Date.now();
  try {
    const r = await getAll(name);
    if (r.failed.length) throw new Error(`no se pudieron bajar ${r.failed.length} de ${r.totalPages} páginas${r.lastError ? ` (${r.lastError})` : ""}`);
    if (!r.rows.length) throw new Error("YiQi no devolvió registros");
    const fecha = reloj();
    const kb = await subir(name, { rows: r.rows, columns: r.columns, total: r.total, modo: r.modo, motivo: r.motivo, fecha }, r.rows.length);
    console.log(`✔ ${name}: ${r.rows.length} registros (${r.totalPages} páginas, ${r.modo || "?"}), ${Math.round(kb / 1024)} KB comprimidos, ${Math.round((Date.now() - t0) / 1000)} s`);
  } catch (error) {
    errors++;
    const msg = error?.name === "TimeoutError" ? "no contestó a tiempo" : error.message;
    console.error(`✘ ${name}: ${msg} (${Math.round((Date.now() - t0) / 1000)} s)`);
  }
}
/* Facturas de venta (v9.1 / v9.2, ver js/fac-sync.js): nunca por número de página ni pidiendo el pendiente */
if (hacerFacturas || quizasCompleta) {
  const t0 = Date.now();
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    await import(pathToFileURL(path.join(here, "..", "..", "js", "fac-sync.js")).href);
    const FAC_SYNC = globalThis.FAC_SYNC;
    const get = async p => {
      let last;
      for (let attempt = 0; attempt <= RETRIES; attempt++) {
        try {
          const res = await fetch(`${BASE}${p}`, { headers, signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) });
          const body = await res.json().catch(() => ({}));
          if (res.status === 401) throw Object.assign(new Error("el conector no aceptó la clave"), { fatal: true });
          if (res.status === 404 && !body.error) throw Object.assign(new Error("falta actualizar el conector en Cloudflare (no tiene /facturas-sync)"), { fatal: true });
          if (!res.ok || body.error) throw new Error(body.error || `HTTP ${res.status}`);
          return body;
        } catch (error) {
          last = error?.name === "TimeoutError" ? new Error("YiQi no contestó a tiempo") : error;
          if (error.fatal) throw last;
          if (attempt < RETRIES) await sleep(1500 * (attempt + 1));
        }
      }
      throw last;
    };
    const prev = await bajarGuardado("facturas");
    const ultimaCompleta = Number(prev?.completo) || 0;
    const completa = FACT_COMPLETA || !prev?.rows?.length
      || (horaAR >= H_COMPLETA && horaAR < COMPLETA_HASTA && ultimaCompleta < ultimoTurno([H_COMPLETA]) - TOLERANCIA);
    if (!completa && !hacerFacturas) {
      console.log("· facturas: no toca ahora (la lista completa de esta noche ya está hecha).");
    } else {
      if (!saldosFacturas) saldosFacturas = (prevCob || await bajarGuardado("cobranzas"))?.rows || null;
      if (!Array.isArray(saldosFacturas)) throw new Error("no hay saldos guardados para poner el pendiente de cada factura");
      const columns = prev?.columns || [];
      const campos = columns.map(c => c && c.field).filter(Boolean).join(",");
      const fecha = reloj();
      let rows, detalle;
      if (completa) {
        const r = await FAC_SYNC.todas(get, campos, null, AbortSignal.timeout(DATASET_MAX_MS));
        if (r.aborted) throw new Error("se pasó del tiempo máximo trayendo la lista completa");
        rows = FAC_SYNC.aplicarSaldos(r.rows, saldosFacturas);
        detalle = `lista completa en ${r.pedidos} pedidos por tramos de fecha`;
      } else {
        const r = await FAC_SYNC.actualizar(get, prev.rows, Number(prev.fecha) || 0, campos, saldosFacturas, null, null);
        rows = r.rows; detalle = `${r.cambios} nuevas o modificadas`;
      }
      if (!rows.length) throw new Error("YiQi no devolvió facturas");
      const kb = await subir("facturas", { rows, columns, total: rows.length, modo: "tramos", motivo: "", fecha, completo: completa ? fecha : ultimaCompleta }, rows.length);
      console.log(`✔ facturas: ${rows.length} registros (${detalle}), ${Math.round(kb / 1024)} KB, ${Math.round((Date.now() - t0) / 1000)} s`);
    }
  } catch (error) {
    errors++;
    console.error(`✘ facturas: ${error.message} (${Math.round((Date.now() - t0) / 1000)} s)`);
  }
}
process.exit(errors ? 1 : 0);
