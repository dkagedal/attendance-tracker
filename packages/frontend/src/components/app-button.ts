import { LitElement, html, css, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";

@customElement("app-button")
export class AppButton extends LitElement {
  static shadowRootOptions = {
    ...LitElement.shadowRootOptions,
    delegatesFocus: true,
  };

  @property({ type: String })
  variant: "primary" | "secondary" | "text" | "icon" = "primary";

  @property({ type: Boolean })
  disabled = false;

  @property({ type: String })
  icon = "";

  @property({ type: String })
  label = "";

  @property({ type: String })
  haspopup = "";

  @property({ type: String })
  expanded = "";

  static styles = css`
    :host {
      display: inline-block;
    }

    button {
      font-family: var(--app-font-family);
      font-size: var(--app-font-size-sm);
      font-weight: var(--app-font-weight-medium);
      border-radius: var(--app-radius-md);
      border: none;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: var(--app-spacing-sm);
      padding: var(--app-spacing-sm) var(--app-spacing-md);
      transition: background-color 0.2s, color 0.2s, opacity 0.2s;
    }

    button:focus-visible {
      outline: 2px solid var(--app-color-focus);
      outline-offset: 2px;
    }

    button:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    /* Primary */
    button.primary {
      background: var(--app-color-primary-bg);
      color: var(--app-color-primary-on-bg);
      border: 1px solid transparent;
    }
    button.primary:hover:not(:disabled) {
      background-color: var(--app-color-primary-bg-hover);
    }

    /* Secondary */
    button.secondary {
      background-color: var(--app-color-surface);
      color: var(--app-color-text);
      border: 1px solid var(--app-color-border-strong);
    }
    button.secondary:hover:not(:disabled) {
      background-color: var(--app-color-surface-hover);
    }

    /* Text */
    button.text {
      background-color: transparent;
      color: var(--app-color-primary);
      padding: var(--app-spacing-sm);
    }
    button.text:hover:not(:disabled) {
      background-color: var(--app-color-primary-hover);
    }

    /* Icon */
    button.icon {
      background-color: transparent;
      color: inherit;
      padding: var(--app-spacing-sm);
      border-radius: var(--app-radius-full);
    }
    button.icon:hover:not(:disabled) {
      background-color: var(--app-color-hover);
    }

    .material-icons {
      font-family: "Material Icons";
      font-weight: normal;
      font-style: normal;
      font-size: var(--app-font-size-lg);
      display: inline-block;
      line-height: 1;
      text-transform: none;
      letter-spacing: normal;
      word-wrap: normal;
      white-space: nowrap;
      direction: ltr;
      -webkit-font-smoothing: antialiased;
      text-rendering: optimizeLegibility;
      -moz-osx-font-smoothing: grayscale;
      font-feature-settings: "liga";
    }
  `;

  render() {
    return html`
      <button
        type="button"
        class="${this.variant}"
        ?disabled=${this.disabled}
        aria-label=${this.label || nothing}
        aria-haspopup=${this.haspopup || nothing}
        aria-expanded=${this.expanded || nothing}
        @click=${this.handleClick}
      >
        ${this.icon
          ? html`
              <span class="material-icons" aria-hidden="true"
                >${this.icon}</span
              >
            `
          : html` <slot name="icon"></slot> `}
        <slot></slot>
      </button>
    `;
  }

  private handleClick(e: Event) {
    if (this.disabled) {
      e.stopPropagation();
      e.preventDefault();
    }
  }
}
