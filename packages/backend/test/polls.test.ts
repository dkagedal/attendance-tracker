process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";

import * as assert from "assert";
import { getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { describe, it, beforeEach } from "mocha";
import { deletePollCandidates, resolvePoll } from "../src/index";
import {
  newPollHtml,
  newPollText,
  resolvedPollHtml,
  resolvedPollText,
} from "../src/email";
import { newPollTalkMessage, resolvedPollTalkMessage } from "../src/nextcloud";
import { generateIcalFeed } from "../src/ical";
import { Band, BandEvent, Poll } from "../src/types";

describe("Date voting polls", () => {
  const band: Band = { display_name: "Storbandet" };
  const samplePoll: Poll = {
    type: "Vårkonsert",
    location: "Kulturhuset",
    description: "Vi röstar om bästa datumet.",
    cancelled: false,
    resolved: null,
  };
  const sampleCandidates: BandEvent[] = [
    {
      type: "Vårkonsert",
      start: "2026-06-15",
      description: "Kvällstid",
      poll_id: "poll-1",
      cancelled: false,
    },
    {
      type: "Vårkonsert",
      start: "2026-06-18",
      poll_id: "poll-1",
      cancelled: false,
    },
  ];

  describe("Notification formatting", () => {
    it("formats new poll email text and HTML with candidate dates", () => {
      const text = newPollText(band, samplePoll, sampleCandidates);
      assert.ok(
        text.includes("En ny datumomröstning har skapats för Storbandet.")
      );
      assert.ok(text.includes("Vårkonsert"));
      assert.ok(text.includes("Plats: Kulturhuset"));
      assert.ok(text.includes("15 juni (Kvällstid)"));
      assert.ok(text.includes("18 juni"));

      const html = newPollHtml(band, samplePoll, sampleCandidates);
      assert.ok(html.includes("Vårkonsert"));
      assert.ok(html.includes("15 juni — Kvällstid"));
      assert.ok(html.includes("<li>18 juni</li>"));
    });

    it("formats resolved poll email text and HTML", () => {
      const finalized: BandEvent = {
        type: "Vårkonsert",
        start: "2026-06-15",
        location: "Kulturhuset",
        description: "Vi röstar om bästa datumet.\n\nKvällstid",
      };
      const text = resolvedPollText(band, finalized);
      assert.ok(
        text.includes("Datum har valts för en omröstning i Storbandet.")
      );
      assert.ok(text.includes("15 juni -- Vårkonsert"));

      const html = resolvedPollHtml(band, finalized);
      assert.ok(
        html.includes("Datum har valts för en omröstning i Storbandet.")
      );
      assert.ok(html.includes("Vårkonsert"));
    });

    it("formats Nextcloud Talk messages for new and resolved polls", () => {
      const createdMsg = newPollTalkMessage(band, samplePoll, sampleCandidates);
      assert.ok(
        createdMsg.includes(
          "En ny datumomröstning har skapats för **Storbandet**."
        )
      );
      assert.ok(createdMsg.includes("- 15 juni — Kvällstid"));
      assert.ok(createdMsg.includes("- 18 juni"));

      const finalized: BandEvent = {
        type: "Vårkonsert",
        start: "2026-06-15",
        location: "Kulturhuset",
      };
      const resolvedMsg = resolvedPollTalkMessage(band, finalized);
      assert.ok(
        resolvedMsg.includes(
          "Datum har valts för en omröstning i **Storbandet**."
        )
      );
      assert.ok(resolvedMsg.includes("**Vårkonsert** — 15 juni"));
    });
  });

  describe("iCalendar feed filtering", () => {
    it("excludes events with poll_id and includes them once poll_id is removed", () => {
      const icsWithPoll = generateIcalFeed({
        bandId: "storbandet",
        band,
        now: new Date("2026-06-01T12:00:00Z"),
        events: [
          {
            id: "cand-1",
            event: sampleCandidates[0],
          },
          {
            id: "regular-1",
            event: {
              type: "Repetition",
              start: "2026-06-10T19:00",
            },
          },
        ],
      });
      assert.ok(!icsWithPoll.includes("Vårkonsert"));
      assert.ok(icsWithPoll.includes("Repetition"));

      const finalized: BandEvent = {
        type: "Vårkonsert",
        start: "2026-06-15",
      };
      const icsResolved = generateIcalFeed({
        bandId: "storbandet",
        band,
        now: new Date("2026-06-01T12:00:00Z"),
        events: [{ id: "cand-1", event: finalized }],
      });
      assert.ok(icsResolved.includes("SUMMARY:[Ej svarat] Vårkonsert"));
      assert.ok(icsResolved.includes("DTSTART;VALUE=DATE:20260615"));
    });
  });

  describe("Firestore poll resolution & deletion (emulator)", () => {
    const db = getFirestore();
    const bandId = "poll-test-band";

    beforeEach(async () => {
      if (getApps().length === 0) {
        initializeApp();
      }
      await db.recursiveDelete(db.collection("bands").doc(bandId));
      await db
        .collection("bands")
        .doc(bandId)
        .set({ display_name: "Test Band" });
    });

    it("promotes winner event, merges descriptions, preserves participants, and cancels losers", async () => {
      const bandRef = db.collection("bands").doc(bandId);
      const pollId = "poll-spring";
      await bandRef.collection("polls").doc(pollId).set(samplePoll);

      const e1Ref = bandRef.collection("events").doc("ev-1");
      const e2Ref = bandRef.collection("events").doc("ev-2");
      await e1Ref.set({
        type: "Vårkonsert",
        start: "2026-06-15",
        description: "Kvällstid",
        poll_id: pollId,
        cancelled: false,
      });
      await e2Ref.set({
        type: "Vårkonsert",
        start: "2026-06-18",
        poll_id: pollId,
        cancelled: false,
      });
      await e1Ref
        .collection("participants")
        .doc("user1")
        .set({ attending: "yes", comment: "Jag kommer!" });

      const finalized = await resolvePoll(
        db,
        bandId,
        pollId,
        samplePoll,
        "ev-1"
      );
      assert.ok(finalized);
      assert.strictEqual(finalized.type, "Vårkonsert");
      assert.strictEqual(finalized.start, "2026-06-15");
      assert.strictEqual(finalized.location, "Kulturhuset");
      assert.strictEqual(
        finalized.description,
        "Vi röstar om bästa datumet.\n\nKvällstid"
      );

      const e1After = (await e1Ref.get()).data() as BandEvent;
      assert.strictEqual(e1After.poll_id, undefined);
      assert.strictEqual(e1After.cancelled, false);
      assert.strictEqual(e1After.location, "Kulturhuset");
      assert.strictEqual(
        e1After.description,
        "Vi röstar om bästa datumet.\n\nKvällstid"
      );

      const p1 = (
        await e1Ref.collection("participants").doc("user1").get()
      ).data();
      assert.deepStrictEqual(p1, {
        attending: "yes",
        comment: "Jag kommer!",
      });

      const e2After = (await e2Ref.get()).data() as BandEvent;
      assert.strictEqual(e2After.cancelled, true);
      assert.strictEqual(e2After.poll_id, pollId);
    });

    it("returns null if winner event does not belong to poll", async () => {
      const result = await resolvePoll(
        db,
        bandId,
        "missing-poll",
        samplePoll,
        "nonexistent"
      );
      assert.strictEqual(result, null);
    });

    it("deletes all candidate events and their participants on poll deletion", async () => {
      const bandRef = db.collection("bands").doc(bandId);
      const pollId = "poll-delete-me";
      const e1Ref = bandRef.collection("events").doc("del-1");
      const e2Ref = bandRef.collection("events").doc("del-2");
      const otherRef = bandRef.collection("events").doc("keep-me");

      await e1Ref.set({
        type: "Test",
        start: "2026-07-01",
        poll_id: pollId,
        cancelled: false,
      });
      await e1Ref
        .collection("participants")
        .doc("user1")
        .set({ attending: "yes" });
      await e2Ref.set({
        type: "Test",
        start: "2026-07-02",
        poll_id: pollId,
        cancelled: false,
      });
      await otherRef.set({
        type: "Regular",
        start: "2026-07-03",
        cancelled: false,
      });

      await deletePollCandidates(db, bandId, pollId);

      assert.strictEqual((await e1Ref.get()).exists, false);
      assert.strictEqual(
        (await e1Ref.collection("participants").doc("user1").get()).exists,
        false
      );
      assert.strictEqual((await e2Ref.get()).exists, false);
      assert.strictEqual((await otherRef.get()).exists, true);
    });
  });
});
