/*
  ARUKI — Facturas de venta "livianas" (v9.1)
  ------------------------------------------------------------
  YiQi pidió (mail del 01/12/2026) no traer las ~67.000 facturas por número de página cada 3 horas:
  para devolver la página 61 la base calcula las 60.000 anteriores (con su saldo pendiente) y las descarta.

  Este archivo lo usan la página (Facturas de venta) y la tarea automática de GitHub (.github/scripts/actualizar-datos.mjs):
  - FAC_SYNC.todas(get, campos, onProgress, signal): la lista completa por tramos de fecha de emisión (cada pedido = 1000
    facturas desde la fecha más vieja recibida; se descartan las repetidas). Solo de noche o si no hay nada guardado.
  - FAC_SYNC.actualizar(get, rows, savedAt, campos, onProgress, signal): parte de lo guardado y trae
      1) las facturas dadas de alta o modificadas desde 1,5 días antes de la última actualización (pocas),
      2) el saldo de las facturas que tienen saldo (las mismas que usa Cuentas corrientes, Emitidas y Entregadas),
      3) una por una, las que tenían saldo y ya no figuran con saldo (se cobraron: el cobro no cambia la fecha de
         modificación de la factura en YiQi), hasta FAC_SYNC.MAX_REVISAR por vez.
  get(path) = pedido al conector que devuelve el JSON (path empieza con "/").
*/
(function (root) {
  const PAGE = 1000;
  const CON_SALDO = new Set(["entregada", "emitida"]);
  const num = v => { const n = Number(String(v ?? "").replace(",", ".")); return Number.isFinite(n) ? n : 0; };
  const dia = ms => new Date(ms).toISOString().slice(0, 10);
  const enc = encodeURIComponent;

  async function todas(get, campos, onProgress, signal) {
    const seen = new Map();
    let hasta = "", pagina = 1, pedidos = 0;
    for (;;) {
      if (signal && signal.aborted) return { rows: [...seen.values()], aborted: true, pedidos };
      const j = await get(`/facturas-sync?modo=todas&campos=${enc(campos || "")}${hasta ? `&hasta=${hasta}` : ""}${pagina > 1 ? `&pagina=${pagina}` : ""}`);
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

  async function paginas(get, base) {
    const out = [];
    for (let page = 1; page <= 100; page++) {
      const j = await get(`${base}${base.includes("?") ? "&" : "?"}${base.startsWith("/cobranzas") ? "page" : "pagina"}=${page}`);
      const data = Array.isArray(j && j.data) ? j.data : [];
      out.push(...data);
      const size = Number(j && j.pageSize) || PAGE;
      const total = Number(j && j.total) || 0;
      if (data.length < size || (total && out.length >= total)) break;
    }
    return out;
  }

  async function actualizar(get, rows, savedAt, campos, onProgress, signal) {
    const desde = dia(Math.max(0, (Number(savedAt) || Date.now()) - 36 * 3600000));
    const byId = new Map((rows || []).map(r => [String(r.id), r]));
    const step = t => onProgress && onProgress(t);

    step("Buscando facturas nuevas o modificadas…");
    const cambios = await paginas(get, `/facturas-sync?modo=cambios&desde=${desde}&campos=${enc(campos || "")}`);
    const cambiadas = new Set();
    for (const r of cambios) { byId.set(String(r.id), r); cambiadas.add(String(r.id)); }
    if (signal && signal.aborted) return { rows: [...byId.values()], aborted: true };

    step("Revisando los saldos pendientes…");
    const saldo = new Map();
    for (const parte of ["emitidas", "entregadas"]) {
      for (const r of await paginas(get, `/cobranzas?parte=${parte}`)) saldo.set(String(r.id), r);
    }
    const revisar = [];
    for (const [id, r] of byId) {
      const s = saldo.get(id);
      if (s) {
        if (num(s.FACT_PENDIENTE_CANCELACIO) !== num(r.FACT_PENDIENTE_CANCELACIO) || (s.DESC_ESTADO && s.DESC_ESTADO !== r.DESC_ESTADO))
          byId.set(id, { ...r, FACT_PENDIENTE_CANCELACIO: s.FACT_PENDIENTE_CANCELACIO, DESC_ESTADO: s.DESC_ESTADO || r.DESC_ESTADO });
      } else if (!cambiadas.has(id) && num(r.FACT_PENDIENTE_CANCELACIO) >= 1 && CON_SALDO.has(String(r.DESC_ESTADO || "").trim().toLowerCase())) {
        revisar.push(id);
      }
    }

    let revisadas = 0;
    const lista = revisar.slice(0, FAC_SYNC.MAX_REVISAR);
    let next = 0;
    const worker = async () => {
      while (next < lista.length) {
        if (signal && signal.aborted) return;
        const id = lista[next++];
        try {
          const j = await get(`/facturas-sync?modo=id&id=${enc(id)}&campos=${enc(campos || "")}`);
          const r = j && Array.isArray(j.data) ? j.data.find(x => String(x.id) === id) : null;
          if (r) { byId.set(id, r); revisadas++; }
        } catch (e) { /* queda como estaba: la revisa la próxima vez */ }
        step(`Revisando facturas cobradas… ${revisadas} de ${lista.length}`);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    return { rows: [...byId.values()], cambios: cambios.length, revisadas, faltan: revisar.length - revisadas, aborted: !!(signal && signal.aborted) };
  }

  const FAC_SYNC = { todas, actualizar, MAX_REVISAR: 200 };
  root.FAC_SYNC = FAC_SYNC;
})(typeof window !== "undefined" ? window : globalThis);
