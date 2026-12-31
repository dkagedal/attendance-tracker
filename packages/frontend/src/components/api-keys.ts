import { LitElement, html, css } from "lit";
import { customElement, property, state, query } from "lit/decorators.js";
import {
  collection,
  query as firestoreQuery,
  onSnapshot,
  deleteDoc,
  doc,
  setDoc,
  Timestamp,
  orderBy,
} from "firebase/firestore";
import { db } from "../storage";
import "./app-button";
import "./app-dialog";
import "./app-toast";
import { generateRandomSecret } from "../secret";

interface ApiKey {
  id: string;
  name: string;
  createdAt: Timestamp;
  isReadonly: boolean;
}

@customElement("api-keys")
export class ApiKeys extends LitElement {
  @property({ type: String })
  uid: string;

  @state()
  keys: ApiKey[] = [];

  @state()
  showCreateDialog = false;

  @state()
  newKeyToken = "";

  @state()
  deletingKeyId: string | null = null;

  @state()
  copiedToastVisible = false;

  private copyToastTimer: number | null = null;

  @query("#key-name")
  keyNameInput: HTMLInputElement;

  @query("#key-readonly")
  keyReadonlyInput: HTMLInputElement;

  private unsubscribe: (() => void) | null = null;

  updated(changedProperties: Map<string, any>) {
    if (changedProperties.has("uid") && this.uid) {
      if (this.unsubscribe) {
        this.unsubscribe();
      }

      const keysRef = collection(db, "users", this.uid, "apikeys");
      const q = firestoreQuery(keysRef, orderBy("createdAt", "desc"));

      this.unsubscribe = onSnapshot(q, (snapshot) => {
        this.keys = snapshot.docs.map((d) => ({
          id: d.id,
          name: d.data().name,
          createdAt: d.data().createdAt,
          isReadonly: d.data().readonly || false,
        }));
      });
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this.unsubscribe) {
      this.unsubscribe();
    }
    if (this.copyToastTimer !== null) {
      window.clearTimeout(this.copyToastTimer);
    }
  }

  async createKey() {
    const name = this.keyNameInput.value.trim();
    if (!name) return;

    const isReadonly = this.keyReadonlyInput.checked;
    const randomPart = generateRandomSecret();
    const token = `at_${this.uid}_${randomPart}`;

    await setDoc(doc(db, "users", this.uid, "apikeys", token), {
      name: name,
      createdAt: Timestamp.now(),
      readonly: isReadonly,
    });

    this.newKeyToken = token;
    this.showCreateDialog = false;
  }

  async deleteKey(tokenId: string) {
    this.deletingKeyId = null;
    await deleteDoc(doc(db, "users", this.uid, "apikeys", tokenId));
  }

  copyToken(token: string) {
    navigator.clipboard.writeText(token);
    this.copiedToastVisible = true;
    if (this.copyToastTimer !== null) {
      window.clearTimeout(this.copyToastTimer);
    }
    this.copyToastTimer = window.setTimeout(() => {
      this.copiedToastVisible = false;
      this.copyToastTimer = null;
    }, 3000);
  }

  static styles = css`
    :host {
      display: block;
      padding: var(--app-spacing-md);
      max-width: 800px;
      margin: 0 auto;
    }
    h1 {
      margin-top: 0;
      font-size: 1.5em;
      color: var(--app-color-primary);
    }
    .key-list {
      display: flex;
      flex-direction: column;
      gap: var(--app-spacing-md);
      margin-top: var(--app-spacing-md);
    }
    .key-card {
      background: var(--app-color-surface);
      border: 1px solid var(--app-color-border);
      border-radius: var(--app-radius-md);
      padding: var(--app-spacing-md);
      box-shadow: var(--app-shadow-sm);
      display: flex;
      flex-direction: column;
      gap: var(--app-spacing-sm);
    }
    .key-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .key-name {
      font-weight: bold;
      font-size: 1.1em;
    }
    .key-badge {
      font-size: 0.8em;
      padding: 2px 6px;
      border-radius: 4px;
      background: var(--app-color-badge-muted-bg);
      color: var(--app-color-badge-muted-text);
      border: 1px solid transparent;
    }
    .key-badge.readonly {
      background: var(--app-color-primary-surface);
      color: var(--app-color-primary-text);
      border-color: var(--app-color-primary-border);
    }
    .key-badge.readwrite {
      background: var(--app-color-danger-surface);
      color: var(--app-color-danger-text);
      border-color: var(--app-color-danger-border);
    }
    .key-token-container {
      display: flex;
      align-items: center;
      gap: var(--app-spacing-sm);
      background: var(--app-color-background);
      color: var(--app-color-text);
      border: 1px solid var(--app-color-border);
      padding: var(--app-spacing-sm);
      border-radius: var(--app-radius-sm);
      font-family: monospace;
      word-break: break-all;
    }
    .delete-btn {
      color: var(--app-color-danger-text);
      margin-left: auto;
    }
    .form-group {
      display: flex;
      flex-direction: column;
      gap: 4px;
      margin-bottom: 16px;
    }
    .form-group label {
      font-weight: bold;
    }
    .form-group input[type="text"] {
      padding: 8px;
      background-color: var(--app-color-surface);
      color: var(--app-color-text);
      border: 1px solid var(--app-color-border-strong);
      border-radius: 4px;
    }
    .form-group input[type="text"]::placeholder {
      color: var(--app-color-placeholder);
      opacity: 1;
    }
    .form-group input[type="text"]:focus-visible {
      border-color: var(--app-color-focus);
      outline: 2px solid var(--app-color-focus);
      outline-offset: 1px;
    }
    .checkbox-group {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .new-key-alert {
      background: var(--app-color-success-surface);
      color: var(--app-color-success-text);
      border: 1px solid var(--app-color-success-border);
      padding: var(--app-spacing-md);
      border-radius: var(--app-radius-md);
      margin-bottom: var(--app-spacing-md);
    }
  `;

  render() {
    return html`
      <div class="header">
        <h1>Mina API-nycklar</h1>
        <p>
          Här kan du skapa anpassade API-nycklar för att använda med externa
          script och integrationer.
        </p>
        <app-button
          variant="primary"
          icon="add"
          @click=${() => (this.showCreateDialog = true)}
          >Skapa ny nyckel</app-button
        >
      </div>

      ${this.copiedToastVisible
        ? html` <app-toast>Nyckeln kopierad till urklipp!</app-toast> `
        : ""}
      ${this.newKeyToken
        ? html`
            <div class="new-key-alert">
              <strong>Nyckel skapad!</strong>
              <p>Kopiera din nya API-nyckel nu.</p>
              <div class="key-token-container">
                <span>${this.newKeyToken}</span>
                <app-button
                  variant="icon"
                  icon="content_copy"
                  label="Kopiera ny API-nyckel"
                  @click=${() => this.copyToken(this.newKeyToken)}
                ></app-button>
              </div>
              <div style="margin-top: 8px;">
                <app-button
                  variant="secondary"
                  @click=${() => (this.newKeyToken = "")}
                  >Stäng</app-button
                >
              </div>
            </div>
          `
        : ""}

      <div class="key-list">
        ${this.keys.length === 0
          ? html` <p>Du har inga API-nycklar än.</p> `
          : ""}
        ${this.keys.map(
          (key) => html`
            <div class="key-card">
              <div class="key-header">
                <span class="key-name">${key.name}</span>
                <span
                  class="key-badge ${key.isReadonly ? "readonly" : "readwrite"}"
                >
                  ${key.isReadonly
                    ? "Skrivskyddad (Endast Läs)"
                    : "Full åtkomst (Läs/Skriv)"}
                </span>
              </div>
              <div
                style="font-size: 0.8em; color: var(--app-color-text-secondary);"
              >
                Skapad: ${key.createdAt.toDate().toLocaleString("sv-SE")}
              </div>
              <div class="key-token-container">
                <span>${key.id}</span>
                <app-button
                  variant="icon"
                  icon="content_copy"
                  label="Kopiera ${key.name}"
                  @click=${() => this.copyToken(key.id)}
                ></app-button>
                <app-button
                  class="delete-btn"
                  variant="icon"
                  icon="delete"
                  label="Ta bort ${key.name}"
                  @click=${() => (this.deletingKeyId = key.id)}
                ></app-button>
              </div>
            </div>
          `
        )}
      </div>

      <app-dialog
        ?open=${this.showCreateDialog}
        heading="Skapa ny API-nyckel"
        @closed=${() => (this.showCreateDialog = false)}
      >
        <div class="form-group">
          <label for="key-name">Namn</label>
          <input type="text" id="key-name" placeholder="T.ex. Mitt script" />
        </div>
        <div class="form-group checkbox-group">
          <input type="checkbox" id="key-readonly" checked />
          <label for="key-readonly">Skrivskyddad (Endast läsrättigheter)</label>
        </div>
        <p style="font-size: 0.9em; color: var(--app-color-text-secondary);">
          Skrivskyddade nycklar kan bara hämta data (GET-förfrågningar) och kan
          inte ändra eller ta bort händelser.
        </p>

        <app-button
          slot="primaryAction"
          variant="primary"
          @click=${this.createKey}
          >Skapa</app-button
        >
        <app-button
          slot="secondaryAction"
          variant="secondary"
          @click=${() => (this.showCreateDialog = false)}
          >Avbryt</app-button
        >
      </app-dialog>

      <app-dialog
        ?open=${!!this.deletingKeyId}
        heading="Ta bort API-nyckel"
        @closed=${() => (this.deletingKeyId = null)}
      >
        <p>
          Är du säker på att du vill ta bort denna API-nyckel? Eventuella script
          som använder den kommer sluta fungera.
        </p>
        <app-button
          slot="primaryAction"
          variant="primary"
          @click=${() => {
            if (this.deletingKeyId) {
              this.deleteKey(this.deletingKeyId);
            }
          }}
          >Ta bort</app-button
        >
        <app-button
          slot="secondaryAction"
          variant="secondary"
          @click=${() => (this.deletingKeyId = null)}
          >Avbryt</app-button
        >
      </app-dialog>
    `;
  }
}
