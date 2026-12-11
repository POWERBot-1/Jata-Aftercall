/**
 * JATA AFTERCALL — automation credential vault.
 *
 * Workflows need to call things that require a secret. n8n stores credentials encrypted with
 * a single instance-wide key and hands the decrypted credential to whatever node asks. JATA
 * does something deliberately narrower:
 *
 *   1. The secret is sealed with AES-256-GCM and bound to the tenant (AAD = businessId +
 *      credential name). A ciphertext copied into another tenant's row will not decrypt.
 *   2. The key comes from the environment (`AUTOMATION_CREDENTIAL_KEY`, 32 bytes, base64) and
 *      is never persisted in the database or logged. Without it the vault fails closed.
 *   3. Decryption is an explicit, audited call that only the engine makes for the single node
 *      that requested the credential — never for a whole workflow, never for the client.
 *   4. Only `redactedHint` is ever returned to the owner UI, the API or an audit record.
 *
 * Key rotation: `keyVersion` is stored with each ciphertext. `rotateSecret` re-seals with the
 * current key version without changing the credential's identity, so a rotation is a data
 * migration rather than a reference-breaking event.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const CREDENTIAL_KEY_ENV = "AUTOMATION_CREDENTIAL_KEY";
const ALGORITHM = "aes-256-gcm";
const ENVELOPE_VERSION = "v1";
const KEY_BYTES = 32;
const MAX_SECRET_BYTES = 8 * 1024;

export type CredentialKind = "HTTP_HEADER" | "BEARER" | "BASIC" | "API_KEY";
export const CREDENTIAL_KINDS: readonly CredentialKind[] = ["HTTP_HEADER", "BEARER", "BASIC", "API_KEY"];

export class CredentialVaultError extends Error {
  readonly code:
    | "VAULT_KEY_MISSING"
    | "VAULT_KEY_INVALID"
    | "SECRET_INVALID"
    | "SECRET_TOO_LARGE"
    | "CIPHERTEXT_INVALID"
    | "DECRYPT_FAILED";
  constructor(code: CredentialVaultError["code"], message: string) {
    super(message);
    this.name = "CredentialVaultError";
    this.code = code;
  }
}

/**
 * Resolve the vault key. Returns null when unconfigured so callers can fail closed with a
 * domain-specific message instead of throwing an opaque TypeError deep in a request.
 */
export function resolveVaultKey(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  const raw = env[CREDENTIAL_KEY_ENV];
  if (!raw) return null;
  let buffer: Buffer;
  try {
    buffer = Buffer.from(raw, "base64");
  } catch {
    return null;
  }
  if (buffer.length !== KEY_BYTES) return null;
  return buffer;
}

export function isVaultConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveVaultKey(env) !== null;
}

function requireVaultKey(env: NodeJS.ProcessEnv): Buffer {
  const raw = env[CREDENTIAL_KEY_ENV];
  if (!raw) {
    throw new CredentialVaultError(
      "VAULT_KEY_MISSING",
      `${CREDENTIAL_KEY_ENV} is not configured. Automation credentials cannot be stored or used until it is set to 32 random bytes, base64-encoded.`,
    );
  }
  const key = resolveVaultKey(env);
  if (!key) {
    throw new CredentialVaultError(
      "VAULT_KEY_INVALID",
      `${CREDENTIAL_KEY_ENV} must decode to exactly ${KEY_BYTES} bytes. Refusing to store credentials under a weak or malformed key.`,
    );
  }
  return key;
}

/** Associated data binds a ciphertext to its tenant and credential name. */
function associatedData(businessId: string, name: string, keyVersion: number): Buffer {
  return Buffer.from(`jata-automation:v${keyVersion}:${businessId}:${name}`, "utf8");
}

/**
 * Only the last four characters of the secret ever leave this module. The hint is
 * deliberately short and non-invertible enough to be useless to an attacker with database
 * read access.
 */
export function redactedHintOf(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 4) return "••••";
  return `••••${trimmed.slice(-4)}`;
}

/** A stable, non-reversible fingerprint, useful for detecting "same secret re-saved". */
export function fingerprintOf(secret: string): string {
  return createHash("sha256").update(secret).digest("hex").slice(0, 16);
}

export function sealSecret(params: {
  secret: string;
  businessId: string;
  name: string;
  keyVersion?: number;
  env?: NodeJS.ProcessEnv;
}): { sealedSecret: string; keyVersion: number; redactedHint: string } {
  const env = params.env ?? process.env;
  const key = requireVaultKey(env);
  const secret = String(params.secret ?? "");
  if (!secret.trim()) throw new CredentialVaultError("SECRET_INVALID", "A credential secret cannot be empty.");
  if (Buffer.byteLength(secret, "utf8") > MAX_SECRET_BYTES) {
    throw new CredentialVaultError("SECRET_TOO_LARGE", `A credential secret may be at most ${MAX_SECRET_BYTES} bytes.`);
  }
  const keyVersion = params.keyVersion ?? 1;
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(associatedData(params.businessId, params.name, keyVersion));
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    sealedSecret: [ENVELOPE_VERSION, String(keyVersion), iv.toString("base64"), ciphertext.toString("base64"), tag.toString("base64")].join("."),
    keyVersion,
    redactedHint: redactedHintOf(secret),
  };
}

export function openSecret(params: {
  sealedSecret: string;
  businessId: string;
  name: string;
  env?: NodeJS.ProcessEnv;
}): string {
  const env = params.env ?? process.env;
  const key = requireVaultKey(env);
  const parts = String(params.sealedSecret ?? "").split(".");
  if (parts.length !== 5 || parts[0] !== ENVELOPE_VERSION) {
    throw new CredentialVaultError("CIPHERTEXT_INVALID", "The stored credential envelope is not recognised.");
  }
  const keyVersion = Number(parts[1]);
  if (!Number.isInteger(keyVersion) || keyVersion < 1) {
    throw new CredentialVaultError("CIPHERTEXT_INVALID", "The stored credential envelope has an invalid key version.");
  }
  let iv: Buffer;
  let ciphertext: Buffer;
  let tag: Buffer;
  try {
    iv = Buffer.from(parts[2], "base64");
    ciphertext = Buffer.from(parts[3], "base64");
    tag = Buffer.from(parts[4], "base64");
  } catch {
    throw new CredentialVaultError("CIPHERTEXT_INVALID", "The stored credential envelope is not valid base64.");
  }
  if (iv.length !== 12 || tag.length !== 16) {
    throw new CredentialVaultError("CIPHERTEXT_INVALID", "The stored credential envelope has an invalid IV or tag.");
  }
  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv);
    decipher.setAAD(associatedData(params.businessId, params.name, keyVersion));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    // GCM authentication failure covers wrong key, wrong tenant, wrong name and tampering.
    throw new CredentialVaultError(
      "DECRYPT_FAILED",
      "The credential could not be decrypted with this key and tenant. Refusing to use it.",
    );
  }
}

/** Re-seal under a new key version. The secret never leaves this call. */
export function rotateSecret(params: {
  sealedSecret: string;
  businessId: string;
  name: string;
  fromVersion: number;
  toVersion?: number;
  env?: NodeJS.ProcessEnv;
}): { sealedSecret: string; keyVersion: number; redactedHint: string } {
  const env = params.env ?? process.env;
  // Verify the old ciphertext is ours and intact before writing anything.
  const plaintext = openSecret({ sealedSecret: params.sealedSecret, businessId: params.businessId, name: params.name, env });
  const nextVersion = params.toVersion ?? params.fromVersion + 1;
  if (nextVersion <= params.fromVersion) {
    throw new CredentialVaultError("SECRET_INVALID", "Rotation must move the key version forward.");
  }
  return sealSecret({ secret: plaintext, businessId: params.businessId, name: params.name, keyVersion: nextVersion, env });
}

/**
 * Constant-time comparison for a credential presented back to the platform (for example a
 * webhook secret). Never compare secrets with `===`.
 */
export function secretsMatch(a: string, b: string): boolean {
  const left = Buffer.from(String(a), "utf8");
  const right = Buffer.from(String(b), "utf8");
  if (left.length !== right.length) {
    // Still perform a comparison so the failure is not measurably faster.
    timingSafeEqual(left, left);
    return false;
  }
  return timingSafeEqual(left, right);
}

/**
 * Redact a credential value that appears inside a larger string (an error message, an HTTP
 * response body). Used before anything from a node execution reaches a log or an API reply.
 */
export function redactCredentialFromText(text: string, secret: string): string {
  if (!secret || secret.length < 4) return text;
  return text.split(secret).join("[REDACTED]");
}

/** Generate a key suitable for `AUTOMATION_CREDENTIAL_KEY` (documented, not auto-applied). */
export function generateVaultKey(): string {
  return randomBytes(KEY_BYTES).toString("base64");
}
