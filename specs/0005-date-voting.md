# Specification 0005: Date Voting Events

## Overview

Date voting events ("Datumomröstning") allow bands to propose multiple candidate dates for an upcoming event before a final date is decided. Members respond with their availability for each proposed date independently, and band administrators can select the winning date to convert it into a regular scheduled event while hiding the remaining candidates.

## User Interaction

### Creating a Voting Event

1. A band member clicks the `+` floating action button in the schedule view to open the **"Ny händelse"** dialog.
2. At the top of the dialog, a mode toggle lets the user switch between **"Händelse"** (regular scheduled event) and **"Datumomröstning"** (date voting event).
3. In **"Datumomröstning"** mode, the user enters:
   - Shared event metadata: **Typ** (required), **Plats** (optional), and **Beskrivning** (optional Markdown, identical to regular events).
   - Two or more proposed dates (**Datumförslag**), each with a date picker (date only, no start/stop times) and an optional per-date comment.
   - Additional dates can be added with **"+ Lägg till datum"** or removed with the row delete button.
4. Clicking **"Spara"** atomically creates the voting group and its candidate date events. The band receives a single notification (email and/or Nextcloud Talk, if configured) listing the proposed dates.

### Viewing and Responding in the Schedule

1. Open voting events appear in the main band schedule alongside regular events, sorted chronologically by their earliest upcoming candidate date.
2. In the collapsed card view, a voting event is visually distinguished from regular events with an amber-tinted surface and a dashed border, and shows:
   - A stacked date box displaying the earliest proposed date in front of layered cards representing additional candidate dates.
   - The event title with an **"Omröstning"** badge.
   - A summary of the proposed dates and location.
   - A single-line truncated preview of the description (or an **"Inställt"** badge if cancelled).
   - An overall response status indicator showing whether the current user has responded to all proposed dates.
3. Clicking the card expands it to show:
   - The full Markdown description and location link.
   - One section per proposed date (in chronological order), each displaying:
     - The date box, formatted Swedish weekday and date, and any per-date comment.
     - An attendance progress bar for that date.
     - The band roster grouped by section and any member comments for that date.
     - A response selector (**Kommer**, **Vikarie**, **Kan inte**, plus optional comment) that updates the current user's response for that specific date.

### Editing, Cancelling, and Deleting

1. Any band member can open the action menu on an expanded voting event to **"Redigera omröstning"** (modifying shared metadata or adding/editing/removing proposed dates) or **"Ställ in"** (marking the voting event as cancelled).
2. A cancelled voting event appears greyed out with an **"Inställt"** badge and offers **"Återställ"** (restore) or **"Radera"** (delete) in its action menu.
3. Deleting a cancelled voting event removes the poll document; a backend function cleans up all associated candidate events and their participant subcollections.

### Selecting the Final Date (Admin Only)

1. For band administrators, each proposed date section on an active voting event includes a **"Välj datum"** button.
2. Clicking **"Välj datum"** opens a confirmation dialog showing the selected date and confirming that the other proposed dates will be hidden.
3. Confirming updates the poll document's `resolved` field to the winning event's ID.
4. The backend promotes the selected candidate event into a regular scheduled event (preserving all member responses and comments, copying the poll's title and location, and combining the poll description with any per-date comment), marks all other candidate events as cancelled (keeping them hidden from the schedule), and sends a single finalized-date notification.
5. In the schedule, the voting card disappears and the finalized regular event card appears on the selected date.

## Functional Requirements

- **Shared metadata**: `type`, `location`, and `description` are stored once on the poll document and displayed consistently across the voting event.
- **Per-date proposals**: Each proposed date is an all-day date (`YYYY-MM-DD`, without times), supports an optional per-date comment stored in the candidate event's `description`, and maintains its own independent set of member responses.
- **Schedule ordering**: Open voting events are sorted by their earliest upcoming non-cancelled candidate date. Polls with no upcoming candidate dates do not appear in the upcoming schedule.
- **Response preservation**: Selecting a winning date preserves every member's `participants` document (`attending` and `comment`) on that event.
- **Calendar feeds (`.ics`)**: Unresolved candidate events and unselected cancelled candidates are excluded from iCal calendar feeds. Once a date is selected and promoted to a regular event, it appears in the calendar feed normally.
- **Notifications**:
  - Creating a voting event sends one email notification and one Nextcloud Talk notification (not one per proposed date).
  - Editing candidate dates or marking unselected candidates cancelled does not trigger per-event notifications.
  - Resolving a voting event sends one finalized-date email (threaded onto the original poll email) and one Nextcloud Talk notification.
- **Access control**:
  - Any band member can read, create, edit, cancel, or delete open voting events.
  - Only band administrators can resolve a voting event (set `resolved` on the poll document).
  - Non-members have no access to polls or candidate events.

## Technical Design

### Data Model

- `/bands/{bandId}/polls/{pollId}`:
  - `type`: (string) Event title/type.
  - `location`: (optional, string) Venue name or address.
  - `description`: (optional, string) Shared Markdown description.
  - `cancelled`: (optional, boolean) True if the poll is cancelled.
  - `resolved`: (nullable, string) `null` while voting is open; set to the winning `{eventId}` once an admin selects a date.
- `/bands/{bandId}/events/{eventId}`:
  - `poll_id`: (optional, string) Links a candidate event to its parent `/bands/{bandId}/polls/{pollId}`. Removed from the winning event upon resolution and retained on unselected candidates (which are marked `cancelled: true`).
  - `description`: (optional, string) Used as the optional per-date comment while the event is a poll candidate.

### Cloud Functions

- `pollCreated` (`onDocumentCreated("bands/{bandid}/polls/{pollid}")`): Queries candidate events for the poll and sends a single email + Nextcloud Talk notification.
- `pollUpdated` (`onDocumentUpdated("bands/{bandid}/polls/{pollid}")`): When `resolved` transitions from `null` to a winning event ID, atomically promotes the winning event (copying shared fields, merging descriptions, deleting `poll_id`, setting `cancelled: false`), marks all other candidate events `cancelled: true`, and sends a single finalized-date notification.
- `pollDeleted` (`onDocumentDeleted("bands/{bandid}/polls/{pollid}")`): Deletes all candidate events matching `poll_id == pollid` along with their `participants` subcollections.
- `eventCreated` and `eventUpdated` ignore events that have `poll_id` set (before or after).
