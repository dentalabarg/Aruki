/*
  ARUKI — Proveedores › Condición de pago (v10.1)
  ------------------------------------------------------------
  Cómo se le paga a cada proveedor. El proveedor se elige de los de YiQi con cuenta de gastos "Mercaderías"
  (Worker GET /proveedores, una consulta liviana, se recuerda en esta computadora). La condición se elige de las
  "condiciones predefinidas" (las arma el usuario en la ventana #cppModal) o se escribe una nueva.
  Guardado en el conector (KV "condiciones-pago"): GET/PUT /condiciones-pago con baseVersion (como las Etiquetas).
  Un proveedor tiene una sola condición: guardar otra la reemplaza.
*/
const cpp = {
  data: { asignaciones: [], condiciones: [], version: 0 },
  provs: [], loaded: false, loading: false, provLoading: false, error: "",
  sel: null,          // proveedor elegido en el formulario
  editId: "",         // asignación que se está editando
  search: "", sort: { k: "proveedor", d: 1 },
};
const cppEl = id => document.getElementById(id);
const cppKey = s => foldText(String(s || "").trim().replace(/\s+/g, " "));
const CPP_PROV_CACHE = "proveedores-mercaderias";

function cppMsg(text, kind = ""){
  const el = cppEl("cppMsg");
  el.textContent = text || "";
  el.classList.toggle("hidden", !text);
  el.dataset.kind = kind;
}

async function cppGet(path){
  const r = await srvFetch(path);
  const j = await r.json().catch(() => ({}));
  if (r.status === 404 && !j.error) throw new Error("Hay que actualizar el conector de Cloudflare para usar este módulo.");
  if (!r.ok || j.error) throw new Error(j.error || `El conector respondió ${r.status}.`);
  return j;
}

/* ---------- Carga ---------- */
async function cppLoadProveedores(force = false){
  if (cpp.provLoading) return;
  cpp.provLoading = true;
  try {
    const saved = !force && await cacheGet(CPP_PROV_CACHE).catch(() => null);
    if (saved && Array.isArray(saved.list) && Date.now() - (saved.savedAt || 0) < 12 * 3600000) { cpp.provs = saved.list; return; }
    const j = await cppGet("/proveedores");
    cpp.provs = (j.data || []).map(p => ({ id: String(p.id), razon: p.razon || p.nombre || "", nombre: p.nombre || "", cuit: p.cuit || "" }))
      .filter(p => p.razon).sort((a, b) => a.razon.localeCompare(b.razon, "es"));
    cacheSet(CPP_PROV_CACHE, { list: cpp.provs, savedAt: Date.now() });
  } catch (e) {
    if (e instanceof SessionExpired) { clearSession(); showLogin("La sesión venció. Volvé a ingresar."); return; }
    if (!cpp.provs.length) cppMsg(`No se pudieron traer los proveedores de YiQi: ${e.message}`, "error");
  } finally { cpp.provLoading = false; }
}
async function cppLoad(){
  if (cpp.loading) return;
  cpp.loading = true; cppMsg("Cargando…");
  try {
    const [j] = await Promise.all([cppGet("/condiciones-pago"), cppLoadProveedores()]);
    cpp.data = { asignaciones: j.asignaciones || [], condiciones: j.condiciones || [], version: j.version || 0 };
    cpp.loaded = true; cpp.error = "";
    if (cppEl("cppMsg").dataset.kind !== "error") cppMsg("");
  } catch (e) {
    if (e instanceof SessionExpired) { clearSession(); showLogin("La sesión venció. Volvé a ingresar."); return; }
    cpp.error = e.message; cppMsg(e.message, "error");
  } finally { cpp.loading = false; cppRender(); }
}
async function cppSave(next){
  const r = await srvFetch("/condiciones-pago", { method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...next, baseVersion: cpp.data.version }) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 409) { await cppLoad(); throw new Error(j.error || "Cambió desde otra computadora. Revisá y volvé a guardar."); }
  if (r.status === 404 && !j.error) throw new Error("Hay que actualizar el conector de Cloudflare para usar este módulo.");
  if (!r.ok || j.error) throw new Error(j.error || `El conector respondió ${r.status}.`);
  cpp.data = { asignaciones: j.asignaciones || [], condiciones: j.condiciones || [], version: j.version || 0 };
}

/* ---------- Listas desplegables (proveedor y condición) ---------- */
function cppList(box, items, html, onPick, empty){
  if (!items.length) { box.innerHTML = `<div class="rel-result-empty">${escapeHtml(empty)}</div>`; box.classList.remove("hidden"); return; }
  box.innerHTML = items.map((it, i) => `<div class="rel-result" data-i="${i}">${html(it)}</div>`).join("");
  box.classList.remove("hidden");
  box.querySelectorAll(".rel-result").forEach(el => el.addEventListener("mousedown", e => { e.preventDefault(); onPick(items[Number(el.dataset.i)]); box.classList.add("hidden"); }));
}
function cppProvSearch(){
  const q = cppKey(cppEl("cppProv").value);
  const words = q.split(" ").filter(Boolean);
  const conCond = new Map(cpp.data.asignaciones.map(a => [String(a.proveedorId), a]));
  const res = cpp.provs.filter(p => { const t = cppKey(`${p.razon} ${p.nombre} ${p.cuit}`); return words.every(w => t.includes(w)); }).slice(0, 60);
  cppList(cppEl("cppProvList"), res,
    p => `<span><b>${escapeHtml(p.razon)}</b>${p.nombre && cppKey(p.nombre) !== cppKey(p.razon) ? ` <span class="cob-muted">· ${escapeHtml(p.nombre)}</span>` : ""}</span>
      <span class="marca">${conCond.has(p.id) ? "ya tiene condición" : escapeHtml(p.cuit)}</span>`,
    p => { cpp.sel = p; cppEl("cppProv").value = p.razon; const a = conCond.get(p.id); if (a && !cpp.editId) cppEdit(a.id); },
    cpp.provLoading ? "Cargando proveedores de YiQi…" : cpp.provs.length ? "No hay proveedores con ese nombre (solo los de cuenta Mercaderías)." : "No se pudieron cargar los proveedores.");
}
function cppCondSearch(){
  const q = cppKey(cppEl("cppCond").value);
  const res = cpp.data.condiciones.filter(c => !q || cppKey(c.texto).includes(q));
  cppList(cppEl("cppCondList"), res, c => `<span>${escapeHtml(c.texto)}</span>`, c => { cppEl("cppCond").value = c.texto; cppPreCheck(); },
    cpp.data.condiciones.length ? "No hay una predefinida así: se guarda como la escribiste." : "Todavía no hay condiciones predefinidas: escribí la condición (podés agregarla a las predefinidas).");
}
/* Casilla "Agregar a las predefinidas": solo si lo escrito no es una predefinida */
function cppPreCheck(){
  const t = cppEl("cppCond").value.trim();
  const nueva = t && !cpp.data.condiciones.some(c => cppKey(c.texto) === cppKey(t));
  cppEl("cppPreWrap").classList.toggle("hidden", !nueva);
}

/* ---------- Formulario ---------- */
function cppReset(){
  cpp.sel = null; cpp.editId = "";
  cppEl("cppProv").value = ""; cppEl("cppCond").value = ""; cppEl("cppAddPre").checked = false;
  cppEl("cppProv").disabled = false;
  cppEl("cppProvList").classList.add("hidden"); cppEl("cppCondList").classList.add("hidden");
  if (document.activeElement && document.activeElement.closest && document.activeElement.closest("#cppForm")) document.activeElement.blur();
  cppEl("cppFormTitle").textContent = "Agregar condición de pago";
  cppEl("cppSave").textContent = "Guardar";
  cppEl("cppCancel").classList.add("hidden");
  cppPreCheck(); cppRender();
}
function cppEdit(id){
  const a = cpp.data.asignaciones.find(x => x.id === id); if (!a) return;
  cpp.editId = id;
  cpp.sel = cpp.provs.find(p => p.id === String(a.proveedorId)) || { id: String(a.proveedorId), razon: a.proveedor, cuit: a.cuit || "" };
  cppEl("cppProv").value = a.proveedor; cppEl("cppProv").disabled = true;
  cppEl("cppCond").value = a.condicion;
  cppEl("cppFormTitle").textContent = `Editar condición de pago de ${a.proveedor}`;
  cppEl("cppSave").textContent = "Guardar cambios";
  cppEl("cppCancel").classList.remove("hidden");
  cppPreCheck(); cppRender();
  cppEl("cppCond").focus();
  cppEl("cppForm").scrollIntoView({ block: "nearest", behavior: "smooth" });
}
async function cppSubmit(){
  const texto = cppEl("cppCond").value.trim();
  if (!cpp.sel) { alert("Elegí el proveedor de la lista."); cppEl("cppProv").focus(); return; }
  if (!texto) { alert("Escribí o elegí la condición de pago."); cppEl("cppCond").focus(); return; }
  const asignaciones = cpp.data.asignaciones.filter(a => a.id !== cpp.editId && String(a.proveedorId) !== cpp.sel.id);
  const previa = cpp.data.asignaciones.find(a => a.id === cpp.editId) || cpp.data.asignaciones.find(a => String(a.proveedorId) === cpp.sel.id);
  if (previa && !cpp.editId && !confirm(`${cpp.sel.razon} ya tiene una condición de pago:\n«${previa.condicion}»\n\n¿La reemplazo por la nueva?`)) return;
  asignaciones.push({ id: previa?.id || crypto.randomUUID(), proveedorId: cpp.sel.id, proveedor: cpp.sel.razon, cuit: cpp.sel.cuit || "",
    condicion: texto, actualizado: Date.now(), por: "" });   // "por" lo completa el conector con quien está conectado
  const condiciones = [...cpp.data.condiciones];
  if (!cppEl("cppPreWrap").classList.contains("hidden") && cppEl("cppAddPre").checked) condiciones.push({ id: crypto.randomUUID(), texto });
  const btn = cppEl("cppSave"); btn.disabled = true;
  try { await cppSave({ asignaciones, condiciones }); cppReset(); }
  catch (e) { if (e instanceof SessionExpired) { clearSession(); showLogin("La sesión venció. Volvé a ingresar."); return; } alert(`No se pudo guardar: ${e.message}`); }
  finally { btn.disabled = false; }
}
async function cppDelete(id){
  const a = cpp.data.asignaciones.find(x => x.id === id); if (!a) return;
  if (!confirm(`¿Borrar la condición de pago de ${a.proveedor}?`)) return;
  try { await cppSave({ asignaciones: cpp.data.asignaciones.filter(x => x.id !== id), condiciones: cpp.data.condiciones }); if (cpp.editId === id) cppReset(); else cppRender(); }
  catch (e) { alert(`No se pudo borrar: ${e.message}`); }
}

/* ---------- Tabla ---------- */
const CPP_COLS = [
  { k: "proveedor", t: "Proveedor", w: 300, html: a => `<b>${escapeHtml(a.proveedor)}</b>` },
  { k: "cuit", t: "CUIT", w: 130, html: a => escapeHtml(a.cuit || "—") },
  { k: "condicion", t: "Condición de pago", w: 420, html: a => `<b>${escapeHtml(a.condicion)}</b>` },   // v10.3: en negrita
  { k: "actualizado", t: "Actualizado", w: 170, sv: a => a.actualizado || 0,
    html: a => `<span class="cob-muted cob-small">${a.actualizado ? new Date(a.actualizado).toLocaleDateString("es-AR") : ""}${a.por ? ` · ${escapeHtml(a.por)}` : ""}</span>` },
  { k: "acciones", t: "", w: 80, html: a => `<span class="cpp-row-btns"><button type="button" class="cob-nota-edit" data-edit="${escapeHtml(a.id)}" title="Editar"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg></button><button type="button" class="cob-nota-del" data-del="${escapeHtml(a.id)}" title="Borrar">✕</button></span>` },
];
function cppFiltered(){
  const words = cppKey(cpp.search).split(" ").filter(Boolean);
  return cpp.data.asignaciones.filter(a => { const t = cppKey(`${a.proveedor} ${a.cuit} ${a.condicion}`); return words.every(w => t.includes(w)); });
}
function cppRender(){
  if (!cppEl("cppTable")) return;
  const rows = cppFiltered();
  cpp.lastRows = gridRender(cppEl("cppTable"), "cpp-colw", CPP_COLS, rows, "", a => cppEdit(a.id), cpp.sort, st => { cpp.sort = st; cppRender(); });
  cppEl("cppTable").querySelectorAll("tbody tr").forEach(tr => {
    const a = cpp.lastRows[Number(tr.dataset.i)];
    if (a && a.id === cpp.editId) tr.classList.add("is-editing");
  });
  const n = cpp.data.asignaciones.length;
  cppEl("cppCount").textContent = rows.length === n ? `${n} proveedor${n === 1 ? "" : "es"}` : `${rows.length} de ${n}`;
  cppEl("cppSub").textContent = `${n} proveedor${n === 1 ? "" : "es"} con condición de pago · ${cpp.data.condiciones.length} condiciones predefinidas · ${cpp.provs.length} proveedores de Mercaderías en YiQi`;
  if (!cppEl("cppModal").classList.contains("hidden")) cppRenderModal();
}

/* ---------- Ventana de condiciones predefinidas ---------- */
function cppRenderModal(){
  const usos = t => cpp.data.asignaciones.filter(a => cppKey(a.condicion) === cppKey(t)).length;
  cppEl("cppPreList").innerHTML = cpp.data.condiciones.length ? cpp.data.condiciones.map(c => `
    <div class="cpp-pre-row" data-id="${escapeHtml(c.id)}">
      <input class="ds-input" value="${escapeHtml(c.texto)}" maxlength="500">
      <span class="cob-muted cob-small" title="Proveedores que la usan">${usos(c.texto) ? `${usos(c.texto)} prov.` : ""}</span>
      <button type="button" class="cob-nota-del" data-pre-del="${escapeHtml(c.id)}" title="Borrar">✕</button>
    </div>`).join("") : `<div class="cob-muted cob-small">Todavía no hay condiciones predefinidas.</div>`;
}
async function cppPreSave(condiciones){
  try { await cppSave({ asignaciones: cpp.data.asignaciones, condiciones }); cppRender(); }
  catch (e) { alert(`No se pudo guardar: ${e.message}`); cppRender(); }
}

/* ---------- Eventos ---------- */
(function cppInit(){
  const prov = cppEl("cppProv"), cond = cppEl("cppCond");
  prov.addEventListener("focus", cppProvSearch);
  prov.addEventListener("input", () => { cpp.sel = null; cppProvSearch(); });
  prov.addEventListener("blur", () => setTimeout(() => cppEl("cppProvList").classList.add("hidden"), 120));
  cond.addEventListener("focus", cppCondSearch);
  cond.addEventListener("input", () => { cppCondSearch(); cppPreCheck(); });
  cond.addEventListener("blur", () => setTimeout(() => cppEl("cppCondList").classList.add("hidden"), 120));
  cond.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); cppEl("cppCondList").classList.add("hidden"); cppSubmit(); } });
  cppEl("cppSave").addEventListener("click", cppSubmit);
  cppEl("cppCancel").addEventListener("click", cppReset);
  cppEl("cppSearch").addEventListener("input", e => { cpp.search = e.target.value; cppRender(); });
  cppEl("cppTable").addEventListener("click", e => {
    const ed = e.target.closest("[data-edit]"), del = e.target.closest("[data-del]");
    if (ed) cppEdit(ed.dataset.edit);
    if (del) cppDelete(del.dataset.del);
  });
  cppEl("cppExcelBtn").addEventListener("click", () => cobExcel("Condiciones de pago de proveedores", "Condiciones de pago",
    CPP_COLS.filter(c => c.k !== "acciones" && c.k !== "actualizado"), cpp.lastRows || cppFiltered(), [[`Condiciones de pago de proveedores al ${new Date().toLocaleDateString("es-AR")}`], []])
    .catch(e => alert(e.message)));
  // v10.3: PDF (apaisado, con logo), lo que se ve con el buscador
  cppEl("cppPdfBtn").addEventListener("click", () => cobPdfTable({ title: "CONDICIONES DE PAGO DE PROVEEDORES",
    subtitle: `Al ${new Date().toLocaleDateString("es-AR")} · ${(cpp.lastRows || cppFiltered()).length} proveedores`,
    cols: CPP_COLS.filter(c => c.k !== "acciones" && c.k !== "actualizado"), rows: cpp.lastRows || cppFiltered(),
    file: `Condiciones de pago de proveedores ${new Date().toISOString().slice(0, 10)}.pdf`, sinTotal: true, negrita: ["proveedor", "condicion"] })
    .catch(e => alert(e.message)));
  // Ventana de predefinidas
  const modal = cppEl("cppModal");
  cppEl("cppCondBtn").addEventListener("click", () => { cppRenderModal(); modal.classList.remove("hidden"); cppEl("cppPreNew").focus(); });
  cppEl("cppModalClose").addEventListener("click", () => modal.classList.add("hidden"));
  modal.addEventListener("click", e => { if (e.target === modal) modal.classList.add("hidden"); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && !modal.classList.contains("hidden")) modal.classList.add("hidden"); });
  const addPre = () => {
    const t = cppEl("cppPreNew").value.trim(); if (!t) return;
    if (cpp.data.condiciones.some(c => cppKey(c.texto) === cppKey(t))) { alert("Esa condición ya está."); return; }
    cppEl("cppPreNew").value = "";
    cppPreSave([...cpp.data.condiciones, { id: crypto.randomUUID(), texto: t }]);
  };
  cppEl("cppPreAdd").addEventListener("click", addPre);
  cppEl("cppPreNew").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); addPre(); } });
  cppEl("cppPreList").addEventListener("change", e => {   // editar el texto (al salir del cuadro)
    const row = e.target.closest(".cpp-pre-row"); if (!row) return;
    const t = e.target.value.trim(); if (!t) { cppRenderModal(); return; }
    cppPreSave(cpp.data.condiciones.map(c => c.id === row.dataset.id ? { ...c, texto: t } : c));
  });
  cppEl("cppPreList").addEventListener("click", e => {
    const b = e.target.closest("[data-pre-del]"); if (!b) return;
    const c = cpp.data.condiciones.find(x => x.id === b.dataset.preDel);
    if (c && confirm(`¿Borrar «${c.texto}» de las predefinidas?\n(Los proveedores que ya la tienen no cambian.)`))
      cppPreSave(cpp.data.condiciones.filter(x => x.id !== c.id));
  });
})();

const condicionesModule = {
  ensureLoaded(){ if (!cpp.loaded && !cpp.loading && getAuthToken()) cppLoad(); else cppRender(); },
  reset(){ Object.assign(cpp, { data: { asignaciones: [], condiciones: [], version: 0 }, provs: [], loaded: false, sel: null, editId: "", search: "" }); },
};
