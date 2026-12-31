import { LitElement, html, css } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import "./app-button";

const SUPPORTS_FOCUSGROUP = "focusGroup" in HTMLElement.prototype;

@customElement("app-menu")
export class AppMenu extends LitElement {
  @property({ type: String })
  icon = "more_vert";

  @property({ type: String })
  label = "Meny";

  @property({ type: String })
  triggerVariant: "primary" | "secondary" | "text" | "icon" = "icon";

  @property({ type: String })
  triggerStyle = "";

  @state()
  private open = false;

  @query(".menu-popover")
  private popoverElement!: HTMLElement;

  @query(".menu-list")
  private menuListElement!: HTMLElement;

  @query("#menu-trigger")
  private triggerElement!: HTMLElement;

  @query("slot")
  private slotElement!: HTMLSlotElement;

  private openedByPointer = false;
  private focusFirstOnOpen = false;

  static styles = css`
    :host {
      display: inline-block;
      position: relative;
    }

    .menu-container {
      position: relative;
      display: inline-block;
      anchor-name: --menu-anchor;
    }

    .menu-popover {
      margin: 0;
      border: 1px solid var(--app-color-border);
      inset: auto;
      padding: var(--app-spacing-xs) 0;
      background: var(--app-color-surface);
      border-radius: var(--app-radius-md);
      box-shadow: var(--app-shadow-lg);
      min-width: 200px;
      z-index: 1000;
      color: var(--app-color-text);
      overflow: visible;

      /* Position relative to anchor */
      position: absolute;
      position-anchor: --menu-anchor;
      top: anchor(bottom);
      right: anchor(right);

      /* Entry and Exit Animations */
      opacity: 0;
      transform: scale(0.95);
      transition: opacity 0.15s ease-out, transform 0.15s ease-out,
        display 0.15s ease-out allow-discrete,
        overlay 0.15s ease-out allow-discrete;
    }

    .menu-popover:popover-open {
      opacity: 1;
      transform: scale(1);
    }

    @starting-style {
      .menu-popover:popover-open {
        opacity: 0;
        transform: scale(0.95);
      }
    }

    /* Slotted Styling */
    ::slotted(.menu-header) {
      padding: var(--app-spacing-sm) var(--app-spacing-md);
      display: flex !important;
      align-items: center;
      gap: var(--app-spacing-sm);
      font-size: var(--app-font-size-md);
      color: var(--app-color-text);
      box-sizing: border-box;
    }

    ::slotted(.menu-item) {
      width: 100%;
      border: none;
      background: transparent;
      text-align: left;
      font-family: var(--app-font-family);
      padding: var(--app-spacing-sm) var(--app-spacing-md);
      display: flex !important;
      align-items: center;
      gap: var(--app-spacing-sm);
      cursor: pointer;
      transition: background-color 0.2s;
      font-size: var(--app-font-size-md);
      color: var(--app-color-text);
      text-decoration: none;
      box-sizing: border-box;
    }

    ::slotted(.menu-item:hover) {
      background-color: var(--app-color-surface-hover);
    }

    ::slotted(.menu-item:focus-visible) {
      outline: 2px solid var(--app-color-focus);
      outline-offset: -2px;
    }

    ::slotted(.menu-divider) {
      border: none;
      height: 1px;
      background-color: var(--app-color-border);
      margin: var(--app-spacing-xs) 0;
    }

    ::slotted(.menu-item.delete) {
      background-color: var(--app-color-danger-bg) !important;
      color: var(--app-color-danger-on-bg) !important;
    }

    ::slotted(.menu-item.delete:hover) {
      background-color: var(--app-color-danger-bg-hover) !important;
    }
  `;

  firstUpdated() {
    this.popoverElement.addEventListener("beforetoggle", (event: any) => {
      if (event.newState === "open") {
        this.positionFallback();
      }
    });
    this.popoverElement.addEventListener("toggle", (event: any) => {
      const isOpen = event.newState === "open";
      this.open = isOpen;
      if (isOpen && this.focusFirstOnOpen) {
        this.focusFirstOnOpen = false;
        this.focusItem(0);
      }
    });
    if (!SUPPORTS_FOCUSGROUP && this.menuListElement) {
      this.menuListElement.setAttribute("role", "menu");
    }
    this.syncMenuItems();
  }

  private getMenuItems(): HTMLButtonElement[] {
    if (!this.slotElement) return [];
    return this.slotElement
      .assignedElements({ flatten: true })
      .filter(
        (el): el is HTMLButtonElement =>
          el instanceof HTMLButtonElement &&
          el.classList.contains("menu-item") &&
          !el.disabled &&
          el.getAttribute("aria-disabled") !== "true"
      );
  }

  private syncMenuItems() {
    if (!SUPPORTS_FOCUSGROUP) {
      for (const item of this.getMenuItems()) {
        if (!item.hasAttribute("role")) {
          item.setAttribute("role", "menuitem");
        }
      }
    }
  }

  private focusItem(index: number) {
    const items = this.getMenuItems();
    if (items.length === 0) return;
    const clamped = ((index % items.length) + items.length) % items.length;
    items[clamped].focus({ preventScroll: true });
  }

  private handleTriggerPointerDown = () => {
    this.openedByPointer = true;
  };

  private handleTriggerKeydown = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      if (!this.open) {
        this.focusFirstOnOpen = true;
        try {
          (this.popoverElement as any).showPopover();
        } catch (err) {
          console.warn("Failed to open popover programmatically:", err);
        }
      } else {
        this.focusItem(0);
      }
    }
  };

  private handleMenuKeydown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      this.close();
      this.triggerElement?.focus();
      return;
    }

    if (e.key === "Tab") {
      this.close();
      return;
    }

    const items = this.getMenuItems();
    if (items.length === 0) return;

    const active =
      (this.getRootNode() as Document | ShadowRoot).activeElement ||
      document.activeElement;
    const current = items.indexOf(active as HTMLButtonElement);

    if (e.key === "Home") {
      e.preventDefault();
      this.focusItem(0);
    } else if (e.key === "End") {
      e.preventDefault();
      this.focusItem(items.length - 1);
    } else if (
      !SUPPORTS_FOCUSGROUP &&
      (e.key === "ArrowDown" || e.key === "ArrowUp")
    ) {
      e.preventDefault();
      const delta = e.key === "ArrowUp" ? -1 : 1;
      const next =
        current < 0 ? (delta > 0 ? 0 : items.length - 1) : current + delta;
      this.focusItem(next);
    }
  };

  toggle(e: Event) {
    e.stopPropagation();
    const byPointer = this.openedByPointer;
    this.openedByPointer = false;
    if (!this.open && !byPointer) {
      this.focusFirstOnOpen = true;
    }
    try {
      (this.popoverElement as any).togglePopover();
    } catch (err) {
      console.warn("Failed to toggle popover programmatically:", err);
    }
  }

  close() {
    try {
      (this.popoverElement as any).hidePopover();
    } catch (err) {
      console.warn("Failed to close popover programmatically:", err);
    }
  }

  private positionFallback() {
    // If browser lacks CSS Anchor Positioning, apply fallback positioning
    const supportsAnchor = window.CSS && CSS.supports("anchor-name", "--foo");
    if (!supportsAnchor) {
      const trigger = this.triggerElement;
      if (trigger) {
        const rect = trigger.getBoundingClientRect();
        this.popoverElement.style.position = "fixed";
        this.popoverElement.style.margin = "0";
        this.popoverElement.style.inset = "auto";
        this.popoverElement.style.top = `${rect.bottom}px`;

        // Use requestAnimationFrame/setTimeout to ensure the popover is displayed
        // so offsetWidth is accurate.
        requestAnimationFrame(() => {
          const menuWidth = this.popoverElement.offsetWidth || 200;
          this.popoverElement.style.left = `${rect.right - menuWidth}px`;
        });
      }
    }
  }

  render() {
    return html`
      <div class="menu-container">
        <app-button
          id="menu-trigger"
          variant=${this.triggerVariant}
          icon=${this.icon}
          label=${this.label}
          haspopup="menu"
          expanded=${this.open ? "true" : "false"}
          style=${this.triggerStyle}
          @pointerdown=${this.handleTriggerPointerDown}
          @keydown=${this.handleTriggerKeydown}
          @click=${this.toggle}
        ></app-button>
        <div
          class="menu-popover"
          popover="auto"
          id="menu-popover"
          @keydown=${this.handleMenuKeydown}
        >
          <div
            class="menu-list"
            focusgroup="menu nomemory"
            aria-label=${this.label}
          >
            <slot @slotchange=${this.syncMenuItems}></slot>
          </div>
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "app-menu": AppMenu;
  }
}
