import {
  DocumentReference,
  FieldValue,
  Firestore,
  Timestamp,
} from "firebase-admin/firestore";
import * as logger from "firebase-functions/logger";

export type EmailProvider = "cloudflare" | "log" | "disabled";

export type EmailAddressObject = {
  address: string;
  name?: string;
};

export type EmailAddressConfig = string | EmailAddressObject;

export type CloudflareEmailConfig = {
  account_id: string;
  api_token: string;
};

export type EmailConfig = {
  provider?: EmailProvider;
  default_from?: EmailAddressConfig;
  cloudflare?: CloudflareEmailConfig;
  redirect_to?: string | string[];
  subject_prefix?: string;
};

export type ResolvedEmailConfig = {
  provider: EmailProvider;
  default_from?: EmailAddressConfig;
  cloudflare?: CloudflareEmailConfig;
  redirect_to?: string[];
  subject_prefix?: string;
};

export type MailMessage = {
  subject: string;
  text?: string;
  html?: string;
  messageId?: string;
};

export type MailDeliveryStatus =
  | "PROCESSING"
  | "SUCCESS"
  | "LOGGED"
  | "DISABLED"
  | "RETRY"
  | "ERROR";

export type MailDeliveryState = {
  state: MailDeliveryStatus;
  attempts: number;
  provider?: EmailProvider;
  messageId?: string;
  delivered?: string[];
  queued?: string[];
  permanentBounces?: string[];
  suppressedRecipients?: string[];
  error?: string;
  updatedAt?: unknown;
};

export type MailDocument = {
  bandId?: string;
  threadKey?: string;
  followUp?: boolean;
  from: EmailAddressConfig | null;
  to: string[] | string;
  cc?: string[] | string;
  bcc?: string[] | string;
  replyTo?: EmailAddressConfig;
  headers?: Record<string, string>;
  message: MailMessage;
  delivery?: MailDeliveryState;
};

export type MailThreadDoc = {
  rootMessageId: string;
  lastMessageId: string;
  references: string[];
  updatedAt?: unknown;
};

export type CloudflareSendPayload = {
  from: EmailAddressConfig;
  to: string[];
  cc?: string[];
  bcc?: string[];
  replyTo?: EmailAddressConfig;
  subject: string;
  text?: string;
  html?: string;
  headers?: Record<string, string>;
};

export type CloudflareSendResult = {
  messageId?: string;
  delivered: string[];
  queued: string[];
  permanentBounces: string[];
  suppressedRecipients: string[];
};

export const MAX_SEND_ATTEMPTS = 5;
export const MAX_RECIPIENTS_PER_EMAIL = 50;
export const MAX_THREAD_REFERENCES = 20;
const STALE_PROCESSING_MS = 5 * 60 * 1000;

const CLOUDFLARE_API_BASE = "https://api.cloudflare.com/client/v4";

const DISALLOWED_HEADERS = new Set([
  // Platform-controlled headers rejected by Cloudflare Email Service
  "date",
  "message-id",
  "mime-version",
  "content-type",
  "content-transfer-encoding",
  "dkim-signature",
  "return-path",
  "received",
  "feedback-id",
  "tls-required",
  "tls-report-domain",
  "tls-report-submitter",
  "cfbl-address",
  "cfbl-feedback-id",
  // First-class API fields rejected in custom headers object
  "from",
  "to",
  "cc",
  "bcc",
  "subject",
  "reply-to",
]);

export class MailSendError extends Error {
  public readonly retryable: boolean;
  public readonly status?: number;
  public readonly code?: number;

  constructor(
    message: string,
    options: { retryable: boolean; status?: number; code?: number }
  ) {
    super(message);
    this.name = "MailSendError";
    this.retryable = options.retryable;
    this.status = options.status;
    this.code = options.code;
  }
}

/**
 * Normalizes a string or object email address into the shape accepted by
 * Cloudflare's Email Sending REST API (`string` or `{ address, name? }`).
 * Parses RFC 5322 `"Display Name <user@domain>"` strings automatically.
 */
export function parseEmailAddress(
  input: EmailAddressConfig | null | undefined
): EmailAddressConfig | null {
  if (!input) {
    return null;
  }

  if (typeof input === "object") {
    const address = input.address?.trim();
    if (!address) {
      return null;
    }
    const name = input.name?.trim();
    return name ? { address, name } : address;
  }

  const trimmed = input.trim();
  if (!trimmed) {
    return null;
  }

  const namedMatch = trimmed.match(/^(.*?)\s*<([^<>@\s]+@[^<>@\s]+)>$/);
  if (namedMatch) {
    const rawName = namedMatch[1]
      .trim()
      .replace(/^"(.*)"$/, "$1")
      .trim();
    const address = namedMatch[2].trim();
    return rawName ? { address, name: rawName } : address;
  }

  return trimmed;
}

/**
 * Normalizes a single email address or list of addresses into a deduplicated array.
 */
export function normalizeRecipientList(
  input: string | string[] | undefined | null
): string[] {
  if (!input) {
    return [];
  }
  const raw = Array.isArray(input) ? input : [input];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(trimmed);
    }
  }
  return result;
}

/**
 * Strips Cloudflare platform-controlled headers, first-class field headers,
 * and empty values so Cloudflare's header allowlist never rejects the request.
 */
export function sanitizeHeaders(
  headers?: Record<string, string>
): Record<string, string> {
  if (!headers) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const name = key.trim();
    if (!name || typeof value !== "string") continue;
    const lower = name.toLowerCase();
    if (DISALLOWED_HEADERS.has(lower) || lower.startsWith("arc-")) {
      continue;
    }
    const trimmedVal = value.trim();
    if (!trimmedVal) continue;
    result[name] = trimmedVal;
  }
  return result;
}

/**
 * Splits a recipient list into batches not exceeding Cloudflare's recipient limit.
 */
export function chunkRecipients(
  recipients: string[],
  maxPerBatch: number = MAX_RECIPIENTS_PER_EMAIL
): string[][] {
  if (recipients.length === 0) {
    return [];
  }
  const size = Math.max(1, maxPerBatch);
  const batches: string[][] = [];
  for (let i = 0; i < recipients.length; i += size) {
    batches.push(recipients.slice(i, i + size));
  }
  return batches;
}

/**
 * Determines whether a Cloudflare REST API HTTP status represents a transient error.
 */
export function isRetryableCloudflareError(status: number): boolean {
  return status === 409 || status === 429 || status >= 500;
}

/**
 * Merges optional per-band email configuration over deployment-level configuration.
 * Deployment-level `provider: "disabled"`, `redirect_to`, and `subject_prefix`
 * always take precedence as deployment-wide safeguards.
 */
export function mergeEmailConfigs(
  deploymentConfig?: EmailConfig,
  bandConfig?: EmailConfig
): ResolvedEmailConfig {
  if (deploymentConfig?.provider === "disabled") {
    return { provider: "disabled" };
  }

  const provider: EmailProvider =
    bandConfig?.provider ?? deploymentConfig?.provider ?? "log";

  const redirectTo = normalizeRecipientList(
    deploymentConfig?.redirect_to ?? bandConfig?.redirect_to
  );

  const subjectPrefix =
    deploymentConfig?.subject_prefix ?? bandConfig?.subject_prefix;

  const defaultFrom =
    bandConfig?.default_from ?? deploymentConfig?.default_from;
  const cloudflare = bandConfig?.cloudflare ?? deploymentConfig?.cloudflare;

  return {
    provider,
    ...(defaultFrom !== undefined ? { default_from: defaultFrom } : {}),
    ...(cloudflare !== undefined ? { cloudflare } : {}),
    ...(redirectTo.length > 0 ? { redirect_to: redirectTo } : {}),
    ...(subjectPrefix ? { subject_prefix: subjectPrefix } : {}),
  };
}

/**
 * Loads effective email configuration by reading `/config/email` and, when
 * `bandId` is present, merging `/bands/{bandId}/admin/email`.
 */
export async function loadEffectiveEmailConfig(
  db: Firestore,
  bandId?: string
): Promise<ResolvedEmailConfig> {
  const deploymentPromise = db.collection("config").doc("email").get();
  const bandPromise = bandId
    ? db.collection("bands").doc(bandId).collection("admin").doc("email").get()
    : Promise.resolve(null);

  const [deploymentSnap, bandSnap] = await Promise.all([
    deploymentPromise,
    bandPromise,
  ]);

  const deploymentConfig = deploymentSnap.exists
    ? (deploymentSnap.data() as EmailConfig)
    : undefined;
  const bandConfig =
    bandSnap && bandSnap.exists ? (bandSnap.data() as EmailConfig) : undefined;

  return mergeEmailConfigs(deploymentConfig, bandConfig);
}

type CloudflareApiResponse = {
  success?: boolean;
  errors?: Array<{ code?: number; message?: string }>;
  result?: {
    message_id?: string;
    delivered?: string[];
    permanent_bounces?: string[];
    queued?: string[];
    suppressed_recipients?: string[];
  } | null;
};

/**
 * Sends an email via Cloudflare Email Service's REST API.
 * Automatically chunks recipient lists exceeding Cloudflare's 50-recipient limit.
 */
export async function sendViaCloudflare(
  cloudflare: CloudflareEmailConfig,
  payload: CloudflareSendPayload,
  fetchImpl: typeof fetch = fetch
): Promise<CloudflareSendResult> {
  const accountId = cloudflare.account_id?.trim();
  const apiToken = cloudflare.api_token?.trim();
  if (!accountId || !apiToken) {
    throw new MailSendError(
      "Cloudflare email config is missing account_id or api_token",
      { retryable: false }
    );
  }

  const parsedFrom = parseEmailAddress(payload.from);
  if (!parsedFrom) {
    throw new MailSendError("Email is missing a valid 'from' address", {
      retryable: false,
    });
  }

  const toList = normalizeRecipientList(payload.to);
  const ccList = normalizeRecipientList(payload.cc);
  const bccList = normalizeRecipientList(payload.bcc);
  if (toList.length === 0 && ccList.length === 0 && bccList.length === 0) {
    throw new MailSendError("Email has no recipients", { retryable: false });
  }

  if (!payload.text && !payload.html) {
    throw new MailSendError("Email must include text or html content", {
      retryable: false,
    });
  }

  const parsedReplyTo = parseEmailAddress(payload.replyTo);
  const sanitizedHeaders = sanitizeHeaders(payload.headers);

  const url = `${CLOUDFLARE_API_BASE}/accounts/${encodeURIComponent(
    accountId
  )}/email/sending/send`;

  const otherRecipientCount = ccList.length + bccList.length;
  const maxToPerBatch = Math.max(
    1,
    MAX_RECIPIENTS_PER_EMAIL - otherRecipientCount
  );
  const toBatches =
    toList.length > 0 ? chunkRecipients(toList, maxToPerBatch) : [[]];

  const aggregated: CloudflareSendResult = {
    delivered: [],
    queued: [],
    permanentBounces: [],
    suppressedRecipients: [],
  };

  for (let i = 0; i < toBatches.length; i++) {
    const batchTo = toBatches[i];
    const body: Record<string, unknown> = {
      from: parsedFrom,
      subject: payload.subject,
    };

    if (batchTo.length === 1) {
      body.to = batchTo[0];
    } else if (batchTo.length > 1) {
      body.to = batchTo;
    }

    if (i === 0 && ccList.length > 0) {
      body.cc = ccList;
    }
    if (i === 0 && bccList.length > 0) {
      body.bcc = bccList;
    }
    if (payload.text) {
      body.text = payload.text;
    }
    if (payload.html) {
      body.html = payload.html;
    }
    if (parsedReplyTo) {
      body.reply_to = parsedReplyTo;
    }
    if (Object.keys(sanitizedHeaders).length > 0) {
      body.headers = sanitizedHeaders;
    }

    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    } catch (err: any) {
      throw new MailSendError(
        `Cloudflare Email API network error: ${err?.message || String(err)}`,
        { retryable: true }
      );
    }

    const rawText = await response.text().catch(() => "");
    let parsed: CloudflareApiResponse | null = null;
    try {
      parsed = rawText ? (JSON.parse(rawText) as CloudflareApiResponse) : null;
    } catch {
      parsed = null;
    }

    if (!response.ok || parsed?.success === false) {
      const firstError = parsed?.errors?.[0];
      const detail =
        firstError?.message ||
        rawText ||
        response.statusText ||
        "Unknown error";
      throw new MailSendError(
        `Cloudflare Email API error (${response.status}): ${detail}`,
        {
          retryable: isRetryableCloudflareError(response.status),
          status: response.status,
          code: firstError?.code,
        }
      );
    }

    const result = parsed?.result;
    if (result) {
      if (!aggregated.messageId && result.message_id) {
        aggregated.messageId = result.message_id;
      }
      if (Array.isArray(result.delivered)) {
        aggregated.delivered.push(...result.delivered);
      }
      if (Array.isArray(result.queued)) {
        aggregated.queued.push(...result.queued);
      }
      if (Array.isArray(result.permanent_bounces)) {
        aggregated.permanentBounces.push(...result.permanent_bounces);
      }
      if (Array.isArray(result.suppressed_recipients)) {
        aggregated.suppressedRecipients.push(...result.suppressed_recipients);
      }
    }
  }

  return aggregated;
}

function threadDocRef(db: Firestore, bandId: string, threadKey: string) {
  return db
    .collection("bands")
    .doc(bandId)
    .collection("mail_threads")
    .doc(threadKey);
}

async function getThreadHeaders(
  db: Firestore,
  bandId: string,
  threadKey: string
): Promise<Record<string, string>> {
  const snap = await threadDocRef(db, bandId, threadKey).get();
  if (!snap.exists) {
    return {};
  }
  const data = snap.data() as MailThreadDoc;
  const replyToId = data.lastMessageId || data.rootMessageId;
  if (!replyToId) {
    return {};
  }
  const refs =
    Array.isArray(data.references) && data.references.length > 0
      ? data.references
      : [replyToId];
  return {
    "In-Reply-To": replyToId,
    References: refs.join(" "),
  };
}

async function recordThreadMessageId(
  db: Firestore,
  bandId: string,
  threadKey: string,
  messageId: string
): Promise<void> {
  const ref = threadDocRef(db, bandId, threadKey);
  const snap = await ref.get();
  if (!snap.exists) {
    await ref.set({
      rootMessageId: messageId,
      lastMessageId: messageId,
      references: [messageId],
      updatedAt: FieldValue.serverTimestamp(),
    });
    return;
  }

  const existing = snap.data() as MailThreadDoc;
  const rootMessageId = existing.rootMessageId || messageId;
  const refs = Array.isArray(existing.references)
    ? [...existing.references]
    : [rootMessageId];
  if (!refs.includes(messageId)) {
    refs.push(messageId);
  }
  const trimmedRefs =
    refs.length > MAX_THREAD_REFERENCES
      ? [refs[0], ...refs.slice(-(MAX_THREAD_REFERENCES - 1))]
      : refs;

  await ref.set({
    rootMessageId,
    lastMessageId: messageId,
    references: trimmedRefs,
    updatedAt: FieldValue.serverTimestamp(),
  });
}

function isStaleProcessing(updatedAt: unknown): boolean {
  if (!updatedAt) {
    return true;
  }
  if (updatedAt instanceof Timestamp) {
    return Date.now() - updatedAt.toMillis() > STALE_PROCESSING_MS;
  }
  if (
    typeof updatedAt === "object" &&
    updatedAt !== null &&
    "toMillis" in updatedAt &&
    typeof (updatedAt as { toMillis: unknown }).toMillis === "function"
  ) {
    return (
      Date.now() - (updatedAt as { toMillis: () => number }).toMillis() >
      STALE_PROCESSING_MS
    );
  }
  return false;
}

/**
 * Processes a single `/mail/{mailId}` outbox document with idempotent state
 * transitions, per-deployment and per-band config resolution, threading, and
 * bounded retry handling.
 */
export async function processMailDocument(
  db: Firestore,
  mailRef: DocumentReference,
  initialData?: MailDocument,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const claim = await db.runTransaction(async (tx) => {
    const snap = await tx.get(mailRef);
    if (!snap.exists) {
      return { proceed: false, attempts: 0, data: initialData };
    }
    const data = snap.data() as MailDocument;
    const existing = data.delivery;
    const state = existing?.state;
    if (
      state === "SUCCESS" ||
      state === "LOGGED" ||
      state === "DISABLED" ||
      state === "ERROR"
    ) {
      return { proceed: false, attempts: existing?.attempts ?? 0, data };
    }
    if (state === "PROCESSING" && !isStaleProcessing(existing?.updatedAt)) {
      return { proceed: false, attempts: existing?.attempts ?? 0, data };
    }

    const attempts = (existing?.attempts ?? 0) + 1;
    tx.set(
      mailRef,
      {
        delivery: {
          state: "PROCESSING",
          attempts,
          updatedAt: FieldValue.serverTimestamp(),
        },
      },
      { merge: true }
    );
    return { proceed: true, attempts, data };
  });

  if (!claim.proceed || !claim.data) {
    return;
  }

  const mail = claim.data;
  const attempts = claim.attempts;
  const mailId = mailRef.id;
  const logCtx = { mailId, bandId: mail.bandId, threadKey: mail.threadKey };

  const config = await loadEffectiveEmailConfig(db, mail.bandId);

  if (config.provider === "disabled") {
    logger.info("Email delivery disabled by configuration", logCtx);
    await mailRef.set(
      {
        delivery: {
          state: "DISABLED",
          attempts,
          provider: "disabled",
          updatedAt: FieldValue.serverTimestamp(),
        },
      },
      { merge: true }
    );
    return;
  }

  const originalTo = normalizeRecipientList(mail.to);
  const originalCc = normalizeRecipientList(mail.cc);
  const originalBcc = normalizeRecipientList(mail.bcc);

  if (
    originalTo.length === 0 &&
    originalCc.length === 0 &&
    originalBcc.length === 0
  ) {
    logger.info("Skipping email with no recipients", logCtx);
    await mailRef.set(
      {
        delivery: {
          state: "DISABLED",
          attempts,
          provider: config.provider,
          error: "No recipients",
          updatedAt: FieldValue.serverTimestamp(),
        },
      },
      { merge: true }
    );
    return;
  }

  const to = config.redirect_to ? config.redirect_to : originalTo;
  const cc = config.redirect_to ? [] : originalCc;
  const bcc = config.redirect_to ? [] : originalBcc;

  const rawSubject = mail.message?.subject ?? "";
  const subject = config.subject_prefix
    ? `${config.subject_prefix}${rawSubject}`
    : rawSubject;

  const resolvedFrom =
    parseEmailAddress(mail.from) ?? parseEmailAddress(config.default_from);

  let threadHeaders: Record<string, string> = {};
  if (mail.followUp && mail.bandId && mail.threadKey) {
    try {
      threadHeaders = await getThreadHeaders(db, mail.bandId, mail.threadKey);
    } catch (err) {
      logger.warn("Failed to load email thread headers", { ...logCtx, err });
    }
  }

  const headers = sanitizeHeaders({
    ...threadHeaders,
    ...mail.headers,
  });

  if (config.provider === "log") {
    logger.info("Email logged (provider=log)", {
      ...logCtx,
      from: resolvedFrom,
      to,
      cc,
      bcc,
      subject,
      headers,
      text: mail.message?.text,
      hasHtml: Boolean(mail.message?.html),
    });
    await mailRef.set(
      {
        delivery: {
          state: "LOGGED",
          attempts,
          provider: "log",
          updatedAt: FieldValue.serverTimestamp(),
        },
      },
      { merge: true }
    );
    return;
  }

  // provider === "cloudflare"
  try {
    if (!config.cloudflare) {
      throw new MailSendError(
        "Cloudflare provider selected but cloudflare credentials are missing",
        { retryable: false }
      );
    }
    if (!resolvedFrom) {
      throw new MailSendError(
        "No 'from' address configured on mail document or email config",
        { retryable: false }
      );
    }

    const result = await sendViaCloudflare(
      config.cloudflare,
      {
        from: resolvedFrom,
        to,
        cc,
        bcc,
        replyTo: mail.replyTo,
        subject,
        text: mail.message?.text,
        html: mail.message?.html,
        headers,
      },
      fetchImpl
    );

    if (result.permanentBounces.length > 0) {
      logger.warn("Email had permanent bounces", {
        ...logCtx,
        permanentBounces: result.permanentBounces,
      });
    }
    if (result.suppressedRecipients.length > 0) {
      logger.warn("Email had suppressed recipients", {
        ...logCtx,
        suppressedRecipients: result.suppressedRecipients,
      });
    }

    if (result.messageId && mail.bandId && mail.threadKey) {
      try {
        await recordThreadMessageId(
          db,
          mail.bandId,
          mail.threadKey,
          result.messageId
        );
      } catch (err) {
        logger.warn("Failed to persist email thread messageId", {
          ...logCtx,
          messageId: result.messageId,
          err,
        });
      }
    }

    logger.info("Email sent via Cloudflare", {
      ...logCtx,
      messageId: result.messageId,
      deliveredCount: result.delivered.length,
      queuedCount: result.queued.length,
    });

    const delivery: MailDeliveryState = {
      state: "SUCCESS",
      attempts,
      provider: "cloudflare",
      delivered: result.delivered,
      queued: result.queued,
      permanentBounces: result.permanentBounces,
      suppressedRecipients: result.suppressedRecipients,
      updatedAt: FieldValue.serverTimestamp(),
      ...(result.messageId ? { messageId: result.messageId } : {}),
    };

    await mailRef.set({ delivery }, { merge: true });
  } catch (err: any) {
    const errorMessage = err?.message || String(err);
    const retryable = err instanceof MailSendError ? err.retryable : false;
    const willRetry = retryable && attempts < MAX_SEND_ATTEMPTS;

    await mailRef.set(
      {
        delivery: {
          state: willRetry ? "RETRY" : "ERROR",
          attempts,
          provider: "cloudflare",
          error: errorMessage,
          updatedAt: FieldValue.serverTimestamp(),
        },
      },
      { merge: true }
    );

    if (willRetry) {
      logger.warn("Transient email send failure; will retry", {
        ...logCtx,
        attempts,
        error: errorMessage,
      });
      throw err;
    }

    logger.error("Permanent email send failure", {
      ...logCtx,
      attempts,
      error: errorMessage,
    });
  }
}
