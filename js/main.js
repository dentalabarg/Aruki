/* ============================================================
   NAVEGACIÓN ENTRE MÓDULOS
   ============================================================ */
const MODULES = ["facturas", "articulos", "cotizaciones", "relaciones", "manual", "cobranzas", "condiciones"];

function showModule(name){
  if (!MODULES.includes(name)) return;
  MODULES.forEach(m => {
    document.getElementById(`view-${m}`).classList.toggle("hidden", m !== name);
  });
  document.querySelectorAll(".sidebar .nav-item[data-module]").forEach(item => {
    item.classList.toggle("active", item.dataset.module === name);
  });
  if (window.innerWidth <= 980) {
    sidebar.classList.remove("mobile-open");
    sidebarBackdrop.classList.add("hidden");
  }
  window.scrollTo({ top: 0 });
  requestAnimationFrame(fitScrollAreas);
  if (name === "facturas") facturasModule.ensureLoaded();
  if (name === "articulos") articulosModule.ensureLoaded();
  if (name === "relaciones") relacionesModule.ensureLoaded();
  if (name === "cotizaciones") cotizacionesModule.ensureLoaded();
  if (name === "manual") manualModule.ensureLoaded();
  if (name === "cobranzas") cobranzasModule.ensureLoaded();
  if (name === "condiciones") condicionesModule.ensureLoaded();
}

document.querySelectorAll(".sidebar .nav-item[data-module]").forEach(item => {
  item.addEventListener("click", () => showModule(item.dataset.module));
});

/* ============================================================
   INIT
   ============================================================ */
facturasModule.reset();
articulosModule.reset();
relacionesModule.reset();
checkSession();
