/*
  ARUKI — Conector seguro con YiQi y autenticación privada
  ------------------------------------------------------------
  Secrets obligatorios en Cloudflare:
  - YIQI_USER
  - YIQI_PASSWORD
  - ARUKI_USER
  - ARUKI_PASSWORD
  - SESSION_SECRET

  Variable opcional:
  - ARUKI_DISPLAY_NAME
  - ALLOWED_ORIGIN
  - SCHEMA_ID
  - FACTURAS_ENTITY
  - FACTURAS_SMARTIE_ID
  - ARTICULOS_ENTITY (por defecto CONSULTA_DE_STOCK)
  - ARTICULOS_SMARTIE_ID (por defecto 2377)
  - CLIENTES_SMARTIE_ID (por defecto 1834, entidad CLIENTE)
  - CONSULTA_RAPIDA (opcional: "no" para volver a leer las smarties de a 50)
  - ORIGEN_PEDIDO_ID (opcional: id del Origen de pedido; por defecto 3 = "Local")
  - CONSUMIDOR_FINAL_ID (opcional: id del cliente Consumidor Final; por defecto 8192)
  - ORIGEN_PEDIDO_NOMBRE (opcional, por defecto "Local")

  Para la ayuda con IA en Cotizaciones (renglones dudosos):
  - GEMINI_API_KEY (secret, clave de Google AI Studio)
  - GEMINI_MODEL (opcional, por defecto gemini-3.6-flash)
  - GEMINI_FALLBACK_MODELS (opcional, de reserva si el principal está saturado;
    por defecto gemini-flash-latest,gemini-flash-lite-latest)

  Datos guardados en el servidor (v7.3):
  - CACHE_KEY (secret, opcional): clave larga que usa la tarea automática de GitHub (cada 3 h) para bajar
    Clientes, Artículos y Facturas a través de este conector y dejarlos guardados en ARUKI_KV (claves cache:*).
    La misma clave va en GitHub → Settings → Secrets and variables → Actions → ARUKI_CACHE_KEY.

  Despertador de la tarea automática (v7.9, opcional): GitHub se saltea muchas corridas programadas, así que
  el conector la "despierta" con un Cron Trigger de Cloudflare (Settings → Triggers → Cron Triggers).
  v9.2: el disparador va CADA HORA ("5 * * * *") y despertarTarea() elige las horas (ver DESPERTAR_HORAS_AR).
  - GITHUB_TOKEN (secret): token de GitHub con permiso "Actions: Read and write" solo para el repositorio Aruki.
  - GITHUB_REPO (opcional, por defecto dentalabarg/Aruki)

  Binding KV (Settings → Bindings):
  - ARUKI_KV  → guarda las Relaciones, Etiquetas, datos guardados (cache:*) y los intentos fallidos de login
  ------------------------------------------------------------
*/

const AUTH_BASE = "https://api.yiqi.com.ar";
const API_BASE = "https://api.yiqi.com.ar/api/public";
const TOKEN_PATH = "/token";
const LOGIN_INFO_PATH = "/api/accountapi/GetLoginInformation";

const SESSION_HOURS = 12;
const REMEMBER_SESSION_DAYS = 30;

export default {
  // v7.9: Cron Trigger de Cloudflare → le pide a GitHub que corra la tarea "Actualizar datos de Aruki"
  async scheduled(event, env, ctx) {
    ctx.waitUntil(despertarTarea(env, event?.cron || "", event?.scheduledTime));
  },

  async fetch(request, env) {
    const corsHeaders = buildCorsHeaders(request, env);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);

    try {
      if (url.pathname === "/auth/login" && request.method === "POST") {
        return await handleLogin(request, env, corsHeaders);
      }

      if (url.pathname === "/auth/session" && request.method === "GET") {
        const session = await requireSession(request, env);
        return json(
          { authenticated: true, name: session.name },
          corsHeaders
        );
      }

      const session = await requireSession(request, env);

      if (url.pathname === "/login-info" && request.method === "GET") {
        const info = await getLoginInfo(env);
        return json({ ...info, requestedBy: session.name }, corsHeaders);
      }

      if (url.pathname === "/facturas" && request.method === "GET") {
        const page = normalizePage(url.searchParams.get("page"));
        const data = await getFacturas(env, page, url.searchParams.get("modo") || "");
        return json(data, corsHeaders);
      }

      if (url.pathname === "/articulos" && request.method === "GET") {
        const page = normalizePage(url.searchParams.get("page"));
        const data = await getArticulos(env, page, url.searchParams.get("modo") || "");
        return json(data, corsHeaders);
      }

      if (url.pathname === "/clientes" && request.method === "GET") {
        const page = normalizePage(url.searchParams.get("page"));
        return json(await getClientesPage(env, page, url.searchParams.get("modo") || ""), corsHeaders);
      }

      if (url.pathname === "/pedido" && request.method === "POST") {
        return json(await crearPedido(request, env, session), corsHeaders);
      }

      if (url.pathname === "/yiqi/diagnostico" && request.method === "GET") {
        return json(await diagnosticoPedido(env), corsHeaders);
      }

      if (url.pathname === "/relaciones" && request.method === "GET") {
        return json(await readRelaciones(env), corsHeaders);
      }

      if (url.pathname === "/relaciones" && request.method === "PUT") {
        return json(await writeRelaciones(request, env, session), corsHeaders);
      }

      // v7.5 Cobranzas: partes de la cuenta corriente (de a una página de YiQi por pedido)
      if (url.pathname === "/cobranzas" && request.method === "GET") {
        const page = normalizePage(url.searchParams.get("page"));
        return json(await getCobranzasParte(env, String(url.searchParams.get("parte") || ""), page), corsHeaders);
      }
      // v9.1 Facturas de venta "livianas" (pedido de YiQi del 01/12/2026): por tramos de fecha, solo cambios, o una por id
      if (url.pathname === "/facturas-sync" && request.method === "GET") {
        return json(await getFacturasSync(env, url.searchParams), corsHeaders);
      }
      // v8.8 Artículos de una factura (solo lectura)
      if (url.pathname === "/factura-detalle" && request.method === "GET") {
        return json(await getFacturaDetalle(env, url.searchParams.get("id")), corsHeaders);
      }
      // v7.5 Notas de seguimiento de cobranza por cliente
      if (url.pathname === "/notas" && request.method === "GET") {
        return json(await readNotas(env), corsHeaders);
      }
      if (url.pathname === "/notas" && request.method === "POST") {
        return json(await writeNota(request, env, session), corsHeaders);
      }

      // v10.1: Proveedores › Condición de pago
      if (url.pathname === "/proveedores" && request.method === "GET") {
        return json(await getProveedores(env), corsHeaders);
      }
      if (url.pathname === "/condiciones-pago" && request.method === "GET") {
        return json(await readCondPago(env), corsHeaders);
      }
      if (url.pathname === "/condiciones-pago" && request.method === "PUT") {
        return json(await writeCondPago(request, env, session), corsHeaders);
      }

      if (url.pathname === "/etiquetas" && request.method === "GET") {
        return json(await readEtiquetas(env), corsHeaders);
      }

      if (url.pathname === "/etiquetas" && request.method === "PUT") {
        return json(await writeEtiquetas(request, env, session), corsHeaders);
      }

      // v7.3: datos guardados en el servidor (los sube la tarea automática de GitHub o el botón Actualizar)
      if (url.pathname === "/cache" && request.method === "GET") {
        return json(await cacheMeta(env), corsHeaders);
      }
      const cacheMatch = url.pathname.match(/^\/cache\/([a-z]+)$/);
      if (cacheMatch && request.method === "GET") {
        return await cacheRead(env, cacheMatch[1], corsHeaders);
      }
      if (cacheMatch && request.method === "PUT") {
        return json(await cacheWrite(request, env, session, cacheMatch[1], url), corsHeaders);
      }

      if (url.pathname === "/ia/elegir" && request.method === "POST") {
        return json(await iaElegir(request, env), corsHeaders);
      }

      if (url.pathname === "/ia/leer" && request.method === "POST") {
        return json(await iaLeer(request, env), corsHeaders);
      }

      throw new HttpError(
        404,
        "Ruta no encontrada. Usá /auth/login, /auth/session, /login-info, /facturas, /articulos, /clientes, /pedido, /relaciones, /etiquetas, /proveedores, /condiciones-pago, /cache, /cobranzas, /notas, /ia/elegir o /ia/leer."
      );
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      const message = String(error?.message || error);
      return json({ error: message }, corsHeaders, status);
    }
  },
};

function buildCorsHeaders(request, env) {
  const requestOrigin = request.headers.get("Origin") || "";
  const configured = String(env.ALLOWED_ORIGIN || "*")
    .split(",")
    .map(value => value.trim())
    .filter(Boolean);

  let allowedOrigin = "*";
  if (!configured.includes("*")) {
    allowedOrigin = configured.includes(requestOrigin)
      ? requestOrigin
      : (configured[0] || "");
  }

  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Aruki-Key",
    "Access-Control-Expose-Headers": "X-Cache-Fecha",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
    "Cache-Control": "no-store",
  };
}

/* ---------- Acceso privado a Aruki ---------- */

async function handleLogin(request, env, corsHeaders) {
  requireAuthConfiguration(env);

  let body;
  try {
    body = await request.json();
  } catch {
    throw new HttpError(400, "La solicitud de acceso no tiene un formato válido.");
  }

  const ip = request.headers.get("CF-Connecting-IP") || "desconocida";
  await checkLoginLock(env, ip);

  const username = String(body?.username || "").trim();
  const password = String(body?.password || "");
  const remember = Boolean(body?.remember);

  const validUser = timingSafeEqual(username, String(env.ARUKI_USER));
  const validPassword = timingSafeEqual(password, String(env.ARUKI_PASSWORD));

  if (!validUser || !validPassword) {
    await registerLoginFailure(env, ip);
    throw new HttpError(401, "Usuario o contraseña incorrectos.");
  }
  await clearLoginFailures(env, ip);

  const now = Math.floor(Date.now() / 1000);
  const ttl = remember
    ? REMEMBER_SESSION_DAYS * 24 * 60 * 60
    : SESSION_HOURS * 60 * 60;

  const name = String(env.ARUKI_DISPLAY_NAME || env.ARUKI_USER);
  const token = await signSessionToken(
    {
      sub: "aruki-user",
      name,
      iat: now,
      exp: now + ttl,
    },
    env.SESSION_SECRET
  );

  return json(
    {
      token,
      name,
      expiresAt: (now + ttl) * 1000,
    },
    corsHeaders
  );
}

function requireAuthConfiguration(env) {
  const missing = [
    "ARUKI_USER",
    "ARUKI_PASSWORD",
    "SESSION_SECRET",
  ].filter(key => !env[key]);

  if (missing.length) {
    throw new HttpError(
      500,
      `Faltan configurar estos secrets en Cloudflare: ${missing.join(", ")}.`
    );
  }
}

async function requireSession(request, env) {
  requireAuthConfiguration(env);

  // Tarea automática (GitHub Actions): entra con la clave CACHE_KEY en vez de una sesión
  const robotKey = request.headers.get("X-Aruki-Key") || "";
  if (robotKey && env.CACHE_KEY && String(env.CACHE_KEY).length >= 20 && timingSafeEqual(robotKey, String(env.CACHE_KEY))) {
    return { name: "Tarea automática", robot: true };
  }

  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    throw new HttpError(401, "Falta una sesión válida.");
  }

  try {
    return await verifySessionToken(match[1], env.SESSION_SECRET);
  } catch {
    throw new HttpError(401, "La sesión es inválida o venció.");
  }
}

async function signSessionToken(payload, secret) {
  const encodedPayload = base64UrlEncodeText(JSON.stringify(payload));
  const signature = await hmacSign(encodedPayload, secret);
  return `${encodedPayload}.${base64UrlEncodeBytes(signature)}`;
}

async function verifySessionToken(token, secret) {
  const [encodedPayload, encodedSignature, extra] = String(token).split(".");
  if (!encodedPayload || !encodedSignature || extra) {
    throw new Error("Token inválido");
  }

  const key = await importHmacKey(secret, ["verify"]);
  const signature = base64UrlDecodeToBytes(encodedSignature);
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    signature,
    new TextEncoder().encode(encodedPayload)
  );

  if (!valid) throw new Error("Firma inválida");

  const payload = JSON.parse(base64UrlDecodeToText(encodedPayload));
  const now = Math.floor(Date.now() / 1000);

  if (!payload?.exp || payload.exp <= now) {
    throw new Error("Token vencido");
  }

  return payload;
}

async function hmacSign(value, secret) {
  const key = await importHmacKey(secret, ["sign"]);
  return new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(value)
    )
  );
}

async function importHmacKey(secret, usages) {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(String(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    usages
  );
}

function timingSafeEqual(left, right) {
  const a = new TextEncoder().encode(String(left));
  const b = new TextEncoder().encode(String(right));
  const length = Math.max(a.length, b.length);
  let difference = a.length ^ b.length;

  for (let index = 0; index < length; index += 1) {
    difference |= (a[index % (a.length || 1)] || 0) ^
                  (b[index % (b.length || 1)] || 0);
  }
  return difference === 0;
}

function base64UrlEncodeText(value) {
  return base64UrlEncodeBytes(new TextEncoder().encode(value));
}

function base64UrlEncodeBytes(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/g, "");
}

function base64UrlDecodeToBytes(value) {
  const base64 = value
    .replaceAll("-", "+")
    .replaceAll("_", "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");

  const binary = atob(base64);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

function base64UrlDecodeToText(value) {
  return new TextDecoder().decode(base64UrlDecodeToBytes(value));
}

/* ---------- Bloqueo por intentos fallidos (usa ARUKI_KV) ---------- */

const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCK_SECONDS = 15 * 60;

async function checkLoginLock(env, ip) {
  if (!env.ARUKI_KV) return;
  const fails = Number(await env.ARUKI_KV.get(`login-fail:${ip}`)) || 0;
  if (fails >= LOGIN_MAX_FAILS) {
    throw new HttpError(429, "Demasiados intentos fallidos. Esperá 15 minutos y volvé a probar.");
  }
}

async function registerLoginFailure(env, ip) {
  if (!env.ARUKI_KV) return;
  const key = `login-fail:${ip}`;
  const fails = (Number(await env.ARUKI_KV.get(key)) || 0) + 1;
  await env.ARUKI_KV.put(key, String(fails), { expirationTtl: LOGIN_LOCK_SECONDS });
}

async function clearLoginFailures(env, ip) {
  if (!env.ARUKI_KV) return;
  await env.ARUKI_KV.delete(`login-fail:${ip}`);
}

/* ---------- Relaciones (usa ARUKI_KV) ---------- */

const RELACIONES_KEY = "relaciones";
const RELACIONES_MAX = 20000;

function requireKv(env) {
  if (!env.ARUKI_KV) {
    throw new HttpError(
      500,
      "Falta conectar la base de datos: en Cloudflare agregá el binding KV llamado ARUKI_KV al Worker."
    );
  }
}

async function readRelaciones(env) {
  requireKv(env);
  const stored = await env.ARUKI_KV.get(RELACIONES_KEY, "json");
  return {
    relaciones: Array.isArray(stored?.relaciones) ? stored.relaciones : [],
    version: stored?.version || 0,
    updatedBy: stored?.updatedBy || null,
  };
}

function cleanRelacion(item) {
  const texto = String(item?.texto || "").trim().slice(0, 500);
  const skus = Array.isArray(item?.skus)
    ? [...new Set(item.skus.map(s => String(s || "").trim()).filter(Boolean))].slice(0, 20)
    : [];
  // Palabra equivalente: "autocurable" → "auto" (no apunta a artículos)
  const reemplazo = String(item?.reemplazo || "").trim().slice(0, 400);   // v5.0: varias palabras separadas por coma
  // Regla para la IA (v4.6): instrucción libre para Gemini (no apunta a artículos)
  if (texto && item?.ia === true) {
    return {
      id: String(item?.id || crypto.randomUUID()).slice(0, 64),
      texto, skus: [], ia: true,
      nota: String(item?.nota || "").trim().slice(0, 300),
      creado: Number(item?.creado) || Date.now(),
      actualizado: Number(item?.actualizado) || Date.now(),
    };
  }
  if (!texto || (!skus.length && !reemplazo)) return null;
  // Relaciones por condiciones: [{ op, valor }] (contiene, no_contiene, comienza, no_comienza, termina, no_termina)
  const reglas = Array.isArray(item?.reglas)
    ? item.reglas
        .filter(g => g && REL_OPS_VALIDAS.includes(g.op) && String(g.valor || "").trim())
        .map(g => ({ op: g.op, valor: String(g.valor).trim().slice(0, 100) }))
        .slice(0, 10)
    : [];
  return {
    id: String(item?.id || crypto.randomUUID()).slice(0, 64),
    texto,
    skus,
    ...(reglas.length ? { reglas } : {}),
    ...(reemplazo && !reglas.length ? { reemplazo } : {}),
    nota: String(item?.nota || "").trim().slice(0, 300),
    creado: Number(item?.creado) || Date.now(),
    actualizado: Number(item?.actualizado) || Date.now(),
  };
}

const REL_OPS_VALIDAS = ["contiene", "no_contiene", "comienza", "no_comienza", "termina", "no_termina"];

async function writeRelaciones(request, env, session) {
  requireKv(env);
  let body;
  try {
    body = await request.json();
  } catch {
    throw new HttpError(400, "Los datos enviados no tienen un formato válido.");
  }
  if (!Array.isArray(body?.relaciones)) {
    throw new HttpError(400, "Falta la lista de relaciones.");
  }
  if (body.relaciones.length > RELACIONES_MAX) {
    throw new HttpError(400, `Se permiten hasta ${RELACIONES_MAX} relaciones.`);
  }

  const current = await readRelaciones(env);
  if (Number(body.baseVersion) !== Number(current.version)) {
    throw new HttpError(
      409,
      "Las relaciones cambiaron desde otra computadora. Se recargaron: revisá y volvé a guardar."
    );
  }

  const relaciones = body.relaciones.map(cleanRelacion).filter(Boolean);
  const next = {
    relaciones,
    version: Date.now(),
    updatedBy: session?.name || null,
  };
  await env.ARUKI_KV.put(RELACIONES_KEY, JSON.stringify(next));
  return next;
}

/* ---------- Etiquetas de observaciones (v5.7, usa ARUKI_KV) ----------
   { etiquetas: [{ id, titulo, cuerpo, creado, actualizado }], version } — compartidas entre Cotizaciones y Armar presupuesto */
const ETIQUETAS_KEY = "etiquetas";

/* ---------- Datos guardados en el servidor (v7.3) ----------
   Se guardan comprimidos (gzip) tal cual llegan; el conector no los abre (así gasta muy poco). */
const CACHE_NAMES = ["clientes", "articulos", "facturas", "cobranzas"];
const CACHE_MAX_BYTES = 24 * 1024 * 1024;   // KV acepta hasta 25 MB por clave

async function cacheMeta(env) {
  requireKv(env);
  const { keys } = await env.ARUKI_KV.list({ prefix: "cache:" });
  const datos = {};
  for (const k of keys) datos[k.name.slice(6)] = k.metadata || {};
  const despertador = await env.ARUKI_KV.get(DESPERTADOR_KEY, "json").catch(() => null);
  return { datos, despertador: despertador || null };
}

/* ---------- Despertador de la tarea automática (v7.9) ----------
   GitHub corre muy pocas veces las tareas programadas (a veces 1 cada 8–12 h). El Cron Trigger de Cloudflare sí es
   puntual: cada 3 h llama a la API de GitHub (workflow_dispatch), que arranca la tarea en el momento.
   Gasta casi nada (un solo pedido); los datos los sigue bajando la tarea de GitHub. */
const DESPERTADOR_KEY = "robot-despertador";
/* v9.2: el Cron Trigger de Cloudflare pasa a ser cada hora ("5 * * * *") y acá se elige cuándo despertar la tarea
   (hora de Argentina): saldos cada 3 h (1, 4, 7, 10, 13, 16, 19, 22), lista completa de facturas a las 2 (reintento a las 4),
   Facturas de venta a las 7 y a las 13 (coinciden con saldos). Qué baja en cada caso lo decide la tarea
   (.github/scripts/actualizar-datos.mjs). Si el disparador sigue siendo el viejo (cada 3 h), despierta siempre. */
const DESPERTAR_HORAS_AR = new Set([1, 2, 4, 7, 10, 13, 16, 19, 22]);
async function despertarTarea(env, cron, scheduledTime) {
  const horaAR = (new Date(Number(scheduledTime) || Date.now()).getUTCHours() + 21) % 24;
  const cadaHora = /^\S+\s+\*\s+\*\s+\*\s+\*$/.test(String(cron || "").trim());
  if (cadaHora && !DESPERTAR_HORAS_AR.has(horaAR)) return;
  const token = String(env.GITHUB_TOKEN || "").trim();
  const repo = String(env.GITHUB_REPO || "dentalabarg/Aruki").trim();
  let estado;
  if (!token) {
    estado = { ok: false, error: "Falta el secreto GITHUB_TOKEN en el conector." };
  } else {
    try {
      const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/actualizar-datos.yml/dispatches`, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "aruki-worker",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ ref: "main", inputs: { origen: "despertador" } })
      });
      estado = res.status === 204 ? { ok: true }
        : { ok: false, status: res.status, error: (await res.text().catch(() => "")).slice(0, 200) };
    } catch (error) {
      estado = { ok: false, error: String(error?.message || error).slice(0, 200) };
    }
  }
  if (env.ARUKI_KV) await env.ARUKI_KV.put(DESPERTADOR_KEY, JSON.stringify({ ...estado, cron, horaAR, fecha: Date.now() })).catch(() => {});
}

async function cacheRead(env, name, corsHeaders) {
  requireKv(env);
  if (!CACHE_NAMES.includes(name)) throw new HttpError(404, "Ese dato no existe.");
  const { value, metadata } = await env.ARUKI_KV.getWithMetadata(`cache:${name}`, { type: "arrayBuffer" });
  if (!value) throw new HttpError(404, "Todavía no hay datos guardados.");
  return new Response(value, {
    status: 200,
    headers: { ...corsHeaders, "Content-Type": "application/octet-stream", "X-Cache-Fecha": String(metadata?.fecha || "") },
  });
}

async function cacheWrite(request, env, session, name, url) {
  requireKv(env);
  if (!CACHE_NAMES.includes(name)) throw new HttpError(404, "Ese dato no existe.");
  const body = await request.arrayBuffer();
  const bytes = new Uint8Array(body);
  if (bytes.length < 20 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) throw new HttpError(400, "Los datos tienen que llegar comprimidos (gzip).");
  if (bytes.length > CACHE_MAX_BYTES) throw new HttpError(413, "Los datos son demasiado grandes para guardarlos.");
  const key = `cache:${name}`;
  const { keys } = await env.ARUKI_KV.list({ prefix: key });
  const prev = keys.find(k => k.name === key)?.metadata || {};
  const now = Date.now();
  const fecha = Math.min(now, Number(url.searchParams.get("fecha")) || now);
  if (prev.fecha && fecha < prev.fecha) return { ok: true, guardado: false, motivo: "Ya había datos más nuevos." };
  const metadata = {
    fecha,
    registros: Math.max(0, Number(url.searchParams.get("registros")) || 0),
    bytes: bytes.length,
    por: String(session.name || "").slice(0, 60),
    robot: session.robot ? now : (prev.robot || 0),   // última vez que lo subió la tarea automática
  };
  await env.ARUKI_KV.put(key, body, { metadata });
  return { ok: true, guardado: true, ...metadata };
}

/* ---------- Cobranzas (v7.5) ----------
   La cuenta corriente sale de 4 consultas a YiQi (POST /{ENTIDAD}/query, hasta 1000 por página):
     emitidas / entregadas → facturas en ese estado con saldo pendiente >= 1 (todas las fechas)
     saldos                → clientes con saldo no imputado (a favor) >= 1
     pagos                 → última fecha de recibo por cliente (MAX de FACT_FECHA_DE_ULTIMO_COBR, últimos 2 años)
   Las exclusiones (Mercado Libre, facturas de $1, pruebas) las hace la página (v9.2: Mercado Libre y 8192 también la consulta). */
const COB_FACT_COLS = ["id", "CLIE_ID_CLIE", "CLIE_RAZON_SOCIAL", "CLIE_NOMBRE", "VEHA_NOMBRE", "PUVE_NOMBRE", "TIFA_NOMBRE",
  "FACT_NUMERO", "FACT_FECHA_EMISION", "FACT_FECHA_VENCIMIENTO", "FACT_TOTAL", "FACT_PENDIENTE_CANCELACIO", "MON1_NOMBRE",
  "COVE_DESCRIPCION", "FACT_EXTE_NOMBRE", "DESC_ESTADO"];
const COB_OPTIONAL = new Set(["CLIE_NOMBRE", "MON1_NOMBRE", "TIFA_NOMBRE", "PUVE_NOMBRE", "COVE_DESCRIPCION"]);

async function cobQuery(env, entity, page, columns, filtersVariants) {
  let last = null;
  for (const filters of filtersVariants) {
    const r = await runQuery(env, entity, page, columns, filters);
    if (r.ok) return r;
    last = r;
    if (r.status === 401 || r.status === 403) break;
  }
  return last;
}

/* ---------- v9.1 Facturas de venta sin "paginar por número" ----------
   YiQi pidió (mail del 01/12/2026) no traer las ~67.000 facturas por número de página cada 3 h: para la página 61 la base
   calcula las 60.000 anteriores (con su saldo pendiente) y las descarta. Ahora:
   - modo=todas&hasta=AAAA-MM-DD[&pagina=N]: 1000 facturas ordenadas por fecha de emisión (más nuevas primero) con emisión <= hasta.
     Se sigue desde la fecha más vieja recibida y se descartan las repetidas (cada pedido cuesta lo mismo que la primera página).
     Se usa solo de noche (la tarea automática) o si una computadora no tiene nada guardado.
   - modo=cambios&desde=AAAA-MM-DD[&pagina=N]: facturas dadas de alta o modificadas desde esa fecha (AUDI_FECHA_MODIF), pocas.
   - modo=id&id=N: una factura (para ver si una que tenía saldo ya se cobró).
   campos=… : las columnas a traer (las mismas que ya tiene guardadas Aruki); si no vienen, las de siempre. */
const FAC_SYNC_DEFAULT = ["CLIE_RAZON_SOCIAL", "PUVE_NOMBRE", "TIFA_NOMBRE", "FACT_NUMERO", "COVE_DESCRIPCION", "FACT_EXTE_NOMBRE",
  "VEHA_NOMBRE", "FACT_PENDIENTE_CANCELACIO", "FACT_TOTAL", "FACT_FECHA_EMISION", "DESC_ESTADO", "id"];
async function getFacturasSync(env, params) {
  const f = (columnName, operator, value) => ({ columnName, operator, value });
  const modo = params.get("modo") || "";
  const page = Math.max(1, Math.min(200, Number(params.get("pagina")) || 1));
  const dateOk = v => /^\d{4}-\d{2}-\d{2}$/.test(v || "");
  let fields = String(params.get("campos") || "").split(",").map(x => x.trim()).filter(x => /^(id|[A-Z][A-Z0-9_]{1,40})$/.test(x));
  if (!fields.length) fields = FAC_SYNC_DEFAULT;
  if (!fields.includes("id")) fields.push("id");
  if (!fields.includes("FACT_FECHA_EMISION")) fields.push("FACT_FECHA_EMISION");
  fields = fields.slice(0, 30);
  const base = [f("FACT_EXTE_NOMBRE", "!=", "Mercado Libre"), f("CLIE_ID_CLIE", "!=", 8192), f("CLIE_ID_CLIE", "!=", 282758)];
  let filters, sort;
  if (modo === "todas") {
    const hasta = params.get("hasta") || "";
    if (hasta && !dateOk(hasta)) throw new HttpError(400, "Fecha 'hasta' inválida (AAAA-MM-DD).");
    filters = hasta ? [...base, f("FACT_FECHA_EMISION", "<=", hasta)] : base;
    sort = { FACT_FECHA_EMISION: ["DESC", 1], id: ["DESC", 2] };
  } else if (modo === "cambios") {
    const desde = params.get("desde") || "";
    if (!dateOk(desde)) throw new HttpError(400, "Fecha 'desde' inválida (AAAA-MM-DD).");
    filters = [...base, f("AUDI_FECHA_MODIF", ">=", desde)];
    sort = { id: ["ASC", 1] };
  } else if (modo === "id") {
    const id = Number(params.get("id"));
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, "Falta el número interno de la factura.");
    // el nombre de la columna clave puede variar: se prueban las tres formas y se verifica que vuelva esa factura
    sort = {};
    const cols0 = fields.map(field => ({ field }));
    for (const key of ["FACT_ID_FACT", "id", "ID"]) {
      const r0 = await runQuery(env, "FACTURA", 1, cols0, [f(key, "=", id)], 5);
      if (r0.ok && r0.payload.data.length <= 2 && r0.payload.data.every(x => Number(x.id) === id))
        return { data: r0.payload.data, total: r0.payload.data.length, pageSize: 5, pagina: 1 };
    }
    throw new HttpError(502, "YiQi no devolvió esa factura.");
  } else {
    throw new HttpError(400, "Modo desconocido (todas, cambios o id).");
  }
  const cols = fl => fl.map(field => ({ field, ...(sort[field] ? { sortDirection: sort[field][0], sortOrder: sort[field][1] } : {}) }));
  let r = await runQuery(env, "FACTURA", page, cols(fields), filters, FAST_PAGE_SIZE);
  if (!r.ok && fields.length > FAC_SYNC_DEFAULT.length) {   // alguna columna guardada que YiQi ya no acepta
    fields = FAC_SYNC_DEFAULT;
    r = await runQuery(env, "FACTURA", page, cols(fields), filters, FAST_PAGE_SIZE);
  }
  if (!r.ok) throw new HttpError(502, `YiQi no devolvió las facturas (${r.status || "?"}): ${shortErr(r)}`);
  return { data: r.payload.data, total: Number(r.payload.total) || r.payload.data.length, pageSize: FAST_PAGE_SIZE, pagina: page };
}

/* v8.8 Detalle de una factura: renglones de FACTURA_DETALLE (SKU = código del concepto de facturación) */
const FADE_COLS = ["COFA_CODIGO", "FADE_CONCEPTO_COMPLETO", "FADE_CANTIDAD", "FADE_NRO_SERIE", "FADE_PRECIO_UNITARIO", "FADE_SUBTOTAL", "FADE_TEXTO_ADICIONAL", "id"];
const FADE_OPTIONAL = new Set(["FADE_TEXTO_ADICIONAL", "FADE_PRECIO_UNITARIO", "FADE_NRO_SERIE", "id"]);
async function getFacturaDetalle(env, rawId) {
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, "Falta el número interno de la factura.");
  const filters = [{ columnName: "FACT_ID_FACT", operator: "=", value: id }];
  const cols = fl => fl.map(field => ({ field, ...(field === "id" ? { sortDirection: "ASC", sortOrder: 1 } : {}) }));
  let r = await runQuery(env, "FACTURA_DETALLE", 1, cols(FADE_COLS), filters, 500);
  if (!r.ok) r = await runQuery(env, "FACTURA_DETALLE", 1, cols(FADE_COLS.filter(c => !FADE_OPTIONAL.has(c))), filters, 500);
  if (!r.ok) throw new HttpError(502, `YiQi no devolvió el detalle de la factura (${r.status || "?"}): ${shortErr(r)}`);
  return { id, renglones: r.payload.data, total: r.payload.total ?? r.payload.data.length };
}

async function getCobranzasParte(env, parte, page) {
  const f = (columnName, operator, value) => ({ columnName, operator, value });
  if (parte === "emitidas" || parte === "entregadas") {
    const estado = parte === "emitidas" ? "Emitida" : "Entregada";
    // v9.2: Mercado Libre y Consumidor Final (8192) se sacan ya en la consulta (la página igual los excluía), así YiQi
    // devuelve menos. Si YiQi rechaza esos filtros, se pide como antes.
    const filters = [
      [f("DESC_ESTADO", "=", estado), f("FACT_PENDIENTE_CANCELACIO", ">=", 1), f("FACT_EXTE_NOMBRE", "!=", "Mercado Libre"), f("CLIE_ID_CLIE", "!=", 8192)],
      [f("DESC_ESTADO", "=", estado), f("FACT_PENDIENTE_CANCELACIO", ">=", 1)]
    ];
    let fields = COB_FACT_COLS;
    const cols = fl => fl.map(field => ({ field, ...(field === "FACT_FECHA_EMISION" ? { sortDirection: "ASC", sortOrder: 1 } : {}) }));
    let r = await cobQuery(env, "FACTURA", page, cols(fields), filters);
    if (!r?.ok) {   // si YiQi rechaza alguna columna optativa, se reintenta sin ellas
      fields = COB_FACT_COLS.filter(c => !COB_OPTIONAL.has(c));
      r = await cobQuery(env, "FACTURA", page, cols(fields), filters);
    }
    if (!r?.ok) throw new HttpError(502, `YiQi no devolvió las facturas pendientes (${r?.status || "?"}): ${shortErr(r || {})}`);
    return { data: r.payload.data, total: Number(r.payload.total) || r.payload.data.length, pageSize: FAST_PAGE_SIZE };
  }
  if (parte === "saldos") {
    const r = await cobQuery(env, "CLIENTE", page, [{ field: "id" }, { field: "CLIE_SALDO_CLIENTE", sortDirection: "DESC", sortOrder: 1 }],
      [[f("CLIE_SALDO_CLIENTE", ">=", 1)]]);
    if (!r?.ok) throw new HttpError(502, `YiQi no devolvió los saldos a favor (${r?.status || "?"}): ${shortErr(r || {})}`);
    return { data: r.payload.data, total: Number(r.payload.total) || r.payload.data.length, pageSize: FAST_PAGE_SIZE };
  }
  if (parte === "pagos") {
    const d = new Date(Date.now() - 730 * 86400000).toISOString().slice(0, 10);
    const r = await cobQuery(env, "FACTURA", page,
      [{ field: "CLIE_ID_CLIE", sortDirection: "ASC", sortOrder: 1 }, { field: "FACT_FECHA_DE_ULTIMO_COBR", aggregation: "MAX" }],
      [[f("FACT_FECHA_DE_ULTIMO_COBR", ">=", d)], [f("FACT_FECHA_DE_ULTIMO_COBR", ">=", `${d}T00:00:00`)]]);
    if (!r?.ok) throw new HttpError(502, `YiQi no devolvió los últimos pagos (${r?.status || "?"}): ${shortErr(r || {})}`);
    return { data: r.payload.data, total: Number(r.payload.total) || r.payload.data.length, pageSize: FAST_PAGE_SIZE };
  }
  throw new HttpError(400, "Parte desconocida (emitidas, entregadas, saldos o pagos).");
}

/* ---------- Notas de seguimiento de cobranza (v7.5) ----------
   KV "notas-cobranza" = { notas: { <clienteId>: [{ id, texto, recordar, autor, fecha }] }, metodos: { <clienteId>: "B" }, version }
   v9.5: metodos = cómo se calcula la antigüedad de la deuda de cada cliente. v9.7: "A" o "B" elegido a mano; sin dato = automático. */
const NOTAS_KEY = "notas-cobranza";
async function readNotas(env) {
  requireKv(env);
  const stored = await env.ARUKI_KV.get(NOTAS_KEY, "json");
  return { notas: stored?.notas && typeof stored.notas === "object" ? stored.notas : {},
    metodos: stored?.metodos && typeof stored.metodos === "object" ? stored.metodos : {}, version: stored?.version || 0 };
}
async function writeNota(request, env, session) {
  requireKv(env);
  let body;
  try { body = await request.json(); } catch { throw new HttpError(400, "Los datos enviados no tienen un formato válido."); }
  const cliente = String(body?.clienteId || "").replace(/[^\w-]/g, "").slice(0, 40);
  if (!cliente) throw new HttpError(400, "Falta el cliente.");
  const current = await readNotas(env);
  if (body.accion === "metodo") {
    // v9.7: se guarda lo elegido a mano (A o B); sin dato = lo decide la página (B, o A para instituciones / Patricia Bazan)
    if (body.metodo === "A" || body.metodo === "B") current.metodos[cliente] = body.metodo; else delete current.metodos[cliente];
    const next = { notas: current.notas, metodos: current.metodos, version: Date.now() };
    await env.ARUKI_KV.put(NOTAS_KEY, JSON.stringify(next));
    return next;
  }
  const list = Array.isArray(current.notas[cliente]) ? current.notas[cliente] : [];
  if (body.accion === "borrar") {
    current.notas[cliente] = list.filter(n => n.id !== String(body.id || ""));
  } else if (body.accion === "editar") {
    // v9.4: editar una nota ya cargada (texto, recordatorio y color); se guarda quién y cuándo
    const nota = list.find(n => n.id === String(body.id || ""));
    if (!nota) throw new HttpError(404, "La nota ya no existe (¿la borraron desde otra computadora?).");
    const texto = String(body?.texto || "").trim().slice(0, 1500);
    if (!texto) throw new HttpError(400, "La nota está vacía.");
    nota.texto = texto;
    nota.recordar = /^\d{4}-\d{2}-\d{2}$/.test(String(body?.recordar || "")) ? body.recordar : "";
    nota.color = ["amarillo", "verde", "azul", "rojo", "violeta", "naranja"].includes(String(body?.color || "")) ? body.color : "";
    nota.editado = Date.now();
    nota.editor = String(session?.name || "").slice(0, 60);
    current.notas[cliente] = list;
  } else {
    const texto = String(body?.texto || "").trim().slice(0, 1500);
    if (!texto) throw new HttpError(400, "La nota está vacía.");
    const recordar = /^\d{4}-\d{2}-\d{2}$/.test(String(body?.recordar || "")) ? body.recordar : "";
    // v9.3: color elegido para la nota (se ve en la columna Seguimiento)
    const color = ["amarillo", "verde", "azul", "rojo", "violeta", "naranja"].includes(String(body?.color || "")) ? body.color : "";
    list.unshift({ id: crypto.randomUUID(), texto, recordar, color, autor: String(session?.name || "").slice(0, 60), fecha: Date.now() });
    current.notas[cliente] = list.slice(0, 100);
  }
  if (!current.notas[cliente].length) delete current.notas[cliente];
  const next = { notas: current.notas, metodos: current.metodos, version: Date.now() };
  await env.ARUKI_KV.put(NOTAS_KEY, JSON.stringify(next));
  return next;
}

async function readEtiquetas(env) {
  requireKv(env);
  const stored = await env.ARUKI_KV.get(ETIQUETAS_KEY, "json");
  return {
    etiquetas: Array.isArray(stored?.etiquetas) ? stored.etiquetas : [],
    version: stored?.version || 0,
  };
}

async function writeEtiquetas(request, env, session) {
  requireKv(env);
  let body;
  try { body = await request.json(); } catch { throw new HttpError(400, "Los datos enviados no tienen un formato válido."); }
  if (!Array.isArray(body?.etiquetas)) throw new HttpError(400, "Falta la lista de etiquetas.");
  const current = await readEtiquetas(env);
  if (Number(body.baseVersion) !== Number(current.version)) {
    throw new HttpError(409, "Las etiquetas cambiaron desde otra computadora. Se recargaron: revisá y volvé a guardar.");
  }
  const etiquetas = body.etiquetas.slice(0, 200).map(e => ({
    id: String(e?.id || crypto.randomUUID()).slice(0, 64),
    titulo: String(e?.titulo || "").trim().slice(0, 80),
    cuerpo: String(e?.cuerpo || "").trim().slice(0, 2000),
    creado: Number(e?.creado) || Date.now(),
    actualizado: Number(e?.actualizado) || Date.now(),
  })).filter(e => e.titulo);
  const next = { etiquetas, version: Date.now(), updatedBy: session?.name || null };
  await env.ARUKI_KV.put(ETIQUETAS_KEY, JSON.stringify(next));
  return next;
}

/* ---------- v10.1 Proveedores › Condición de pago ----------
   GET /proveedores: proveedores activos de YiQi con cuenta de gastos "MERCADERIAS" (CLIENTE.CUCO_ID_CUGA = 83; la variable
   PROVEEDORES_CUENTA_GASTOS la cambia). Son ~160: una sola consulta liviana.
   KV "condiciones-pago" = { asignaciones: [{ id, proveedorId, proveedor, cuit, condicion, actualizado, por }],
   condiciones: [{ id, texto }] (las predefinidas), version }. GET/PUT con baseVersion (409 si cambió desde otra computadora). */
const CONDPAGO_KEY = "condiciones-pago";
async function getProveedores(env) {
  const f = (columnName, operator, value) => ({ columnName, operator, value });
  const cuenta = Number(env.PROVEEDORES_CUENTA_GASTOS) || 83;
  const cols = [{ field: "id" }, { field: "CLIE_RAZON_SOCIAL", sortDirection: "ASC", sortOrder: 1 }, { field: "CLIE_NOMBRE" }, { field: "CLIE_CUIT" }];
  const data = [];
  for (let page = 1; page <= 5; page++) {
    const r = await cobQuery(env, "CLIENTE", page, cols, [[f("CUCO_ID_CUGA", "=", cuenta), f("CLIE_ACTIVO_P", "=", "S")], [f("CUCO_ID_CUGA", "=", cuenta)]]);
    if (!r?.ok) throw new HttpError(502, `YiQi no devolvió los proveedores (${r?.status || "?"}): ${shortErr(r || {})}`);
    const rows = Array.isArray(r.payload.data) ? r.payload.data : [];
    data.push(...rows);
    if (rows.length < FAST_PAGE_SIZE) break;
  }
  return { data: data.map(p => ({ id: p.id, razon: String(p.CLIE_RAZON_SOCIAL || "").trim(), nombre: String(p.CLIE_NOMBRE || "").trim(),
    cuit: String(p.CLIE_CUIT || "").trim() })), total: data.length, cuenta };
}
async function readCondPago(env) {
  requireKv(env);
  const stored = await env.ARUKI_KV.get(CONDPAGO_KEY, "json");
  return {
    asignaciones: Array.isArray(stored?.asignaciones) ? stored.asignaciones : [],
    condiciones: Array.isArray(stored?.condiciones) ? stored.condiciones : [],
    version: stored?.version || 0,
  };
}
async function writeCondPago(request, env, session) {
  requireKv(env);
  let body;
  try { body = await request.json(); } catch { throw new HttpError(400, "Los datos enviados no tienen un formato válido."); }
  if (!Array.isArray(body?.asignaciones) || !Array.isArray(body?.condiciones)) throw new HttpError(400, "Faltan las condiciones de pago.");
  const current = await readCondPago(env);
  if (Number(body.baseVersion) !== Number(current.version)) {
    throw new HttpError(409, "Las condiciones de pago cambiaron desde otra computadora. Se recargaron: revisá y volvé a guardar.");
  }
  const vistos = new Set();
  const asignaciones = body.asignaciones.slice(0, 2000).map(a => ({
    id: String(a?.id || crypto.randomUUID()).slice(0, 64),
    proveedorId: String(a?.proveedorId ?? "").slice(0, 32),
    proveedor: String(a?.proveedor || "").trim().slice(0, 200),
    cuit: String(a?.cuit || "").trim().slice(0, 30),
    condicion: String(a?.condicion || "").trim().slice(0, 500),
    actualizado: Number(a?.actualizado) || Date.now(),
    por: String(a?.por || session?.name || "").slice(0, 60),
  })).filter(a => a.proveedorId && a.condicion && !vistos.has(a.proveedorId) && vistos.add(a.proveedorId));
  const condiciones = body.condiciones.slice(0, 200).map(c => ({
    id: String(c?.id || crypto.randomUUID()).slice(0, 64),
    texto: String(c?.texto || "").trim().slice(0, 500),
  })).filter(c => c.texto);
  const next = { asignaciones, condiciones, version: Date.now(), updatedBy: session?.name || null };
  await env.ARUKI_KV.put(CONDPAGO_KEY, JSON.stringify(next));
  return next;
}

/* ---------- Autenticación con YiQi ---------- */

let cachedToken = null;
let cachedTokenAt = 0;

async function getToken(env) {
  const stillFresh = cachedToken && Date.now() - cachedTokenAt < 45 * 60 * 1000;
  if (stillFresh) return cachedToken;

  if (!env.YIQI_USER || !env.YIQI_PASSWORD) {
    throw new HttpError(
      500,
      "Faltan configurar los secrets YIQI_USER y/o YIQI_PASSWORD en el Worker."
    );
  }

  const body = new URLSearchParams();
  body.set("grant_type", "password");
  body.set("username", env.YIQI_USER);
  body.set("password", env.YIQI_PASSWORD);

  const response = await fetch(AUTH_BASE + TOKEN_PATH, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new HttpError(
      502,
      `No se pudo autenticar contra YiQi (status ${response.status}): ${text}`
    );
  }

  const data = await response.json();
  cachedToken = data.access_token || data.token || data.accessToken;
  cachedTokenAt = Date.now();

  if (!cachedToken) {
    throw new HttpError(
      502,
      "YiQi respondió, pero no se encontró el token de acceso."
    );
  }

  return cachedToken;
}

async function getLoginInfo(env) {
  const token = await getToken(env);
  const response = await fetch(AUTH_BASE + LOGIN_INFO_PATH, {
    headers: { Authorization: "Bearer " + token },
  });

  if (!response.ok) {
    const text = await response.text();
    throw new HttpError(
      502,
      `GetLoginInformation falló (status ${response.status}): ${text}`
    );
  }

  return response.json();
}

let cachedSchemaId = null;

async function getSchemaId(env) {
  if (env.SCHEMA_ID) return env.SCHEMA_ID;
  if (cachedSchemaId) return cachedSchemaId;

  const info = await getLoginInfo(env);
  const schemaId =
    info.schemaId ||
    info.SchemaId ||
    (info.schemas && info.schemas[0] && info.schemas[0].id);

  if (!schemaId) {
    throw new HttpError(
      502,
      "No se encontró schemaId en la respuesta de YiQi."
    );
  }

  cachedSchemaId = schemaId;
  return schemaId;
}

/* ---------- Facturas y Artículos (smartie, con consulta rápida si se puede) ---------- */

async function getFacturas(env, page, modo) {
  const smartieId = env.FACTURAS_SMARTIE_ID;
  if (!smartieId) throw new HttpError(500, "Falta configurar la variable FACTURAS_SMARTIE_ID en el Worker.");
  return fastSmartie(env, env.FACTURAS_ENTITY || "FACTURA", smartieId, page, modo);
}

async function getArticulos(env, page, modo) {
  return fastSmartie(env, env.ARTICULOS_ENTITY || "CONSULTA_DE_STOCK", env.ARTICULOS_SMARTIE_ID || "2377", page, modo);
}

async function fetchSmartie(env, entity, query, token) {
  const url = `${API_BASE}/${entity}/smartie?${query.toString()}`;
  let response = await fetch(url, { headers: { Authorization: "Bearer " + token } });
  if (response.status === 401) {
    // El token de YiQi venció: se pide uno nuevo y se reintenta una vez.
    cachedToken = null;
    const fresh = await getToken(env);
    response = await fetch(url, { headers: { Authorization: "Bearer " + fresh } });
  }
  return response;
}

function normalizePage(value) {
  const page = Number.parseInt(String(value || "1"), 10);
  if (!Number.isInteger(page) || page < 1) {
    throw new HttpError(400, "El número de página no es válido.");
  }
  return page;
}

/* ---------- Smartie genérica (Clientes) ---------- */

async function getSmartiePage(env, entity, smartieId, page) {
  const token = await getToken(env);
  const schemaId = await getSchemaId(env);
  const query = new URLSearchParams({ smartieId: String(smartieId), schemaId, page: String(page) });
  const response = await fetchSmartie(env, entity, query, token);
  if (!response.ok) {
    const text = await response.text();
    throw new HttpError(502, `La consulta a /${entity}/smartie falló (status ${response.status}): ${text}`);
  }
  return response.json();
}

/* ---------- Consulta rápida (POST /{ENTIDAD}/query, hasta 1000 por página) ----------
   La smartie entrega de a 50 filas; /query entrega hasta 1000. Para no cambiar nada en Aruki:
   1) se lee la página 1 de la smartie para saber sus columnas (field/title) y su total;
   2) se pide /query con esas mismas columnas y con los mismos filtros que tiene la smartie en YiQi
      (los filtros no vienen en la API: se copian a mano en FAST_FILTERS);
   3) solo si YiQi la acepta Y el total coincide con el de la smartie se usa la consulta rápida.
      Si no, se sigue con la smartie como siempre y se informa el motivo ("motivo").
   Como no se sabe de antemano cómo espera YiQi algunos valores (true / 1 / "S", formato de fecha), se prueban
   variantes con pageSize 1 (consultas livianas) hasta que el total coincide.
   Respuesta con el mismo formato que la smartie ({ data, total, columns }) + "modo": "rapido" | "smartie". */
const FAST_PAGE_SIZE = 1000;
const FAST_TTL = 15 * 60 * 1000;
const fastPlans = new Map();   // "ENTIDAD:smartie" → { ok, columns, queryColumns, filters, motivo, at }
const SKIP_FIELDS = new Set(["id", "ESTA_CODIGO", "ckeck", "check", "__s"]);

/* Filtros de cada smartie (copiados de YiQi). Cada entrada es una lista de variantes a probar, en orden. */
function fastFilterCandidates(entity) {
  const f = (columnName, operator, value) => ({ columnName, operator, value });
  if (entity === "CLIENTE") {
    // Smartie 1834: solo clientes con "Activo (cliente)" marcado
    return [true, 1, "true", "1", "S", "Si"].map(v => [f("CLIE_ACTIVO", "=", v)]).concat([[]]);
  }
  if (entity === "FACTURA") {
    // Smartie 2355: emitidas desde 01/07/2026, sin origen "Mercado Libre" y sin cliente "Consumidor Final"
    // v7.9: también sin el otro "consumidor final" en minúsculas (id 282758). Desde el 21/11/2026 la smartie trae
    // TODAS las fechas (66.475 facturas = sin Mercado Libre, sin 8192 y sin 282758; confirmado contando en YiQi).
    const sinCF = [f("FACT_EXTE_NOMBRE", "!=", "Mercado Libre"), f("CLIE_ID_CLIE", "!=", 8192), f("CLIE_ID_CLIE", "!=", 282758)];
    const desde = ["2026-07-01", "2026-07-01T00:00:00", "01/07/2026"];
    const out = [sinCF];
    for (const d of desde) out.push([f("FACT_FECHA_EMISION", ">=", d), ...sinCF]);
    out.push([f("FACT_EXTE_NOMBRE", "!=", "Mercado Libre"), f("CLIE_ID_CLIE", "!=", 8192)]);   // base para contar por estado
    return out;
  }
  return [[]];
}

async function getClientesPage(env, page, modo) {
  return fastSmartie(env, "CLIENTE", env.CLIENTES_SMARTIE_ID || "1834", page, modo);
}

async function runQuery(env, entity, page, queryColumns, filters = [], pageSize = FAST_PAGE_SIZE) {
  const schemaId = await getSchemaId(env);
  const body = { page, pageSize, columns: queryColumns };
  if (filters.length) body.filters = filters;
  const response = await yiqiFetch(env, `/${entity}/query?schemaId=${encodeURIComponent(schemaId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let payload = null;
  try { payload = JSON.parse(text); } catch { /* no JSON */ }
  return { ok: response.ok && Array.isArray(payload?.data), status: response.status, payload, text };
}

function buildQueryColumns(columns) {
  const out = [];
  for (const c of columns || []) {
    const field = String(c?.field || "");
    if (!field || SKIP_FIELDS.has(field)) continue;
    const col = { field };
    // Si la smartie trae orden, se respeta (los nombres de esas propiedades pueden variar)
    const dir = String(c.sortDirection || c.SortDirection || c.direccionOrden || "").toUpperCase();
    if (dir === "ASC" || dir === "DESC") {
      col.sortDirection = dir;
      const ord = Number(c.sortOrder ?? c.SortOrder);
      if (Number.isFinite(ord)) col.sortOrder = ord;
    }
    out.push(col);
  }
  // Facturas sin orden conocido: las más nuevas primero
  if (!out.some(c => c.sortDirection)) {
    const fecha = out.find(c => /FECHA_EMISION/.test(c.field));
    if (fecha) { fecha.sortDirection = "DESC"; fecha.sortOrder = 1; }
  }
  return out;
}

const shortErr = r => String(r.payload?.errors ? JSON.stringify(r.payload.errors) : (r.payload?.error || r.payload?.message || r.payload?.title || r.text || "")).replace(/\s+/g, " ").slice(0, 160);

/* Arma el plan: qué columnas y filtros usar en /query para que dé lo mismo que la smartie */
async function buildFastPlan(env, entity, smartieId) {
  const smartie = await getSmartiePage(env, entity, smartieId, 1);
  const base = buildQueryColumns(smartie.columns);
  const plan = { ok: false, columns: smartie.columns, queryColumns: base, filters: [], motivo: "", at: Date.now(), smartie };
  if (!base.length) { plan.motivo = "la smartie no informa sus columnas"; return plan; }
  const total = Number(smartie.total);
  const needsId = (smartie.data || []).some(row => row && row.id !== undefined && row.id !== null);
  const notas = [];

  // 1) ¿Con qué columnas acepta YiQi la consulta? (primero con el id de cada fila)
  let cols = null;
  for (const c of [[{ field: "id" }, ...base], base]) {
    const r = await runQuery(env, entity, 1, c, [], 1);
    if (r.ok) {
      const row = r.payload.data[0];
      if (needsId && row && (row.id === undefined || row.id === null)) { notas.push("la consulta no trae el número (id) de cada fila"); continue; }
      cols = c; break;
    }
    if (r.status === 404) { plan.motivo = `YiQi no tiene consulta rápida para ${entity} (404)`; return plan; }
    notas.push(`${c[0]?.field === "id" ? "con id" : "sin id"}: error ${r.status} ${shortErr(r)}`);
  }
  if (!cols) {
    // Diagnóstico: se prueba cada columna sola para saber cuál no acepta YiQi
    const malas = [];
    for (const col of base.slice(0, 20)) {
      const r = await runQuery(env, entity, 1, [col], [], 1);
      if (!r.ok) {
        const t = (smartie.columns || []).find(x => x.field === col.field);
        malas.push(`${t?.title || col.field} [${col.field}]`);
      }
    }
    plan.motivo = (notas.join(" · ") || "YiQi rechazó la consulta")
      + (malas.length ? ` · columnas que YiQi no acepta: ${malas.join(", ")}` : " · cada columna sola anda; falla la combinación");
    return plan;
  }

  // 2) ¿Con qué filtros da el mismo total que la smartie?
  const totales = [];
  for (const filters of fastFilterCandidates(entity)) {
    const r = await runQuery(env, entity, 1, cols, filters, 1);
    if (!r.ok) { totales.push(`filtro rechazado (${r.status}): ${shortErr(r)}`); continue; }
    if (Number(r.payload.total) === total) {
      Object.assign(plan, { ok: true, queryColumns: cols, filters, motivo: "" });
      return plan;
    }
    totales.push(String(r.payload.total));
  }

  // 3) Sin filtros cargados: muchas smarties esconden solo los registros dados de baja (estado). Se cuentan los
  //    registros por estado y, si sacando algunos estados el total coincide, se usan esos filtros.
  let porEstado = "";
  // v7.9: en Facturas se prueba también sacando estados, con los filtros de Mercado Libre y Consumidor Final
  const pre = entity === "FACTURA" ? fastFilterCandidates(entity).at(-1) : null;
  if (pre || fastFilterCandidates(entity).every(c => !c.length)) {
    try {
      const est = await estadoFilters(env, entity, smartie, base, total, pre || []);
      porEstado = est.resumen;
      if (est.filters) {
        const r = await runQuery(env, entity, 1, cols, est.filters, 1);
        if (r.ok && Number(r.payload.total) === total) {
          Object.assign(plan, { ok: true, queryColumns: cols, filters: est.filters, motivo: "" });
          return plan;
        }
      }
    } catch (error) { porEstado = `no se pudo contar por estado: ${String(error?.message || error).slice(0, 80)}`; }
  }
  plan.motivo = `la smartie tiene ${total} registros y la consulta rápida dio ${[...new Set(totales)].join(" / ")}`
    + (porEstado ? ` · por estado: ${porEstado}` : "")
    + " (la smartie tiene filtros distintos a los cargados en Aruki)";
  return plan;
}

/* Cuenta registros por estado (ESTA_CODIGO / DESC_ESTADO) y busca qué estados excluir para llegar al total de la smartie */
async function estadoFilters(env, entity, smartie, base, total, pre = []) {
  const key = entity === "FACTURA" ? "id"
    : (smartie.columns || []).find(c => /sku|c[oó]digo/i.test(String(c.title || "")))?.field || base[0].field;
  const r = await runQuery(env, entity, 1, [{ field: "ESTA_CODIGO" }, { field: "DESC_ESTADO" }, { field: key, aggregation: "COUNT" }], pre, 100);
  if (!r.ok) return { resumen: `error ${r.status} ${shortErr(r)}`.slice(0, 120) };
  const grupos = r.payload.data.map(g => ({ code: g.ESTA_CODIGO, name: g.DESC_ESTADO, n: Number(g[key]) || 0 }));
  const resumen = grupos.map(g => `${g.name ?? g.code}=${g.n}`).join(", ");
  if (!grupos.length || grupos.length > 10) return { resumen };
  // Se buscan los estados a EXCLUIR (combinación más chica) para que la suma dé el total de la smartie
  let mejor = null;
  for (let mask = 1; mask < (1 << grupos.length); mask++) {
    const excl = grupos.filter((_, i) => mask & (1 << i));
    const quedan = grupos.reduce((s, g) => s + g.n, 0) - excl.reduce((s, g) => s + g.n, 0);
    if (quedan === total && (!mejor || excl.length < mejor.length)) mejor = excl;
  }
  if (!mejor) return { resumen };
  return {
    resumen,
    filters: [...pre, ...mejor.map(g => (g.code !== undefined && g.code !== null)
      ? { columnName: "ESTA_CODIGO", operator: "!=", value: g.code }
      : { columnName: "DESC_ESTADO", operator: "!=", value: g.name })],
  };
}

async function fastSmartie(env, entity, smartieId, page, forced = "") {
  const key = `${entity}:${smartieId}`;
  let plan = fastPlans.get(key);
  if (plan && Date.now() - plan.at > FAST_TTL) plan = null;
  const disabled = env.CONSULTA_RAPIDA === "no" || (entity === "CLIENTE" && env.CLIENTES_MODO === "smartie");
  const viaSmartie = async (motivo) => ({ ...(await getSmartiePage(env, entity, smartieId, page)), modo: "smartie", ...(motivo ? { motivo } : {}) });

  if (disabled) return viaSmartie("lectura rápida apagada (CONSULTA_RAPIDA=no)");
  // Artículos (Consulta de stock): la consulta rápida de YiQi trae registros de más (8352 vs 7318) y da error 500 al
  // pedir el id o agrupar por estado, así que se lee siempre la smartie (se guarda 4 h en la computadora igual).
  // Para volver a probarla: variable ARTICULOS_RAPIDA = "si".
  if (entity === (env.ARTICULOS_ENTITY || "CONSULTA_DE_STOCK") && env.ARTICULOS_RAPIDA !== "si") {
    return viaSmartie(page === 1 ? "la consulta rápida de YiQi no sirve para esta smartie; se lee de a 50 (se guarda en la computadora 4 h)" : "");
  }
  if (forced === "smartie" && page > 1) return viaSmartie("");

  if (!plan || (page === 1 && forced !== "rapido")) {
    if (!plan || page === 1) {
      try { plan = await buildFastPlan(env, entity, smartieId); }
      catch (error) { plan = { ok: false, motivo: String(error?.message || error).slice(0, 200), at: Date.now() }; }
      fastPlans.set(key, plan);
    }
  }
  if (!plan.ok) {
    if (forced === "rapido" && page > 1) throw new HttpError(503, "La lectura rápida cambió a mitad de la descarga. Tocá Actualizar de nuevo.");
    if (page === 1 && plan.smartie) return { ...plan.smartie, modo: "smartie", motivo: plan.motivo };
    return viaSmartie(plan.motivo);
  }
  const r = await runQuery(env, entity, page, plan.queryColumns, plan.filters);
  if (!r.ok) throw new HttpError(502, `La consulta rápida a /${entity} falló (status ${r.status}): ${shortErr(r)}`);
  return { data: r.payload.data, total: r.payload.total, columns: plan.columns, modo: "rapido" };
}


/* ---------- Pedidos en YiQi (POST /PEDIDO) ----------
   Única escritura en YiQi de Aruki, a pedido del usuario: crea un pedido con
   Origen "Local", el cliente elegido (o Consumidor Final) y la lista de precios elegida. */

async function yiqiFetch(env, path, init = {}) {
  const url = `${API_BASE}${path}`;
  const run = async token => fetch(url, {
    ...init,
    headers: { Authorization: "Bearer " + token, Accept: "application/json", ...(init.headers || {}) },
  });
  let response = await run(await getToken(env));
  if (response.status === 401) {
    cachedToken = null;
    response = await run(await getToken(env));
  }
  return response;
}

async function yiqiSearch(env, entity, params = {}) {
  const schemaId = await getSchemaId(env);
  const query = new URLSearchParams({ schemaId: String(schemaId), ...params });
  const response = await yiqiFetch(env, `/${entity}/search?${query.toString()}`);
  if (!response.ok) {
    const text = await response.text();
    const error = new HttpError(502, `La búsqueda en /${entity} falló (status ${response.status}): ${text.slice(0, 300)}`);
    error.yiqiStatus = response.status;
    throw error;
  }
  const data = await response.json();
  return Array.isArray(data) ? data : (Array.isArray(data?.data) ? data.data : []);
}

const foldName = value => String(value ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

let lookupCache = { at: 0, origenId: null, origenNombre: "", listas: null };
const LOOKUP_TTL = 30 * 60 * 1000;

async function getOrigenLocal(env) {
  // Origen "Local" = id 3 en YiQi (confirmado por el usuario). Se puede cambiar con la variable ORIGEN_PEDIDO_ID.
  return { id: Number(env.ORIGEN_PEDIDO_ID || 3), nombre: env.ORIGEN_PEDIDO_NOMBRE || "Local" };
  if (lookupCache.origenId && Date.now() - lookupCache.at < LOOKUP_TTL) return { id: lookupCache.origenId, nombre: lookupCache.origenNombre };
  const wanted = foldName(env.ORIGEN_PEDIDO_NOMBRE || "Local");
  const entities = (env.ORIGEN_PEDIDO_ENTITY ? [env.ORIGEN_PEDIDO_ENTITY] : [])
    .concat(["EXTERNAL_SYSTEM", "ORIGEN_DE_PEDIDO", "ORIGEN_PEDIDO", "SISTEMA_EXTERNO"]);
  const tried = [];
  for (const entity of entities) {
    let rows;
    try { rows = await yiqiSearch(env, entity); }
    catch (error) { tried.push(`${entity} (${error.yiqiStatus || "error"})`); continue; }
    const nameOf = r => {
      const k = Object.keys(r).find(key => /_NOMBRE$|_DESCRIPCION$|^NOMBRE$/i.test(key) && typeof r[key] === "string");
      return k ? r[k] : "";
    };
    const hit = rows.find(r => foldName(nameOf(r)) === wanted) || rows.find(r => foldName(nameOf(r)).includes(wanted));
    if (hit) {
      lookupCache = { ...lookupCache, at: Date.now(), origenId: Number(hit.id), origenNombre: nameOf(hit) };
      return { id: Number(hit.id), nombre: nameOf(hit) };
    }
    tried.push(`${entity} (sin "${env.ORIGEN_PEDIDO_NOMBRE || "Local"}" entre ${rows.length})`);
  }
  throw new HttpError(500,
    `No se encontró el Origen de pedido "${env.ORIGEN_PEDIDO_NOMBRE || "Local"}" en YiQi. Probé: ${tried.join(", ")}. ` +
    `Solución: cargar en el conector la variable ORIGEN_PEDIDO_ID con el id del origen "Local".`);
}

async function getListasPrecio(env) {
  if (lookupCache.listas && Date.now() - lookupCache.at < LOOKUP_TTL) return lookupCache.listas;
  const rows = await yiqiSearch(env, "LISTA_DE_PRECIO");
  const listas = rows.map(r => ({ id: Number(r.id), nombre: String(r.LIDP_NOMBRE || "") })).filter(l => l.id && l.nombre);
  lookupCache = { ...lookupCache, at: Date.now(), listas };
  return listas;
}

function matchLista(listas, title) {
  const t = foldName(title);
  const exact = listas.find(l => foldName(l.nombre) === t);
  if (exact) return exact;
  const contains = listas.filter(l => { const n = foldName(l.nombre); return n && (t.includes(n) || n.includes(t)); });
  if (contains.length === 1) return contains[0];
  // Por palabras: "Lista Reventa" ↔ "Reventa", "Lista 2 - General" ↔ "General"
  const stop = new Set(["lista", "de", "precio", "precios", "venta"]);
  const words = t.split(" ").filter(w => w && !stop.has(w));
  let best = null, bestScore = 0;
  for (const l of listas) {
    const lw = foldName(l.nombre).split(" ").filter(w => w && !stop.has(w));
    if (!lw.length || !words.length) continue;
    const common = words.filter(w => lw.includes(w)).length;
    const score = common / Math.max(words.length, lw.length);
    if (score > bestScore) { best = l; bestScore = score; }
  }
  return bestScore >= 0.5 ? best : null;
}

async function findConsumidorFinal(env) {
  for (const field of ["CLIE_RAZON_SOCIAL", "CLIE_NOMBRE"]) {
    try {
      const rows = await yiqiSearch(env, "CLIENTE", { [field]: "Consumidor Final" });
      if (rows.length) return Number(rows[0].id);
    } catch { /* se prueba el siguiente */ }
  }
  return null;
}

async function findMaterialIds(env, skus) {
  const ids = new Map();
  const missing = [];
  const queue = [...new Set(skus)];
  async function worker() {
    while (queue.length) {
      const sku = queue.shift();
      const rows = await yiqiSearch(env, "MATERIAL", { MATE_CODIGO: sku });
      const hit = rows.find(r => String(r.MATE_CODIGO || "").trim().toLowerCase() === sku.toLowerCase()) || (rows.length === 1 ? rows[0] : null);
      if (hit) ids.set(sku, Number(hit.id)); else missing.push(sku);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
  return { ids, missing };
}

async function crearPedido(request, env, session) {
  let body;
  try { body = await request.json(); } catch { throw new HttpError(400, "El pedido no tiene un formato válido."); }
  const items = Array.isArray(body?.items) ? body.items.filter(i => i && String(i.sku || "").trim()) : [];
  if (!items.length) throw new HttpError(400, "El pedido no tiene artículos.");
  if (items.length > 300) throw new HttpError(400, "El pedido tiene demasiados artículos (máximo 300).");

  const origen = await getOrigenLocal(env);

  const listas = await getListasPrecio(env);
  const lista = matchLista(listas, body.lista || "");
  if (!lista) {
    throw new HttpError(400, `No encontré en YiQi la lista de precios "${body.lista}". Listas en YiQi: ${listas.map(l => l.nombre).join(", ") || "(ninguna)"}.`);
  }

  let clienteId = Number(body.clienteId) || null;
  // Sin cliente elegido → "Consumidor Final" = id 8192 en YiQi (confirmado por el usuario; variable CONSUMIDOR_FINAL_ID lo cambia)
  if (!clienteId) clienteId = Number(env.CONSUMIDOR_FINAL_ID || 8192);
  if (!clienteId) throw new HttpError(400, "No se encontró el cliente \"Consumidor Final\" en YiQi. Elegí un cliente de la lista.");

  const { ids, missing } = await findMaterialIds(env, items.map(i => String(i.sku).trim()));
  if (missing.length) {
    throw new HttpError(400, `Estos SKU no se encontraron como artículos en YiQi: ${missing.slice(0, 15).join(", ")}${missing.length > 15 ? "…" : ""}.`);
  }

  const productos = items.map(i => {
    const p = {
      MATE_ID_MATE: ids.get(String(i.sku).trim()),
      DEDP_CANTIDAD: Number(i.cantidad) > 0 ? Number(i.cantidad) : 1,
    };
    const precio = Number(i.precio);
    if (i.precio !== null && i.precio !== undefined && i.precio !== "" && Number.isFinite(precio) && precio >= 0) p.DEDP_PRECIO_UNITARIO_FINA = precio;   // el precio que se escribe en Aruki es FINAL (con impuestos)
    const texto = String(i.texto || "").trim();
    if (texto) p.DEDP_TEXTO_ADICIONAL = texto.slice(0, 500);
    return p;
  });

  const schemaId = await getSchemaId(env);
  const data = {
    EXTE_ID_EXTE: origen.id,
    CLIE_ID_CLIE: clienteId,
    LIDP_ID_LIDP: lista.id,
    // v5.7: las Observaciones de Aruki (etiqueta o texto propio); si el Aruki es viejo y no las manda, el texto de antes
    PEDI_OBSERVACIONES: typeof body.observaciones === "string"
      ? body.observaciones.trim().slice(0, 2000)
      : `Creado desde Aruki por ${session?.name || "usuario"}`,
    Productos: productos,
  };
  const response = await yiqiFetch(env, "/PEDIDO", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ schemaId: Number(schemaId), data }),
  });
  const text = await response.text();
  let payload = null;
  try { payload = JSON.parse(text); } catch { /* respuesta no JSON */ }
  if (!response.ok) {
    const detail = payload?.errors ? JSON.stringify(payload.errors) : (payload?.error || payload?.message || text);
    throw new HttpError(502, `YiQi no aceptó el pedido (status ${response.status}): ${String(detail).slice(0, 500)}`);
  }
  if (!payload?.ok) throw new HttpError(502, `YiQi no aceptó el pedido: ${payload?.error || text.slice(0, 500)}`);

  let numero = "";
  try {
    const saved = typeof payload.parameter === "string" ? JSON.parse(payload.parameter) : payload.parameter;
    numero = String(saved?.PEDI_NRO_PEDIDO || saved?.PEDI_NUMERO || "").trim();
  } catch { /* sin número */ }
  return { ok: true, id: payload.newId, numero: numero ? `N° ${numero}` : "", lista: lista.nombre, origen: origen.nombre };
}

async function diagnosticoPedido(env) {
  const out = {};
  try { out.origen = await getOrigenLocal(env); } catch (e) { out.origenError = String(e.message || e); }
  try { out.listas = await getListasPrecio(env); } catch (e) { out.listasError = String(e.message || e); }
  try { out.consumidorFinalId = await findConsumidorFinal(env); } catch (e) { out.consumidorFinalError = String(e.message || e); }
  return out;
}

/* ---------- Helpers ---------- */

/* ---------- IA (Gemini) ----------
   geminiJSON(): llama a Gemini pidiendo JSON con un esquema. Prueba el modelo principal y,
   si está saturado (429/500/503) o no existe (404), los de reserva. */
/* Configuración de "pensamiento" para respuestas rápidas (elegir entre candidatos no necesita razonar mucho).
   Gemini 3 usa thinkingLevel; Gemini 2.5 usa thinkingBudget. Si un modelo no acepta la opción, se reintenta sin ella. */
function fastThinking(model) {
  if (/gemini-3/i.test(model)) return { thinkingLevel: "minimal" };
  if (/gemini-2\.5/i.test(model)) return { thinkingBudget: 0 };
  return null;   // alias como "gemini-flash-latest": no se sabe la versión, se usa como viene
}

async function geminiJSON(env, { system, parts, schema, fast = false }) {
  if (!env.GEMINI_API_KEY) {
    throw new HttpError(503, "Falta configurar la clave de Gemini (GEMINI_API_KEY) en el conector de Cloudflare.");
  }
  const models = [...new Set([
    env.GEMINI_MODEL || "gemini-3.6-flash",
    ...String(env.GEMINI_FALLBACK_MODELS || "gemini-flash-latest,gemini-flash-lite-latest").split(",").map(m => m.trim()).filter(Boolean),
  ])];
  const payload = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts }],
    generationConfig: { temperature: 0.1, responseMimeType: "application/json", responseSchema: schema },
  };
  const waits = fast ? [1500, 3000] : [2000, 5000];
  let lastStatus = 0, lastText = "", saturado = false;
  for (const m of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`;
    let thinking = fast ? fastThinking(m) : null;
    for (let attempt = 0; attempt <= waits.length; attempt++) {
      const cfg = thinking ? { ...payload.generationConfig, thinkingConfig: thinking } : payload.generationConfig;
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
        body: JSON.stringify({ ...payload, generationConfig: cfg }),
      });
      // El modelo no acepta esa configuración de pensamiento: se repite enseguida sin ella
      if (response.status === 400 && thinking) { await response.text(); thinking = null; attempt--; continue; }
      if (response.ok) {
        const data = await response.json();
        const raw = data?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("") || "";
        try { return { result: JSON.parse(raw), model: m }; }
        catch { throw new HttpError(502, "Gemini devolvió una respuesta que no se pudo leer."); }
      }
      lastStatus = response.status;
      lastText = await response.text();
      if (response.status === 404) break;                       // ese modelo no existe: probar el siguiente
      if (![429, 500, 503].includes(response.status)) {
        throw new HttpError(502, `Gemini respondió con un error (${response.status}): ${lastText.slice(0, 300)}`);
      }
      saturado = true;
      if (attempt < waits.length) await new Promise(r => setTimeout(r, waits[attempt]));
    }
  }
  if (saturado) throw new HttpError(503, "Gemini está saturado en este momento (es algo temporal de Google)");
  throw new HttpError(502, `Gemini respondió con un error (${lastStatus}): ${lastText.slice(0, 300)}`);
}

/* /ia/elegir: elegir el artículo para renglones dudosos.
   Recibe { renglones: [{ id, solicitado, candidatos: [{ sku, nombre, marca }] }] }
   y devuelve { resultados: [{ id, sku, motivo }] }. Solo se mandan el renglón y sus
   candidatos (nunca el catálogo entero), así el costo es mínimo. */
const IA_PROMPT = `Sos el asistente de cotizaciones de Dentalab, distribuidora de insumos odontológicos de Argentina.
Para cada renglón que pidió un cliente te paso una lista de artículos candidatos de nuestro catálogo.
Elegí el SKU del candidato que corresponde al mismo producto que pidió el cliente.
Reglas:
- Solo podés elegir SKU que estén en los candidatos de ese renglón. Nunca inventes.
- Si el cliente nombra una marca y hay un candidato de esa marca, elegí esa marca.
- Después priorizá el mismo tipo de producto, y entre esos la medida/presentación/color/número más parecido.
- Tené en cuenta sinónimos y abreviaturas odontológicas (ej.: "fresa" = "piedra", "FG" = turbina, "CA" = contraángulo, "jer." = jeringa).
- Si ningún candidato es razonablemente el mismo producto, devolvé sku vacío ("").
- En "motivo" explicá en pocas palabras (máximo 15) por qué elegiste ese artículo.
- Si abajo hay "Reglas de Dentalab", seguilas (pesan más que tu criterio general), pero siempre eligiendo entre los candidatos.
- Si te paso "ejemplos" (cómo escribieron antes otros clientes → qué artículo era el correcto), usalos para entender cómo piden los clientes y qué artículo esperamos; si el mismo artículo del ejemplo está entre los candidatos y el pedido es equivalente, elegilo.`;

async function iaElegir(request, env) {
  let body;
  try { body = await request.json(); } catch { throw new HttpError(400, "Los datos enviados no tienen un formato válido."); }
  const renglones = (Array.isArray(body?.renglones) ? body.renglones : []).slice(0, 40).map(r => ({
    id: String(r?.id || "").slice(0, 40),
    solicitado: String(r?.solicitado || "").slice(0, 400),
    candidatos: (Array.isArray(r?.candidatos) ? r.candidatos : []).slice(0, 25).map(c => ({   // v6.1: hasta 25 (Aruki manda 20)
      sku: String(c?.sku || "").slice(0, 60),
      nombre: String(c?.nombre || "").slice(0, 200),
      marca: String(c?.marca || "").slice(0, 60),
    })).filter(c => c.sku),
  })).filter(r => r.id && r.solicitado && r.candidatos.length);
  if (!renglones.length) return { resultados: [] };
  // Guía armada desde Relaciones (v4.6): reglas libres + ejemplos de elecciones correctas
  const reglas = (Array.isArray(body?.reglas) ? body.reglas : [])
    .map(x => String(x || "").trim().slice(0, 500)).filter(Boolean).slice(0, 60);
  const ejemplos = (Array.isArray(body?.ejemplos) ? body.ejemplos : []).slice(0, 40).map(e => ({
    escribio: String(e?.escribio || "").slice(0, 300),
    articulos: (Array.isArray(e?.articulos) ? e.articulos : []).slice(0, 4).map(a => ({
      sku: String(a?.sku || "").slice(0, 60),
      nombre: String(a?.nombre || "").slice(0, 200),
    })).filter(a => a.sku),
    ...(e?.nota ? { nota: String(e.nota).slice(0, 300) } : {}),
  })).filter(e => e.escribio && e.articulos.length);

  const inicio = Date.now();
  const { result, model } = await geminiJSON(env, {
    fast: true,
    // v4.7: las reglas (Reglas para la IA + palabras equivalentes) van en las instrucciones de sistema,
    // que Gemini lee antes que nada y con más prioridad; los ejemplos van antes de los renglones.
    system: IA_PROMPT + (reglas.length
      ? `\n\nReglas de Dentalab (cargadas en Aruki › Relaciones; seguilas siempre):\n${reglas.map(r => `- ${r}`).join("\n")}`
      : ""),
    parts: [{ text: JSON.stringify({
      ...(ejemplos.length ? { ejemplos } : {}),
      renglones,
    }) }],
    schema: {
      type: "OBJECT",
      properties: {
        resultados: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: { id: { type: "STRING" }, sku: { type: "STRING" }, motivo: { type: "STRING" } },
            required: ["id", "sku"],
          },
        },
      },
      required: ["resultados"],
    },
  });

  // Solo se aceptan SKU que estaban entre los candidatos de ese renglón
  // (v6.1: se toleran diferencias de mayúsculas o espacios, ej. "12807-roj" = "12807-ROJ")
  const skuKey = s => String(s || "").toUpperCase().replace(/\s+/g, "");
  const byId = new Map(renglones.map(r => [r.id, new Map(r.candidatos.map(c => [skuKey(c.sku), c.sku]))]));
  const resultados = (Array.isArray(result?.resultados) ? result.resultados : [])
    .map(r => ({ id: String(r?.id || ""), sku: String(r?.sku || "").trim(), motivo: String(r?.motivo || "").slice(0, 200) }))
    .filter(r => byId.has(r.id))
    .map(r => { const sku = byId.get(r.id).get(skuKey(r.sku)); return sku ? { ...r, sku } : { ...r, sku: "" }; });
  return { resultados, modelo: model, ms: Date.now() - inicio, guia: true, reglas: reglas.length, ejemplos: ejemplos.length };
}

/* /ia/leer: leer un PDF (con texto o escaneado) o una foto JPG/PNG y devolver la lista
   de artículos pedidos, un renglón por artículo (une los casilleros de varios renglones).
   Recibe { archivo: base64, mimeType, nombre } → { renglones: [{ cantidad, descripcion, presentacion, marca }] } */
const IA_LEER_PROMPT = `Sos el asistente de cotizaciones de Dentalab, distribuidora de insumos odontológicos de Argentina.
Te paso un archivo (PDF o foto) donde un cliente pide artículos: una orden de compra, una licitación, una lista, una foto de un papel o de una pantalla.
Extraé la lista de artículos pedidos, exactamente un elemento por artículo.
Reglas:
- Si la descripción de un artículo ocupa varios renglones dentro del mismo casillero o celda, unila en una sola descripción.
- "cantidad": la cantidad pedida de ese artículo (número). No confundas con el número de ítem/renglón, el precio, el total ni la presentación ("x 100 u", "caja x 50"). Si no figura, null.
- "descripcion": el texto del artículo tal como lo escribió el cliente (sin corregir ni traducir), sin precios ni número de ítem.
- "presentacion" y "marca": solo si están en columnas o datos aparte; si no, vacío.
- Ignorá encabezados, títulos de columnas, datos del cliente o proveedor, subtotales, totales, condiciones de pago, firmas y pies de página.
- Mantené el orden del documento.
- Si no hay una lista de artículos, devolvé la lista vacía.`;

const IA_LEER_TIPOS = ["application/pdf", "image/jpeg", "image/png", "image/webp"];

async function iaLeer(request, env) {
  let body;
  try { body = await request.json(); } catch { throw new HttpError(400, "Los datos enviados no tienen un formato válido."); }
  const mimeType = String(body?.mimeType || "").toLowerCase();
  const data = String(body?.archivo || "");
  if (!IA_LEER_TIPOS.includes(mimeType)) throw new HttpError(400, "Solo se pueden leer con IA archivos PDF, JPG o PNG.");
  if (!data) throw new HttpError(400, "No llegó el archivo.");
  if (data.length > 19 * 1024 * 1024) throw new HttpError(413, "El archivo es demasiado grande para leerlo con IA (máximo unos 14 MB).");

  const { result, model } = await geminiJSON(env, {
    system: IA_LEER_PROMPT,
    parts: [
      { inline_data: { mime_type: mimeType, data } },
      { text: "Extraé la lista de artículos pedidos de este archivo." },
    ],
    schema: {
      type: "OBJECT",
      properties: {
        renglones: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              cantidad: { type: "NUMBER", nullable: true },
              descripcion: { type: "STRING" },
              presentacion: { type: "STRING" },
              marca: { type: "STRING" },
            },
            required: ["descripcion"],
          },
        },
      },
      required: ["renglones"],
    },
  });

  const renglones = (Array.isArray(result?.renglones) ? result.renglones : []).slice(0, 500).map(r => ({
    cantidad: Number.isFinite(Number(r?.cantidad)) && Number(r.cantidad) > 0 ? Number(r.cantidad) : null,
    descripcion: String(r?.descripcion || "").replace(/\s+/g, " ").trim().slice(0, 400),
    presentacion: String(r?.presentacion || "").replace(/\s+/g, " ").trim().slice(0, 120),
    marca: String(r?.marca || "").replace(/\s+/g, " ").trim().slice(0, 80),
  })).filter(r => r.descripcion);
  return { renglones, modelo: model };
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(object, headers, status = 200) {
  return new Response(JSON.stringify(object, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=UTF-8",
      ...headers,
    },
  });
}