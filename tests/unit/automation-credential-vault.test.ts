/**
 * Automation credential vault — security properties.
 *
 * These tests exercise the real AES-256-GCM implementation. They deliberately attempt the
 * attacks the vault is supposed to defeat: cross-tenant decryption, ciphertext tampering,
 * envelope forgery, key confusion and secret leakage through hints/prompts.
 */
import { describe, expect, it } from "vitest";
import {
  CREDENTIAL_KEY_ENV,
  CredentialVaultError,
  fingerprintOf,
  generateVaultKey,
  isVaultConfigured,
  openSecret,
  redactCredentialFromText,
  redactedHintOf,
  resolveVaultKey,
  rotateSecret,
  sealSecret,
  secretsMatch,
} from "@/lib/automation/credentialVault";

const BUSINESS_A = "cmtenantA0000000000000000";
const BUSINESS_B = "cmtenantB0000000000000000";

function envWithKey(key = generateVaultKey()): NodeJS.ProcessEnv {
  return { [CREDENTIAL_KEY_ENV]: key } as unknown as NodeJS.ProcessEnv;
}

function expectVaultError(fn: () => unknown, code: CredentialVaultError["code"]) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(CredentialVaultError);
    expect((error as CredentialVaultError).code).toBe(code);
    return;
  }
  throw new Error(`expected CredentialVaultError ${code}`);
}

describe("key handling", () => {
  it("fails closed when the key is missing", () => {
    expect(isVaultConfigured({} as NodeJS.ProcessEnv)).toBe(false);
    expect(resolveVaultKey({} as NodeJS.ProcessEnv)).toBeNull();
    expectVaultError(
      () => sealSecret({ secret: "s3cret", businessId: BUSINESS_A, name: "hook", env: {} as NodeJS.ProcessEnv }),
      "VAULT_KEY_MISSING",
    );
  });

  it("rejects a key that is not exactly 32 bytes", () => {
    const short = { [CREDENTIAL_KEY_ENV]: Buffer.from("too-short").toString("base64") } as unknown as NodeJS.ProcessEnv;
    expect(resolveVaultKey(short)).toBeNull();
    expectVaultError(
      () => sealSecret({ secret: "s3cret", businessId: BUSINESS_A, name: "hook", env: short }),
      "VAULT_KEY_INVALID",
    );
  });

  it("generates 32-byte base64 keys", () => {
    const key = generateVaultKey();
    expect(Buffer.from(key, "base64")).toHaveLength(32);
    expect(generateVaultKey()).not.toBe(key);
  });
});

describe("seal / open", () => {
  it("round-trips a secret", () => {
    const env = envWithKey();
    const sealed = sealSecret({ secret: "sk_live_abc123", businessId: BUSINESS_A, name: "payment_gateway", env });
    expect(openSecret({ sealedSecret: sealed.sealedSecret, businessId: BUSINESS_A, name: "payment_gateway", env })).toBe(
      "sk_live_abc123",
    );
    expect(sealed.keyVersion).toBe(1);
  });

  it("never emits the plaintext into the stored envelope or the hint", () => {
    const env = envWithKey();
    const sealed = sealSecret({ secret: "super-secret-value-9876", businessId: BUSINESS_A, name: "hook", env });
    expect(sealed.sealedSecret).not.toContain("super-secret-value");
    expect(sealed.sealedSecret).not.toContain("9876");
    expect(sealed.redactedHint).toBe("••••9876");
  });

  it("refuses to decrypt another tenant's ciphertext", () => {
    const env = envWithKey();
    const sealed = sealSecret({ secret: "sk_live_abc123", businessId: BUSINESS_A, name: "payment_gateway", env });
    expectVaultError(
      () => openSecret({ sealedSecret: sealed.sealedSecret, businessId: BUSINESS_B, name: "payment_gateway", env }),
      "DECRYPT_FAILED",
    );
  });

  it("refuses to decrypt under a different credential name", () => {
    const env = envWithKey();
    const sealed = sealSecret({ secret: "sk_live_abc123", businessId: BUSINESS_A, name: "alpha", env });
    expectVaultError(
      () => openSecret({ sealedSecret: sealed.sealedSecret, businessId: BUSINESS_A, name: "beta", env }),
      "DECRYPT_FAILED",
    );
  });

  it("refuses to decrypt with a different key", () => {
    const sealed = sealSecret({ secret: "sk_live_abc123", businessId: BUSINESS_A, name: "hook", env: envWithKey() });
    expectVaultError(
      () => openSecret({ sealedSecret: sealed.sealedSecret, businessId: BUSINESS_A, name: "hook", env: envWithKey() }),
      "DECRYPT_FAILED",
    );
  });

  it("rejects a tampered ciphertext or tag", () => {
    const env = envWithKey();
    const sealed = sealSecret({ secret: "sk_live_abc123", businessId: BUSINESS_A, name: "hook", env });
    const parts = sealed.sealedSecret.split(".");
    const flippedCiphertext = [...parts];
    const raw = Buffer.from(parts[3], "base64");
    raw[0] ^= 0xff;
    flippedCiphertext[3] = raw.toString("base64");
    expectVaultError(
      () => openSecret({ sealedSecret: flippedCiphertext.join("."), businessId: BUSINESS_A, name: "hook", env }),
      "DECRYPT_FAILED",
    );

    const flippedTag = [...parts];
    const tag = Buffer.from(parts[4], "base64");
    tag[0] ^= 0xff;
    flippedTag[4] = tag.toString("base64");
    expectVaultError(
      () => openSecret({ sealedSecret: flippedTag.join("."), businessId: BUSINESS_A, name: "hook", env }),
      "DECRYPT_FAILED",
    );
  });

  it("rejects a forged or malformed envelope", () => {
    const env = envWithKey();
    expectVaultError(
      () => openSecret({ sealedSecret: "v2.1.aaaa.bbbb.cccc", businessId: BUSINESS_A, name: "hook", env }),
      "CIPHERTEXT_INVALID",
    );
    expectVaultError(
      () => openSecret({ sealedSecret: "garbage", businessId: BUSINESS_A, name: "hook", env }),
      "CIPHERTEXT_INVALID",
    );
    expectVaultError(
      () => openSecret({ sealedSecret: "v1.0.aaaa.bbbb.cccc", businessId: BUSINESS_A, name: "hook", env }),
      "CIPHERTEXT_INVALID",
    );
  });

  it("refuses empty and oversized secrets", () => {
    const env = envWithKey();
    expectVaultError(() => sealSecret({ secret: "   ", businessId: BUSINESS_A, name: "hook", env }), "SECRET_INVALID");
    expectVaultError(
      () => sealSecret({ secret: "x".repeat(8 * 1024 + 1), businessId: BUSINESS_A, name: "hook", env }),
      "SECRET_TOO_LARGE",
    );
  });

  it("produces a different ciphertext for the same secret twice (random IV)", () => {
    const env = envWithKey();
    const a = sealSecret({ secret: "same-secret", businessId: BUSINESS_A, name: "hook", env });
    const b = sealSecret({ secret: "same-secret", businessId: BUSINESS_A, name: "hook", env });
    expect(a.sealedSecret).not.toBe(b.sealedSecret);
    expect(openSecret({ sealedSecret: a.sealedSecret, businessId: BUSINESS_A, name: "hook", env })).toBe("same-secret");
    expect(openSecret({ sealedSecret: b.sealedSecret, businessId: BUSINESS_A, name: "hook", env })).toBe("same-secret");
  });
});

describe("rotation", () => {
  it("re-seals under the next key version and keeps the plaintext", () => {
    const env = envWithKey();
    const sealed = sealSecret({ secret: "rotate-me", businessId: BUSINESS_A, name: "hook", env, keyVersion: 3 });
    const rotated = rotateSecret({
      sealedSecret: sealed.sealedSecret,
      businessId: BUSINESS_A,
      name: "hook",
      fromVersion: 3,
      env,
    });
    expect(rotated.keyVersion).toBe(4);
    expect(rotated.sealedSecret).not.toBe(sealed.sealedSecret);
    expect(openSecret({ sealedSecret: rotated.sealedSecret, businessId: BUSINESS_A, name: "hook", env })).toBe("rotate-me");
  });

  it("refuses a backwards rotation", () => {
    const env = envWithKey();
    const sealed = sealSecret({ secret: "rotate-me", businessId: BUSINESS_A, name: "hook", env, keyVersion: 5 });
    expectVaultError(
      () =>
        rotateSecret({
          sealedSecret: sealed.sealedSecret,
          businessId: BUSINESS_A,
          name: "hook",
          fromVersion: 5,
          toVersion: 4,
          env,
        }),
      "SECRET_INVALID",
    );
  });

  it("refuses to rotate a ciphertext belonging to another tenant", () => {
    const env = envWithKey();
    const sealed = sealSecret({ secret: "not-yours", businessId: BUSINESS_A, name: "hook", env });
    expectVaultError(
      () =>
        rotateSecret({
          sealedSecret: sealed.sealedSecret,
          businessId: BUSINESS_B,
          name: "hook",
          fromVersion: 1,
          env,
        }),
      "DECRYPT_FAILED",
    );
  });
});

describe("leak prevention", () => {
  it("redacts a known secret out of log text", () => {
    const text = "call failed: Authorization: Bearer sk_live_abc123 (retry 2)";
    const redacted = redactCredentialFromText(text, "sk_live_abc123");
    expect(redacted).not.toContain("sk_live_abc123");
    expect(redacted).toContain("[REDACTED]");
  });

  it("leaves text untouched when the secret is absent or blank", () => {
    expect(redactCredentialFromText("nothing here", "sk_live_abc123")).toBe("nothing here");
    expect(redactCredentialFromText("text", "")).toBe("text");
  });

  it("compares secrets in constant time and handles length mismatch safely", () => {
    expect(secretsMatch("abc", "abc")).toBe(true);
    expect(secretsMatch("abc", "abd")).toBe(false);
    expect(secretsMatch("abc", "abcd")).toBe(false);
    expect(secretsMatch("", "")).toBe(true);
  });

  it("uses a short hint rather than the secret for very short secrets", () => {
    expect(redactedHintOf("abc")).toBe("••••");
    expect(redactedHintOf("abcdef")).toBe("••••cdef");
  });

  it("fingerprints are stable and do not reveal the secret", () => {
    const fingerprint = fingerprintOf("sk_live_abc123");
    expect(fingerprint).toBe(fingerprintOf("sk_live_abc123"));
    expect(fingerprint).not.toBe(fingerprintOf("sk_live_abc124"));
    expect(fingerprint).not.toContain("sk_live");
    expect(fingerprint).toHaveLength(16);
  });
});
