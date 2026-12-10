# Specification 0002: Firestore Data Model

## Overview

This document defines the current Firestore data model used in the application.

## Data Model

The database is structured as follows:

- `/bands/{bandId}`: Represents a band.
  - `display_name`: (string) Human-readable name of the band.
  - `logo`: (optional, string) URL to the band's logo.
  - `timezone`: (optional, string) IANA timezone identifier for the band's events (defaults to `"Europe/Stockholm"` when omitted).
  - `sections`: (optional, array) A list of section objects, each having:
    - `id`: (string) Unique identifier for the section.
    - `name`: (string) The name of the section.
    - `emoji`: (string) An emoji representing the section.
  - `/bands/{bandId}/events/{eventId}`: Sub-collection of events for the band.
    - `type`: (string) The type of event (e.g., "rehearsal", "gig").
    - `start`: (string) ISO 8601 timestamp for when the event starts.
    - `stop`: (optional, string) ISO 8601 timestamp for when the event ends.
    - `location`: (optional, string) Venue name or address.
    - `description`: (optional, string) Description of the event (for poll candidates, holds the optional per-date comment).
    - `cancelled`: (optional, boolean) Set to true if the event is cancelled.
    - `poll_id`: (optional, string) ID of the parent `/bands/{bandId}/polls/{pollId}` document while this event is a voting candidate (and retained on unselected candidates after resolution).
    - `/bands/{bandId}/events/{eventId}/participants/{uid}`: Sub-collection of participants for the event.
      - `attending`: (string) The user's response: "yes", "no", "sub", or "na".
      - `comment`: (optional, string) A comment from the user.
  - `/bands/{bandId}/polls/{pollId}`: Sub-collection of date voting events for the band.
    - `type`: (string) The type/title of the event.
    - `location`: (optional, string) Venue name or address.
    - `description`: (optional, string) Shared Markdown description of the event.
    - `cancelled`: (optional, boolean) Set to true if the poll is cancelled.
    - `resolved`: (nullable, string) `null` while voting is open; set to the winning `{eventId}` once an admin selects a date.
  - `/bands/{bandId}/members/{uid}`: Sub-collection of members in the band.
    - `display_name`: (string) The user's display name within the context of this band.
    - `admin`: (boolean) True if the user is an administrator for the band.
    - `section_id`: (optional, string) The ID of the section this member is assigned to.
    - `/bands/{bandId}/members/{uid}/private/settings`: Private settings for the member.
      - `email`: (string) The user's email address.
      - `notify`: (map) Notification preferences.
        - `new_event`: (boolean)
        - `new_join_request`: (boolean)
        - `new_member`: (boolean)
    - `/bands/{bandId}/members/{uid}/private/calendar`: Private calendar subscription secret for the member in this band (present while active; deleted when deactivated).
      - `secret`: (string, length 16..256) Cryptographically random secret used to authenticate the member's `.ics` calendar feed for this band.
      - `createdAt`: (timestamp) When the secret was generated.
  - `/bands/{bandId}/join_requests/{uid}`: Sub-collection of requests to join the band.
    - `display_name`: (string) The display name of the user requesting to join.
    - `url`: (string) The URL from which the join request was made.
    - `approved`: (boolean) Whether the request has been approved.
  - `/bands/{bandId}/admin/nextcloud`: Backend-only Nextcloud integration settings for the band (inaccessible to clients).
    - `base_url`: (string) Base URL of the Nextcloud deployment.
    - `auth`: (optional, map) HTTP Basic Authentication credentials for Nextcloud OCS APIs.
      - `username`: (string) Nextcloud username.
      - `app_password`: (string) Nextcloud app password.
    - `talk`: (optional, map) Settings for Nextcloud Talk notifications.
      - `enabled`: (optional, boolean) Whether Talk notifications are active (defaults to `true`).
      - `room_token`: (string) Conversation token of the target Talk room.
      - `bot_secret`: (optional, string) Shared secret for the Talk Bot API; falls back to `auth` when omitted.
      - `events`: (optional, map) Trigger-level toggles.
        - `event_created`: (optional, boolean) Defaults to `true`.
        - `event_updated`: (optional, boolean) Defaults to `true`.
- `/users/{uid}`: Represents a user account.
  - `bands`: (map) A map of band IDs to band information that the user is a member of.
    - `{bandId}`: (map)
      - `display_name`: (string) The display name of the band.
  - `/users/{uid}/apikeys/{token}`: Sub-collection of custom API keys for the user.
    - `name`: (string) The user-provided name for this API key.
    - `createdAt`: (timestamp) When the key was created.
    - `readonly`: (boolean) If true, this key can only be used for read operations (GET requests).
- `/hosts/{hostname}`: Represents a custom hostname.
  - `band`: (string) ID of the band served at the root of this hostname.
