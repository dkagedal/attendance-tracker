import { css, html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";

@customElement("response-chip")
export class ResponseChip extends LitElement {
  @property({ type: String })
  response: string = null;

  static get styles() {
    return css`
      :host {
        font-size: 0.7rem;
        width: 5em;
        height: 1.2em;
        margin: 1px;
        padding: 1px;
        border: 1px solid var(--app-color-border-strong);
        border-radius: 3px;
        cursor: pointer;
        white-space: nowrap;
        overflow: hidden;
        text-align: center;
        text-overflow: ellipsis;
        color: var(--app-color-text-secondary);
        transition: background 0.4s;
      }

      :host([response="yes"]) {
        background: var(--app-color-success-surface);
        border-color: var(--app-color-success-border);
        color: var(--app-color-success-text);
        border-width: 2px;
        padding: 0;
      }

      :host([response="no"]) {
        background: var(--app-color-danger-surface);
        border-color: var(--app-color-danger-border);
        color: var(--app-color-danger-text);
        border-width: 2px;
        padding: 0;
      }

      :host([response="sub"]) {
        background: var(--app-color-warning-surface);
        border-color: var(--app-color-warning-border);
        color: var(--app-color-warning-text);
        border-width: 2px;
        padding: 0;
      }
    `;
  }

  render() {
    return html` <slot></slot> `;
  }
}
