import { LitElement, html, css } from "lit";
import { customElement, property, query } from "lit/decorators.js";

@customElement("app-input")
export class AppInput extends LitElement {
  @property({ type: String })
  label = "";

  @property({ type: String })
  value = "";

  @property({ type: String })
  type = "text";

  @property({ type: String })
  placeholder = "";

  @property({ type: String })
  errorMessage = "";

  @property({ type: Boolean })
  disabled = false;

  @property({ type: Boolean })
  multiline = false;

  @property({ type: Number })
  rows = 3;

  @property({ type: Boolean })
  required = false;

  @query("input, textarea")
  inputElement: HTMLInputElement | HTMLTextAreaElement;

  static styles = css`
    :host {
      display: block;
      margin-bottom: var(--app-spacing-md);
    }

    .label {
      display: block;
      font-size: var(--app-font-size-sm);
      font-weight: var(--app-font-weight-medium);
      color: var(--app-color-text);
      margin-bottom: var(--app-spacing-xs);
    }

    input,
    textarea {
      box-sizing: border-box;
      width: 100%;
      padding: var(--app-spacing-sm) var(--app-spacing-md);
      font-family: var(--app-font-family);
      font-size: var(--app-font-size-base);
      color: var(--app-color-text);
      background-color: var(--app-color-surface);
      border: 1px solid var(--app-color-border-strong);
      border-radius: var(--app-radius-md);
      outline: 2px solid transparent;
      outline-offset: 1px;
      transition: border-color 0.2s, box-shadow 0.2s;
    }

    input::placeholder,
    textarea::placeholder {
      color: var(--app-color-placeholder);
      opacity: 1;
    }

    input:focus,
    textarea:focus {
      border-color: var(--app-color-focus);
      box-shadow: 0 0 0 3px var(--app-color-focus-ring);
    }

    input:focus-visible,
    textarea:focus-visible {
      outline: 2px solid var(--app-color-focus);
      outline-offset: 1px;
    }

    input:disabled,
    textarea:disabled {
      background-color: var(--app-color-background);
      cursor: not-allowed;
      opacity: 0.7;
    }

    .error-message {
      display: none;
      font-size: var(--app-font-size-sm);
      color: var(--app-color-danger-text);
      margin-top: var(--app-spacing-xs);
    }

    :is(input, textarea):user-invalid {
      border-color: var(--app-color-danger-border);
    }

    :is(input, textarea):user-invalid ~ .error-message {
      display: block;
    }
  `;

  render() {
    return html`
      ${this.label ? html` <label class="label">${this.label}</label> ` : ""}
      ${this.multiline
        ? html`
            <textarea
              .value="${this.value}"
              rows="${this.rows}"
              placeholder="${this.placeholder}"
              ?disabled="${this.disabled}"
              ?required="${this.required}"
              @input="${this.handleInput}"
            ></textarea>
          `
        : html`
            <input
              type="${this.type}"
              .value="${this.value}"
              placeholder="${this.placeholder}"
              ?disabled="${this.disabled}"
              ?required="${this.required}"
              @input="${this.handleInput}"
            />
          `}
      ${this.errorMessage
        ? html` <div class="error-message">${this.errorMessage}</div> `
        : ""}
    `;
  }

  private handleInput(e: Event) {
    const input = e.target as HTMLInputElement;
    this.value = input.value;
    this.dispatchEvent(
      new CustomEvent("input", { bubbles: true, composed: true })
    );
    this.dispatchEvent(
      new CustomEvent("change", { bubbles: true, composed: true })
    );
  }

  checkValidity() {
    return this.inputElement ? this.inputElement.checkValidity() : true;
  }

  focus() {
    if (this.inputElement) {
      this.inputElement.focus();
    }
  }

  reportValidity() {
    return this.inputElement ? this.inputElement.reportValidity() : true;
  }
}
