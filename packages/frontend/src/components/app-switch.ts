import { LitElement, html, css } from "lit";
import { customElement, property } from "lit/decorators.js";

@customElement("app-switch")
export class AppSwitch extends LitElement {
  @property({ type: Boolean })
  selected = false;

  @property({ type: Boolean })
  disabled = false;

  static styles = css`
    :host {
      display: inline-block;
      vertical-align: middle;
    }

    .switch {
      position: relative;
      display: inline-block;
      width: 40px;
      height: 24px;
    }

    .switch input {
      opacity: 0;
      width: 0;
      height: 0;
    }

    .slider {
      position: absolute;
      cursor: pointer;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background-color: var(--app-color-switch-track);
      border: 1px solid var(--app-color-border-strong);
      transition: 0.2s;
      border-radius: 24px;
    }

    .slider:before {
      position: absolute;
      content: "";
      height: 18px;
      width: 18px;
      left: 2px;
      bottom: 2px;
      background-color: var(--app-color-switch-thumb);
      transition: 0.4s;
      border-radius: 50%;
    }

    input:checked + .slider {
      background-color: var(--app-color-primary-bg);
      border-color: var(--app-color-primary-bg);
    }

    input:focus-visible + .slider {
      outline: 2px solid var(--app-color-focus);
      outline-offset: 2px;
    }

    input:checked + .slider:before {
      transform: translateX(16px);
      background-color: var(--app-color-primary-on-bg);
    }

    input:disabled + .slider {
      background-color: var(--app-color-switch-track);
      border-color: var(--app-color-border-strong);
      opacity: 0.45;
      cursor: not-allowed;
    }

    @media (forced-colors: active) {
      .slider {
        border-color: ButtonText;
      }

      .slider:before {
        background-color: ButtonText;
      }

      input:checked + .slider {
        background-color: Highlight;
        border-color: Highlight;
      }

      input:checked + .slider:before {
        background-color: HighlightText;
      }

      input:disabled + .slider {
        border-color: GrayText;
      }

      input:disabled + .slider:before {
        background-color: GrayText;
      }
    }
  `;

  render() {
    return html`
      <label class="switch">
        <input
          type="checkbox"
          ?checked=${this.selected}
          ?disabled=${this.disabled}
          @change=${this.handleChange}
        />
        <span class="slider"></span>
      </label>
    `;
  }

  private handleChange(e: Event) {
    const checkbox = e.target as HTMLInputElement;
    this.selected = checkbox.checked;
    this.dispatchEvent(
      new CustomEvent("change", { bubbles: true, composed: true })
    );
    // Dispatch 'click' as well to mimic MWC behavior if needed, but 'change' is better.
    // MWC switch dispatches 'change' and 'click'.
  }
}
