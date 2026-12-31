// OFY Livraison – envoi des notifications (Firebase Cloud Messaging) depuis Cloudflare.
// Secret à définir dans Cloudflare : GOOGLE_SA = contenu complet du fichier JSON « clé privée » Firebase.
// Liaison de service CLASSEUR -> worker « ofytick », point d'entrée « ClasseurPhotos » (reconnaissance des photos de produits par l'IA).

const CLIENT_MSG = {
  "Confirmée": "✅ Votre commande est confirmée.",
  "Assignée": "🛵 Un livreur s’occupe de votre commande.",
  "En cours de livraison": "🛵 Votre commande est en route !",
  "Livrée": "📦 Votre commande a été livrée. Merci !",
  "Annulée": "❌ Votre commande a été annulée. Contactez OFY Livraison.",
};

export default {
  async fetch(req, env) {
    const cors = {
      "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    const url = new URL(req.url);
    const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
    if (req.method === "GET" && url.pathname === "/regles") { try { return json(await regles(env, url.searchParams)); } catch (e) { return json({ error: String(e && e.message || e) }, 500); } }
    if (req.method === "GET") return json({ ok: true, service: "OFY notifications", pret: !!env.GOOGLE_SA });
    if (req.method !== "POST") return json({ error: "méthode" }, 405);
    let body;
    try { body = await req.json(); } catch { return json({ error: "json" }, 400); }
    try {
      const g = await google(env);
      if (url.pathname === "/register") return json(await register(g, env, body));
      if (url.pathname === "/notify") return json(await notify(g, env, body));
      if (url.pathname === "/classer") return json(await classer(g, env, body));
      return json({ error: "inconnu" }, 404);
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 500);
    }
  },
};

/* ---------- Jeton Google (compte de service) ---------- */
let TOKS = {};
async function google(env, scope) {
  scope = scope || "https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/datastore";
  let TOK = TOKS[scope];
  if (!env.GOOGLE_SA) throw new Error("Secret GOOGLE_SA manquant");
  const sa = JSON.parse(env.GOOGLE_SA);
  if (!TOK || TOK.exp < Date.now() + 60000) {
    const now = Math.floor(Date.now() / 1000);
    const enc = o => b64u(new TextEncoder().encode(JSON.stringify(o)));
    const head = enc({ alg: "RS256", typ: "JWT" });
    const claim = enc({
      iss: sa.client_email,
      scope,
      aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
    });
    const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
    const key = await crypto.subtle.importKey("pkcs8", Uint8Array.from(atob(pem), c => c.charCodeAt(0)),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
    const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(head + "." + claim));
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=" + head + "." + claim + "." + b64u(new Uint8Array(sig)),
    });
    const d = await r.json();
    if (!d.access_token) throw new Error("Connexion Google refusée : " + JSON.stringify(d));
    TOK = TOKS[scope] = { t: d.access_token, exp: Date.now() + d.expires_in * 1000 };
  }
  return TOK.t;
}
const b64u = a => btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/* ---------- Firestore (REST) ---------- */
const DB = env => `https://firestore.googleapis.com/v1/projects/${env.PROJECT_ID}/databases/(default)/documents`;
const val = v => v == null ? null : "stringValue" in v ? v.stringValue : "integerValue" in v ? +v.integerValue :
  "doubleValue" in v ? v.doubleValue : "booleanValue" in v ? v.booleanValue : "nullValue" in v ? null :
  "mapValue" in v ? obj(v.mapValue.fields || {}) : "arrayValue" in v ? (v.arrayValue.values || []).map(val) : null;
const obj = f => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, val(v)]));
const enc = o => ({ fields: Object.fromEntries(Object.entries(o).map(([k, v]) => [k,
  typeof v === "number" ? { integerValue: String(Math.round(v)) } : typeof v === "boolean" ? { booleanValue: v } : { stringValue: String(v ?? "") }])) });

async function getDoc(g, env, path) {
  const r = await fetch(`${DB(env)}/${path}`, { headers: { Authorization: "Bearer " + g } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("Lecture " + path + " : " + r.status);
  return obj((await r.json()).fields);
}
async function setDoc(g, env, path, o) {
  const r = await fetch(`${DB(env)}/${path}`, { method: "PATCH", headers: { Authorization: "Bearer " + g, "Content-Type": "application/json" }, body: JSON.stringify(enc(o)) });
  if (!r.ok) throw new Error("Écriture " + path + " : " + r.status);
}
const delDoc = (g, env, path) => fetch(`${DB(env)}/${path}`, { method: "DELETE", headers: { Authorization: "Bearer " + g } });
async function query(g, env, field, values) {
  const r = await fetch(`${DB(env)}:runQuery`, {
    method: "POST", headers: { Authorization: "Bearer " + g, "Content-Type": "application/json" },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: "pushTokens" }],
      where: { fieldFilter: { field: { fieldPath: field }, op: "IN", value: { arrayValue: { values: values.map(v => ({ stringValue: v })) } } } }, limit: 300 } }),
  });
  const d = await r.json();
  return (Array.isArray(d) ? d : []).filter(x => x.document).map(x => ({ id: x.document.name.split("/").pop(), ...obj(x.document.fields) }));
}
const tid = async t => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))].slice(0, 16).map(b => b.toString(16).padStart(2, "0")).join("");

/* ---------- Inscription d’un téléphone ---------- */
async function register(g, env, b) {
  const token = String(b.token || "");
  if (token.length < 50 || token.length > 400) throw new Error("jeton invalide");
  const id = await tid(token);
  if (b.kind === "staff") {
    // Vérifie que la personne est bien connectée à l’espace équipe
    const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${env.API_KEY}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idToken: String(b.idToken || "") }) });
    const d = await r.json();
    const uid = d.users && d.users[0] && d.users[0].localId;
    if (!uid) throw new Error("connexion équipe invalide");
    const s = await getDoc(g, env, "staff/" + uid);
    if (!s || s.on === false) throw new Error("compte équipe introuvable");
    await setDoc(g, env, "pushTokens/" + id, { token, role: s.role || "", nom: s.nom || "", uid, at: Date.now() });
    return { ok: true, role: s.role };
  }
  const code = String(b.code || "").toUpperCase().slice(0, 30);
  if (!/^[A-Z0-9/\-]{4,30}$/.test(code)) throw new Error("code commande invalide");
  await setDoc(g, env, "pushTokens/" + id, { token, role: "client", code, at: Date.now() });
  return { ok: true };
}

/* ---------- Envoi selon l’état de la commande ---------- */
async function notify(g, env, b) {
  const id = String(b.id || "");
  if (!/^[\w\-]{3,80}$/.test(id)) throw new Error("commande invalide");
  const o = await getDoc(g, env, "orders/" + id);
  if (!o) return { ok: false, raison: "commande introuvable" };
  const log = (await getDoc(g, env, "pushLog/" + id)) || {};
  const sent = [];
  const F = n => (Math.round(+n || 0)).toLocaleString("fr-FR").replace(/ | /g, " ") + " F";
  const link = env.SITE_URL;

  // 1) Nouvelle commande → administrateurs
  if (!log.nouv && o.st !== "Nouvelle") log.nouv = 1; // ancienne commande : pas d’alerte « nouvelle »
  if (!log.nouv) {
    const t = await query(g, env, "role", ["gen", "adm"]);
    const pay = o.pay && !/livraison/i.test(o.pay) ? ` · ${o.pay}${o.cap ? " (capture envoyée)" : ""}` : "";
    sent.push(...await sendAll(g, env, t, "🛒 Nouvelle commande " + (o.code || ""), `${o.nom || "Client"} · ${F(o.total)}${pay}`, link, "cmd-" + id));
    log.nouv = 1;
  }
  // 2) Commande confiée à un livreur → ce livreur
  if (o.liv && log.liv !== o.liv) {
    const t = (await query(g, env, "role", ["liv"])).filter(x => x.nom === o.liv);
    sent.push(...await sendAll(g, env, t, "🛵 Nouvelle livraison " + (o.code || ""), `${o.nom || ""} · ${o.adr || o.dest || ""} · ${F(o.total)}`, link, "liv-" + id));
    log.liv = o.liv;
  }
  // 3) Changement d’état → client
  if (o.st && log.st !== o.st && CLIENT_MSG[o.st]) {
    const t = await query(g, env, "code", [String(o.code || "").toUpperCase()]);
    sent.push(...await sendAll(g, env, t, "OFY Livraison · " + (o.code || ""), CLIENT_MSG[o.st], link, "cli-" + id));
  }
  log.st = o.st || "";
  await setDoc(g, env, "pushLog/" + id, { nouv: log.nouv ? 1 : 0, liv: log.liv || "", st: log.st, at: Date.now() });
  return { ok: true, envoyes: sent.filter(Boolean).length };
}

async function sendAll(g, env, list, title, body, link, tag) {
  return Promise.all(list.map(async x => {
    const r = await fetch(`https://fcm.googleapis.com/v1/projects/${env.PROJECT_ID}/messages:send`, {
      method: "POST", headers: { Authorization: "Bearer " + g, "Content-Type": "application/json" },
      body: JSON.stringify({ message: { token: x.token,
        webpush: { headers: { Urgency: "high", TTL: "86400" }, data: { title, body, url: link, tag } } } }),
    });
    if (r.ok) return true;
    if (r.status === 404 || r.status === 400) await delDoc(g, env, "pushTokens/" + x.id); // téléphone désinscrit
    return false;
  }));
}

/* ---------- Reconnaissance d’une photo de produit (administrateurs seulement) ---------- */
async function classer(g, env, b) {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${env.API_KEY}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idToken: String(b.idToken || "") }) });
  const d = await r.json();
  const uid = d.users && d.users[0] && d.users[0].localId;
  if (!uid) throw new Error("connexion équipe invalide");
  const s = await getDoc(g, env, "staff/" + uid);
  if (!s || s.on === false || !["gen", "adm"].includes(s.role)) throw new Error("réservé aux administrateurs");
  if (!env.CLASSEUR) throw new Error("reconnaissance des photos non reliée");
  const img = String(b.img || "");
  if (img.length > 1500000) throw new Error("image trop grande");
  return await env.CLASSEUR.classer({ img, cats: Array.isArray(b.cats) ? b.cats.slice(0, 60) : [] });
}

/* ---------- TEMPORAIRE : règles Firestore (lecture, essai, mise en ligne), clé secrète RULES_KEY obligatoire ---------- */
const unb64 = t => new TextDecoder().decode(Uint8Array.from(atob(String(t || "").replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0)));
async function regles(env, q) {
  if (!env.RULES_KEY || env.RULES_KEY.length < 32 || String(q.get("k") || "") !== env.RULES_KEY) throw new Error("clé");
  const g = await google(env, "https://www.googleapis.com/auth/cloud-platform");
  const R = "https://firebaserules.googleapis.com/v1", P = "projects/" + env.PROJECT_ID, H = { Authorization: "Bearer " + g, "Content-Type": "application/json" };
  const call = async (m, path, body) => { const r = await fetch(R + "/" + path, { method: m, headers: H, body: body ? JSON.stringify(body) : undefined }); const d = await r.json(); if (!r.ok) throw new Error(m + " " + path + " : " + r.status + " " + JSON.stringify(d).slice(0, 800)); return d; };
  const a = q.get("a");
  if (a === "lire") { const rel = await call("GET", P + "/releases/cloud.firestore"); const rs = await call("GET", rel.rulesetName); return { release: rel, files: rs.source.files }; }
  const src = unb64(q.get("src")), source = { files: [{ name: "firestore.rules", content: src }] };
  if (a === "tester") return await call("POST", P + ":test", { source, testSuite: JSON.parse(unb64(q.get("t"))) });
  if (a === "publier") { const rs = await call("POST", P + "/rulesets", { source }); const rel = await call("PATCH", P + "/releases/cloud.firestore", { release: { name: P + "/releases/cloud.firestore", rulesetName: rs.name } }); return { ruleset: rs.name, release: rel }; }
  throw new Error("action");
}
