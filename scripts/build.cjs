const { execFileSync, execSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

// Carrega vars publicas de wrangler.jsonc para garantir NEXT_PUBLIC_* no process.env durante o build no CI
try {
  const wranglerPath = path.join(__dirname, "..", "wrangler.jsonc");
  if (fs.existsSync(wranglerPath)) {
    const content = fs.readFileSync(wranglerPath, "utf8");
    const varsMatch = content.match(/"vars"\s*:\s*\{([\s\S]*?)\}/);
    if (varsMatch) {
      const regex = /"([A-Za-z0-9_]+)"\s*:\s*"([^"]+)"/g;
      let m;
      while ((m = regex.exec(varsMatch[1])) !== null) {
        if (m[1].startsWith("NEXT_PUBLIC_") && !process.env[m[1]]) {
          process.env[m[1]] = m[2];
        }
      }
    }
  }
} catch (err) {
  console.warn("Aviso ao carregar variáveis públicas de wrangler.jsonc:", err.message);
}

/**
 * Remove qualquer variavel privada (nao NEXT_PUBLIC_*) incorporada pelo OpenNext
 * em `.open-next/cloudflare/next-env.mjs`. Segredos de producao devem vir
 * exclusivamente do runtime Cloudflare Secrets.
 */
async function sanitizeOpenNextEnvFile(nextEnvPath) {
  if (!fs.existsSync(nextEnvPath)) {
    return { existed: false, removedKeysCount: 0, keptPublicKeysCount: 0 };
  }

  const modUrl = `${pathToFileURL(path.resolve(nextEnvPath)).href}?sanitize=${Date.now()}`;
  const mod = await import(modUrl);
  let removedKeysCount = 0;
  let keptPublicKeysCount = 0;
  const lines = [];

  for (const mode of ["production", "development", "test"]) {
    const source = mod[mode] && typeof mod[mode] === "object" ? mod[mode] : {};
    const filtered = {};
    for (const [key, val] of Object.entries(source)) {
      if (key.startsWith("NEXT_PUBLIC_")) {
        filtered[key] = val;
        keptPublicKeysCount += 1;
      } else {
        removedKeysCount += 1;
      }
    }
    lines.push(`export const ${mode} = ${JSON.stringify(filtered)};`);
  }

  fs.writeFileSync(nextEnvPath, `${lines.join("\n")}\n`, "utf8");
  return { existed: true, removedKeysCount, keptPublicKeysCount };
}

(async () => {
  console.log("🚀 Executando OpenNext Cloudflare build...");
  execSync("opennextjs-cloudflare build", {
    stdio: "inherit",
    env: process.env,
  });

  const nextEnvPath = path.join(__dirname, "..", ".open-next", "cloudflare", "next-env.mjs");
  const sanitizeSummary = await sanitizeOpenNextEnvFile(nextEnvPath);
  console.log(
    `🔒 Sanitização de .open-next/cloudflare/next-env.mjs concluída (públicas mantidas: ${sanitizeSummary.keptPublicKeysCount}, chaves privadas removidas: ${sanitizeSummary.removedKeysCount}).`
  );

  const auditScriptPath = path.join(__dirname, "audit-open-next-secrets.mjs");
  execFileSync(process.execPath, [auditScriptPath], {
    stdio: "inherit",
    env: process.env,
  });
})();
