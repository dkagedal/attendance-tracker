/**
 * Import function triggers from their respective submodules:
 *
 * import {onCall} from "firebase-functions/v2/https";
 * import {onDocumentWritten} from "firebase-functions/v2/firestore";
 *
 * See a full list of supported triggers at https://firebase.google.com/docs/functions
 */

import {
  onDocumentCreated,
  onDocumentUpdated,
  onDocumentDeleted,
  onDocumentWritten,
  QueryDocumentSnapshot,
} from "firebase-functions/v2/firestore";
import * as logger from "firebase-functions/logger";
import { initializeApp } from "firebase-admin/app";
// import { getAuth, } from 'firebase-admin/auth';
import {
  getFirestore,
  DocumentReference,
  DocumentData,
  FieldValue,
  Firestore,
} from "firebase-admin/firestore";

// v1 stuff below.
import * as functions from "firebase-functions/v1";
import * as admin from "firebase-admin";
import {
  changedEventHtml,
  changedEventText,
  newEventHtml,
  newEventText,
  newPollHtml,
  newPollText,
  resolvedPollHtml,
  resolvedPollText,
} from "./email";
import {
  exportEventToNextcloud,
  exportPollToNextcloud,
  exportResolvedPollToNextcloud,
} from "./nextcloud";
import { Band, BandEvent, Poll } from "./types";
import { MailDocument, MailMessage, processMailDocument } from "./mail";
import { onRequest } from "firebase-functions/v2/https";
import { expressApp } from "./api";

// Start writing Firebase Functions
// https://firebase.google.com/docs/functions/typescript

initializeApp();
const db = getFirestore();
db.settings({ ignoreUndefinedProperties: true });

function createLogger(context: object) {
  return {
    info: (...args: any[]) => {
      logger.info(...args, context);
    },
    warn: (...args: any[]) => {
      logger.warn(...args, context);
    },
  };
}

async function getBand(bandid: string): Promise<Band> {
  const snapshot = await db.collection("bands").doc(bandid).get();
  return snapshot.data()! as Band;
}

type BandSettings = {
  from_address: string | null;
};

async function getBandSettings(bandid: string): Promise<BandSettings> {
  const doc = await db
    .collection("bands")
    .doc(bandid)
    .collection("admin")
    .doc("settings")
    .get();
  if (doc.exists) {
    return doc.data()! as BandSettings;
  }
  return {
    from_address: null,
  };
}

async function approve(
  joinRequestSnapshot: QueryDocumentSnapshot,
  options: { makeAdmin?: boolean } = {}
) {
  const bandRef = joinRequestSnapshot.ref.parent.parent!;
  const uid = joinRequestSnapshot.id;
  const logger = createLogger({ bandId: bandRef.id, uid });
  const memberDocRef = bandRef.collection("members").doc(uid);
  const bandSnapshot = await bandRef.get();
  let bandName = bandSnapshot.data()?.display_name;
  if (!bandName) {
    logger.warn("Missing 'display_name' in", bandRef.path);
    bandName = "??";
  }
  // Update  band information.
  const memberData = {
    display_name: joinRequestSnapshot.data().display_name,
    admin: !!options.makeAdmin,
  };
  logger.info("Updating", memberDocRef.path, "to", memberData);
  await Promise.all([
    memberDocRef.set(memberData),
    joinRequestSnapshot.ref.delete(),
  ]);
  logger.info("Done");
  return "OK";
}

type Envelope = {
  from: string | null;
  to: string[];
  headers?: Record<string, string>;
  message?: MailMessage;
};

function NewEnvelope(from: string | null): Envelope {
  const env: Envelope = {
    from: from,
    to: [],
  };
  return env;
}

/**
 * recalculates and caches the list of email recipients for various types of band notifications.
 * It reads the notification preferences for each member (and their admin status) from Firestore,
 * and updates `bands/{bandid}/admin/notify` with a compiled `Envelope` for each notification type.
 *
 * @param bandid - The snapshot ID of the band.
 */
export async function calculateNotifications(bandid: string) {
  const logger = createLogger({ bandid });
  const bandRef = db.collection("bands").doc(bandid);

  const [bandSettings, members] = await Promise.all([
    getBandSettings(bandid),
    bandRef.collection("members").get(),
  ]);

  const notifications = {
    new_event: NewEnvelope(bandSettings.from_address),
  };
  const admin_notifications = {
    new_join_request: NewEnvelope(bandSettings.from_address),
    new_member: NewEnvelope(bandSettings.from_address),
  };

  const memberSettingsPromises = members.docs.map(async (doc) => {
    const settingsDoc = await doc.ref
      .collection("private")
      .doc("settings")
      .get();
    return { doc, settingsDoc };
  });

  const memberSettings = await Promise.all(memberSettingsPromises);

  for (const { doc, settingsDoc } of memberSettings) {
    const member = doc.data();
    logger.info(
      "Checking member:",
      member.display_name,
      member.admin ? "(admin)" : "(non-admin)"
    );

    if (!settingsDoc.exists) continue;
    const settings = settingsDoc.data()!;
    if (!settings.email) continue;

    logger.info("Email:", settings.email);

    const targetEnvelopes = member.admin
      ? { ...notifications, ...admin_notifications }
      : notifications;

    for (const [k, envelope] of Object.entries(targetEnvelopes)) {
      if (settings.notify[k]) {
        envelope.to.push(settings.email);
      }
    }
  }

  logger.info("Notifications:", notifications);
  logger.info("Admin notifications:", admin_notifications);

  Object.assign(notifications, admin_notifications);

  await bandRef.collection("admin").doc("notify").set(notifications);
}

async function notify(
  bandid: string,
  notificationType: string,
  message: MailMessage,
  extraKey: string = "", // like a uid
  followUp: boolean = false
) {
  const notifyDoc = await db
    .collection("bands")
    .doc(bandid)
    .collection("admin")
    .doc("notify")
    .get();
  if (!notifyDoc.exists) {
    return;
  }
  let envelope: Envelope = notifyDoc.data()![notificationType];
  if (!envelope) {
    return;
  }
  // TODO: delete this:
  if (Array.isArray(envelope)) {
    envelope = {
      from: null,
      to: envelope,
    };
  }
  if (!envelope.to || envelope.to.length === 0) {
    logger.info("Skipping notification with no recipients", {
      bandid,
      notificationType,
    });
    return;
  }

  const threadKey = extraKey ? `${notificationType}-${extraKey}` : undefined;
  const mailDoc: MailDocument = {
    bandId: bandid,
    ...(threadKey ? { threadKey } : {}),
    ...(followUp ? { followUp: true } : {}),
    from: envelope.from,
    to: envelope.to,
    ...(envelope.headers ? { headers: envelope.headers } : {}),
    message,
  };
  logger.info("Notify", bandid, notificationType, mailDoc.from, mailDoc.to);
  await db.collection("mail").add(mailDoc);
}

///

export const joinRequestCreated = onDocumentCreated(
  "bands/{bandId}/join_requests/{uid}",
  async (event): Promise<void> => {
    const bandId = event.params.bandId;
    const uid = event.params.uid;
    const logger = createLogger({ bandId, uid });
    logger.info("New join request");
    const snapshot = event.data;
    if (!snapshot) {
      logger.warn("No data associated with the event");
      return;
    }
    // If this is the first user to apply, auto-accept and make them admin.
    const members = await db
      .collection("bands")
      .doc(bandId)
      .collection("members")
      .get();
    if (members.docs.length == 0) {
      logger.info("Auto-accepting first member");
      await approve(snapshot, { makeAdmin: true });
      return;
    }
    // Otherwise, notify admins.
    const band = await getBand(bandId);
    const user = await admin.auth().getUser(uid);
    await notify(
      bandId,
      "new_join_request",
      {
        subject: `Någon vill gå med i ${band.display_name}`,
        text: `Begäran om om att få bli medlem i ${band.display_name} via ${
          snapshot.get("url") || "??"
        }:

  ${user.displayName ? user.displayName : " "} <${user.email}>
`,
      },
      uid
    );
  }
);

export const memberCreated = onDocumentCreated(
  "bands/{bandId}/members/{uid}",
  async (event): Promise<void> => {
    const bandId = event.params.bandId;
    const uid = event.params.uid;
    const logger = createLogger({ bandId, uid });
    logger.info("New member");
    const snapshot = event.data;
    if (!snapshot) {
      logger.warn("No data associated with the event");
      return;
    }
    const band = await getBand(bandId);
    const authUser = await admin.auth().getUser(uid);

    // Update /users/{uid} field "bands".
    const userDocRef = db.collection("users").doc(uid);
    const userData = (await userDocRef.get()).data()!;
    if (userData.bands === undefined) {
      logger.warn("Missing 'bands' field in", userDocRef.path);
      userData.bands = {};
    }
    userData.bands[bandId] = { display_name: band.display_name };
    logger.info("Updating", userDocRef.path, "to", userData);
    await userDocRef.set(userData);

    // Create default settings.
    const settingsRef = snapshot.ref.collection("private").doc("settings");
    await settingsRef.set({
      email: authUser.email,
      notify: {
        new_event: true,
        new_join_request: true,
        new_member: true,
      },
    });

    // Notify admins.
    const message = {
      subject: `Ny medlem i ${band.display_name}`,
      text: `Ny medlem i ${band.display_name}:

${snapshot.get("display_name")}

Inloggad som:

${authUser.displayName ? authUser.displayName : " "} <${authUser.email}>
`,
    };
    await notify(bandId, "new_member", message, uid);
  }
);

export const joinRequestUpdated = onDocumentUpdated(
  "bands/{bandId}/join_requests/{uid}",
  async (event): Promise<void> => {
    const bandId = event.params.bandId;
    const uid = event.params.uid;
    const logger = createLogger({ bandId, uid });
    logger.info("Join request for", uid, "was updated");
    const change = event.data;
    if (!change) {
      logger.warn("No data associated with the event");
      return;
    }
    if (change.before.get("approved") || !change.after.get("approved")) {
      logger.info("Not approved, nothing to do");
      return;
    }
    const joinRequest = change.after.data();
    logger.info("Approving join request for", uid, ":", joinRequest);
    const band = await getBand(bandId);
    const message: MailMessage = {
      subject: `Någon vill gå med i ${band.display_name}`,
      text: `Insläppt.`,
    };
    await approve(change.after);
    await notify(bandId, "new_join_request", message, uid, true);
  }
);

export const authUserCreated = functions.auth.user().onCreate(async (user) => {
  const logger = createLogger({ uid: user.uid });
  logger.info("New auth user");
  await db.collection("users").doc(user.uid).set({ bands: {} });
});

export const authUserDeleted = functions.auth.user().onDelete(async (user) => {
  const logger = createLogger({ uid: user.uid });
  logger.info("Deleted auth user");
  // This should trigger userDeleted below as well.
  await db.collection("users").doc(user.uid).delete();
});

export const userDeleted = onDocumentDeleted("users/{uid}", async (event) => {
  const uid = event.params.uid;
  const logger = createLogger({ uid });
  const snapshot = event.data;
  if (!snapshot) {
    logger.warn("No data associated with the event");
    return;
  }
  logger.info("User was deleted. Snapshot:", snapshot.data());
  const deleteDoc = async (ref: DocumentReference<DocumentData>) => {
    try {
      await ref.delete();
      logger.info("Deleted", ref.path);
    } catch (error) {
      logger.warn("Failed to delete", ref.path, ":", error);
    }
  };
  const bands = await db.collection("bands").listDocuments();
  for (const bandRef of bands) {
    const memberRef = bandRef.collection("members").doc(uid);
    await deleteDoc(memberRef.collection("private").doc("settings"));
    await deleteDoc(memberRef.collection("private").doc("calendar"));
    await deleteDoc(memberRef);
    await deleteDoc(bandRef.collection("join_requests").doc(uid));
  }
});

export const settingsChanged = onDocumentWritten(
  "bands/{bandid}/members/{uid}/private/settings",
  async (event) => {
    const bandid = event.params.bandid;
    const uid = event.params.uid;
    const logger = createLogger({ bandid, uid });
    logger.info("Settings changed");
    // TODO: Only update for this user once we're in a steady state.
    await calculateNotifications(bandid);
  }
);

export const bandSettingsChanged = onDocumentWritten(
  "bands/{bandid}/admin/settings",
  async (event) => {
    const bandid = event.params.bandid;
    const logger = createLogger({ bandid });
    logger.info("Band settings changed");
    await calculateNotifications(bandid);
  }
);

export const eventCreated = onDocumentCreated(
  "bands/{bandid}/events/{eventid}",
  async (eventSnapshot) => {
    const bandid = eventSnapshot.params.bandid;
    const eventid = eventSnapshot.params.eventid;
    const snapshot = eventSnapshot.data;
    if (!snapshot) return;
    const event = snapshot.data() as BandEvent;
    if (event.poll_id) return;
    const band = await getBand(bandid);
    const results = await Promise.allSettled([
      notify(
        bandid,
        "new_event",
        {
          subject: `${band.display_name}: ${event.type}`,
          text: newEventText(band, event),
          html: newEventHtml(band, event),
        },
        eventid
      ),
      exportEventToNextcloud(db, bandid, band, event, "event_created"),
    ]);
    for (const result of results) {
      if (result.status === "rejected") {
        logger.error("Error in eventCreated:", result.reason);
      }
    }
  }
);

export const eventUpdated = onDocumentUpdated(
  "bands/{bandid}/events/{eventid}",
  async (eventSnapshot) => {
    try {
      const bandid = eventSnapshot.params.bandid;
      const eventid = eventSnapshot.params.eventid;
      const snapshot = eventSnapshot.data;
      if (!snapshot) return;
      const before = snapshot.before.data() as BandEvent;
      const event = snapshot.after.data() as BandEvent;
      if (before.poll_id || event.poll_id) return;
      const band = await getBand(bandid);
      const results = await Promise.allSettled([
        notify(
          bandid,
          "new_event",
          {
            subject: `${band.display_name}: ${event.type}`,
            text: changedEventText(band, event),
            html: changedEventHtml(band, event),
          },
          eventid,
          true
        ),
        exportEventToNextcloud(db, bandid, band, event, "event_updated"),
      ]);
      for (const result of results) {
        if (result.status === "rejected") {
          logger.error("Error in eventUpdated:", result.reason);
        }
      }
    } catch (e: any) {
      logger.error("Error in eventUpdated:", e, e?.stack);
    }
  }
);

export async function resolvePoll(
  firestore: Firestore,
  bandId: string,
  pollId: string,
  poll: Poll,
  winnerEventId: string
): Promise<BandEvent | null> {
  const eventsSnapshot = await firestore
    .collection("bands")
    .doc(bandId)
    .collection("events")
    .where("poll_id", "==", pollId)
    .get();

  const winnerDoc = eventsSnapshot.docs.find((d) => d.id === winnerEventId);
  if (!winnerDoc) {
    logger.warn("Winner event not found for poll resolution", {
      bandId,
      pollId,
      winnerEventId,
    });
    return null;
  }

  const winnerData = winnerDoc.data() as BandEvent;
  const pollDesc = poll.description?.trim() || "";
  const dateDesc = winnerData.description?.trim() || "";
  const combinedDescription =
    pollDesc && dateDesc ? `${pollDesc}\n\n${dateDesc}` : pollDesc || dateDesc;

  const batch = firestore.batch();

  const winnerUpdate: Record<string, any> = {
    type: poll.type,
    cancelled: false,
    poll_id: FieldValue.delete(),
    location: poll.location?.trim()
      ? poll.location.trim()
      : FieldValue.delete(),
    description: combinedDescription
      ? combinedDescription
      : FieldValue.delete(),
  };
  batch.update(winnerDoc.ref, winnerUpdate);

  for (const doc of eventsSnapshot.docs) {
    if (doc.id !== winnerEventId) {
      batch.update(doc.ref, { cancelled: true });
    }
  }

  await batch.commit();

  const finalizedEvent: BandEvent = {
    type: poll.type,
    start: winnerData.start,
    cancelled: false,
    ...(poll.location?.trim() ? { location: poll.location.trim() } : {}),
    ...(combinedDescription ? { description: combinedDescription } : {}),
  };
  return finalizedEvent;
}

export async function deletePollCandidates(
  firestore: Firestore,
  bandId: string,
  pollId: string
): Promise<void> {
  const eventsSnapshot = await firestore
    .collection("bands")
    .doc(bandId)
    .collection("events")
    .where("poll_id", "==", pollId)
    .get();

  await Promise.all(
    eventsSnapshot.docs.map((doc) => firestore.recursiveDelete(doc.ref))
  );
}

export const pollCreated = onDocumentCreated(
  "bands/{bandid}/polls/{pollid}",
  async (pollSnapshot) => {
    const bandid = pollSnapshot.params.bandid;
    const pollid = pollSnapshot.params.pollid;
    const snapshot = pollSnapshot.data;
    if (!snapshot) return;
    const poll = snapshot.data() as Poll;
    const [band, candidatesSnap] = await Promise.all([
      getBand(bandid),
      db
        .collection("bands")
        .doc(bandid)
        .collection("events")
        .where("poll_id", "==", pollid)
        .get(),
    ]);
    const candidates = candidatesSnap.docs
      .map((d) => d.data() as BandEvent)
      .sort((a, b) => a.start.localeCompare(b.start));

    const results = await Promise.allSettled([
      notify(
        bandid,
        "new_event",
        {
          subject: `${band.display_name}: Omröstning – ${poll.type}`,
          text: newPollText(band, poll, candidates),
          html: newPollHtml(band, poll, candidates),
        },
        pollid
      ),
      exportPollToNextcloud(db, bandid, band, poll, candidates),
    ]);
    for (const result of results) {
      if (result.status === "rejected") {
        logger.error("Error in pollCreated:", result.reason);
      }
    }
  }
);

export const pollUpdated = onDocumentUpdated(
  "bands/{bandid}/polls/{pollid}",
  async (pollSnapshot) => {
    try {
      const bandid = pollSnapshot.params.bandid;
      const pollid = pollSnapshot.params.pollid;
      const snapshot = pollSnapshot.data;
      if (!snapshot) return;
      const before = snapshot.before.data() as Poll;
      const after = snapshot.after.data() as Poll;
      if (before.resolved || !after.resolved) {
        return;
      }

      const finalizedEvent = await resolvePoll(
        db,
        bandid,
        pollid,
        after,
        after.resolved
      );
      if (!finalizedEvent) return;

      const band = await getBand(bandid);
      const results = await Promise.allSettled([
        notify(
          bandid,
          "new_event",
          {
            subject: `${band.display_name}: ${finalizedEvent.type}`,
            text: resolvedPollText(band, finalizedEvent),
            html: resolvedPollHtml(band, finalizedEvent),
          },
          pollid,
          true
        ),
        exportResolvedPollToNextcloud(db, bandid, band, finalizedEvent),
      ]);
      for (const result of results) {
        if (result.status === "rejected") {
          logger.error("Error in pollUpdated:", result.reason);
        }
      }
    } catch (e: any) {
      logger.error("Error in pollUpdated:", e, e?.stack);
    }
  }
);

export const pollDeleted = onDocumentDeleted(
  "bands/{bandid}/polls/{pollid}",
  async (pollSnapshot) => {
    const bandid = pollSnapshot.params.bandid;
    const pollid = pollSnapshot.params.pollid;
    try {
      await deletePollCandidates(db, bandid, pollid);
    } catch (e: any) {
      logger.error("Error in pollDeleted:", e, e?.stack);
    }
  }
);

// export const scheduled = functions.pubsub
//   .schedule("0,10,20,30,40 * * * *")
//   .timeZone("Europe/Stockholm")
//   .onRun(context => {
//     functions.logger.info("Scheduled run");
//   });

export const sendMail = onDocumentCreated(
  { document: "mail/{mailId}", retry: true },
  async (event) => {
    const snapshot = event.data;
    if (!snapshot) return;
    await processMailDocument(
      db,
      snapshot.ref,
      snapshot.data() as MailDocument
    );
  }
);

export const api = onRequest(expressApp);
