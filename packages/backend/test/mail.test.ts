process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";

import * as assert from "assert";
import { getApps, initializeApp } from "firebase-admin/app";
import { Firestore, getFirestore } from "firebase-admin/firestore";
import { before, beforeEach, describe, it } from "mocha";
import {
  chunkRecipients,
  CloudflareEmailConfig,
  EmailConfig,
  isRetryableCloudflareError,
  MailDocument,
  MailSendError,
  MAX_SEND_ATTEMPTS,
  MAX_THREAD_REFERENCES,
  mergeEmailConfigs,
  normalizeRecipientList,
  parseEmailAddress,
  processMailDocument,
  sanitizeHeaders,
  sendViaCloudflare,
} from "../src/mail";

type FetchCall = {
  url: string;
  init?: RequestInit;
};

function createMockFetch(
  handler: (
    url: string,
    init?: RequestInit,
    callIndex?: number
  ) => Promise<Response> | Response
) {
  const calls: FetchCall[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const idx = calls.length;
    calls.push({ url, init });
    return handler(url, init, idx);
  };
  return { calls, fetchImpl };
}

function cloudflareOkResponse(
  messageId = "<cf-msg-1@kommer.app>",
  delivered = ["member@example.com"],
  extra: Record<string, unknown> = {}
): Response {
  return new Response(
    JSON.stringify({
      success: true,
      errors: [],
      messages: [],
      result: {
        message_id: messageId,
        delivered,
        queued: [],
        permanent_bounces: [],
        suppressed_recipients: [],
        ...extra,
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}

describe("Mail delivery module", () => {
  describe("parseEmailAddress", () => {
    it("returns plain trimmed email strings", () => {
      assert.strictEqual(
        parseEmailAddress("  noreply@kommer.app  "),
        "noreply@kommer.app"
      );
    });

    it("parses RFC 5322 named addresses into { address, name }", () => {
      assert.deepStrictEqual(
        parseEmailAddress("Storbandet <storbandet@kommer.app>"),
        { address: "storbandet@kommer.app", name: "Storbandet" }
      );
      assert.deepStrictEqual(
        parseEmailAddress('"Band, Inc." <info@kommer.app>'),
        { address: "info@kommer.app", name: "Band, Inc." }
      );
    });

    it("unwraps angle brackets when no display name is present", () => {
      assert.strictEqual(
        parseEmailAddress("<noreply@kommer.app>"),
        "noreply@kommer.app"
      );
    });

    it("normalizes structured address objects", () => {
      assert.deepStrictEqual(
        parseEmailAddress({ address: " a@kommer.app ", name: " Band " }),
        { address: "a@kommer.app", name: "Band" }
      );
      assert.strictEqual(
        parseEmailAddress({ address: "a@kommer.app", name: "   " }),
        "a@kommer.app"
      );
    });

    it("returns null for empty or missing input", () => {
      assert.strictEqual(parseEmailAddress(null), null);
      assert.strictEqual(parseEmailAddress(undefined), null);
      assert.strictEqual(parseEmailAddress("   "), null);
      assert.strictEqual(parseEmailAddress({ address: "  " }), null);
    });
  });

  describe("normalizeRecipientList & chunkRecipients", () => {
    it("deduplicates case-insensitively and removes blanks", () => {
      assert.deepStrictEqual(
        normalizeRecipientList([
          "Alice@Example.com",
          "  ",
          "bob@example.com",
          "alice@example.com",
        ]),
        ["Alice@Example.com", "bob@example.com"]
      );
      assert.deepStrictEqual(normalizeRecipientList("solo@example.com"), [
        "solo@example.com",
      ]);
    });

    it("chunks recipients according to batch size", () => {
      const recipients = Array.from({ length: 105 }, (_, i) => `u${i}@ex.com`);
      const chunks = chunkRecipients(recipients, 50);
      assert.strictEqual(chunks.length, 3);
      assert.strictEqual(chunks[0].length, 50);
      assert.strictEqual(chunks[1].length, 50);
      assert.strictEqual(chunks[2].length, 5);
    });
  });

  describe("sanitizeHeaders", () => {
    it("keeps allowlisted threading and X- headers while stripping forbidden ones", () => {
      const cleaned = sanitizeHeaders({
        "In-Reply-To": "<orig@kommer.app>",
        References: "<orig@kommer.app>",
        "X-Band-Id": "storbandet",
        "Message-ID": "<fake@storbandet>",
        Date: "Mon, 14 Dec 2026 12:00:00 +0000",
        From: "spoof@evil.com",
        To: "victim@example.com",
        "ARC-Seal": "i=1",
        "X-Empty": "   ",
      });
      assert.deepStrictEqual(cleaned, {
        "In-Reply-To": "<orig@kommer.app>",
        References: "<orig@kommer.app>",
        "X-Band-Id": "storbandet",
      });
    });
  });

  describe("mergeEmailConfigs", () => {
    const depCf: CloudflareEmailConfig = {
      account_id: "dep-acct",
      api_token: "dep-token",
    };
    const bandCf: CloudflareEmailConfig = {
      account_id: "band-acct",
      api_token: "band-token",
    };

    it("defaults to provider=log when neither config exists", () => {
      assert.deepStrictEqual(mergeEmailConfigs(undefined, undefined), {
        provider: "log",
      });
    });

    it("merges band overrides over deployment defaults", () => {
      const dep: EmailConfig = {
        provider: "cloudflare",
        default_from: "noreply@kommer.app",
        cloudflare: depCf,
      };
      const band: EmailConfig = {
        default_from: "band@myband.se",
        cloudflare: bandCf,
      };
      assert.deepStrictEqual(mergeEmailConfigs(dep, band), {
        provider: "cloudflare",
        default_from: "band@myband.se",
        cloudflare: bandCf,
      });
    });

    it("enforces deployment disabled kill switch over band overrides", () => {
      const dep: EmailConfig = { provider: "disabled" };
      const band: EmailConfig = {
        provider: "cloudflare",
        cloudflare: bandCf,
      };
      assert.deepStrictEqual(mergeEmailConfigs(dep, band), {
        provider: "disabled",
      });
    });

    it("always preserves deployment redirect_to and subject_prefix over band overrides", () => {
      const dep: EmailConfig = {
        provider: "cloudflare",
        default_from: "noreply@kommer.app",
        cloudflare: depCf,
        redirect_to: "staging@example.com",
        subject_prefix: "[STAGING] ",
      };
      const band: EmailConfig = {
        provider: "cloudflare",
        cloudflare: bandCf,
        redirect_to: "band-override@example.com",
        subject_prefix: "[BAND] ",
      };
      const merged = mergeEmailConfigs(dep, band);
      assert.deepStrictEqual(merged.redirect_to, ["staging@example.com"]);
      assert.strictEqual(merged.subject_prefix, "[STAGING] ");
      assert.deepStrictEqual(merged.cloudflare, bandCf);
    });
  });

  describe("sendViaCloudflare", () => {
    const cfConfig: CloudflareEmailConfig = {
      account_id: "acct_123",
      api_token: "tok_secret",
    };

    it("posts expected REST request with Bearer auth and parses delivery fields", async () => {
      const { calls, fetchImpl } = createMockFetch(() =>
        cloudflareOkResponse("<id-1@kommer.app>", ["a@example.com"], {
          queued: ["b@example.com"],
        })
      );

      const res = await sendViaCloudflare(
        cfConfig,
        {
          from: "Storbandet <noreply@kommer.app>",
          to: ["a@example.com", "b@example.com"],
          subject: "Repetition",
          text: "Vi ses!",
          html: "<p>Vi ses!</p>",
          headers: {
            "In-Reply-To": "<prev@kommer.app>",
            "Message-ID": "<should-be-stripped@band>",
          },
        },
        fetchImpl
      );

      assert.strictEqual(calls.length, 1);
      assert.strictEqual(
        calls[0].url,
        "https://api.cloudflare.com/client/v4/accounts/acct_123/email/sending/send"
      );
      assert.strictEqual(calls[0].init?.method, "POST");
      const reqHeaders = calls[0].init?.headers as Record<string, string>;
      assert.strictEqual(reqHeaders["Authorization"], "Bearer tok_secret");
      assert.strictEqual(reqHeaders["Content-Type"], "application/json");

      const body = JSON.parse(calls[0].init?.body as string);
      assert.deepStrictEqual(body.from, {
        address: "noreply@kommer.app",
        name: "Storbandet",
      });
      assert.deepStrictEqual(body.to, ["a@example.com", "b@example.com"]);
      assert.strictEqual(body.subject, "Repetition");
      assert.strictEqual(body.text, "Vi ses!");
      assert.strictEqual(body.html, "<p>Vi ses!</p>");
      assert.deepStrictEqual(body.headers, {
        "In-Reply-To": "<prev@kommer.app>",
      });

      assert.strictEqual(res.messageId, "<id-1@kommer.app>");
      assert.deepStrictEqual(res.delivered, ["a@example.com"]);
      assert.deepStrictEqual(res.queued, ["b@example.com"]);
    });

    it("chunks recipient lists exceeding 50 into multiple API requests", async () => {
      const recipients = Array.from({ length: 65 }, (_, i) => `m${i}@ex.com`);
      const { calls, fetchImpl } = createMockFetch((_url, init, idx) => {
        const body = JSON.parse(init?.body as string);
        const toArr = Array.isArray(body.to) ? body.to : [body.to];
        return cloudflareOkResponse(`<batch-${idx}@kommer.app>`, toArr);
      });

      const res = await sendViaCloudflare(
        cfConfig,
        {
          from: "noreply@kommer.app",
          to: recipients,
          subject: "Stort band",
          text: "Hej alla!",
        },
        fetchImpl
      );

      assert.strictEqual(calls.length, 2);
      assert.strictEqual(res.messageId, "<batch-0@kommer.app>");
      assert.strictEqual(res.delivered.length, 65);
    });

    it("classifies 409, 429, and 5xx as retryable and 400/401/403 as permanent", async () => {
      assert.strictEqual(isRetryableCloudflareError(409), true);
      assert.strictEqual(isRetryableCloudflareError(429), true);
      assert.strictEqual(isRetryableCloudflareError(500), true);
      assert.strictEqual(isRetryableCloudflareError(503), true);
      assert.strictEqual(isRetryableCloudflareError(400), false);
      assert.strictEqual(isRetryableCloudflareError(401), false);
      assert.strictEqual(isRetryableCloudflareError(403), false);

      const { fetchImpl: retryFetch } = createMockFetch(
        () =>
          new Response(
            JSON.stringify({
              success: false,
              errors: [
                { code: 10004, message: "email.sending.error.throttled" },
              ],
            }),
            { status: 429 }
          )
      );

      await assert.rejects(
        () =>
          sendViaCloudflare(
            cfConfig,
            {
              from: "noreply@kommer.app",
              to: ["a@example.com"],
              subject: "Test",
              text: "Body",
            },
            retryFetch
          ),
        (err: unknown) =>
          err instanceof MailSendError &&
          err.retryable === true &&
          err.status === 429 &&
          err.code === 10004
      );

      const { fetchImpl: permFetch } = createMockFetch(
        () =>
          new Response(
            JSON.stringify({
              success: false,
              errors: [
                {
                  code: 10204,
                  message: "email.sending.error.email.sender_not_configured",
                },
              ],
            }),
            { status: 403 }
          )
      );

      await assert.rejects(
        () =>
          sendViaCloudflare(
            cfConfig,
            {
              from: "noreply@unverified.example",
              to: ["a@example.com"],
              subject: "Test",
              text: "Body",
            },
            permFetch
          ),
        (err: unknown) =>
          err instanceof MailSendError &&
          err.retryable === false &&
          err.status === 403
      );
    });
  });

  describe("processMailDocument (Firestore integration)", () => {
    let db: Firestore;

    before(() => {
      if (getApps().length === 0) {
        initializeApp({ projectId: "demo-test" });
      }
      db = getFirestore();
    });

    beforeEach(async () => {
      await db.collection("config").doc("email").delete();
    });

    it("defaults to LOGGED without network calls when /config/email does not exist", async () => {
      const { calls, fetchImpl } = createMockFetch(() =>
        cloudflareOkResponse()
      );
      const mailRef = db.collection("mail").doc(`log_${Date.now()}`);
      const mailDoc: MailDocument = {
        bandId: "band_log",
        from: null,
        to: ["user@example.com"],
        message: { subject: "Hej", text: "Innehåll" },
      };
      await mailRef.set(mailDoc);

      await processMailDocument(db, mailRef, mailDoc, fetchImpl);

      assert.strictEqual(calls.length, 0);
      const updated = (await mailRef.get()).data() as MailDocument;
      assert.strictEqual(updated.delivery?.state, "LOGGED");
      assert.strictEqual(updated.delivery?.provider, "log");
      assert.strictEqual(updated.delivery?.attempts, 1);
    });

    it("marks DISABLED when deployment /config/email sets provider=disabled even with band override", async () => {
      const bandId = `band_disabled_${Date.now()}`;
      await db.collection("config").doc("email").set({ provider: "disabled" });
      await db
        .collection("bands")
        .doc(bandId)
        .collection("admin")
        .doc("email")
        .set({
          provider: "cloudflare",
          default_from: "band@kommer.app",
          cloudflare: { account_id: "b-acct", api_token: "b-tok" },
        });

      const { calls, fetchImpl } = createMockFetch(() =>
        cloudflareOkResponse()
      );
      const mailRef = db.collection("mail").doc(`dis_${Date.now()}`);
      await mailRef.set({
        bandId,
        from: null,
        to: ["user@example.com"],
        message: { subject: "Hej", text: "Innehåll" },
      });

      await processMailDocument(db, mailRef, undefined, fetchImpl);

      assert.strictEqual(calls.length, 0);
      const updated = (await mailRef.get()).data() as MailDocument;
      assert.strictEqual(updated.delivery?.state, "DISABLED");
    });

    it("sends via deployment Cloudflare config, applies staging safeguards, and is idempotent", async () => {
      const bandId = `band_cf_${Date.now()}`;
      await db
        .collection("config")
        .doc("email")
        .set({
          provider: "cloudflare",
          default_from: "Kommer <noreply@kommer.app>",
          redirect_to: "staging-inbox@example.com",
          subject_prefix: "[STAGING] ",
          cloudflare: { account_id: "dep-acct", api_token: "dep-tok" },
        });

      const { calls, fetchImpl } = createMockFetch(() =>
        cloudflareOkResponse("<msg-1@kommer.app>", [
          "staging-inbox@example.com",
        ])
      );

      const mailRef = db.collection("mail").doc(`cf_${Date.now()}`);
      await mailRef.set({
        bandId,
        from: null,
        to: ["real-member@example.com"],
        cc: ["real-cc@example.com"],
        message: { subject: "Repetition", text: "Kl 19", html: "<p>Kl 19</p>" },
      });

      await processMailDocument(db, mailRef, undefined, fetchImpl);

      assert.strictEqual(calls.length, 1);
      const body = JSON.parse(calls[0].init?.body as string);
      assert.deepStrictEqual(body.from, {
        address: "noreply@kommer.app",
        name: "Kommer",
      });
      assert.strictEqual(body.to, "staging-inbox@example.com");
      assert.strictEqual(body.cc, undefined);
      assert.strictEqual(body.subject, "[STAGING] Repetition");

      const updated = (await mailRef.get()).data() as MailDocument;
      assert.strictEqual(updated.delivery?.state, "SUCCESS");
      assert.strictEqual(updated.delivery?.messageId, "<msg-1@kommer.app>");
      assert.strictEqual(updated.delivery?.attempts, 1);

      // Re-invoking must be a no-op (idempotent)
      await processMailDocument(db, mailRef, undefined, fetchImpl);
      assert.strictEqual(calls.length, 1);
    });

    it("allows per-band /bands/{bandId}/admin/email to override Cloudflare credentials", async () => {
      const bandId = `band_override_${Date.now()}`;
      await db
        .collection("config")
        .doc("email")
        .set({
          provider: "cloudflare",
          default_from: "noreply@kommer.app",
          cloudflare: { account_id: "dep-acct", api_token: "dep-tok" },
        });
      await db
        .collection("bands")
        .doc(bandId)
        .collection("admin")
        .doc("email")
        .set({
          default_from: "info@customband.se",
          cloudflare: { account_id: "band-acct", api_token: "band-tok" },
        });

      const { calls, fetchImpl } = createMockFetch(() =>
        cloudflareOkResponse("<band-msg@customband.se>", ["u@example.com"])
      );
      const mailRef = db.collection("mail").doc(`ovr_${Date.now()}`);
      await mailRef.set({
        bandId,
        from: null,
        to: ["u@example.com"],
        message: { subject: "Konsert", text: "Välkomna" },
      });

      await processMailDocument(db, mailRef, undefined, fetchImpl);

      assert.strictEqual(calls.length, 1);
      assert.ok(
        calls[0].url.includes("/accounts/band-acct/email/sending/send")
      );
      const reqHeaders = calls[0].init?.headers as Record<string, string>;
      assert.strictEqual(reqHeaders["Authorization"], "Bearer band-tok");
      const body = JSON.parse(calls[0].init?.body as string);
      assert.strictEqual(body.from, "info@customband.se");
    });

    it("persists returned message_id and threads follow-up emails via In-Reply-To and References", async () => {
      const bandId = `band_thread_${Date.now()}`;
      const threadKey = "new_event-ev42";
      await db
        .collection("config")
        .doc("email")
        .set({
          provider: "cloudflare",
          default_from: "noreply@kommer.app",
          cloudflare: { account_id: "acct", api_token: "tok" },
        });

      let seq = 0;
      const { calls, fetchImpl } = createMockFetch(() => {
        seq += 1;
        return cloudflareOkResponse(`<cf-${seq}@kommer.app>`, [
          "u@example.com",
        ]);
      });

      // 1. Initial email
      const mail1Ref = db.collection("mail").doc(`th1_${Date.now()}`);
      await mail1Ref.set({
        bandId,
        threadKey,
        from: "band@kommer.app",
        to: ["u@example.com"],
        message: { subject: "Bandet: Rep", text: "Ny händelse" },
      });
      await processMailDocument(db, mail1Ref, undefined, fetchImpl);

      // 2. First follow-up
      const mail2Ref = db.collection("mail").doc(`th2_${Date.now()}`);
      await mail2Ref.set({
        bandId,
        threadKey,
        followUp: true,
        from: "band@kommer.app",
        to: ["u@example.com"],
        message: { subject: "Bandet: Rep", text: "Ändrad tid" },
      });
      await processMailDocument(db, mail2Ref, undefined, fetchImpl);

      // 3. Second follow-up
      const mail3Ref = db.collection("mail").doc(`th3_${Date.now()}`);
      await mail3Ref.set({
        bandId,
        threadKey,
        followUp: true,
        from: "band@kommer.app",
        to: ["u@example.com"],
        message: { subject: "Bandet: Rep", text: "Inställt" },
      });
      await processMailDocument(db, mail3Ref, undefined, fetchImpl);

      assert.strictEqual(calls.length, 3);
      const body1 = JSON.parse(calls[0].init?.body as string);
      const body2 = JSON.parse(calls[1].init?.body as string);
      const body3 = JSON.parse(calls[2].init?.body as string);

      assert.strictEqual(body1.headers, undefined);
      assert.deepStrictEqual(body2.headers, {
        "In-Reply-To": "<cf-1@kommer.app>",
        References: "<cf-1@kommer.app>",
      });
      assert.deepStrictEqual(body3.headers, {
        "In-Reply-To": "<cf-2@kommer.app>",
        References: "<cf-1@kommer.app> <cf-2@kommer.app>",
      });

      const threadSnap = await db
        .collection("bands")
        .doc(bandId)
        .collection("mail_threads")
        .doc(threadKey)
        .get();
      assert.strictEqual(threadSnap.exists, true);
      const threadData = threadSnap.data()!;
      assert.strictEqual(threadData.rootMessageId, "<cf-1@kommer.app>");
      assert.strictEqual(threadData.lastMessageId, "<cf-3@kommer.app>");
      assert.deepStrictEqual(threadData.references, [
        "<cf-1@kommer.app>",
        "<cf-2@kommer.app>",
        "<cf-3@kommer.app>",
      ]);
      assert.ok(threadData.references.length <= MAX_THREAD_REFERENCES);
    });

    it("retries transient errors up to MAX_SEND_ATTEMPTS and then marks ERROR without throwing", async () => {
      await db
        .collection("config")
        .doc("email")
        .set({
          provider: "cloudflare",
          default_from: "noreply@kommer.app",
          cloudflare: { account_id: "acct", api_token: "tok" },
        });

      const { fetchImpl } = createMockFetch(
        () =>
          new Response(
            JSON.stringify({
              success: false,
              errors: [{ code: 10002, message: "internal_server" }],
            }),
            { status: 503 }
          )
      );

      const mailRef = db.collection("mail").doc(`retry_${Date.now()}`);
      await mailRef.set({
        from: null,
        to: ["u@example.com"],
        message: { subject: "Test", text: "Body" },
      });

      for (let attempt = 1; attempt < MAX_SEND_ATTEMPTS; attempt++) {
        await assert.rejects(
          () => processMailDocument(db, mailRef, undefined, fetchImpl),
          MailSendError
        );
        const snap = (await mailRef.get()).data() as MailDocument;
        assert.strictEqual(snap.delivery?.state, "RETRY");
        assert.strictEqual(snap.delivery?.attempts, attempt);
      }

      // Final attempt should mark ERROR and NOT throw
      await processMailDocument(db, mailRef, undefined, fetchImpl);
      const finalSnap = (await mailRef.get()).data() as MailDocument;
      assert.strictEqual(finalSnap.delivery?.state, "ERROR");
      assert.strictEqual(finalSnap.delivery?.attempts, MAX_SEND_ATTEMPTS);
    });

    it("immediately marks permanent errors as ERROR without throwing", async () => {
      await db
        .collection("config")
        .doc("email")
        .set({
          provider: "cloudflare",
          default_from: "noreply@kommer.app",
          cloudflare: { account_id: "acct", api_token: "tok" },
        });

      const { fetchImpl } = createMockFetch(
        () =>
          new Response(
            JSON.stringify({
              success: false,
              errors: [{ code: 10101, message: "unauthorized" }],
            }),
            { status: 401 }
          )
      );

      const mailRef = db.collection("mail").doc(`perm_${Date.now()}`);
      await mailRef.set({
        from: null,
        to: ["u@example.com"],
        message: { subject: "Test", text: "Body" },
      });

      await processMailDocument(db, mailRef, undefined, fetchImpl);
      const snap = (await mailRef.get()).data() as MailDocument;
      assert.strictEqual(snap.delivery?.state, "ERROR");
      assert.strictEqual(snap.delivery?.attempts, 1);
      assert.ok(snap.delivery?.error?.includes("401"));
    });
  });
});
