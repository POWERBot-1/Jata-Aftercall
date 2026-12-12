/**
 * Authenticated, fail-closed outbound voice call orchestration for Telnyx Call Control.
 *
 * Every outbound dial must pass ALL six gates in order before any provider network call:
 * 1. Global kill switch off (`VOICE_KILL_SWITCH !== "true"`).
 * 2. Provider readiness verified AND explicit outbound switch enabled
 *    (`getVoiceReadiness(env).outbound.canPlaceCalls === true` + `TELNYX_CONNECTION_ID`).
 * 3. Tenant holds an active, unexpired `AI_FRONT_DESK_VOICE` entitlement.
 * 4. Business safety policy passes (not `hardDisabled`, below `concurrencyLimit`, below `dailySpendLimitMinor`).
 * 5. Caller-ID authorization passes (number actively owned by this exact `businessId`, and
 *    in `TELNYX_ALLOWED_CALLER_IDS` when configured — prevents spoofing/cross-tenant abuse).
 * 6. Destination validation passes (strict E.164, non-emergency, non-self-dial, and within
 *    `VOICE_OUTBOUND_ALLOWED_PREFIXES` when configured).
 *
 * Every denial and every accepted dial writes a redacted durable Voice audit record.
 */
import { createHash } from "node:crypto";
import {
  buildMediaStreamUrl,
  getCallControlClient,
  type TelnyxCallControlClient,
} from "@/lib/telnyx/call-control";
import { getVoiceReadiness } from "@/lib/telnyx/voice-readiness";
import { AUDIT_ACTIONS, recordVoiceAuditEvent, type VoiceAuditSink } from "./audit";
import {
  authorizeOutboundCallerId,
  validateOutboundDestination,
} from "./caller-id";
import type { VoiceEventStore } from "./call-events";
import type { VoiceCallRow } from "./types";

export type OutboundCallRequest = {
  businessId: string;
  actorId: string;
  to: string;
  from?: string | null;
  fromDisplayName?: string | null;
  idempotencyKey?: string | null;
  attachMediaStream?: boolean;
  timeoutSeconds?: number;
  maxCallSeconds?: number;
};

export type OutboundCallResult =
  | {
      ok: true;
      httpStatus: 201;
      callControlId: string;
      callSessionId: string | null;
      callLegId: string | null;
      from: string;
      to: string;
      direction: "OUTBOUND";
      state: string;
      deduped: boolean;
      call: VoiceCallRow | null;
    }
  | {
      ok: false;
      httpStatus: 400 | 403 | 409 | 429 | 502 | 503;
      error: string;
      reason: string;
    };

export type OutboundCallDeps = {
  store: VoiceEventStore;
  client?: Pick<TelnyxCallControlClient, "dial"> | null;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  auditSink?: VoiceAuditSink;
};

const DEFAULT_MAX_CALL_SECONDS = 600;
const HARD_MAX_CALL_SECONDS = 1800;

export async function placeOutboundVoiceCall(
  input: OutboundCallRequest,
  deps: OutboundCallDeps,
): Promise<OutboundCallResult> {
  const env = deps.env ?? (process.env as Record<string, string | undefined>);
  const now = deps.now?.() ?? new Date();

  const deny = async (
    httpStatus: 400 | 403 | 409 | 429 | 502 | 503,
    error: string,
    reason: string,
    action:
      | typeof AUDIT_ACTIONS.VOICE_OUTBOUND_CALL_DENIED
      | typeof AUDIT_ACTIONS.VOICE_CALLER_ID_REJECTED = AUDIT_ACTIONS.VOICE_OUTBOUND_CALL_DENIED,
    metadata?: Record<string, unknown>,
  ): Promise<OutboundCallResult> => {
    await recordVoiceAuditEvent(
      {
        action,
        actorId: input.actorId,
        businessId: input.businessId,
        direction: "OUTBOUND",
        reason,
        metadata,
      },
      deps.auditSink,
    );
    return { ok: false, httpStatus, error, reason };
  };

  // Gate 1: Global kill switch.
  if (env.VOICE_KILL_SWITCH === "true") {
    return deny(503, "VOICE_UNAVAILABLE", "GLOBAL_KILL_SWITCH");
  }

  // Gate 2: Provider readiness + explicit outbound enablement + connection ID.
  const readiness = getVoiceReadiness(env as any);
  if (!readiness.canReceiveCalls) {
    return deny(503, "VOICE_UNAVAILABLE", "READINESS_GATED", AUDIT_ACTIONS.VOICE_OUTBOUND_CALL_DENIED, {
      state: readiness.state,
      missing: readiness.missingConfiguration,
    });
  }
  if (!readiness.outbound.enabled) {
    return deny(503, "VOICE_OUTBOUND_DISABLED", "OUTBOUND_DISABLED");
  }
  const connectionId = env.TELNYX_CONNECTION_ID?.trim();
  if (!connectionId) {
    return deny(503, "VOICE_UNAVAILABLE", "CONNECTION_UNCONFIGURED");
  }

  // Gate 3: Active commercial entitlement.
  const entitled = await deps.store.hasActiveVoiceEntitlement(input.businessId);
  if (!entitled) {
    return deny(403, "VOICE_NOT_ENTITLED", "NOT_ENTITLED");
  }

  // Gate 4: Business policy (kill switch, concurrency cap, daily spend cap).
  const policy = await deps.store.findBusinessPolicy(input.businessId);
  if (policy?.hardDisabled) {
    return deny(403, "VOICE_BUSINESS_DISABLED", "BUSINESS_DISABLED");
  }

  const globalConcurrency = Number(env.VOICE_CONCURRENT_CALLS_LIMIT ?? 2);
  const concurrencyLimit =
    policy?.concurrencyLimit ?? (Number.isFinite(globalConcurrency) && globalConcurrency > 0 ? globalConcurrency : 2);
  const activeCalls = await deps.store.countActiveCalls(input.businessId);
  if (activeCalls >= concurrencyLimit) {
    return deny(429, "VOICE_CONCURRENCY_LIMIT", "CONCURRENCY_LIMIT", AUDIT_ACTIONS.VOICE_OUTBOUND_CALL_DENIED, {
      activeCalls,
      concurrencyLimit,
    });
  }

  const spendLimit = policy?.dailySpendLimitMinor ?? parseOptionalNumber(env.VOICE_DAILY_SPEND_LIMIT_MINOR);
  if (spendLimit !== null) {
    const todaysSpend = await deps.store.todaysSpendMinor(input.businessId, now);
    if (todaysSpend >= spendLimit) {
      return deny(429, "VOICE_SPEND_LIMIT", "SPEND_LIMIT", AUDIT_ACTIONS.VOICE_OUTBOUND_CALL_DENIED, {
        todaysSpend,
        spendLimit,
      });
    }
  }

  // Gate 5: Tenant-scoped caller-ID authorization (anti-spoofing / cross-tenant guard).
  const callerAuth = await authorizeOutboundCallerId({
    store: deps.store,
    businessId: input.businessId,
    requestedFrom: input.from,
    env,
  });
  if (callerAuth.authorized === false) {
    const status =
      callerAuth.reason === "INVALID_CALLER_ID"
        ? 400
        : callerAuth.reason === "NO_AUTHORIZED_CALLER_ID"
          ? 409
          : 403;
    return deny(
      status,
      "VOICE_CALLER_ID_UNAUTHORIZED",
      callerAuth.reason,
      AUDIT_ACTIONS.VOICE_CALLER_ID_REJECTED,
      { requestedCallerId: callerAuth.requestedCallerId },
    );
  }

  // Gate 6: Destination validation (strict E.164, no emergency numbers, no self-dial, prefix allowlist).
  const destinationCheck = validateOutboundDestination({
    to: input.to,
    from: callerAuth.callerId,
    env,
  });
  if (destinationCheck.valid === false) {
    const status =
      destinationCheck.reason === "EMERGENCY_NUMBER_PROHIBITED" ||
      destinationCheck.reason === "DESTINATION_PREFIX_NOT_ALLOWED"
        ? 403
        : 400;
    return deny(
      status,
      "VOICE_INVALID_DESTINATION",
      destinationCheck.reason,
      AUDIT_ACTIONS.VOICE_OUTBOUND_CALL_DENIED,
      { requestedDestination: destinationCheck.requestedDestination },
    );
  }

  // Gate 7: Provider client availability.
  const client = deps.client !== undefined ? deps.client : getCallControlClient(env);
  if (!client) {
    return deny(503, "VOICE_UNAVAILABLE", "NO_CLIENT");
  }

  // Compute carrier-enforced call time limit (protects prepaid credit from runaway calls).
  const envDefaultMax = parseOptionalNumber(env.VOICE_DEFAULT_MAX_CALL_SECONDS) ?? DEFAULT_MAX_CALL_SECONDS;
  const policyMax = policy?.maxCallSeconds ?? envDefaultMax;
  const requestedMax =
    typeof input.maxCallSeconds === "number" && Number.isFinite(input.maxCallSeconds) && input.maxCallSeconds >= 30
      ? input.maxCallSeconds
      : policyMax;
  const timeLimitSecs = Math.max(30, Math.min(requestedMax, policyMax, HARD_MAX_CALL_SECONDS));

  const dedupeKey = buildOutboundDedupeKey({
    businessId: input.businessId,
    from: callerAuth.callerId,
    to: destinationCheck.destination,
    idempotencyKey: input.idempotencyKey,
    now,
  });

  // Optional media stream handshake verification (fail closed if requested without token).
  let streamUrl: string | undefined;
  if (input.attachMediaStream) {
    const streamBase = env.VOICE_MEDIA_STREAM_URL?.trim();
    if (!streamBase) {
      return deny(503, "VOICE_UNAVAILABLE", "MEDIA_STREAM_UNCONFIGURED");
    }
    const signedUrl = buildMediaStreamUrl(streamBase, dedupeKey, env.VOICE_MEDIA_STREAM_TOKEN);
    if (!signedUrl) {
      return deny(503, "VOICE_UNAVAILABLE", "MEDIA_AUTH_UNCONFIGURED");
    }
    streamUrl = signedUrl;
  }

  const clientState = Buffer.from(
    JSON.stringify({
      businessId: input.businessId,
      direction: "OUTBOUND",
      initiatedBy: input.actorId,
    }),
    "utf8",
  ).toString("base64");

  const dialOutcome = await client.dial(deps.store, {
    connectionId,
    from: callerAuth.callerId,
    to: destinationCheck.destination,
    fromDisplayName: input.fromDisplayName ?? undefined,
    dedupeKey,
    timeoutSecs: input.timeoutSeconds ?? 30,
    timeLimitSecs,
    clientState,
    streamUrl,
  });

  if (dialOutcome.outcome !== "SUCCEEDED") {
    const httpStatus = dialOutcome.outcome === "UNCERTAIN" ? 503 : 502;
    const reason = dialOutcome.outcome === "UNCERTAIN" ? "DIAL_UNCERTAIN" : "DIAL_FAILED";
    return deny(httpStatus, "VOICE_DIAL_FAILED", reason, AUDIT_ACTIONS.VOICE_OUTBOUND_CALL_DENIED, {
      providerStatus: dialOutcome.status,
      providerError: dialOutcome.error,
    });
  }

  const callControlId = dialOutcome.callControlId ?? `outbound:${dedupeKey}`;
  const call = await deps.store
    .createCall({
      callControlId,
      callSessionId: dialOutcome.callSessionId,
      businessId: input.businessId,
      direction: "OUTBOUND",
      callerNumber: callerAuth.callerId,
      calledNumber: destinationCheck.destination,
      state: "INITIATED",
    })
    .catch(() => null);

  await recordVoiceAuditEvent(
    {
      action: AUDIT_ACTIONS.VOICE_OUTBOUND_CALL_INITIATED,
      actorId: input.actorId,
      businessId: input.businessId,
      callControlId,
      direction: "OUTBOUND",
      reason: dialOutcome.deduped ? "DEDUPED" : "OK",
      metadata: {
        from: callerAuth.callerId,
        to: destinationCheck.destination,
        timeLimitSecs,
        mediaStreamAttached: Boolean(streamUrl),
      },
    },
    deps.auditSink,
  );

  return {
    ok: true,
    httpStatus: 201,
    callControlId,
    callSessionId: dialOutcome.callSessionId,
    callLegId: dialOutcome.callLegId,
    from: callerAuth.callerId,
    to: destinationCheck.destination,
    direction: "OUTBOUND",
    state: call?.state ?? "INITIATED",
    deduped: dialOutcome.deduped,
    call,
  };
}

function buildOutboundDedupeKey(params: {
  businessId: string;
  from: string;
  to: string;
  idempotencyKey?: string | null;
  now: Date;
}): string {
  const supplied = params.idempotencyKey?.trim();
  if (supplied) {
    const digest = createHash("sha256")
      .update(`${params.businessId}:${params.from}:${params.to}:${supplied}`)
      .digest("hex")
      .slice(0, 32);
    return `dial:${params.businessId}:${digest}`;
  }
  // Bucket to 5-second windows when caller omitted an explicit idempotency key so
  // rapid double-clicks cannot spawn duplicate calls.
  const bucket = Math.floor(params.now.getTime() / 5000);
  const digest = createHash("sha256")
    .update(`${params.businessId}:${params.from}:${params.to}:${bucket}`)
    .digest("hex")
    .slice(0, 32);
  return `dial:${params.businessId}:${digest}`;
}

function parseOptionalNumber(raw: string | undefined): number | null {
  if (!raw || raw.trim() === "") return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}
