/*
  ARUKI — Facturas de venta "livianas" (v9.1, v9.2)
  ------------------------------------------------------------
  YiQi pidió (mail del 01/12/2026) no traer las ~67.000 facturas por número de página cada 3 horas:
  para devolver la página 61 la base calcula las 60.000 anteriores (con su saldo pendiente) y las descarta.
  Además el saldo pendiente es lo que más le cuesta calcular (sin él, cada página cuesta un tercio).

  v9.2 (decidido con el usuario): las consultas de Facturas de venta NUNCA piden el pendiente. El pendiente de cada
  factura sale de los SALDOS (las facturas Emitidas y Entregadas con pendiente >= 1 que usa Cuentas corrientes, cada 3 h):
  si una factura no está ahí, no debe nada (pendiente 0).

  Lo usan la página (Facturas de venta) y la tarea automática de GitHub (.github/scripts/actualizar-datos.mjs):
  - FAC_SYNC.todas(get, campos, onProgress, signal): la lista completa por tramos de fecha de emisión (cada pedido = 1000
    facturas desde la fecha más vieja recibida; se descartan las repetidas). La tarea la hace todas las noches a las 2.
  - FAC_SYNC.actualizar(get, rows, savedAt, campos, saldos, onProgress, signal): parte de lo guardado y trae solo las
    facturas dadas de alta o modificadas desde 1,5 días antes de la última actualización (pocas). A las 7 y a las 13.
  - FAC_SYNC.aplicarSaldos(rows, saldos): pone el pendiente (y el estado) de cada factura según los saldos.
  get(path) = pedido al conector que devuelve el JSON (path empieza con "/").
*/
(function (root) {
  const PAGE = 1000;
  const PEND = "FACT_PENDIENTE_CANCELACIO";
  // Las columnas de siempre (las de la smartie 2355) menos el pendiente
  const CAMPOS = ["CLIE_RAZON_SOCIAL", "PUVE_NOMBRE", "TIFA_NOMBRE", "FACT_NUMERO", "COVE_DESCRIPCION", "FACT_EXTE_NOMBRE",
    "VEHA_NOMBRE", "FACT_TOTAL", "FACT_FECHA_EMISION", "DESC_ESTADO", "CLIE_ID_CLIE", "id"];
  const num = v => { const n = Number(String(v ?? "").replace(",", ".")); return Number.isFinite(n) ? n : 0; };
  const dia = ms => new Date(ms).toISOString().slice(0, 10);
  const enc = encodeURIComponent;
  const sinPendiente = campos => {
    const list = String(campos || "").split(",").map(x => x.trim()).filter(x => x && x !== PEND);
    const out = list.length ? list : [...CAMPOS];
    if (!out.includes("CLIE_ID_CLIE")) out.push("CLIE_ID_CLIE");   // v9.5: para Cuentas corrientes, método B
    return out.join(",");
  };

  function aplicarSaldos(rows, saldos) {
    if (!Array.isArray(saldos)) return rows || [];   // sin saldos no se toca nada (no se pone todo en 0)
    const m = new Map(saldos.map(s => [String(s.id), s]));
    return (rows || []).map(r => {
      const s = m.get(String(r.id));
      const pend = s ? num(s[PEND]) : 0;
      const estado = (s && s.DESC_ESTADO) || r.DESC_ESTADO;
      if (r[PEND] !== undefined && num(r[PEND]) === pend && estado === r.DESC_ESTADO) return r;
      return { ...r, [PEND]: pend, DESC_ESTADO: estado };
    });
  }

  async function todas(get, campos, onProgress, signal) {
    const seen = new Map();
    const c = enc(sinPendiente(campos));
    let hasta = "", pagina = 1, pedidos = 0;
    for (;;) {
      if (signal && signal.aborted) return { rows: [...seen.values()], aborted: true, pedidos };
      const j = await get(`/facturas-sync?modo=todas&campos=${c}${hasta ? `&hasta=${hasta}` : ""}${pagina > 1 ? `&pagina=${pagina}` : ""}`);
      pedidos++;
      const data = Array.isArray(j && j.data) ? j.data : [];
      let minF = "";
      for (const r of data) {
        seen.set(String(r.id), r);
        const fe = String(r.FACT_FECHA_EMISION || "").slice(0, 10);
        if (fe && (!minF || fe < minF)) minF = fe;
      }
      if (onProgress) onProgress({ filas: seen.size, pedidos, hasta: minF });
      if (data.length < PAGE || !minF) break;
      if (minF === hasta) pagina++;            // más de 1000 facturas el mismo día: siguiente tanda de esa fecha
      else { hasta = minF; pagina = 1; }
      if (pedidos > 500) throw new Error("Demasiados pedidos para traer las facturas.");
    }
    return { rows: [...seen.values()], pedidos };
  }

  async function actualizar(get, rows, savedAt, campos, saldos, onProgress, signal) {
    const desde = dia(Math.max(0, (Number(savedAt) || Date.now()) - 36 * 3600000));
    const byId = new Map((rows || []).map(r => [String(r.id), r]));
    if (onProgress) onProgress("Buscando facturas nuevas o modificadas…");
    let cambios = 0;
    for (let page = 1; page <= 100; page++) {
      if (signal && signal.aborted) return { rows: [...byId.values()], cambios, aborted: true };
      const j = await get(`/facturas-sync?modo=cambios&desde=${desde}&campos=${enc(sinPendiente(campos))}${page > 1 ? `&pagina=${page}` : ""}`);
      const data = Array.isArray(j && j.data) ? j.data : [];
      for (const r of data) byId.set(String(r.id), r);
      cambios += data.length;
      if (data.length < (Number(j && j.pageSize) || PAGE)) break;
    }
    return { rows: aplicarSaldos([...byId.values()], saldos), cambios };
  }

  const FAC_SYNC = { todas, actualizar, aplicarSaldos, CAMPOS, PEND };
  root.FAC_SYNC = FAC_SYNC;
})(typeof window !== "undefined" ? window : globalThis);
