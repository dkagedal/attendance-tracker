import { LitElement, html, css, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { ParticipantResponse } from "../model/participant";
import "./app-icon";

@customElement("response-icon")
export class ResponseIcon extends LitElement {
  @property({ type: String })
  response: ParticipantResponse | null = null;

  @property({ type: Boolean })
  decorative = false;

  static styles = css`
    :host {
      align-items: center;
      vertical-align: middle;
    }

    .icon {
      font-size: inherit;
    }

    .icon.yes {
      color: var(--response-icon-color, var(--app-color-success-icon));
    }
    .icon.no {
      color: var(--response-icon-color, var(--app-color-danger-icon));
    }
    .icon.sub {
      color: var(--response-icon-color, var(--app-color-warning-icon));
    }
    .icon.na {
      color: var(--response-icon-color, var(--app-color-icon-muted));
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

  render() {
    let icon = "help_outline";
    let iconClass = "na";
    let label = "Inget svar";

    switch (this.response) {
      case "yes":
        icon = "check_circle";
        iconClass = "yes";
        label = "Kommer";
        break;
      case "no":
        icon = "cancel";
        iconClass = "no";
        label = "Kan inte";
        break;
      case "sub":
        icon = "swap_horiz";
        iconClass = "sub";
        label = "Vikarie";
        break;
      case "na":
      default:
        icon = "help_outline";
        iconClass = "na";
        label = "Inget svar";
        break;
    }

    return html`
      <app-icon icon="${icon}" class="icon ${iconClass}"></app-icon>
      ${this.decorative
        ? nothing
        : html`<span class="visually-hidden">${label}</span>`}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "response-icon": ResponseIcon;
  }
}
