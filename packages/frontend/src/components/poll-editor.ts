import { css, html, LitElement } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { doc, writeBatch } from "firebase/firestore";
import { db } from "../storage";
import { band } from "../model/band";
import { BandEvent } from "../model/bandevent";
import { Poll, PollFromDb } from "../model/poll";
import "./app-input";
import { AppInput } from "./app-input";
import "./app-button";

interface DateOptionDraft {
  key: number;
  eventId?: string;
  date: string;
  comment: string;
}

@customElement("poll-editor")
export class PollEditor extends LitElement {
  @property({ type: Object, attribute: false })
  data: Poll = PollFromDb.empty();

  @property({ type: Array, attribute: false })
  candidates: BandEvent[] = [];

  @state()
  private _options: DateOptionDraft[] = [];

  @state()
  private _errorMessage: string = "";

  @query("#type")
  typeInput!: AppInput;

  private _nextKey = 1;

  willUpdate(changedProperties: Map<string, any>) {
    if (changedProperties.has("data") || changedProperties.has("candidates")) {
      this._errorMessage = "";
      if (this.candidates && this.candidates.length > 0) {
        this._options = this.candidates.map((c) => ({
          key: this._nextKey++,
          eventId: c.ref.id,
          date: (c.start || "").split("T")[0],
          comment: c.description || "",
        }));
      } else if (!this.isEditMode) {
        this._options = [
          { key: this._nextKey++, date: "", comment: "" },
          { key: this._nextKey++, date: "", comment: "" },
        ];
      } else {
        this._options = [{ key: this._nextKey++, date: "", comment: "" }];
      }
    }
  }

  get isEditMode(): boolean {
    return !!this.data?.ref?.dbref;
  }

  reset() {
    this.data = PollFromDb.empty();
    this.candidates = [];
    this._errorMessage = "";
    this._options = [
      { key: this._nextKey++, date: "", comment: "" },
      { key: this._nextKey++, date: "", comment: "" },
    ];
  }

  private addOption() {
    this._options = [
      ...this._options,
      { key: this._nextKey++, date: "", comment: "" },
    ];
    this._errorMessage = "";
  }

  private removeOption(key: number) {
    if (this._options.length <= 1) return;
    this._options = this._options.filter((o) => o.key !== key);
    this._errorMessage = "";
  }

  private updateOptionDate(key: number, value: string) {
    this._options = this._options.map((o) =>
      o.key === key ? { ...o, date: value } : o
    );
    this._errorMessage = "";
  }

  private updateOptionComment(key: number, value: string) {
    this._options = this._options.map((o) =>
      o.key === key ? { ...o, comment: value } : o
    );
  }

  checkValidity(): boolean {
    this._errorMessage = "";
    if (this.data.cancelled) {
      return true;
    }

    const typeValid =
      this.typeInput?.checkValidity() && !!this.data.type?.trim();
    if (!typeValid) {
      this._errorMessage = "Ange en typ för händelsen.";
      return false;
    }

    const minDates = this.isEditMode ? 1 : 2;
    if (this._options.length < minDates) {
      this._errorMessage =
        minDates === 2
          ? "Lägg till minst två datumförslag."
          : "Lägg till minst ett datumförslag.";
      return false;
    }

    const seenDates = new Set<string>();
    for (const opt of this._options) {
      if (!opt.date) {
        this._errorMessage = "Fyll i alla datumförslag.";
        return false;
      }
      if (seenDates.has(opt.date)) {
        this._errorMessage = "Samma datum kan inte läggas till flera gånger.";
        return false;
      }
      seenDates.add(opt.date);
    }

    return true;
  }

  async save(bandId: string): Promise<void> {
    if (!this.checkValidity()) {
      throw new Error(this._errorMessage || "Invalid poll data");
    }

    const bandRef = band(db, bandId);
    const batch = writeBatch(db);
    const trimmedType = this.data.type.trim();
    const trimmedLocation = this.data.location?.trim() || "";
    const trimmedDesc = this.data.description?.trim() || "";

    if (!this.isEditMode) {
      const pollDocRef = doc(bandRef.polls().dbref.withConverter(null));
      const pollPayload: Record<string, any> = {
        type: trimmedType,
        cancelled: false,
        resolved: null,
      };
      if (trimmedLocation) pollPayload.location = trimmedLocation;
      if (trimmedDesc) pollPayload.description = trimmedDesc;
      batch.set(pollDocRef, pollPayload);

      for (const opt of this._options) {
        const eventDocRef = doc(bandRef.events().dbref.withConverter(null));
        const eventPayload: Record<string, any> = {
          type: trimmedType,
          start: opt.date,
          cancelled: false,
          poll_id: pollDocRef.id,
        };
        if (opt.comment.trim()) {
          eventPayload.description = opt.comment.trim();
        }
        batch.set(eventDocRef, eventPayload);
      }

      await batch.commit();
      return;
    }

    // Edit existing poll
    const pollDocRef = this.data.ref.dbref.withConverter(null);
    const pollPayload: Record<string, any> = {
      type: trimmedType,
      cancelled: !!this.data.cancelled,
      resolved: this.data.resolved ?? null,
    };
    if (trimmedLocation) pollPayload.location = trimmedLocation;
    if (trimmedDesc) pollPayload.description = trimmedDesc;
    batch.set(pollDocRef, pollPayload);

    const keptEventIds = new Set<string>();
    for (const opt of this._options) {
      if (opt.eventId) {
        keptEventIds.add(opt.eventId);
        const eventDocRef = bandRef
          .event(opt.eventId)
          .dbref.withConverter(null);
        const eventPayload: Record<string, any> = {
          type: trimmedType,
          start: opt.date,
          cancelled: false,
          poll_id: this.data.ref.id,
        };
        if (opt.comment.trim()) {
          eventPayload.description = opt.comment.trim();
        }
        batch.set(eventDocRef, eventPayload);
      } else {
        const eventDocRef = doc(bandRef.events().dbref.withConverter(null));
        const eventPayload: Record<string, any> = {
          type: trimmedType,
          start: opt.date,
          cancelled: false,
          poll_id: this.data.ref.id,
        };
        if (opt.comment.trim()) {
          eventPayload.description = opt.comment.trim();
        }
        batch.set(eventDocRef, eventPayload);
      }
    }

    for (const existing of this.candidates) {
      if (!keptEventIds.has(existing.ref.id)) {
        batch.delete(existing.ref.dbref.withConverter(null));
      }
    }

    await batch.commit();
  }

  static styles = css`
    :host {
      display: block;
    }

    app-input {
      width: 100%;
    }

    .dates-section {
      margin-top: var(--app-spacing-sm);
    }

    .dates-header {
      font-size: var(--app-font-size-sm);
      font-weight: var(--app-font-weight-medium);
      color: var(--app-color-text-secondary);
      margin-bottom: var(--app-spacing-xs);
    }

    .date-row {
      display: grid;
      grid-template-columns: minmax(130px, 1fr) 1.3fr auto;
      gap: var(--app-spacing-xs);
      align-items: start;
      margin-bottom: var(--app-spacing-xs);
    }

    .date-row app-input {
      margin-bottom: 0;
    }

    .remove-btn {
      margin-top: 2px;
      color: var(--app-color-text-secondary);
    }

    .add-date-row {
      margin-top: var(--app-spacing-xs);
    }

    .error-msg {
      color: var(--app-color-danger-text);
      font-size: var(--app-font-size-sm);
      margin-top: var(--app-spacing-sm);
    }
  `;

  render() {
    const isCancelled = !!this.data.cancelled;

    return html`
      <app-input
        label="Typ"
        id="type"
        type="text"
        required
        ?disabled=${isCancelled}
        .value="${this.data.type}"
        @input=${(e: CustomEvent) => {
          this.data.type = (e.target as AppInput).value;
        }}
      ></app-input>
      <app-input
        label="Plats"
        id="location"
        type="text"
        ?disabled=${isCancelled}
        .value="${this.data.location || ""}"
        @input=${(e: CustomEvent) => {
          this.data.location = (e.target as AppInput).value;
        }}
      ></app-input>
      <app-input
        label="Beskrivning"
        id="desc"
        multiline
        ?disabled=${isCancelled}
        .value="${this.data.description || ""}"
        @input=${(e: CustomEvent) => {
          this.data.description = (e.target as AppInput).value;
        }}
      ></app-input>

      <div class="dates-section">
        <div class="dates-header">Datumförslag</div>
        ${this._options.map(
          (opt) => html`
            <div class="date-row">
              <app-input
                type="date"
                required
                ?disabled=${isCancelled}
                .value=${opt.date}
                @input=${(e: CustomEvent) =>
                  this.updateOptionDate(opt.key, (e.target as AppInput).value)}
              ></app-input>
              <app-input
                type="text"
                placeholder="Kommentar (valfritt)"
                ?disabled=${isCancelled}
                .value=${opt.comment}
                @input=${(e: CustomEvent) =>
                  this.updateOptionComment(
                    opt.key,
                    (e.target as AppInput).value
                  )}
              ></app-input>
              <app-button
                class="remove-btn"
                variant="icon"
                icon="delete"
                label="Ta bort datum"
                ?disabled=${isCancelled || this._options.length <= 1}
                @click=${() => this.removeOption(opt.key)}
              ></app-button>
            </div>
          `
        )}
        <div class="add-date-row">
          <app-button
            variant="secondary"
            icon="add"
            ?disabled=${isCancelled}
            @click=${() => this.addOption()}
          >
            Lägg till datum
          </app-button>
        </div>
      </div>

      ${this._errorMessage
        ? html`<div class="error-msg">${this._errorMessage}</div>`
        : ""}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "poll-editor": PollEditor;
  }
}
