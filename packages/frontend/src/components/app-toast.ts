import { LitElement, html, css } from "lit";
import { customElement, property } from "lit/decorators.js";

@customElement("app-toast")
export class AppToast extends LitElement {
  @property({ type: Boolean, reflect: true })
  error: boolean = false;

  static styles = css`
    :host {
      display: block;
      background: var(--app-color-warning-surface);
      color: var(--app-color-text);
      border-radius: var(--app-radius-lg);
      box-shadow: var(--app-shadow-sm);
      padding: var(--app-spacing-md);
      margin-bottom: var(--app-spacing-md);
      transition: box-shadow 0.2s ease-in-out, transform 0.2s ease-in-out;
      border: 1px solid var(--app-color-warning-border);
      text-align: left;
    }

    .toast-region {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--app-spacing-md);
      flex-wrap: wrap;
    }

    .toast-content {
      flex-grow: 1;
    }

    .toast-actions {
      display: flex;
      gap: var(--app-spacing-sm);
    }

    :host([error]) {
      background: var(--app-color-danger-surface);
      color: var(--app-color-danger-text);
      border-color: var(--app-color-danger-border);
      text-align: center;
    }

    :host([error]) .toast-region {
      flex-direction: column;
      justify-content: center;
    }
  `;

  render() {
    return html`
      <div
        class="toast-region"
        role=${this.error ? "alert" : "status"}
        aria-live=${this.error ? "assertive" : "polite"}
      >
        <span class="toast-content">
          <slot></slot>
        </span>
        <div class="toast-actions">
          <slot name="actions"></slot>
        </div>
      </div>
    `;
  }
}
