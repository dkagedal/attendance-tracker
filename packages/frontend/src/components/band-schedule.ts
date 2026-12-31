import {
  onSnapshot,
  orderBy,
  query as firestoreQuery,
  Timestamp,
  where,
} from "firebase/firestore";
import { css, html, LitElement } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { UID } from "../datamodel";
import { db } from "../storage";
import { BandEvent } from "../model/bandevent";
import { Poll } from "../model/poll";
import { band, Band } from "../model/band";
import { Member } from "../model/member";
import "./event-card";
import "./poll-card";

type ScheduleItem =
  | { kind: "event"; key: string; sortKey: string; event: BandEvent }
  | {
      kind: "poll";
      key: string;
      sortKey: string;
      poll: Poll;
      candidates: BandEvent[];
    };

@customElement("band-schedule")
export class BandSchedule extends LitElement {
  @property({ type: String })
  uid: UID = "";

  @property({ type: String })
  bandid: string | null = null;

  @property({ type: String })
  bandName: string = "";

  @property({ type: Boolean })
  isAdmin = false;

  @property({ type: Array, attribute: false })
  events: BandEvent[] = [];

  @state()
  polls: Poll[] = [];

  @state()
  loaded = false;

  @property({ type: String, attribute: "selected" })
  selected_event_id: string | null = null;

  @state()
  selected_event: BandEvent | null = null;

  @property({ type: Array, attribute: false })
  members: Member[] = [];

  @state()
  bandData: Band | null = null;

  private _unsubscribeGigs: () => void = () => {};
  private _unsubscribePolls: () => void = () => {};
  private _unsubscribeMembers: () => void = () => {};
  private _unsubscribeBand: () => void = () => {};

  updated(changedProperties: any) {
    if (changedProperties.has("bandid")) {
      this.fetchGigs();
      this.fetchPolls();
      this.fetchMembers();
      this.fetchBandData();
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this._unsubscribeGigs();
    this._unsubscribePolls();
    this._unsubscribeMembers();
    this._unsubscribeBand();
  }

  fetchGigs() {
    this._unsubscribeGigs();
    if (!this.bandid) {
      this.events = [];
      this.loaded = false;
      return;
    }

    const now = Timestamp.now();
    const nowMinus24h = new Timestamp(now.seconds - 86400, 0).toDate();
    const yesterday = nowMinus24h.toISOString().split("T")[0];

    const bandRef = band(db, this.bandid);
    const q = firestoreQuery(
      bandRef.events().dbref,
      where("start", ">=", yesterday),
      orderBy("start")
    );

    this._unsubscribeGigs = onSnapshot(q, (snapshot) => {
      this.events = snapshot.docs.map((doc) => doc.data());
      this.loaded = true;

      for (const event of this.events) {
        if (event.ref.id === this.selected_event_id) {
          if (event.cancelled) {
            this.setSelectedId(null);
          } else {
            this.selected_event = event;
          }
          break;
        }
      }
    });
  }

  fetchPolls() {
    this._unsubscribePolls();
    if (!this.bandid) {
      this.polls = [];
      return;
    }

    const bandRef = band(db, this.bandid);
    const q = firestoreQuery(
      bandRef.polls().dbref,
      where("resolved", "==", null)
    );

    this._unsubscribePolls = onSnapshot(q, (snapshot) => {
      this.polls = snapshot.docs.map((doc) => doc.data());

      if (this.selected_event_id?.startsWith("poll:")) {
        const selectedPollId = this.selected_event_id.slice("poll:".length);
        const match = this.polls.find((p) => p.ref.id === selectedPollId);
        if (!match || match.cancelled) {
          this.setSelectedId(null);
        }
      }
    });
  }

  fetchMembers() {
    this._unsubscribeMembers();
    if (!this.bandid) {
      this.members = [];
      return;
    }

    const bandRef = band(db, this.bandid);
    const q = firestoreQuery(bandRef.members().dbref);

    this._unsubscribeMembers = onSnapshot(q, (snapshot) => {
      this.members = snapshot.docs.map((doc) => doc.data());
      this.members.sort((m1, m2) => m1.id.localeCompare(m2.id));
    });
  }

  fetchBandData() {
    this._unsubscribeBand();
    if (!this.bandid) {
      this.bandData = null;
      return;
    }

    const bandRef = band(db, this.bandid);
    this._unsubscribeBand = onSnapshot(bandRef.dbref, (snapshot) => {
      if (snapshot.exists()) {
        this.bandData = snapshot.data();
      }
    });
  }

  private getScheduleItems(): ScheduleItem[] {
    const candidatesByPoll = new Map<string, BandEvent[]>();
    const items: ScheduleItem[] = [];

    for (const event of this.events) {
      if (event.poll_id) {
        if (!event.cancelled) {
          const list = candidatesByPoll.get(event.poll_id) || [];
          list.push(event);
          candidatesByPoll.set(event.poll_id, list);
        }
      } else {
        items.push({
          kind: "event",
          key: event.ref.id,
          sortKey: event.start,
          event,
        });
      }
    }

    for (const poll of this.polls) {
      if (poll.resolved) continue;
      const candidates = candidatesByPoll.get(poll.ref.id);
      if (!candidates || candidates.length === 0) continue;
      items.push({
        kind: "poll",
        key: `poll:${poll.ref.id}`,
        sortKey: candidates[0].start,
        poll,
        candidates,
      });
    }

    items.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
    return items;
  }

  static get styles() {
    return css`
      .top {
        width: 100%;
      }
      .list {
        display: flex;
        flex-direction: column;
        margin-bottom: var(--app-spacing-md);
        container-type: inline-size;
        max-width: 60ch;
        margin: auto;
        gap: var(--app-spacing-md);
      }
      .visually-hidden {
        position: absolute !important;
        clip-path: inset(50%) !important;
        overflow: hidden !important;
        width: 1px !important;
        height: 1px !important;
        margin: -1px !important;
        padding: 0 !important;
        border: 0 !important;
        white-space: nowrap !important;
      }
    `;
  }

  render() {
    const items = this.getScheduleItems();

    return html`
      <div class="top" @click=${(_: Event) => this.setSelectedId(null)}>
        <h1 class="visually-hidden">
          ${this.bandName ? `Schema – ${this.bandName}` : "Schema"}
        </h1>
        <div class="list">
          ${repeat(
            items,
            (item) => item.key,
            (item: ScheduleItem) => {
              const selected = this.selected_event_id === item.key;
              if (item.kind === "poll") {
                return html`
                  <poll-card
                    id="item-${item.key}"
                    .poll=${item.poll}
                    .candidates=${item.candidates}
                    .members=${this.members}
                    .sections=${this.bandData?.sections || []}
                    bandid=${this.bandid || ""}
                    uid=${this.uid}
                    ?isAdmin=${this.isAdmin}
                    ?selected=${selected}
                    @select=${(ev: CustomEvent) => {
                      ev.stopPropagation();
                      this.setSelectedId(item.key);
                    }}
                    @close=${(ev: CustomEvent) => {
                      ev.stopPropagation();
                      this.setSelectedId(null);
                    }}
                  ></poll-card>
                `;
              }
              const e = item.event;
              return html`
                <event-card
                  id="item-${item.key}"
                  .event=${e}
                  .members=${this.members}
                  .sections=${this.bandData?.sections || []}
                  uid=${this.uid}
                  ?selected=${selected}
                  @select=${(ev: CustomEvent) => {
                    ev.stopPropagation();
                    this.setSelected(e);
                  }}
                  @close=${(ev: CustomEvent) => {
                    ev.stopPropagation();
                    this.setSelectedId(null);
                  }}
                ></event-card>
              `;
            }
          )}
          ${this.loaded && items.length === 0
            ? html`
                <div
                  style="text-align: center; padding: 40px; color: var(--app-color-text-secondary);"
                >
                  Inget planerat
                </div>
              `
            : ""}
        </div>
      </div>
    `;
  }

  setSelected(gig: BandEvent | null) {
    this.selected_event = gig;
    this.setSelectedId(gig?.ref?.id || null);
  }

  setSelectedId(id: string | null) {
    if (id == this.selected_event_id) {
      return;
    }
    console.log("changing selection:", this.selected_event_id, "->", id);

    if (!id || id.startsWith("poll:")) {
      this.selected_event = null;
    }
    this.selected_event_id = id || null;

    if (id) {
      this.updateComplete.then(() => {
        const newTarget = this.shadowRoot?.getElementById(`item-${id}`);
        newTarget?.scrollIntoView({
          behavior: "smooth",
          block: "nearest",
        });
      });
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "band-schedule": BandSchedule;
  }
}
