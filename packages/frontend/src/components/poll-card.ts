import { LitElement, html, css } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { deleteDoc, onSnapshot, updateDoc } from "firebase/firestore";
import { BandEvent } from "../model/bandevent";
import { Poll } from "../model/poll";
import { Member } from "../model/member";
import { Section } from "../model/band";
import { Participant } from "../model/participant";
import { UID, hasResponded } from "../datamodel";
import { auth } from "../storage";
import "./date-box";
import "./app-icon";
import "./attendance-progress-bar";
import "./response-icon";
import "./mini-roster";
import "./response-card";
import "./app-menu";
import { AppMenu } from "./app-menu";
import "./app-dialog";
import "./app-button";
import "./poll-editor";
import { PollEditor } from "./poll-editor";

function formatShortDate(isoDate: string): string {
  const [datePart] = isoDate.split("T");
  const [y, m, d] = datePart.split("-").map(Number);
  if (isNaN(y) || isNaN(m) || isNaN(d)) return isoDate;
  const dateObj = new Date(Date.UTC(y, m - 1, d));
  return dateObj
    .toLocaleDateString("sv-SE", {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    })
    .replace(".", "");
}

function formatLongDate(isoDate: string): string {
  const [datePart] = isoDate.split("T");
  const [y, m, d] = datePart.split("-").map(Number);
  if (isNaN(y) || isNaN(m) || isNaN(d)) return isoDate;
  const dateObj = new Date(Date.UTC(y, m - 1, d));
  const formatted = dateObj.toLocaleDateString("sv-SE", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

@customElement("poll-card")
export class PollCard extends LitElement {
  @property({ type: Object, attribute: false })
  poll: Poll | null = null;

  @property({ type: Array, attribute: false })
  candidates: BandEvent[] = [];

  @property({ type: String })
  bandid: string = "";

  @property({ type: Boolean, reflect: true })
  selected = false;

  @property({ type: Boolean, reflect: true })
  cancelled = false;

  @property({ type: Boolean })
  isAdmin = false;

  @property({ type: Array, attribute: false })
  members: Member[] = [];

  @property({ type: Array, attribute: false })
  sections: Section[] = [];

  @property({ type: String })
  uid: string = "";

  @state()
  participantsByEvent: {
    [eventId: string]: { [uid: string]: Participant };
  } = {};

  @state()
  edit_snapshot: Poll | null = null;

  @state()
  confirmDeleteOpen = false;

  @state()
  confirmSelectCandidate: BandEvent | null = null;

  @state()
  selecting = false;

  @query("#action-menu")
  actionMenu!: AppMenu;

  @query("poll-editor")
  editor!: PollEditor;

  private _unsubscribes: Map<string, () => void> = new Map();

  connectedCallback() {
    super.connectedCallback();
    this.addEventListener("click", this.handleHostClick);
    if (this.poll) {
      this.cancelled = !!this.poll.cancelled;
    }
    this.syncParticipantListeners();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.removeEventListener("click", this.handleHostClick);
    this.unsubscribeAll();
  }

  willUpdate(changedProperties: any) {
    if (changedProperties.has("poll") && this.poll) {
      this.cancelled = !!this.poll.cancelled;
    }
  }

  updated(changedProperties: any) {
    if (changedProperties.has("candidates")) {
      this.syncParticipantListeners();
    }
  }

  private unsubscribeAll() {
    this._unsubscribes.forEach((fn) => fn());
    this._unsubscribes.clear();
  }

  private syncParticipantListeners() {
    const activeIds = new Set(this.candidates.map((c) => c.ref.id));

    for (const [id, unsub] of this._unsubscribes.entries()) {
      if (!activeIds.has(id)) {
        unsub();
        this._unsubscribes.delete(id);
      }
    }

    for (const candidate of this.candidates) {
      const id = candidate.ref.id;
      if (this._unsubscribes.has(id)) continue;

      const unsub = onSnapshot(
        candidate.ref.participants().dbref,
        (snapshot) => {
          const participants: { [uid: string]: Participant } = {};
          snapshot.docs.forEach((doc) => {
            const p = doc.data();
            participants[p.uid] = p;
          });
          this.participantsByEvent = {
            ...this.participantsByEvent,
            [id]: participants,
          };
        }
      );
      this._unsubscribes.set(id, unsub);
    }
  }

  get effectiveUid(): string {
    return this.uid || auth?.currentUser?.uid || "";
  }

  get allDatesResponded(): boolean {
    if (this.candidates.length === 0) return false;
    const uid = this.effectiveUid;
    return this.candidates.every((c) => {
      const resp = this.participantsByEvent[c.ref.id]?.[uid]?.attending;
      return resp ? hasResponded(resp) : false;
    });
  }

  getMemberData(uid: UID): Member | null {
    for (const member of this.members) {
      if (member.id === uid) {
        return member;
      }
    }
    return null;
  }

  private handleHostClick = (ev: Event) => {
    ev.stopPropagation();
    if (!this.selected && !this.poll?.cancelled) {
      this.dispatchEvent(
        new CustomEvent("select", {
          bubbles: true,
          composed: true,
          detail: this.poll,
        })
      );
    }
  };

  private handleDateBoxClick = (ev: MouseEvent) => {
    if (this.selected) {
      ev.stopPropagation();
      this.dispatchEvent(
        new CustomEvent("close", { bubbles: true, composed: true })
      );
    }
  };

  private handleToggle = (ev: Event) => {
    ev.stopPropagation();
    if (this.poll?.cancelled) return;
    if (this.selected) {
      this.dispatchEvent(
        new CustomEvent("close", { bubbles: true, composed: true })
      );
    } else {
      this.dispatchEvent(
        new CustomEvent("select", {
          bubbles: true,
          composed: true,
          detail: this.poll,
        })
      );
    }
  };

  private handleClose = (ev: MouseEvent) => {
    ev.stopPropagation();
    this.dispatchEvent(
      new CustomEvent("close", { bubbles: true, composed: true })
    );
  };

  async deletePoll() {
    this.confirmDeleteOpen = false;
    if (!this.poll) return;
    try {
      await deleteDoc(this.poll.ref.dbref);
      this.dispatchEvent(
        new CustomEvent("close", { bubbles: true, composed: true })
      );
    } catch (reason) {
      console.error("Failed to delete poll:", reason);
    }
  }

  async saveAndClose() {
    if (this.editor && this.bandid) {
      try {
        await this.editor.save(this.bandid);
      } catch (e) {
        console.error("Save poll failed:", e);
        return;
      }
    }
    this.edit_snapshot = null;
  }

  async confirmSelectDate() {
    if (!this.poll || !this.confirmSelectCandidate || this.selecting) return;
    this.selecting = true;
    const winnerId = this.confirmSelectCandidate.ref.id;
    try {
      await updateDoc(this.poll.ref.dbref.withConverter(null), {
        resolved: winnerId,
      });
      this.confirmSelectCandidate = null;
      this.dispatchEvent(
        new CustomEvent("close", { bubbles: true, composed: true })
      );
    } catch (e) {
      console.error("Failed to resolve poll:", e);
    } finally {
      this.selecting = false;
    }
  }

  static styles = css`
    :host {
      --transition-time: 0.3s;

      display: block;
      box-sizing: border-box;
      background-color: var(--app-color-warning-surface);
      border-radius: var(--app-radius-lg);
      box-shadow: var(--app-shadow-sm);
      border: 2px dashed var(--app-color-warning-border);
      padding: var(--app-spacing-md);
      height: 8em;
      transition: height var(--transition-time) ease,
        box-shadow 0.2s ease-in-out, transform 0.2s ease-in-out;
      overflow: hidden;
      cursor: pointer;
    }

    :host([cancelled]) {
      opacity: 0.6;
      cursor: default;
      background-color: var(--app-color-surface);
      border-color: var(--app-color-border);
    }

    :host(:not([selected]):not([cancelled]):hover) {
      box-shadow: var(--app-shadow-md);
      transform: translateY(-1px);
    }

    :host(:not([selected]):not([cancelled]):active) {
      transform: translateY(0);
      box-shadow: var(--app-shadow-sm);
    }

    :host([selected]) {
      height: fit-content;
      cursor: default;
      transition: height var(--transition-time) ease;
    }

    .content {
      display: grid;
      grid-template-areas:
        "date info actions"
        "options options options";
      grid-template-columns: clamp(40px, 10vw, 60px) 1fr auto;
      gap: var(--app-spacing-md);
      align-items: start;
    }

    .content > response-icon {
      grid-area: actions;
      justify-self: center;
      font-size: 1.5rem;
    }

    .content > app-menu {
      grid-area: actions;
      justify-self: center;
    }

    :host([selected]) .content > response-icon,
    :host([cancelled]) .content > response-icon {
      visibility: hidden;
    }

    :host(:not([selected]):not([cancelled])) .content > app-menu {
      visibility: hidden;
    }

    .date-stack {
      grid-area: date;
      position: relative;
    }

    .date-stack.stack-2 {
      margin-bottom: 5px;
    }

    .date-stack.stack-3 {
      margin-bottom: 10px;
    }

    :host([selected]) .date-stack {
      cursor: pointer;
    }

    .date-stack date-box {
      position: relative;
      z-index: 3;
      background-color: var(--app-color-surface);
      border-color: var(--app-color-warning-border);
      --date-box-month-color: var(--app-color-warning-text);
      box-shadow: var(--app-shadow-sm);
    }

    .date-stack-card {
      position: absolute;
      inset: 0;
      border: 1px solid var(--app-color-warning-border);
      border-radius: var(--app-radius-md);
      box-shadow: var(--app-shadow-sm);
      pointer-events: none;
    }

    .date-stack-card.layer-1 {
      z-index: 2;
      left: 4px;
      right: 4px;
      transform: translateY(5px);
      background-color: var(--app-color-warning-surface);
    }

    .date-stack-card.layer-2 {
      z-index: 1;
      left: 8px;
      right: 8px;
      transform: translateY(10px);
      background-color: var(--app-color-warning-surface-alt);
    }

    :host([cancelled]) .date-stack date-box {
      border-color: var(--app-color-border);
      --date-box-month-color: var(--app-color-text-secondary);
    }

    :host([cancelled]) .date-stack-card {
      border-color: var(--app-color-border);
      background-color: var(--app-color-background);
    }

    .info {
      grid-area: info;
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
    }

    .title-row {
      display: flex;
      align-items: center;
      gap: var(--app-spacing-sm);
      min-width: 0;
    }

    .title {
      font-size: var(--app-font-size-lg);
      font-weight: var(--app-font-weight-bold);
      color: var(--app-color-text);
      margin: 0;
    }

    .card-toggle {
      background: transparent;
      border: none;
      padding: 0;
      margin: 0;
      font: inherit;
      color: inherit;
      text-align: left;
      cursor: pointer;
      display: block;
      width: 100%;
      border-radius: var(--app-radius-sm);
    }

    .card-toggle:focus-visible {
      outline: 2px solid var(--app-color-focus);
      outline-offset: 2px;
    }

    .badge {
      font-size: 0.7rem;
      font-weight: var(--app-font-weight-bold);
      padding: 2px 8px;
      border-radius: var(--app-radius-full);
      text-transform: uppercase;
      white-space: nowrap;
      flex-shrink: 0;
    }

    .badge.poll {
      background-color: var(--app-color-warning-surface-alt);
      color: var(--app-color-warning-text);
      border: 1px solid var(--app-color-warning-border);
    }

    .badge.cancelled {
      background-color: var(--app-color-badge-neutral-bg);
      color: var(--app-color-badge-neutral-text);
      border: 1px solid transparent;
    }

    .meta {
      display: flex;
      align-items: start;
      gap: var(--app-spacing-md);
      font-size: var(--app-font-size-sm);
      color: var(--app-color-text-secondary);
      width: 100%;
    }

    .meta-item {
      display: flex;
      align-items: center;
      gap: 4px;
      min-width: 0;
    }

    .meta-item.location {
      flex: 1;
    }

    .description {
      transition: height var(--transition-time) ease;
      min-height: 1lh;
      overflow: hidden;
    }

    .description > p:first-child {
      margin-top: 0;
    }

    .description > p:last-child {
      margin-bottom: 0;
    }

    a {
      color: var(--app-color-primary);
    }

    a:focus-visible {
      outline: 2px solid var(--app-color-focus);
      outline-offset: 2px;
    }

    :host(:not([selected])) a {
      pointer-events: none;
      cursor: default;
      text-decoration: none;
      color: inherit;
    }

    .truncate-in-summary {
      height: fit-content;
      overflow: hidden;
      transition: height var(--transition-time) ease;
    }

    :host(:not([selected])) .truncate-in-summary {
      height: 1lh;
      text-overflow: ellipsis;
      white-space: nowrap;
      transition: height var(--transition-time) ease,
        white-space 0s linear var(--transition-time) allow-discrete;
    }

    :host(:not([selected]):not([cancelled])) .description {
      height: 1lh;
      p {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }
    }

    :host([cancelled]) .description {
      height: max-content;
      overflow: visible;
    }

    .options-list {
      grid-area: options;
      display: flex;
      flex-direction: column;
      gap: var(--app-spacing-md);
    }

    :host(:not([selected])) .options-list,
    :host([cancelled]) .options-list {
      display: none;
    }

    .option-block {
      border: 1px solid var(--app-color-border);
      border-radius: var(--app-radius-md);
      overflow: hidden;
      background-color: var(--app-color-surface);
    }

    .option-body {
      padding: var(--app-spacing-md);
      display: flex;
      flex-direction: column;
      gap: var(--app-spacing-sm);
    }

    .option-header {
      display: flex;
      align-items: center;
      gap: var(--app-spacing-md);
    }

    .option-header date-box {
      width: 52px;
      flex-shrink: 0;
    }

    .option-title-group {
      flex: 1;
      min-width: 0;
    }

    .option-date-label {
      font-weight: var(--app-font-weight-bold);
      font-size: var(--app-font-size-base);
      color: var(--app-color-text);
    }

    .option-comment {
      font-size: var(--app-font-size-sm);
      color: var(--app-color-text-secondary);
      margin-top: 2px;
    }

    .option-body attendance-progress-bar {
      width: 100%;
      height: 1ex;
    }

    .section-grid {
      display: grid;
      grid-template-columns: auto 1fr;
      column-gap: var(--app-spacing-md);
      align-items: baseline;
    }

    .section-header {
      font-weight: var(--app-font-weight-bold);
      font-size: var(--app-font-size-sm);
      color: var(--app-color-text-secondary);
      white-space: nowrap;
    }

    .section-roster {
      min-width: 0;
    }

    .comments-section {
      margin-top: var(--app-spacing-sm);
    }

    .comment-list {
      display: grid;
      grid-template-columns: auto auto 1fr;
      gap: var(--app-spacing-sm);
      font-size: var(--app-font-size-sm);
    }

    .comment-author {
      font-weight: bold;
      grid-column: 1;
    }

    .comment-text {
      color: var(--app-color-text-secondary);
      grid-column: 3;
    }

    .comment-list response-icon {
      font-size: 16px;
      grid-column: 2;
    }

    .option-response {
      background: var(--app-color-warning-surface);
      padding: 0 var(--app-spacing-sm);
      border-top: 1px solid var(--app-color-border);
    }

    .footer {
      margin-left: calc(var(--app-spacing-md) * -1);
      margin-right: calc(var(--app-spacing-md) * -1);
      margin-bottom: calc(var(--app-spacing-md) * -1);
      margin-top: var(--app-spacing-md);
    }

    .closer {
      display: flex;
      width: 100%;
      background: transparent;
      border: none;
      border-top: 1px solid var(--app-color-border);
      padding: 0;
      height: 1.5em;
      cursor: pointer;
      align-items: center;
      justify-content: center;
      color: var(--app-color-warning-text);
    }

    .closer:hover {
      background-color: var(--app-color-warning-surface-alt);
    }

    .closer:focus-visible {
      outline: 2px solid var(--app-color-focus);
      outline-offset: -2px;
    }

    .closer app-icon {
      margin-bottom: -0.5ex;
    }
  `;

  private renderSectionRosters(
    candidate: BandEvent,
    participants: { [uid: string]: Participant }
  ) {
    const sectionIds = new Set(this.sections.map((s) => s.id));
    const sectionsWithMembers = this.sections.map((section) => ({
      id: section.id,
      name: section.name,
      emoji: section.emoji,
      members: this.members.filter((m) => m.section_id === section.id),
    }));

    const unassignedMembers = this.members.filter(
      (m) => !m.section_id || !sectionIds.has(m.section_id)
    );
    if (unassignedMembers.length > 0) {
      sectionsWithMembers.push({
        id: "unassigned",
        name: "Övriga",
        emoji: "🎵",
        members: unassignedMembers,
      });
    }

    const activeSections = sectionsWithMembers.filter(
      (s) => s.members.length > 0
    );
    const responses = Object.fromEntries(
      Object.entries(participants).map(([k, v]) => [k, v.attending])
    );

    return html`
      <div class="section-grid">
        ${activeSections.map(
          (s) => html`
            <div class="section-header">${s.emoji} ${s.name}</div>
            <div class="section-roster">
              <mini-roster
                .members=${s.members}
                .event=${candidate}
                .responses=${responses}
              ></mini-roster>
            </div>
          `
        )}
      </div>
    `;
  }

  private renderComments(participants: { [uid: string]: Participant }) {
    const comments = Object.values(participants)
      .filter((p) => p.comment && p.comment.trim().length > 0)
      .map((p) => {
        const member = this.getMemberData(p.uid);
        return {
          name: member ? member.display_name : "Okänd",
          comment: p.comment,
          uid: p.uid,
          response: p.attending,
        };
      });

    if (comments.length === 0) return html``;

    return html`
      <div class="comments-section">
        <div class="comment-list">
          ${comments.map(
            (c) => html`
              <span class="comment-author">${c.name}</span>
              <response-icon .response=${c.response}></response-icon>
              <span class="comment-text">${c.comment}</span>
            `
          )}
        </div>
      </div>
    `;
  }

  private renderCandidateBlock(candidate: BandEvent) {
    const participants = this.participantsByEvent[candidate.ref.id] || {};
    const values = Object.values(participants);
    const yesCount = values.filter((p) => p.attending === "yes").length;
    const noCount = values.filter((p) => p.attending === "no").length;
    const subCount = values.filter((p) => p.attending === "sub").length;
    const total = this.members.length || 1;

    return html`
      <div class="option-block">
        <div class="option-body">
          <div class="option-header">
            <date-box date=${candidate.start}></date-box>
            <div class="option-title-group">
              <div class="option-date-label">
                ${formatLongDate(candidate.start)}
              </div>
              ${candidate.description
                ? html`<div class="option-comment">
                    ${candidate.description}
                  </div>`
                : ""}
            </div>
            ${this.isAdmin && !this.cancelled
              ? html`
                  <app-button
                    variant="secondary"
                    icon="check_circle"
                    @click=${(ev: Event) => {
                      ev.stopPropagation();
                      this.confirmSelectCandidate = candidate;
                    }}
                  >
                    Välj datum
                  </app-button>
                `
              : ""}
          </div>

          <attendance-progress-bar
            .yes=${yesCount}
            .no=${noCount}
            .sub=${subCount}
            .total=${total}
          ></attendance-progress-bar>

          ${this.renderSectionRosters(candidate, participants)}
          ${this.renderComments(participants)}
        </div>

        <div class="option-response">
          <response-card
            .event=${candidate}
            uid=${this.effectiveUid}
            @click=${(ev: Event) => {
              ev.stopPropagation();
            }}
          ></response-card>
        </div>
      </div>
    `;
  }

  private renderMenu() {
    return html`
      <app-menu
        id="action-menu"
        label="Åtgärder för ${this.poll?.type || "omröstning"}"
      >
        ${this.poll?.cancelled
          ? html`
              <button
                type="button"
                class="menu-item"
                @click=${async (ev: Event) => {
                  ev.stopPropagation();
                  const poll = this.poll!.clone();
                  poll.cancelled = false;
                  await poll.ref.update(poll);
                  this.actionMenu.close();
                }}
              >
                <app-icon icon="history"></app-icon>
                <span>Återställ</span>
              </button>
              <button
                type="button"
                class="menu-item delete"
                @click=${(ev: Event) => {
                  ev.stopPropagation();
                  this.confirmDeleteOpen = true;
                  this.actionMenu.close();
                }}
              >
                <app-icon icon="delete"></app-icon>
                <span>Radera</span>
              </button>
            `
          : html`
              <button
                type="button"
                class="menu-item"
                @click=${(ev: Event) => {
                  ev.stopPropagation();
                  this.edit_snapshot = this.poll!.clone();
                  this.actionMenu.close();
                }}
              >
                <app-icon icon="edit"></app-icon>
                <span>Redigera omröstning</span>
              </button>
              <button
                type="button"
                class="menu-item"
                @click=${async (ev: Event) => {
                  ev.stopPropagation();
                  const poll = this.poll!.clone();
                  poll.cancelled = true;
                  await poll.ref.update(poll);
                  this.actionMenu.close();
                }}
              >
                <app-icon icon="cancel"></app-icon>
                <span>Ställ in</span>
              </button>
            `}
      </app-menu>
    `;
  }

  render() {
    if (!this.poll || this.candidates.length === 0) return html``;

    const earliestStart = this.candidates[0].start;
    const datesSummary = this.candidates
      .map((c) => formatShortDate(c.start))
      .join(", ");
    const stackClass =
      this.candidates.length >= 3
        ? "stack-3"
        : this.candidates.length === 2
        ? "stack-2"
        : "";

    return html`
      <div class="content">
        <div class="date-stack ${stackClass}" @click=${this.handleDateBoxClick}>
          ${this.candidates.length >= 3
            ? html`<div
                class="date-stack-card layer-2"
                aria-hidden="true"
              ></div>`
            : ""}
          ${this.candidates.length >= 2
            ? html`<div
                class="date-stack-card layer-1"
                aria-hidden="true"
              ></div>`
            : ""}
          <date-box date=${earliestStart}></date-box>
        </div>

        <div class="info">
          <div class="title-row">
            <h2 class="title truncate-in-summary">
              ${this.cancelled
                ? this.poll.type
                : html`
                    <button
                      type="button"
                      class="card-toggle truncate-in-summary"
                      aria-expanded=${this.selected ? "true" : "false"}
                      @click=${this.handleToggle}
                    >
                      ${this.poll.type}
                    </button>
                  `}
            </h2>
            <span class="badge poll">Omröstning</span>
          </div>
          <div class="meta">
            <div class="meta-item truncate-in-summary">
              <app-icon icon="how_to_vote" style="font-size: 16px;"></app-icon>
              <span class="truncate-in-summary">${datesSummary}</span>
            </div>
            ${this.poll.location
              ? html`
                  <div class="meta-item location truncate-in-summary">
                    <app-icon icon="place" style="font-size: 16px;"></app-icon>
                    <span class="truncate-in-summary">
                      <a
                        href="http://maps.google.se/maps?q=${encodeURIComponent(
                          this.poll.location
                        )}"
                        target="_blank"
                        @click=${(ev: MouseEvent) => {
                          if (this.selected) {
                            ev.stopPropagation();
                          }
                        }}
                        >${this.poll.location}</a
                      >
                    </span>
                  </div>
                `
              : ""}
          </div>
          <div class="description">
            ${this.cancelled
              ? html`<span class="badge cancelled">Inställt</span>`
              : this.poll.description
              ? html`${unsafeHTML(
                  DOMPurify.sanitize(
                    marked.parse(this.poll.description) as string
                  )
                )}`
              : ""}
          </div>
        </div>

        <response-icon
          .response=${this.allDatesResponded ? "yes" : undefined}
        ></response-icon>
        ${this.renderMenu()}

        <div class="options-list">
          ${this.candidates.map((c) => this.renderCandidateBlock(c))}
        </div>
      </div>

      ${this.selected
        ? html`
            <div class="footer">
              <button
                type="button"
                class="closer"
                aria-label="Fäll ihop ${this.poll.type}"
                @click=${this.handleClose}
              >
                <app-icon icon="arrow_drop_up"></app-icon>
              </button>
            </div>
          `
        : ""}

      <app-dialog
        heading="Redigera omröstning"
        ?open=${!!this.edit_snapshot}
        @closed=${() => {
          this.edit_snapshot = null;
        }}
        hideCloseButton
      >
        ${this.edit_snapshot
          ? html`
              <poll-editor
                .data=${this.edit_snapshot}
                .candidates=${this.candidates}
              ></poll-editor>
              <app-button
                slot="primaryAction"
                variant="primary"
                @click=${this.saveAndClose}
                >Spara</app-button
              >
              <app-button
                slot="secondaryAction"
                variant="secondary"
                @click=${() => (this.edit_snapshot = null)}
                >Avbryt</app-button
              >
            `
          : ""}
      </app-dialog>

      <app-dialog
        heading="Radera omröstning"
        ?open=${this.confirmDeleteOpen}
        @closed=${() => {
          this.confirmDeleteOpen = false;
        }}
      >
        <p>
          Är du säker på att du vill ta bort den här omröstningen? Detta går
          inte att ångra.
        </p>
        <app-button
          slot="primaryAction"
          variant="primary"
          @click=${() => this.deletePoll()}
          >Radera</app-button
        >
        <app-button
          slot="secondaryAction"
          variant="secondary"
          @click=${() => (this.confirmDeleteOpen = false)}
          >Avbryt</app-button
        >
      </app-dialog>

      <app-dialog
        heading="Bekräfta datumval"
        ?open=${!!this.confirmSelectCandidate}
        @closed=${() => {
          this.confirmSelectCandidate = null;
        }}
      >
        ${this.confirmSelectCandidate
          ? html`
              <p>
                Vill du välja
                <strong
                  >${formatLongDate(this.confirmSelectCandidate.start)}</strong
                >
                för <strong>${this.poll.type}</strong>?
              </p>
              <p>
                Det valda datumet blir en vanlig händelse med alla befintliga
                svar kvar, och övriga datumförslag döljs.
              </p>
            `
          : ""}
        <app-button
          slot="primaryAction"
          variant="primary"
          ?disabled=${this.selecting}
          @click=${() => this.confirmSelectDate()}
          >Bekräfta</app-button
        >
        <app-button
          slot="secondaryAction"
          variant="secondary"
          ?disabled=${this.selecting}
          @click=${() => (this.confirmSelectCandidate = null)}
          >Avbryt</app-button
        >
      </app-dialog>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "poll-card": PollCard;
  }
}
