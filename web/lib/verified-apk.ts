import { createHash, verify, X509Certificate, constants } from "node:crypto";

// Oakdale uses one RSA release key on Android 7+. Verify v2 and every v3 signer
// present, including the APK contents, before trusting the manifest or certificate.
const check = (ok: unknown) => {
  if (!ok) throw new Error("Invalid or unsupported APK signature");
};
const hash = (b: Buffer) => createHash("sha256").update(b).digest();
function num(n: number) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
}
class Fields {
  pos = 0;
  constructor(readonly data: Buffer) {}
  int() {
    const n = this.data.readUInt32LE(this.pos);
    this.pos += 4;
    return n;
  }
  field() {
    const len = this.int();
    check(len <= this.data.length - this.pos);
    const start = this.pos;
    this.pos += len;
    return this.data.subarray(start, this.pos);
  }
  done() {
    return this.pos === this.data.length;
  }
}
function digestSections(sections: Buffer[], algorithm: string) {
  const hashes: Buffer[] = [];
  for (const section of sections)
    for (let i = 0; i < section.length; i += 1048576) {
      const chunk = section.subarray(i, i + 1048576);
      hashes.push(
        createHash(algorithm)
          .update(Buffer.from([0xa5]))
          .update(num(chunk.length))
          .update(chunk)
          .digest(),
      );
    }
  return createHash(algorithm)
    .update(Buffer.concat([Buffer.from([0x5a]), num(hashes.length), ...hashes]))
    .digest();
}
function signer(
  block: Buffer,
  v3: boolean,
  expected: (alg: string) => Buffer,
  pin: string,
) {
  const outer = new Fields(block),
    list = new Fields(outer.field()),
    s = new Fields(list.field());
  check(outer.done() && list.done());
  const signed = s.field(),
    f = new Fields(signed),
    digests = new Fields(f.field()),
    certs = new Fields(f.field());
  const cert = new X509Certificate(certs.field());
  check(hash(cert.raw).toString("hex") === pin);
  if (v3) {
    check(s.int() === f.int());
    check(s.int() === f.int());
  }
  const attrs = new Fields(f.field());
  let requiresV3 = false;
  while (!attrs.done()) {
    const a = new Fields(attrs.field());
    if (a.int() === 0xbeeff00d && a.int() === 3) requiresV3 = true;
  }
  // apksigner emits an additional empty length-prefixed field in v2 signed data.
  if (!v3 && !f.done()) check(f.field().length === 0);
  check(f.done());
  const signatures = new Fields(s.field()),
    pub = s.field();
  check(
    s.done() &&
      cert.publicKey.export({ format: "der", type: "spki" }).equals(pub),
  );
  let verified = false;
  while (!signatures.done()) {
    const a = new Fields(signatures.field()),
      d = new Fields(digests.field()),
      id = a.int();
    check(id === d.int() && [0x101, 0x102, 0x103, 0x104].includes(id));
    const alg = id === 0x101 || id === 0x103 ? "sha256" : "sha512";
    const sig = a.field(),
      stored = d.field();
    check(a.done() && d.done() && expected(alg).equals(stored));
    check(
      verify(
        alg,
        signed,
        {
          key: cert.publicKey,
          padding:
            id <= 0x102
              ? constants.RSA_PKCS1_PSS_PADDING
              : constants.RSA_PKCS1_PADDING,
          saltLength: alg === "sha256" ? 32 : 64,
        },
        sig,
      ),
    );
    verified = true;
  }
  check(verified && digests.done());
  return requiresV3;
}
export function verifyApk(file: Buffer, pin: string) {
  let end = file.length - 22;
  while (
    end >= Math.max(0, file.length - 65557) &&
    !(
      file.readUInt32LE(end) === 0x06054b50 &&
      end + 22 + file.readUInt16LE(end + 20) === file.length
    )
  )
    end--;
  check(
    end >= 0 &&
      file.readUInt32LE(end) === 0x06054b50 &&
      file.readUInt32LE(end + 4) === 0,
  );
  const cd = file.readUInt32LE(end + 16);
  check(
    cd + file.readUInt32LE(end + 12) === end &&
      cd >= 32 &&
      file.subarray(cd - 16, cd).toString() === "APK Sig Block 42",
  );
  const size = Number(file.readBigUInt64LE(cd - 24)),
    start = cd - size - 8;
  check(
    start >= 0 && size >= 24 && Number(file.readBigUInt64LE(start)) === size,
  );
  const tail = Buffer.from(file.subarray(end));
  tail.writeUInt32LE(start, 16);
  const digests = new Map<string, Buffer>();
  let requiresV3 = false;
  function expected(alg: string) {
    if (!digests.has(alg))
      digests.set(
        alg,
        digestSections(
          [file.subarray(0, start), file.subarray(cd, end), tail],
          alg,
        ),
      );
    return digests.get(alg)!;
  }
  const seen = new Set<number>();
  for (let pos = start + 8; pos < cd - 24; ) {
    const n = Number(file.readBigUInt64LE(pos)),
      id = file.readUInt32LE(pos + 8);
    check(n >= 4 && pos + 8 + n <= cd - 24 && !seen.has(id));
    seen.add(id);
    if (id === 0x7109871a || id === 0xf05368c0 || id === 0x1b93ad61)
      requiresV3 =
        signer(
          file.subarray(pos + 12, pos + 8 + n),
          id !== 0x7109871a,
          expected,
          pin,
        ) || requiresV3;
    pos += 8 + n;
  }
  check(seen.has(0x7109871a) && (!requiresV3 || seen.has(0xf05368c0)));
  return hash(file).toString("hex");
}
export function repoName(repo: string) {
  const match = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)$/.exec(repo);
  if (!match || match[1].split("/").some((x) => x === "." || x === ".."))
    throw new Error("Configure a GitHub repository first");
  return match[1];
}
export async function downloadApk(repo: string, asset: string) {
  const repoPath = repoName(repo);
  let url = new URL(asset);
  if (
    url.origin !== "https://github.com" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.startsWith("/" + repoPath + "/releases/download/") ||
    !/\/releases\/download\/[\w.-]+\/[\w.-]+\.apk$/i.test(url.pathname)
  )
    throw new Error("Choose an APK from the configured GitHub repository");
  const signal = AbortSignal.timeout(90000);
  for (let hop = 0; hop < 4; hop++) {
    const r = await fetch(url, {
      redirect: "manual",
      cache: "no-store",
      signal,
    });
    if ([301, 302, 303, 307, 308].includes(r.status)) {
      const location = r.headers.get("location");
      await r.body?.cancel();
      if (!location) break;
      url = new URL(location, url);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.port ||
        ![
          "release-assets.githubusercontent.com",
          "objects.githubusercontent.com",
        ].includes(url.hostname)
      )
        break;
      continue;
    }
    if (!r.ok || !r.body) break;
    const reader = r.body.getReader(),
      chunks: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.length;
      if (bytes > 150 * 1024 * 1024) {
        await reader.cancel();
        throw new Error("APK exceeds 150 MB");
      }
      chunks.push(chunk.value);
    }
    return Buffer.concat(chunks);
  }
  throw new Error("Could not download the GitHub release APK");
}
