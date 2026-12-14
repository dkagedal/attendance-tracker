# Specification 0006: Email Notifications

## Overview

The backend sends email notifications for band calendar events, date-voting polls, membership join requests, and newly approved members. Delivery is handled by a self-managed Cloud Function (`sendMail`) reading from the Firestore `/mail` outbox collection and sending through **Cloudflare Email Service's REST API**. Configuration is stored in Firestore so each deployment (`prod`, `staging`, local emulator) and optionally each band can control its own email sending settings independently.

## User Interaction

- **Band Members**:
  - Members configure their email address and per-notification preferences (`new_event`, `new_join_request`, `new_member`) in their profile settings (`/bands/{bandId}/members/{uid}/private/settings`).
  - When a calendar event or date-voting poll is created or updated, opted-in members receive an email notification in Swedish containing both plain-text and HTML content.
  - Follow-up notifications (event updates, poll resolution, join request approval) are threaded into the original email conversation via `In-Reply-To` and `References` headers.
- **Deployment Operators**:
  - Each Firebase deployment configures its default email transport in the backend-only Firestore document `/config/email`.
  - Production deployments configure `provider: "cloudflare"` with Cloudflare credentials for the onboarded sending domain (e.g., `kommer.app`) and a `default_from` address.
  - Staging deployments can use `provider: "log"`, `provider: "disabled"`, or `provider: "cloudflare"` with `redirect_to` and `subject_prefix` safeguards so test notifications never reach real band members.
  - Local emulator deployments without `/config/email` automatically default to `provider: "log"`, logging outgoing messages and marking `/mail/{mailId}` documents as `LOGGED` without making external network requests.
- **Band Configuration**:
  - Each band can customize its sender address in `/bands/{bandId}/admin/settings` (`from_address`).
  - Bands that send from their own onboarded domain can optionally override the deployment email provider and Cloudflare credentials via `/bands/{bandId}/admin/email`.

## Functional Requirements

- **Outbox-Driven Delivery**:
  - Backend notification triggers (`eventCreated`, `eventUpdated`, `pollCreated`, `pollUpdated`, `joinRequestCreated`, `joinRequestUpdated`, `memberCreated`) enqueue email envelopes into `/mail/{mailId}`.
  - Envelopes with zero recipients are skipped and not written to `/mail`.
  - A dedicated `sendMail` Cloud Function listens to newly created documents in `/mail/{mailId}`, delivers them according to the effective configuration, and records delivery status back onto `/mail/{mailId}.delivery`.
- **Configuration Resolution & Staging Safety**:
  - The effective email configuration merges `/bands/{bandId}/admin/email` (when present) on top of `/config/email`.
  - If `/config/email` does not exist, the effective provider defaults to `"log"`.
  - If `/config/email` specifies `provider: "disabled"`, all email delivery is disabled across the deployment regardless of any per-band override.
  - Deployment-level `redirect_to` and `subject_prefix` in `/config/email` are always enforced even when a band overrides its provider or Cloudflare credentials.
  - Sender resolution follows the priority order: envelope `from` (from `/bands/{bandId}/admin/settings.from_address`) → band `/bands/{bandId}/admin/email.default_from` → deployment `/config/email.default_from`.
  - Updating `/bands/{bandId}/admin/settings` recalculates `/bands/{bandId}/admin/notify` so changes to `from_address` take effect immediately.
- **Cloudflare Email Service Integration**:
  - Emails are sent via `POST https://api.cloudflare.com/client/v4/accounts/{account_id}/email/sending/send` authenticated with `Authorization: Bearer <api_token>`.
  - Both plain addresses (`"user@kommer.app"`) and RFC 5322 named addresses (`"Band Name <user@kommer.app>"`) as well as structured `{ address, name }` objects are supported and normalized to Cloudflare's REST API schema.
  - Platform-controlled and first-class API field headers (such as `Message-ID`, `Date`, `From`, `To`, `Subject`) are stripped from custom `headers` before sending so Cloudflare does not reject the request.
  - Recipient lists exceeding Cloudflare's 50-recipient limit are automatically split into batches of at most 50 recipients.
- **Persistent Email Threading**:
  - Cloudflare generates the outgoing `Message-ID` and returns it as `result.message_id`.
  - When a mail document specifies `bandId` and `threadKey`, `sendMail` stores the returned `message_id` in `/bands/{bandId}/mail_threads/{threadKey}` (`rootMessageId`, `lastMessageId`, `references`).
  - When a mail document has `followUp: true`, `sendMail` reads `/bands/{bandId}/mail_threads/{threadKey}` and populates `In-Reply-To` (with `lastMessageId`) and `References` (space-separated list, bounded to avoid header size limits).
- **Idempotency & Error Handling**:
  - `sendMail` uses a Firestore transaction on `/mail/{mailId}` to prevent duplicate delivery across retries or concurrent invocations.
  - Transient Cloudflare/network errors (network failures, HTTP `409`, `429`, `5xx`) record `delivery.state = "RETRY"` and rethrow for automatic Cloud Functions retry up to a bounded attempt limit (5 attempts), after which the document is marked `delivery.state = "ERROR"`.
  - Permanent errors (HTTP `400`, `401`, `403`, `404`, missing sender or missing credentials) record `delivery.state = "ERROR"` immediately without retrying.
- **Security**:
  - `/config/email`, `/mail/{mailId}`, `/bands/{bandId}/admin/settings`, `/bands/{bandId}/admin/notify`, `/bands/{bandId}/admin/email`, and `/bands/{bandId}/mail_threads/{threadKey}` are backend-only and inaccessible to all client applications via Firestore security rules.

## Technical Design

### Firestore Documents

- **`/config/email`** (deployment default, backend-only):
  - `provider`: `"cloudflare"` | `"log"` | `"disabled"` (optional; defaults to `"log"`).
  - `default_from`: string or `{ address: string, name?: string }` (optional).
  - `cloudflare`: `{ account_id: string, api_token: string }` (optional; required when `provider` is `"cloudflare"`).
  - `redirect_to`: string or `string[]` (optional; replaces recipients with safe test address(es)).
  - `subject_prefix`: string (optional; prepended to outgoing subjects).
- **`/bands/{bandId}/admin/settings`** (per-band settings, backend-only):
  - `from_address`: `string | null` (optional sender address override for the band).
- **`/bands/{bandId}/admin/email`** (optional per-band provider override, backend-only):
  - Same fields as `/config/email`.
- **`/bands/{bandId}/mail_threads/{threadKey}`** (backend-only):
  - `rootMessageId`: string — `Message-ID` returned for the initial email in the thread.
  - `lastMessageId`: string — `Message-ID` returned for the most recent email in the thread.
  - `references`: `string[]` — ordered list of `Message-ID`s in the thread (capped at 20 entries, preserving the root ID and most recent entries).
  - `updatedAt`: timestamp.
- **`/mail/{mailId}`** (backend-only outbox):
  - `bandId`: optional string.
  - `threadKey`: optional string (e.g., `new_event-{eventId}`, `new_join_request-{uid}`).
  - `followUp`: optional boolean.
  - `from`: `string | { address: string, name?: string } | null`.
  - `to`: `string[]`.
  - `cc`, `bcc`: optional `string[]`.
  - `replyTo`: optional `string | { address: string, name?: string }`.
  - `headers`: optional `Record<string, string>`.
  - `message`: `{ subject: string, text?: string, html?: string }`.
  - `delivery`: `{ state, attempts, provider?, messageId?, delivered?, queued?, permanentBounces?, suppressedRecipients?, error?, updatedAt }`.

### Cloud Functions

- `sendMail`: `onDocumentCreated({ document: "mail/{mailId}", retry: true })` invoking `processMailDocument` in `packages/backend/src/mail.ts`.
- `bandSettingsChanged`: `onDocumentWritten("bands/{bandid}/admin/settings")` invoking `calculateNotifications(bandid)`.
