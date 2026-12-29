import "./profile-editor";
import { LitElement, html, css } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import "./app-drawer";
import { AppDrawer } from "./app-drawer";
import "./app-dialog";
import { AppDialog } from "./app-dialog";
import "./app-menu";
import { AppMenu } from "./app-menu";
import { FirebaseApp } from "firebase/app";
import {
  deleteDoc,
  DocumentSnapshot,
  onSnapshot,
  QueryDocumentSnapshot,
  QuerySnapshot,
} from "firebase/firestore";
import {
  Auth,
  getAuth,
  getRedirectResult,
  onAuthStateChanged,
  signOut,
  User as FirebaseUser,
} from "firebase/auth";
import { CreateJoinRequest, db, getHostBand } from "../storage";
import "./login-dialog";
import "./band-schedule";
import "./band-overview";
import "./calendar-subscription";
import "./api-keys";
import "./app-toast";
import { AppToast } from "./app-toast";
import { EventEditor } from "./event-editor";
import "./poll-editor";
import { PollEditor } from "./poll-editor";
import { repeat } from "lit/directives/repeat.js";
import { BandEventFromDb } from "../model/bandevent";
import { User } from "../datamodel";
import { band } from "../model/band";
import { ProfileEditor } from "./profile-editor";
import { Member } from "../model/member";
import { JoinRequest, JoinRequestReference } from "../model/joinrequest";

interface BandMap {
  [key: string]: { display_name: string };
}

interface ErrorMessage {
  id: number;
  message: string;
  details: string;
}

var hostBand = undefined;
async function bandFromHostname(): Promise<string | null> {
  if (hostBand === undefined) {
    hostBand = await getHostBand(location.hostname);
  }
  return hostBand;
}

// Returns the URL path for accessing a given band.
async function bandUrlPath(bandId: string): Promise<string> {
  const isDefault = (await bandFromHostname()) == bandId;
  return isDefault ? "/" : `/${bandId}`;
}

// Figure out the current band id, based on URL and default host mappingin the database.
async function extractBandId(): Promise<string | null> {
  const s = location.pathname.split("/")[1];
  if (s.length > 0 && s != "_") {
    return s;
  }
  return await bandFromHostname();
}

const LAST_BAND_STORAGE_KEY = "lastBandId";

function getLastBandId(): string | null {
  try {
    return localStorage.getItem(LAST_BAND_STORAGE_KEY);
  } catch {
    return null;
  }
}

function setLastBandId(bandId: string): void {
  try {
    localStorage.setItem(LAST_BAND_STORAGE_KEY, bandId);
  } catch {
    // Ignore storage errors (e.g. private browsing or disabled storage).
  }
}

@customElement("app-main")
export class AppMain extends LitElement {
  @property({ type: Object, attribute: false })
  app: FirebaseApp = null;

  // The things we're waiting for initial values for.
  @state()
  loading: Set<string> = new Set(["auth", "bandid"]);

  @state()
  loadingSchedule: boolean = false;

  @state()
  firebaseUser: FirebaseUser | null = null;

  // Has a join request been filed?
  @property({ type: Boolean })
  registered = false;

  @state()
  bandid: string = null;

  @property({ type: Object, attribute: false })
  bands: BandMap = {};

  @property({ attribute: false })
  errorMessages: Array<ErrorMessage> = [];

  @state()
  joinRequests: QueryDocumentSnapshot<JoinRequest>[] = [];

  @state()
  currentView: "schedule" | "overview" | "calendar" | "apikeys" = "schedule";

  @state()
  membership: Member = null;

  @query("app-dialog#add-dialog")
  addDialog: AppDialog;

  @query("#add-dialog-editor")
  addDialogEditor: EventEditor;

  @query("#add-dialog-poll-editor")
  addDialogPollEditor: PollEditor;

  @state()
  addDialogMode: "event" | "poll" = "event";

  @query("app-drawer")
  drawer: AppDrawer;

  @query("profile-editor")
  profileEditor: ProfileEditor;

  @query("app-dialog#settings")
  profileEditorDialog: AppDialog;

  @query("#profile-menu")
  profileMenu!: AppMenu;

  @state()
  loginDialogOpen = false;

  auth: Auth = null;
  subscriptions: Map<string, () => void> = new Map();

  subscribe(key: string, fn: () => void) {
    this.unsubscribe(key);
    this.subscriptions.set(key, fn);
  }

  unsubscribe(key: string) {
    const fn = this.subscriptions.get(key);
    if (fn) {
      fn();
      this.subscriptions.delete(key);
    }
  }

  constructor() {
    super();
    // Force registration of side-effect components
    console.log(
      "[app-main] Ensuring components:",
      AppDrawer,
      AppDialog,
      AppToast
    );
    console.log("[app-main] Constructed");
  }

  async updated(changedProperties: Map<string, any>) {
    console.log("[app-main] Properties changed:", changedProperties);
    if (changedProperties.has("app") && this.app) {
      console.log("[app-main] Connected to app");
      this.auth = getAuth(this.app);
      this.auth.useDeviceLanguage();

      // Check if we're back after a redirect login.
      const loginResult = await getRedirectResult(this.auth);
      if (loginResult) {
        // We don't really need this result, since we'll also get it in the onAuthStateChanged callback.
        console.log("[app-main] User:", loginResult.user);
      }

      this.subscribe(
        "auth",
        onAuthStateChanged(this.auth, this.authStateChanged.bind(this))
      );
      const bandid = await extractBandId();
      console.log("[app-main] Band id:", bandid);
      this.bandid = bandid;
      this.loading.delete("bandid");
      this.maybeSelectDefaultBand();
      this.requestUpdate();
    }

    if (changedProperties.has("firebaseUser")) {
      this.unsubscribe("user");
      this.unsubscribe("member");
      this.unsubscribe("join-request");
      this.bands = {};

      if (this.firebaseUser) {
        // The user is logged in, let's find out what bands the're member of.
        this.loading.add("bands");
        this.subscribe(
          "user",
          onSnapshot(
            User.ref(db, this.firebaseUser.uid),
            (snapshot) =>
              this.currentUserDocChanged(this.firebaseUser.uid, snapshot),
            (error) => {
              if (error.code != "permission-denied") {
                this.addErrorMessage("Internt fel [user]", error);
              }
            }
          )
        );
      }
    }

    if (
      changedProperties.has("firebaseUser") ||
      changedProperties.has("bandid")
    ) {
      // When the user/band pair changes, we need to reevaluate the member status.
      this.unsubscribe("member");
      this.unsubscribe("join-request");
      this.joinRequests = [];
      this.registered = false;

      if (
        !this.loading.has("auth") &&
        !this.loading.has("bandid") &&
        this.firebaseUser &&
        this.bandid
      ) {
        this.subscribe(
          "member",
          onSnapshot(
            band(db, this.bandid).member(this.firebaseUser.uid).dbref,
            (snapshot) => {
              this.membership = snapshot.data();
            },
            (error) => {
              if (error.code != "permission-denied") {
                this.addErrorMessage("Internt fel [member]", error);
              }
            }
          )
        );
      }
    }

    if (changedProperties.has("membership")) {
      this.unsubscribe("join-request");

      if (this.membership?.admin) {
        this.subscribe(
          "join-request",
          band(db, this.bandid)
            .join_requests()
            .query()
            .onSnapshot(
              (snapshot: QuerySnapshot<JoinRequest>) => {
                this.joinRequests = snapshot.docs;
              },
              (error) => {
                if (error.code != "permission-denied") {
                  this.addErrorMessage("Internt fel [join-request]", error);
                }
              }
            )
        );
      }
    }
  }

  // Callback when the Firebase login stat changed.
  async authStateChanged(authUser: FirebaseUser | null) {
    console.log("[app-main] Login state changed:", authUser);
    this.loading.delete("auth");
    this.firebaseUser = authUser;
    this.requestUpdate();
  }

  // Callback when the /users/* doc for the currently logged in user changes.
  // This can for example be if they are added to a new band, or on initial load.
  async currentUserDocChanged(uid: string, snapshot: DocumentSnapshot<User>) {
    if (!snapshot.exists()) {
      console.log(
        "[app-main] User",
        uid,
        "doesn't exist yet. Waiting for cloud function."
      );
      return;
    }
    console.log("[app-main]", snapshot.ref.path, "snapshot:", snapshot);
    const user = snapshot.data();
    console.log("[app-main] New information for user:", user);
    let bands = {};
    for (const bandId in user.bands) {
      const band = user.bands[bandId];
      console.log("Found band", bandId, band);
      bands[bandId] = Object.assign({}, band);
    }
    console.log("[app-main] Bands:", bands);
    this.loading.delete("bands");
    this.bands = bands;
    this.maybeSelectDefaultBand();
  }

  maybeSelectDefaultBand() {
    if (
      this.bandid ||
      this.loading.has("bandid") ||
      this.loading.has("bands") ||
      !this.firebaseUser
    ) {
      return;
    }
    const lastBandId = getLastBandId();
    if (lastBandId && lastBandId in this.bands) {
      this.selectBand(lastBandId);
    } else if (Object.keys(this.bands).length == 1) {
      this.selectBand(Object.keys(this.bands)[0]);
    }
  }

  addErrorMessage(message: string, details?: any) {
    console.log("Displaying error message:", message, details);
    const id =
      this.errorMessages.length == 0
        ? 1
        : this.errorMessages[this.errorMessages.length - 1].id;
    this.errorMessages.push({ id, message, details });
    this.requestUpdate();
  }

  async selectBand(bandId: string) {
    console.log("Selecting band", bandId);
    this.bandid = bandId;
    setLastBandId(bandId);
    // TODO: send event
    const urlPath = await bandUrlPath(bandId);
    if (location.pathname != urlPath) {
      history.replaceState({}, "", urlPath);
    }
  }

  addNewEvent() {
    this.addDialogMode = "event";
    this.updateComplete.then(() => {
      if (this.addDialogEditor) {
        this.addDialogEditor.data = BandEventFromDb.empty();
      }
      if (this.addDialogPollEditor) {
        this.addDialogPollEditor.reset();
      }
      this.addDialog.show();
    });
  }

  async saveNewEvent(): Promise<void> {
    if (this.addDialogMode === "poll") {
      const pollEditor = this.addDialogPollEditor;
      if (pollEditor && pollEditor.checkValidity()) {
        try {
          await pollEditor.save(this.bandid);
          console.log("Poll add successful");
          this.addDialog.close();
        } catch (reason) {
          console.log("Poll add failed:", reason);
          this.addErrorMessage("Kunde inte skapa omröstning", reason);
          this.addDialog.close();
        }
      }
      return;
    }

    const editor = this.addDialogEditor;
    console.log("[app-main] Editor:", editor);
    if (editor && editor.checkValidity()) {
      editor.save();
      const event = editor.data;
      console.log("New data:", event);
      band(db, this.bandid)
        .events()
        .add(event)
        .then(
          () => {
            console.log("Add successful");
            this.addDialog.close();
          },
          (reason) => {
            console.log("Add failed:", reason);
            this.addErrorMessage("Kunde inte lägga till händelse", reason);
            this.addDialog.close();
          }
        );
    }
  }

  joinRequest() {
    CreateJoinRequest(this.bandid, this.firebaseUser).then(
      () => {
        console.log("Finished registering");
        this.registered = true;
      },
      (error) => {
        console.info("Failed to create join request:", error);
        this.addErrorMessage("Kunde inte ansöka", error);
      }
    );
  }

  editProfile() {
    console.log("[app-main] Opening profile editor");
    this.profileEditor.show();
    this.profileEditorDialog.show();
  }

  static styles = css`
    :host {
      --header-height: 64px;
      --header-action-focus: var(--app-color-header-text);
      display: block;
      box-sizing: border-box;
    }

    *,
    *:before,
    *:after {
      box-sizing: border-box;
    }

    .app-header {
      height: var(--header-height);
      background: var(--app-color-header-bg);
      color: var(--app-color-header-text);
      border-bottom: 1px solid var(--app-color-header-border);
      display: flex;
      align-items: center;
      padding: 0 var(--app-spacing-md);
      box-shadow: var(--app-shadow-md);
      position: fixed;
      top: 0;
      left: 0;
      width: 100%;
      z-index: 100;
    }

    .header-action {
      color: var(--app-color-header-text);
      --app-color-hover: rgb(255 255 255 / 0.15);
      --app-color-focus: var(--header-action-focus);
    }

    .app-title {
      font-size: var(--app-font-size-xl);
      font-weight: var(--app-font-weight-bold);
      flex: 1;
      margin-left: var(--app-spacing-md);
    }

    .main-content {
      margin-top: var(--header-height);
      padding: var(--app-spacing-md);
      width: 100%;
      margin-left: auto;
      margin-right: auto;
    }

    .fab {
      position: fixed;
      bottom: var(--app-spacing-lg);
      right: var(--app-spacing-lg);
      z-index: 90;
    }

    .menu-divider {
      height: 1px;
      background-color: var(--app-color-border);
      margin: var(--app-spacing-xs) 0;
    }

    /* Drawer Items */
    .drawer-item {
      padding: var(--app-spacing-sm) var(--app-spacing-md);
      cursor: pointer;
      border: 1px solid transparent;
      border-radius: var(--app-radius-sm);
      margin-bottom: var(--app-spacing-xs);
    }

    .drawer-item:hover {
      background-color: var(--app-color-surface-hover);
    }

    .drawer-item:focus-visible {
      outline: 2px solid var(--app-color-focus);
      outline-offset: -2px;
    }

    .drawer-item.selected {
      background-color: var(--app-color-primary-surface);
      color: var(--app-color-primary-text);
      border-color: var(--app-color-primary-border);
      font-weight: var(--app-font-weight-medium);
    }

    .errormsg {
      display: block;
      color: var(--app-color-danger-text);
      font-weight: 700;
    }

    .errordetail {
      color: var(--app-color-text-secondary);
      font-family: monospace;
    }

    .mode-toggle {
      display: flex;
      gap: var(--app-spacing-xs);
      margin-bottom: var(--app-spacing-md);
      background: var(--app-color-background);
      padding: 4px;
      border-radius: var(--app-radius-md);
      border: 1px solid var(--app-color-border);
    }

    .mode-tab {
      flex: 1;
      border: 1px solid transparent;
      background: transparent;
      padding: var(--app-spacing-xs) var(--app-spacing-sm);
      border-radius: var(--app-radius-sm);
      font-family: var(--app-font-family);
      font-size: var(--app-font-size-sm);
      font-weight: var(--app-font-weight-medium);
      color: var(--app-color-text-secondary);
      cursor: pointer;
      transition: background-color 0.15s, color 0.15s;
    }

    .mode-tab:focus-visible {
      outline: 2px solid var(--app-color-focus);
      outline-offset: -2px;
    }

    .mode-tab.active {
      background: var(--app-color-surface);
      color: var(--app-color-primary);
      border-color: var(--app-color-border);
      box-shadow: var(--app-shadow-sm);
    }

    .loading-bar {
      position: fixed;
      top: var(--header-height);
      left: 0;
      width: 100%;
      height: 4px;
      background: linear-gradient(
        90deg,
        var(--app-color-primary) 0%,
        var(--app-color-secondary) 100%
      );
      animation: loading 1s infinite;
    }

    @keyframes loading {
      0% {
        transform: translateX(-100%);
      }
      100% {
        transform: translateX(100%);
      }
    }

    a {
      color: var(--app-color-primary);
    }

    a:focus-visible {
      outline: 2px solid var(--app-color-focus);
      outline-offset: 2px;
    }

    @media (forced-colors: active) {
      :host {
        --header-action-focus: Highlight;
      }

      .drawer-item.selected,
      .mode-tab.active {
        background-color: Highlight;
        color: HighlightText;
        border-color: Highlight;
      }

      .loading-bar {
        background: Highlight;
      }
    }
  `;

  renderDrawer() {
    const bands = Object.entries(this.bands);
    return html`
      <div class="drawer-list">
        ${repeat(
          bands,
          ([bandid, band]) =>
            html`
              <div
                class="drawer-item ${bandid === this.bandid ? "selected" : ""}"
                @click=${() => {
                  this.selectBand(bandid);
                  this.drawer.close();
                }}
              >
                ${band.display_name}
              </div>
            `
        )}
      </div>
      <div class="menu-divider"></div>
      <div class="drawer-list">
        <div
          class="drawer-item ${this.currentView === "schedule"
            ? "selected"
            : ""}"
          @click=${() => {
            this.currentView = "schedule";
            this.drawer.close();
          }}
        >
          Schema
        </div>
        <div
          class="drawer-item ${this.currentView === "overview"
            ? "selected"
            : ""}"
          @click=${() => {
            this.currentView = "overview";
            this.drawer.close();
          }}
        >
          Översikt
        </div>
        <div
          class="drawer-item ${this.currentView === "calendar"
            ? "selected"
            : ""}"
          @click=${() => {
            this.currentView = "calendar";
            this.drawer.close();
          }}
        >
          Kalenderprenumeration
        </div>
      </div>
    `;
  }

  renderProfileMenu() {
    // If there is no display name, use the email address only.
    const displayName = this.firebaseUser
      ? this.firebaseUser.displayName || this.firebaseUser.email
      : "Inte inloggad";
    const secondary = this.firebaseUser?.displayName
      ? this.firebaseUser.email
      : null;

    return html`
      <app-menu
        id="profile-menu"
        icon="account_circle"
        triggerStyle="color: var(--app-color-header-text); --app-color-hover: rgb(255 255 255 / 0.15); --app-color-focus: var(--header-action-focus);"
      >
        <div class="menu-item" style="cursor: default;">
          <div style="display: flex; flex-direction: column;">
            <span style="font-weight: bold;">${displayName}</span>
            ${secondary
              ? html`
                  <span
                    style="font-size: 0.8em; color: var(--app-color-text-secondary);"
                    >${secondary}</span
                  >
                `
              : ""}
          </div>
        </div>
        <div class="menu-divider"></div>
        <div
          class="menu-item"
          @click=${() => {
            this.editProfile();
            this.profileMenu.close();
          }}
        >
          <app-icon icon="edit" style="font-size: 20px;"></app-icon>
          <span>Redigera profil...</span>
        </div>
        <div
          class="menu-item"
          @click=${() => {
            this.currentView = "apikeys";
            this.profileMenu.close();
          }}
        >
          <app-icon icon="key" style="font-size: 20px;"></app-icon>
          <span>API-nycklar</span>
        </div>
        <div
          class="menu-item"
          @click=${() => {
            signOut(this.auth);
            this.profileMenu.close();
          }}
        >
          <app-icon icon="exit_to_app" style="font-size: 20px;"></app-icon>
          <span>Logga ut</span>
        </div>
      </app-menu>
    `;
  }

  renderSchedule() {
    return html`
      <band-schedule
        id="band"
        bandid=${this.bandid}
        uid=${this.firebaseUser.uid}
        ?isAdmin=${!!this.membership?.admin}
        @loaded=${() => {
          this.loadingSchedule = false;
        }}
      >
      </band-schedule>
      <div class="fab">
        <app-button
          variant="primary"
          icon="add"
          style="border-radius: 9999px; padding: 16px; box-shadow: var(--app-shadow-lg);"
          @click=${() => this.addNewEvent()}
        ></app-button>
      </div>
      <app-dialog
        id="add-dialog"
        heading=${this.addDialogMode === "poll"
          ? "Ny datumomröstning"
          : "Ny händelse"}
        hideCloseButton
      >
        <div class="mode-toggle" role="tablist">
          <button
            type="button"
            role="tab"
            class="mode-tab ${this.addDialogMode === "event" ? "active" : ""}"
            aria-selected=${this.addDialogMode === "event" ? "true" : "false"}
            @click=${() => {
              this.addDialogMode = "event";
            }}
          >
            Händelse
          </button>
          <button
            type="button"
            role="tab"
            class="mode-tab ${this.addDialogMode === "poll" ? "active" : ""}"
            aria-selected=${this.addDialogMode === "poll" ? "true" : "false"}
            @click=${() => {
              this.addDialogMode = "poll";
              this.updateComplete.then(() => {
                this.addDialogPollEditor?.reset();
              });
            }}
          >
            Datumomröstning
          </button>
        </div>
        ${this.addDialogMode === "poll"
          ? html`<poll-editor id="add-dialog-poll-editor"></poll-editor>`
          : html`<event-editor id="add-dialog-editor"></event-editor>`}
        <app-button
          slot="primaryAction"
          variant="primary"
          @click=${() => this.saveNewEvent()}
        >
          Spara
        </app-button>
        <app-button
          slot="secondaryAction"
          variant="secondary"
          @click=${() => this.addDialog.close()}
          >Avbryt</app-button
        >
      </app-dialog>
    `;
  }

  renderRegister() {
    return html`
      <app-dialog open heading="Välkommen">
        <p>
          ${this.registered
            ? "Ansökan skickad"
            : "Du verkar inte vara medlem än."}
        </p>
        <app-button
          ?disabled=${this.registered}
          slot="primaryAction"
          variant="primary"
          @click=${this.joinRequest}
          >Ansök</app-button
        >
      </app-dialog>
    `;
  }

  isLoading() {
    return this.loading.size > 0;
  }

  renderProgress() {
    if (this.isLoading() || this.loadingSchedule) {
      return html`<div class="loading-bar"></div>`;
    }
    return "";
  }

  renderJoinRequest(snapshot: QueryDocumentSnapshot<JoinRequest>) {
    return html`
      <app-toast>
        <b>${snapshot.data().display_name}</b> har sökt medlemskap
        <div slot="actions">
          <app-button
            variant="secondary"
            @click=${async () => {
              await deleteDoc(snapshot.ref);
            }}
          >
            Neka
          </app-button>
          <app-button
            variant="primary"
            @click=${async () => {
              await new JoinRequestReference(snapshot.ref).update(
                { approved: true },
                { merge: true }
              );
            }}
          >
            Acceptera
          </app-button>
        </div>
      </app-toast>
    `;
  }

  renderMain() {
    if (this.isLoading()) {
      return "";
    }
    if (this.firebaseUser == null) {
      return html`
        <div
          style="display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 60vh; padding: 2rem 1rem;"
        >
          <div
            style="text-align: center; margin-bottom: 2rem; max-width: 500px;"
          >
            <img
              src="/images/logo-512x512.png"
              alt="Kommer Logo"
              style="width: 100px; height: 100px; margin-bottom: 1rem; border-radius: 20px; box-shadow: var(--app-shadow-md);"
            />
            <h1
              style="margin: 0 0 0.5rem 0; color: var(--app-color-primary); font-size: 2.5rem;"
            >
              Kommer
            </h1>
            <p
              style="font-size: 1.1rem; color: var(--app-color-text-secondary); margin: 0 0 1.5rem 0; line-height: 1.5;"
            >
              Ett närvarosystem för storband, körer och andra grupper.
            </p>

            <div
              style="background: var(--app-color-surface); padding: 1.5rem; border-radius: var(--app-radius-md); border: 1px solid var(--app-color-border); text-align: left; box-shadow: var(--app-shadow-sm);"
            >
              <h2
                style="margin: 0 0 0.5rem 0; font-size: 1.1rem; color: var(--app-color-text);"
              >
                Välkommen till Kommer!
              </h2>
              <p
                style="font-size: 0.95rem; color: var(--app-color-text-secondary); margin: 0 0 1rem 0; line-height: 1.5;"
              >
                Med Kommer kan du och din grupp enklare planera repetitioner och
                spelningar. Som inloggad medlem kan du:
              </p>
              <ul
                style="font-size: 0.95rem; color: var(--app-color-text-secondary); margin: 0 0 1rem 0; padding-left: 1.5rem; line-height: 1.5;"
              >
                <li>Se kalendern med alla kommande evenemang.</li>
                <li>Rapportera om du kommer eller har förhinder.</li>
                <li>Se närvaron för resten av gruppen och din sektion.</li>
              </ul>
            </div>
          </div>

          <div
            style="margin-top: 1.5rem; display: flex; justify-content: center;"
          >
            <app-button
              variant="primary"
              style="font-size: 1.1rem; padding: 12px 32px;"
              @click=${() => (this.loginDialogOpen = true)}
              >Logga in</app-button
            >
          </div>

          <app-dialog
            ?open=${this.loginDialogOpen}
            heading="Logga in"
            @closed=${() => (this.loginDialogOpen = false)}
          >
            <div
              style="display: flex; justify-content: center; padding: 1rem 0;"
            >
              <login-dialog .app=${this.app}></login-dialog>
            </div>
          </app-dialog>

          <div
            style="margin-top: 2rem; text-align: center; font-size: 0.85em; color: var(--app-color-text-secondary);"
          >
            Genom att logga in godkänner du vår
            <a
              href="/privacy.html"
              target="_blank"
              style="color: var(--app-color-primary); text-decoration: none; font-weight: 500;"
              >Integritetspolicy</a
            >.
          </div>
        </div>
      `;
    }
    if (!this.bandid) {
      console.log("No band selected");
      if (Object.keys(this.bands).length == 0) {
        console.log("No bands available for this user.");
        return html`
          <app-dialog open heading="Konfigurationsfel">
            <p>Du verkar inte vara medlem i något band än.</p>
          </app-dialog>
        `;
      } else {
        console.log("Showing band selector");
        return html`
          <app-dialog open hideCloseButton heading="Välj band">
            <div
              style="display: flex; flex-direction: column; gap: 8px; padding: 16px 0;"
            >
              ${Object.keys(this.bands).map(
                (id) => html`
                  <app-button
                    variant="secondary"
                    style="width: 100%;"
                    @click=${() => this.selectBand(id)}
                  >
                    ${this.bands[id].display_name}
                  </app-button>
                `
              )}
            </div>
          </app-dialog>
        `;
      }
    }
    if (!(this.bandid in this.bands)) {
      return this.renderRegister();
    }
    return html`
      ${this.currentView === "overview"
        ? html`
            <band-overview
              bandid=${this.bandid}
              uid=${this.firebaseUser.uid}
              .membership=${this.membership}
              @back=${() => (this.currentView = "schedule")}
            ></band-overview>
          `
        : this.currentView === "calendar"
        ? html`
            <calendar-subscription
              bandid=${this.bandid}
              bandName=${this.bands[this.bandid]?.display_name || ""}
              uid=${this.firebaseUser.uid}
              @back=${() => (this.currentView = "schedule")}
            ></calendar-subscription>
          `
        : this.currentView === "apikeys"
        ? html`
            <div style="margin-bottom: 16px;">
              <app-button
                variant="text"
                icon="arrow_back"
                @click=${() => (this.currentView = "schedule")}
              >
                Tillbaka
              </app-button>
            </div>
            <api-keys uid=${this.firebaseUser.uid}></api-keys>
          `
        : this.renderSchedule()}
      <app-dialog id="settings" heading="Inställningar för ${this.bandid}">
        <profile-editor
          bandid=${this.bandid}
          uid=${this.firebaseUser.uid}
          .membership=${this.membership}
        ></profile-editor>
        <app-button
          slot="primaryAction"
          variant="primary"
          @click=${async () => {
            if (await this.profileEditor.save()) {
              this.profileEditorDialog.close();
            }
          }}
          >OK</app-button
        >
        <app-button
          slot="secondaryAction"
          variant="secondary"
          @click=${() => this.profileEditorDialog.close()}
          >Avbryt</app-button
        >
      </app-dialog>
    `;
  }

  render() {
    return html`
      <app-drawer
        id="mainMenuDrawer"
        @close=${() => (this.drawer.open = false)}
      >
        <div slot="header">
          <span style="font-weight: bold; font-size: 1.2rem;"
            >Organisationer</span
          >
        </div>
        ${this.renderDrawer()}
      </app-drawer>

      ${this.firebaseUser == null && !this.isLoading()
        ? ""
        : html`
            <div class="app-header">
              <app-button
                class="header-action"
                variant="icon"
                icon="menu"
                @click=${() => {
                  this.drawer.open = true;
                }}
              ></app-button>
              <div class="app-title">Kommer</div>
              ${this.renderProfileMenu()}
            </div>
          `}
      ${this.renderProgress()}

      <div
        class="main-content"
        style="${this.firebaseUser == null && !this.isLoading()
          ? "margin-top: 0;"
          : ""}"
      >
        <div id="body">
          ${repeat(
            this.errorMessages,
            (em: ErrorMessage) => em.id,
            ({ id, message, details }: ErrorMessage) => html`
              <app-toast error id="error-${id}">
                <span class="errormsg">${message}</span>
                <span class="errordetail">${details || ""}</span>
              </app-toast>
            `
          )}
          ${repeat(
            this.joinRequests,
            (snapshot) => snapshot.id,
            (snapshot) => this.renderJoinRequest(snapshot)
          )}
          ${this.renderMain()}
        </div>
      </div>
    `;
  }
}
