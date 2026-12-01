#!/usr/bin/env node
// Refuses to let secrets into the repo.
//   node scripts/check-secrets.mjs --staged   (pre-commit hook: files being committed)
//   node scripts/check-secrets.mjs --all      (CI: every tracked file)
// Exit code 1 lists every problem found.

import { execFileSync } from "node:child_process";

const mode = process.argv.includes("--all") ? "all" : "staged";

// Files that must never be committed, by name.
const FORBIDDEN_NAMES = [
  { re: /\.(jks|keystore|p12)$/i, why: "Android signing keystore" },
  { re: /(^|\/)\.env(\.(?!example$)[^/]*)?$/i, why: ".env file (only .env.example may be committed)" },
  { re: /(^|\/)(keystore|signing)\.properties$/i, why: "keystore passwords file" },
  { re: /\.(pem|key)$/i, why: "private key file" },
];

// Places where the bare words "service_role" are a Postgres role name, not a key.
const ROLE_NAME_ALLOWED = [/^supabase\/migrations\/.*\.sql$/, /^supabase\/tests\//, /^scripts\/check-secrets\.mjs$/];

const CONTENT_RULES = [
  { re: /sb_secret_[A-Za-z0-9_-]{10,}/, why: "Supabase secret key (sb_secret_...)" },
  { re: /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/, why: "PEM private key" },
  { re: /eyJ[A-Za-z0-9_-]{8,}\.(eyJ[A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{8,}/, why: "service-role JWT", jwtRole: "service_role" },
  { re: /\b(storePassword|keyPassword)\s*[=:]\s*["']?(?!\$|System\.getenv|providers|keystoreProps|props|<)[^\s"']{4,}/, why: "keystore password in a build file" },
  { re: /\b(QR_SIGNING_PRIVATE_KEY|HMAC_MASTER_SECRET|SUPABASE_SECRET_KEY|SUPABASE_SERVICE_ROLE_KEY|RELEASE_WEBHOOK_SECRET|GITHUB_TOKEN)\s*=\s*(?!<|your-|changeme|$)[^\s#]{16,}/, why: "server secret value" },
];

function git(args, opts = {}) {
  return execFileSync("git", args, { encoding: opts.binary ? "buffer" : "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function listFiles() {
  const out = mode === "all" ? git(["ls-files", "-z"]) : git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]);
  return out.split("\0").filter(Boolean);
}

function readFile(path) {
  try {
    return mode === "all" ? git(["show", `HEAD:${path}`], { binary: true }) : git(["show", `:${path}`], { binary: true });
  } catch {
    // --all on a file not yet in HEAD: read the index copy
    try {
      return git(["show", `:${path}`], { binary: true });
    } catch {
      return Buffer.alloc(0);
    }
  }
}

function jwtRole(token) {
  try {
    const json = Buffer.from(token, "base64url").toString("utf8");
    return JSON.parse(json).role;
  } catch {
    return undefined;
  }
}

const problems = [];
for (const path of listFiles()) {
  for (const rule of FORBIDDEN_NAMES) {
    if (rule.re.test(path)) problems.push(`${path}: ${rule.why}`);
  }
  const buf = readFile(path);
  if (buf.length === 0 || buf.includes(0)) continue; // empty or binary
  const text = buf.toString("utf8");
  if (/service_role/.test(text) && !ROLE_NAME_ALLOWED.some((re) => re.test(path))) {
    problems.push(`${path}: contains "service_role" (a service-role key must never be committed)`);
  }
  for (const rule of CONTENT_RULES) {
    const m = text.match(rule.re);
    if (!m) continue;
    if (rule.jwtRole && jwtRole(m[1]) !== rule.jwtRole) continue;
    problems.push(`${path}: ${rule.why}`);
  }
}

if (problems.length) {
  console.error("Secret check FAILED. Remove these from the commit:\n  " + problems.join("\n  "));
  console.error("\nSecrets live outside the repo (see docs/signing.md and web/.env.example).");
  process.exit(1);
}
console.log(`Secret check passed (${mode}).`);
