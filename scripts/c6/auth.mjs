// AT_01 – Geração do token de sessão (C6 Bank, roteiro C6 Developers v3.0)
// Uso: node scripts/c6/auth.mjs
// Lê do .env.local: C6_CLIENT_ID, C6_CLIENT_SECRET, C6_CERT_PATH, C6_KEY_PATH
// Opcionais: C6_ENV (sandbox|producao, padrão sandbox), C6_AUTH_PATH (padrão /v1/auth/)
// Grava a resposta em scripts/c6/out/AT_01.json (pasta ignorada pelo git).
import fs from "node:fs";
import path from "node:path";
import https from "node:https";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "../..");

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
loadEnv(path.join(root, ".env.local"));

const need = ["C6_CLIENT_ID", "C6_CLIENT_SECRET", "C6_CERT_PATH", "C6_KEY_PATH"];
const missing = need.filter((k) => !process.env[k]);
if (missing.length) {
  console.error("Faltando no .env.local:", missing.join(", "));
  process.exit(1);
}

const HOSTS = {
  sandbox: "baas-api-sandbox.c6bank.info",
  producao: "baas-api.c6bank.info",
};
const host = HOSTS[process.env.C6_ENV || "sandbox"];
const authPath = process.env.C6_AUTH_PATH || "/v1/auth/";

const agent = new https.Agent({
  cert: fs.readFileSync(process.env.C6_CERT_PATH),
  key: fs.readFileSync(process.env.C6_KEY_PATH),
});

const body = new URLSearchParams({
  client_id: process.env.C6_CLIENT_ID,
  client_secret: process.env.C6_CLIENT_SECRET,
  grant_type: "client_credentials",
}).toString();

const req = https.request(
  {
    host,
    path: authPath,
    method: "POST",
    agent,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Content-Length": Buffer.byteLength(body),
    },
  },
  (res) => {
    let raw = "";
    res.on("data", (c) => (raw += c));
    res.on("end", () => {
      let json;
      try { json = JSON.parse(raw); } catch { json = raw; }
      const outDir = path.join(root, "scripts/c6/out");
      fs.mkdirSync(outDir, { recursive: true });
      const result = {
        teste: "AT_01",
        request: `POST https://${host}${authPath}`,
        executadoEm: new Date().toISOString(),
        status: res.statusCode,
        body: json,
      };
      fs.writeFileSync(path.join(outDir, "AT_01.json"), JSON.stringify(result, null, 2));
      // Mostra no console com o token mascarado
      const shown = typeof json === "object" && json?.access_token
        ? { ...json, access_token: json.access_token.slice(0, 12) + "…(mascarado)" }
        : json;
      console.log("Status:", res.statusCode);
      console.log(JSON.stringify(shown, null, 2));
    });
  },
);
req.on("error", (e) => {
  console.error("Erro de conexão:", e.code || "", e.message);
  process.exit(1);
});
req.write(body);
req.end();
