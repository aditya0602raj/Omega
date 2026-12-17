import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
type SigningKey = { privateKey: KeyObject; kid: string };
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const fail = (): never => { throw new TypeError("Invalid card JSON or signing input"); };
/** RFC 8785: ECMAScript primitive serialization and raw UTF-16 property ordering. */
export function canonicalJson(value: unknown): string {
  const ancestors = new Set<object>();
  const visit = (value: unknown): string => {
    if (typeof value === "string") {
      if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value)) fail();
      return JSON.stringify(value);
    }
    if (value === null || typeof value === "boolean") return JSON.stringify(value);
    if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : fail();
    if (typeof value !== "object" || !value || ancestors.has(value)) return fail();
    const proto: unknown = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) return fail();
    ancestors.add(value);
    try {
      if (Array.isArray(value)) return `[${Array.from(value, visit).join(",")}]`;
      const record = value as Record<string, unknown>;
      return `{${Object.keys(record).sort().map((key) => `${visit(key)}:${visit(record[key])}`).join(",")}}`;
    } finally { ancestors.delete(value); }
  };
  return visit(value);
}
/** base must already be public metadata; extra is an authorized, complete skills/description override. */
export function extendedCard(base: Record<string, unknown>, extra: { skills?: unknown[]; description?: string }): Record<string, unknown> {
  const { signatures: _signatures, ...card } = base; // Changed content cannot retain the public card's signature.
  if (extra.description !== undefined) {
    if (typeof extra.description !== "string") fail();
    card.description = extra.description;
  }
  if (extra.skills !== undefined) {
    if (!Array.isArray(extra.skills)) fail();
    card.skills = extra.skills.map((skill) => {
      if (!object(skill)) return fail();
      const safe: Record<string, unknown> = {};
      for (const field of ["id", "name", "description"]) {
        if (typeof skill[field] !== "string") fail();
        safe[field] = skill[field];
      }
      for (const field of ["tags", "examples", "inputModes", "outputModes"]) {
        const value = skill[field];
        if (value === undefined) continue;
        if (!Array.isArray(value) || !Array.from(value).every((item) => typeof item === "string")) return fail();
        safe[field] = [...value];
      }
      return safe; // Never spread runtime credentials, source paths or arbitrary skill metadata.
    });
  }
  return card;
}
type LoadedKeyRing = {
  readonly active: Readonly<SigningKey>;
  readonly jwks: readonly Record<string, unknown>[];
  readonly ephemeral: boolean;
  readonly fingerprint: string;
};

let processFallbackKey: Readonly<SigningKey> | undefined;
let cachedRing: LoadedKeyRing | undefined;
let warnedEphemeralKey = false;

function derivedKid(publicKey: KeyObject): string {
  const digest = createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex");
  return `omega-${digest.slice(0, 16)}`;
}

function normalizePem(raw: string): string {
  return raw.includes("-----BEGIN") ? raw.replace(/\\n/g, "\n").trim() : Buffer.from(raw.trim(), "base64").toString("utf8").trim();
}

function splitPemBlocks(raw: string): string[] {
  const normalized = raw.replace(/\\n/g, "\n");
  const matches = normalized.match(/-----BEGIN [A-Z0-9 ]+-----[\s\S]+?-----END [A-Z0-9 ]+-----/g);
  return matches ? matches.map((m) => m.trim()) : [];
}

function publicJwkFromKeyObject(key: KeyObject, kid?: string): Record<string, unknown> {
  const pub = key.type === "private" ? createPublicKey(key) : key;
  if (pub.asymmetricKeyType !== "ed25519") fail();
  return { ...pub.export({ format: "jwk" }), kid: kid || derivedKid(pub), alg: "EdDSA", use: "sig" };
}

/**
 * Only Ed25519 public members ever reach the public JWKS. A pasted private JWK keeps its kid and x and loses d;
 * an entry that is not an Ed25519 public key is dropped.
 */
function publicJwkMembers(entry: Record<string, unknown>, kid?: string): Record<string, unknown> | undefined {
  if (entry.kty !== "OKP" || entry.crv !== "Ed25519" || typeof entry.x !== "string" || entry.x === "") return undefined;
  const entryKid = kid ?? (typeof entry.kid === "string" && entry.kid ? entry.kid : undefined);
  return { kty: "OKP", crv: "Ed25519", x: entry.x, ...(entryKid ? { kid: entryKid } : {}), alg: "EdDSA", use: "sig" };
}

/** Fixed message only: the env value is key material and must never be echoed in an error. */
function parseKeyJson(raw: string, name: string): unknown {
  try { return JSON.parse(raw); } catch { throw new TypeError(`${name} is not valid JSON`); }
}

function parseConfiguredRing(env: NodeJS.ProcessEnv): LoadedKeyRing {
  const keyringRaw = env.OMEGA_A2A_SIGNING_KEYRING?.trim();
  const pemRaw = env.OMEGA_A2A_SIGNING_KEY_PEM?.trim() || env.OMEGA_A2A_SIGNING_PRIVATE_KEY_PEM?.trim();
  const keyFile = env.OMEGA_A2A_SIGNING_KEY_FILE?.trim();
  const explicitKid = env.OMEGA_A2A_SIGNING_KEY_ID?.trim();
  const prevJwksRaw = env.OMEGA_A2A_SIGNING_PREVIOUS_JWKS?.trim();
  const prevPemsRaw = env.OMEGA_A2A_SIGNING_PREVIOUS_KEYS_PEM?.trim();
  const fingerprint = JSON.stringify([keyringRaw ?? "", pemRaw ?? "", keyFile ?? "", explicitKid ?? "", prevJwksRaw ?? "", prevPemsRaw ?? ""]);
  if (cachedRing !== undefined && cachedRing.fingerprint === fingerprint && env === process.env) {
    return cachedRing;
  }

  let active: Readonly<SigningKey> | undefined;
  const extraJwks: Record<string, unknown>[] = [];

  if (keyringRaw) {
    const parsed: unknown = parseKeyJson(keyringRaw, "OMEGA_A2A_SIGNING_KEYRING");
    if (!object(parsed) || !Array.isArray(parsed.keys)) return fail();
    const activeKid = typeof parsed.activeKid === "string" && parsed.activeKid.trim() ? parsed.activeKid.trim() : undefined;
    const privateEntries: SigningKey[] = [];
    for (const item of parsed.keys) {
      if (!object(item)) fail();
      const itemKid = typeof item.kid === "string" && item.kid.trim() ? item.kid.trim() : undefined;
      if (typeof item.privateKeyPem === "string" && item.privateKeyPem.trim()) {
        const privateKey = createPrivateKey(normalizePem(item.privateKeyPem));
        if (privateKey.asymmetricKeyType !== "ed25519") fail();
        const pub = createPublicKey(privateKey);
        const kid = itemKid ?? derivedKid(pub);
        privateEntries.push(Object.freeze({ privateKey, kid }));
        extraJwks.push(publicJwkFromKeyObject(pub, kid));
      } else if (typeof item.publicKeyPem === "string" && item.publicKeyPem.trim()) {
        const pub = createPublicKey(normalizePem(item.publicKeyPem));
        extraJwks.push(publicJwkFromKeyObject(pub, itemKid));
      } else if (object(item.jwk)) {
        const jwk = publicJwkMembers(item.jwk, itemKid);
        if (jwk) extraJwks.push(jwk);
      }
    }
    active = activeKid ? privateEntries.find((k) => k.kid === activeKid) : privateEntries[0];
    if (!active) fail();
  } else {
    const pemSource = pemRaw || (keyFile ? readFileSync(keyFile, "utf8").trim() : undefined);
    if (pemSource) {
      const privateKey = createPrivateKey(normalizePem(pemSource));
      if (privateKey.asymmetricKeyType !== "ed25519") fail();
      const pub = createPublicKey(privateKey);
      const kid = explicitKid || derivedKid(pub);
      active = Object.freeze({ privateKey, kid });
    }
  }

  if (prevJwksRaw) {
    const parsed: unknown = parseKeyJson(prevJwksRaw, "OMEGA_A2A_SIGNING_PREVIOUS_JWKS");
    const list = Array.isArray(parsed) ? parsed : object(parsed) && Array.isArray(parsed.keys) ? parsed.keys : fail();
    for (const entry of list) {
      const jwk = object(entry) ? publicJwkMembers(entry) : undefined;
      if (jwk) extraJwks.push(jwk);
    }
  }
  if (prevPemsRaw) {
    for (const block of splitPemBlocks(prevPemsRaw)) {
      const keyObj = block.includes("PRIVATE KEY") ? createPrivateKey(block) : createPublicKey(block);
      extraJwks.push(publicJwkFromKeyObject(keyObj));
    }
  }

  const ephemeral = active === undefined;
  if (!active) {
    if (!processFallbackKey) {
      const { privateKey, publicKey } = generateKeyPairSync("ed25519");
      processFallbackKey = Object.freeze({ privateKey, kid: derivedKid(publicKey) });
    }
    active = processFallbackKey;
  }

  const byKid = new Map<string, Record<string, unknown>>();
  const activeJwk = publicJwk(active) as Record<string, unknown>;
  byKid.set(String(activeJwk.kid), activeJwk);
  for (const entry of extraJwks) {
    const kid = typeof entry.kid === "string" && entry.kid ? entry.kid : undefined;
    if (kid && !byKid.has(kid)) byKid.set(kid, entry);
  }
  const ring: LoadedKeyRing = { active, jwks: [...byKid.values()], ephemeral, fingerprint };
  if (env === process.env) cachedRing = ring;
  return ring;
}

export function cardSigningKey(env: NodeJS.ProcessEnv = process.env): Readonly<SigningKey> {
  return parseConfiguredRing(env).active;
}

export function cardSigningPublicJwks(env: NodeJS.ProcessEnv = process.env): Record<string, unknown>[] {
  return parseConfiguredRing(env).jwks.map((entry) => ({ ...entry }));
}

export function isUsingEphemeralCardSigningKey(env: NodeJS.ProcessEnv = process.env): boolean {
  return parseConfiguredRing(env).ephemeral;
}

export function warnIfEphemeralCardSigningKey(reason: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!isUsingEphemeralCardSigningKey(env)) return false;
  if (warnedEphemeralKey) return true;
  warnedEphemeralKey = true;
  process.emitWarning(
    `A2A endpoint is using an ephemeral per-process Ed25519 signing key (${reason}). ` +
    "Configure OMEGA_A2A_SIGNING_KEY_PEM, OMEGA_A2A_SIGNING_KEY_FILE, or OMEGA_A2A_SIGNING_KEYRING for multi-replica deployments and restart durability.",
    { code: "OMEGA_A2A_EPHEMERAL_SIGNING_KEY" }
  );
  return true;
}

export function resetCardSigningKeyForTests(): void {
  processFallbackKey = undefined;
  cachedRing = undefined;
  warnedEphemeralKey = false;
}

export function publicJwk(key: SigningKey) {
  return { ...createPublicKey(key.privateKey).export({ format: "jwk" }), kid: key.kid, alg: "EdDSA", use: "sig" };
}
// A2A §8.4.1 / specification/a2a.proto: only listed implicit defaults are omitted.
// REQUIRED/optional fields retain explicit values; message presence and opaque Struct/map values survive.
const presence: Record<string, [string, Record<string, string>]> = {
  card: ["securitySchemes securityRequirements", { capabilities: "capabilities", supportedInterfaces: "interface", skills: "skill", securitySchemes: "securityMap", securityRequirements: "requirement" }],
  capabilities: ["extensions", { extensions: "extension" }], interface: ["tenant", {}],
  extension: ["uri description required", {}], skill: ["examples inputModes outputModes securityRequirements", { securityRequirements: "requirement" }],
  requirement: ["schemes", { schemes: "scopeMap" }], scopeMap: ["", { "*": "stringList" }], stringList: ["list", {}],
  securityMap: ["", { "*": "security" }],
  security: ["", { apiKeySecurityScheme: "api", httpAuthSecurityScheme: "http", oauth2SecurityScheme: "oauth", openIdConnectSecurityScheme: "oidc", mtlsSecurityScheme: "mtls" }],
  api: ["description", {}], http: ["description bearerFormat", {}], oidc: ["description", {}], mtls: ["description", {}],
  oauth: ["description oauth2MetadataUrl", { flows: "flows" }],
  flows: ["", { authorizationCode: "code", clientCredentials: "token", deviceCode: "token", implicit: "implicit", password: "password" }],
  code: ["refreshUrl pkceRequired", {}], token: ["refreshUrl", {}],
  implicit: ["authorizationUrl refreshUrl scopes", {}], password: ["tokenUrl refreshUrl scopes", {}]
};
function normalize(value: unknown, type: string): unknown {
  if (Array.isArray(value)) return value.map((item) => normalize(item, type));
  if (!object(value) || !Object.hasOwn(presence, type)) return value;
  const [defaults, children] = presence[type]!;
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => {
    const empty = item === "" || item === false || item === 0 || (Array.isArray(item) ? item.length === 0 : object(item) && Object.keys(item).length === 0);
    if (defaults && defaults.split(" ").includes(key) && empty) return [];
    return [[key, normalize(item, Object.hasOwn(children, key) ? children[key]! : children["*"] ?? "")]];
  }));
}
const payload = (card: Record<string, unknown>) => {
  const { signatures: _signatures, ...body } = card;
  canonicalJson(body); // Validate JSON before omission so malformed values cannot disappear.
  return Buffer.from(canonicalJson(normalize(body, "card")), "utf8").toString("base64url");
};
/** Presence normalization precedes JCS; signatures are detached, not embedded payloads. */
export function signCard(card: Record<string, unknown>, key: SigningKey) {
  if (key.privateKey.type !== "private" || key.privateKey.asymmetricKeyType !== "ed25519" || !key.kid) fail();
  const protectedHeader = Buffer.from(canonicalJson({ alg: "EdDSA", typ: "JOSE", kid: key.kid })).toString("base64url");
  const signature = sign(null, Buffer.from(`${protectedHeader}.${payload(card)}`, "ascii"), key.privateKey).toString("base64url");
  return { ...card, signatures: [{ protected: protectedHeader, signature }] };
}
const decode = (value: unknown): Buffer => {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return fail();
  const bytes = Buffer.from(value, "base64url");
  return bytes.toString("base64url") === value ? bytes : fail();
};
/** publicKey is trusted out of band: never resolve untrusted kid/jku URLs here. */
export function verifyCard(card: Record<string, unknown>, publicKey: KeyObject): boolean {
  try {
    if (publicKey.type !== "public" || publicKey.asymmetricKeyType !== "ed25519" || !Array.isArray(card.signatures)) return false;
    const encoded = payload(card);
    return card.signatures.some((item: unknown) => {
      try {
        if (!object(item)) return false;
        const header: unknown = JSON.parse(decode(item.protected).toString("utf8"));
        if (!object(header) || header.alg !== "EdDSA" || typeof header.kid !== "string" || !header.kid ||
          (header.typ !== undefined && header.typ !== "JOSE") || "crit" in header || "b64" in header) return false;
        if (item.header !== undefined && (!object(item.header) || Object.keys(item.header).some((key) =>
          Object.hasOwn(header, key) || key === "crit" || key === "b64"))) return false;
        const signature = decode(item.signature);
        return signature.length === 64 && verify(null, Buffer.from(`${String(item.protected)}.${encoded}`, "ascii"), publicKey, signature);
      } catch { return false; }
    });
  } catch { return false; }
}

/** A2A 1.0 §4.4.4 AgentExtension, as configured for this agent and listed in card capabilities.extensions (§4.4.3). */
export interface A2aExtension { readonly uri: string; readonly description?: string; readonly required?: boolean; readonly params?: Record<string, unknown> }
const extensionUriOk = (uri: unknown): uri is string => typeof uri === "string" && /^[A-Za-z][A-Za-z0-9+.-]*:[^\s\x00-\x1f\x7f]+$/.test(uri) &&
  !/%(?![0-9A-Fa-f]{2})/.test(uri) && URL.canParse(uri);
const extensionsShape = "A2A extensions must be a JSON array of {uri, description?, required?, params?}.";
/** Operator configuration (option or OMEGA_A2A_EXTENSIONS JSON): validated once at startup; malformed input throws, never falls back to none. */
export function parseA2aExtensions(value: unknown): readonly A2aExtension[] {
  let list = value;
  if (typeof list === "string") {
    if (!list.trim()) return [];
    try { list = JSON.parse(list); } catch { throw new Error(extensionsShape); }
  }
  if (list === undefined) return [];
  const seen = new Set<string>();
  if (!Array.isArray(list)) throw new Error(extensionsShape);
  return list.map((item: unknown): A2aExtension => {
    if (!object(item) || !extensionUriOk(item.uri) || seen.has(item.uri) ||
      (item.description !== undefined && typeof item.description !== "string") ||
      (item.required !== undefined && typeof item.required !== "boolean") ||
      (item.params !== undefined && !object(item.params))) throw new Error(extensionsShape);
    seen.add(item.uri);
    return { uri: item.uri, ...(item.description === undefined ? {} : { description: item.description }),
      ...(item.required === undefined ? {} : { required: item.required }),
      ...(item.params === undefined ? {} : { params: item.params }) };
  });
}
/** §3.2.6/§4.6.1: the URIs a request declares, from A2A-Extensions (comma-separated, §9.2/§11.2; legacy X-A2A-Extensions too) and message.extensions (§4.1.4). */
export function requestedExtensions(header: string | string[] | undefined, legacy: string | string[] | undefined, message: unknown): string[] {
  const out = new Set<string>();
  for (const raw of [header, legacy]) {
    for (const part of (Array.isArray(raw) ? raw.join(",") : raw ?? "").split(",")) if (part.trim()) out.add(part.trim());
  }
  if (object(message) && Array.isArray(message.extensions)) for (const uri of message.extensions) if (typeof uri === "string") out.add(uri);
  return [...out];
}
