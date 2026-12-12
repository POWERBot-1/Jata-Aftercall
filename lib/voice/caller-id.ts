/**
 * Tenant-scoped caller-ID authorization and outbound destination safety for Telnyx Voice.
 *
 * Security invariants (fail-closed):
 * 1. A tenant may ONLY place outbound calls using an active Telnyx DID durably assigned to
 *    that exact `businessId` in `VoiceInboundNumber`. Cross-tenant or unowned caller IDs are
 *    rejected outright to prevent caller-ID spoofing and cross-tenant billing abuse.
 * 2. When `TELNYX_ALLOWED_CALLER_IDS` is configured, the resolved caller ID must ALSO appear
 *    in the platform-verified Telnyx DID allowlist (defense in depth).
 * 3. Emergency shortcodes/numbers are strictly prohibited on Telnyx Call Control API calls.
 * 4. Optional `VOICE_OUTBOUND_ALLOWED_PREFIXES` (e.g. `+254`) restricts outbound destinations
 *    to approved geographies so pilot credit cannot be drained by unintended international calls.
 */
import type { VoiceEventStore } from "./call-events";

export type CallerIdAuthEnv = Partial<
  Record<"TELNYX_ALLOWED_CALLER_IDS" | "VOICE_OUTBOUND_ALLOWED_PREFIXES", string>
>;

export type CallerIdAuthFailureReason =
  | "INVALID_CALLER_ID"
  | "NO_AUTHORIZED_CALLER_ID"
  | "CROSS_TENANT_CALLER_ID"
  | "CALLER_ID_NOT_OWNED"
  | "CALLER_ID_NOT_ALLOWLISTED";

export type CallerIdAuthResult =
  | { authorized: true; callerId: string; businessId: string }
  | { authorized: false; reason: CallerIdAuthFailureReason; requestedCallerId: string | null };

export type DestinationValidationFailureReason =
  | "INVALID_DESTINATION"
  | "EMERGENCY_NUMBER_PROHIBITED"
  | "SELF_DIAL_PROHIBITED"
  | "DESTINATION_PREFIX_NOT_ALLOWED";

export type DestinationValidationResult =
  | { valid: true; destination: string }
  | { valid: false; reason: DestinationValidationFailureReason; requestedDestination: string | null };

const EMERGENCY_CORE_NUMBERS = new Set([
  "000",
  "110",
  "112",
  "118",
  "119",
  "190",
  "911",
  "995",
  "997",
  "999",
]);

/**
 * Strict E.164 normalization for caller IDs and outbound destinations.
 * Accepts Kenyan local format (`07XXXXXXXX` / `01XXXXXXXX`), `254XXXXXXXXX`, or standard
 * international E.164 (`+[1-9][0-9]{6,14}`). Rejects SIP URIs, letters, shortcodes, and
 * malformed strings.
 */
export function normalizeStrictE164(input: string | null | undefined): string | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  // Reject letters or URI/control characters (no SIP injection or header smuggling).
  if (/[^0-9+\s\-().]/.test(trimmed)) return null;

  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return null;

  if (hasPlus) {
    if (!/^[1-9]\d{6,14}$/.test(digits)) return null;
    return `+${digits}`;
  }

  // Kenyan local mobile/fixed (07... or 01..., 10 digits) -> +254...
  if (/^0[17]\d{8}$/.test(digits)) {
    return `+254${digits.slice(1)}`;
  }

  // Kenyan national without leading plus (254 + 9 digits)
  if (/^254\d{9}$/.test(digits)) {
    return `+${digits}`;
  }

  return null;
}

/** Detect emergency shortcodes or country-prefixed emergency numbers (e.g. 999, 112, 911, +254999). */
export function isEmergencyNumber(input: string | null | undefined): boolean {
  if (typeof input !== "string") return false;
  const digits = input.replace(/\D/g, "");
  if (!digits) return false;
  if (EMERGENCY_CORE_NUMBERS.has(digits)) return true;
  if (digits.startsWith("254") && EMERGENCY_CORE_NUMBERS.has(digits.slice(3))) return true;
  if (digits.startsWith("0") && EMERGENCY_CORE_NUMBERS.has(digits.slice(1))) return true;
  return false;
}

/** Parse comma/whitespace-separated E.164 numbers from `TELNYX_ALLOWED_CALLER_IDS`. */
export function parseAllowedCallerIds(raw: string | undefined): Set<string> {
  const result = new Set<string>();
  if (!raw?.trim()) return result;
  for (const part of raw.split(/[\s,;]+/)) {
    const normalized = normalizeStrictE164(part);
    if (normalized) result.add(normalized);
  }
  return result;
}

/** Parse comma/whitespace-separated E.164 prefixes (e.g. `+254,+255`) from `VOICE_OUTBOUND_ALLOWED_PREFIXES`. */
export function parseAllowedPrefixes(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  const prefixes: string[] = [];
  for (const part of raw.split(/[\s,;]+/)) {
    const cleaned = part.trim();
    if (/^\+[1-9]\d{0,5}$/.test(cleaned)) {
      prefixes.push(cleaned);
    }
  }
  return [...new Set(prefixes)];
}

/**
 * Authorize an outbound caller ID for a specific tenant.
 *
 * Fail-closed rules:
 * - Only active `VoiceInboundNumber` rows bound to `businessId` are eligible.
 * - If `requestedFrom` belongs to a different tenant, fail with `CROSS_TENANT_CALLER_ID`.
 * - If `TELNYX_ALLOWED_CALLER_IDS` is non-empty, the resolved number must also appear in it.
 * - If `requestedFrom` is omitted, deterministically select the tenant's first eligible DID.
 */
export async function authorizeOutboundCallerId(params: {
  store: Pick<VoiceEventStore, "findActiveInboundNumbers">;
  businessId: string;
  requestedFrom?: string | null;
  env?: CallerIdAuthEnv;
}): Promise<CallerIdAuthResult> {
  const env = params.env ?? (process.env as CallerIdAuthEnv);
  const rawAllowlist = env.TELNYX_ALLOWED_CALLER_IDS?.trim() ?? "";
  const platformAllowlist = parseAllowedCallerIds(rawAllowlist);
  const enforcePlatformAllowlist = rawAllowlist.length > 0;

  const activeRows = await params.store.findActiveInboundNumbers();
  const normalizedRows = activeRows
    .map((row) => ({
      businessId: row.businessId,
      e164: normalizeStrictE164(row.e164),
    }))
    .filter((row): row is { businessId: string; e164: string } => row.e164 !== null);

  // Detect ambiguous canonical ownership across tenants (fail closed on duplicate DIDs).
  const ownersByNumber = new Map<string, Set<string>>();
  for (const row of normalizedRows) {
    const owners = ownersByNumber.get(row.e164) ?? new Set<string>();
    owners.add(row.businessId);
    ownersByNumber.set(row.e164, owners);
  }

  const tenantOwnedNumbers = normalizedRows
    .filter((row) => row.businessId === params.businessId)
    .filter((row) => (ownersByNumber.get(row.e164)?.size ?? 0) === 1)
    .map((row) => row.e164);

  if (params.requestedFrom !== undefined && params.requestedFrom !== null && params.requestedFrom.trim() !== "") {
    const canonicalRequested = normalizeStrictE164(params.requestedFrom);
    if (!canonicalRequested) {
      return {
        authorized: false,
        reason: "INVALID_CALLER_ID",
        requestedCallerId: params.requestedFrom,
      };
    }

    const owners = ownersByNumber.get(canonicalRequested);
    if (owners && [...owners].some((owner) => owner !== params.businessId)) {
      return {
        authorized: false,
        reason: "CROSS_TENANT_CALLER_ID",
        requestedCallerId: canonicalRequested,
      };
    }

    if (!tenantOwnedNumbers.includes(canonicalRequested)) {
      return {
        authorized: false,
        reason: "CALLER_ID_NOT_OWNED",
        requestedCallerId: canonicalRequested,
      };
    }

    if (enforcePlatformAllowlist && !platformAllowlist.has(canonicalRequested)) {
      return {
        authorized: false,
        reason: "CALLER_ID_NOT_ALLOWLISTED",
        requestedCallerId: canonicalRequested,
      };
    }

    return {
      authorized: true,
      callerId: canonicalRequested,
      businessId: params.businessId,
    };
  }

  // No explicit caller ID requested: choose the tenant's first active authorized number.
  if (tenantOwnedNumbers.length === 0) {
    return {
      authorized: false,
      reason: "NO_AUTHORIZED_CALLER_ID",
      requestedCallerId: null,
    };
  }

  if (enforcePlatformAllowlist) {
    const allowlisted = tenantOwnedNumbers.find((num) => platformAllowlist.has(num));
    if (!allowlisted) {
      return {
        authorized: false,
        reason: "CALLER_ID_NOT_ALLOWLISTED",
        requestedCallerId: tenantOwnedNumbers[0],
      };
    }
    return {
      authorized: true,
      callerId: allowlisted,
      businessId: params.businessId,
    };
  }

  return {
    authorized: true,
    callerId: tenantOwnedNumbers[0],
    businessId: params.businessId,
  };
}

/**
 * Validate an outbound call destination or human-handoff transfer target.
 */
export function validateOutboundDestination(params: {
  to: string | null | undefined;
  from?: string | null;
  env?: CallerIdAuthEnv;
}): DestinationValidationResult {
  const rawTo = params.to ?? null;
  if (isEmergencyNumber(rawTo)) {
    return { valid: false, reason: "EMERGENCY_NUMBER_PROHIBITED", requestedDestination: rawTo };
  }

  const canonicalTo = normalizeStrictE164(rawTo);
  if (!canonicalTo) {
    return { valid: false, reason: "INVALID_DESTINATION", requestedDestination: rawTo };
  }

  if (isEmergencyNumber(canonicalTo)) {
    return { valid: false, reason: "EMERGENCY_NUMBER_PROHIBITED", requestedDestination: canonicalTo };
  }

  const canonicalFrom = params.from ? normalizeStrictE164(params.from) : null;
  if (canonicalFrom && canonicalTo === canonicalFrom) {
    return { valid: false, reason: "SELF_DIAL_PROHIBITED", requestedDestination: canonicalTo };
  }

  const env = params.env ?? (process.env as CallerIdAuthEnv);
  const rawPrefixes = env.VOICE_OUTBOUND_ALLOWED_PREFIXES?.trim() ?? "";
  if (rawPrefixes.length > 0) {
    const allowedPrefixes = parseAllowedPrefixes(rawPrefixes);
    if (allowedPrefixes.length === 0 || !allowedPrefixes.some((prefix) => canonicalTo.startsWith(prefix))) {
      return {
        valid: false,
        reason: "DESTINATION_PREFIX_NOT_ALLOWED",
        requestedDestination: canonicalTo,
      };
    }
  }

  return { valid: true, destination: canonicalTo };
}
