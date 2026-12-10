import { marked } from "marked";
import { Band, BandEvent, Poll } from "./types";

function escape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

const dateFmt = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "UTC",
  month: "long",
  day: "numeric",
});

const dateTimeFmt = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "UTC",
  month: "long",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
});

function utcDate(timestring: string): number {
  const [date, time] = timestring.split("T");
  const [year, month1, day] = date.split("-").map((s) => parseInt(s));
  const month = month1 - 1; // adjust month number to be zero-based
  if (time) {
    return Date.UTC(
      year,
      month,
      day,
      ...time.split(":").map((s) => parseInt(s))
    );
  } else {
    return Date.UTC(year, month, day);
  }
}

// function range(start: string, stop: string): string {
//   let fmt = start.indexOf("T") > 0 ? dateTimeFmt : dateFmt;
//   if ("formatRange" in fmt) {
//     return (fmt as any).formatRange(utcDate(start), utcDate(stop));
//   } else {
//     return `${fmt.format(utcDate(start))} – ${fmt.format(utcDate(stop))}`;
//   }
// }

export function formatStart(start: string): string {
  const fmt = start.indexOf("T") > 0 ? dateTimeFmt : dateFmt;
  const milliseconds = utcDate(start);
  return fmt.format(milliseconds);
}

function eventRowHtml(event: BandEvent): string {
  const etype = escape(event.type);
  const start = formatStart(event.start);
  if (event.cancelled) {
    return `<tr valign="top">
  <td width=32>&nbsp;</td>
  <td>
  <span style="font-weight: 600">${etype}</span>
  <span>${start}</span>
  <span style="border-radius: 0.5em; padding: 0 0.5em;
        background: #ffaaaa; color: black; font-weight: 600">INSTÄLLT</span>
  </td>
</tr>`;
  }

  const loc = event.location ? escape(event.location) : "";
  const desc = event.description ? marked.parse(event.description) : "";
  return `<tr valign="top">
  <td width=32>&nbsp;</td>
  <td>
    <span style="font-weight: 600">${etype}</span> <span>${start}</span><br>
    <span style="font-style: italic; font-size: 0.875em">${loc}</span><br>
    <div style="font-size: 0.875em">${desc}</div><br>
  </td>
</tr>`;
}

function eventRowText(event: BandEvent): string {
  const etype = escape(event.type);
  const start = formatStart(event.start);
  if (event.cancelled) {
    return `    ${start} -- INSTÄLLT: ${etype}`;
  }

  const loc = event.location ? `\nPlats: ${escape(event.location)}` : "";
  const desc = event.description ? `\n${escape(event.description)}` : "";
  return `    ${start} -- ${etype}${loc}${desc}`;
}

export function newEventHtml(band: Band, event: BandEvent): string {
  return `<html>
<body>
<p>
En ny händelse har lagts till i kalendern för ${escape(band.display_name)}.</p>
<table border=0 style="margin-top: 1em">
${eventRowHtml(event)}
</table>
</body>
</html>`;
}

export function changedEventText(band: Band, event: BandEvent): string {
  return `En händelse har ändrats i kalendern för ${escape(band.display_name)}.

${eventRowText(event)}
`;
}

export function changedEventHtml(band: Band, event: BandEvent): string {
  return `<html>
<body>
<p>
En händelse har ändrats i kalendern för ${escape(band.display_name)}.</p>
<table border=0 style="margin-top: 1em">
${eventRowHtml(event)}
</table>
</body>
</html>`;
}

export function newEventText(band: Band, event: BandEvent): string {
  return `En ny händelse har lagts till i kalendern för ${escape(
    band.display_name
  )}.

${eventRowText(event)}
`;
}

export function newPollText(
  band: Band,
  poll: Poll,
  candidates: BandEvent[]
): string {
  const lines = [
    `En ny datumomröstning har skapats för ${escape(band.display_name)}.`,
    "",
    `${escape(poll.type)}`,
  ];
  if (poll.location) {
    lines.push(`Plats: ${escape(poll.location)}`);
  }
  if (poll.description) {
    lines.push("", escape(poll.description));
  }
  if (candidates.length > 0) {
    lines.push("", "Föreslagna datum:");
    for (const c of candidates) {
      const dateStr = formatStart(c.start);
      const comment = c.description ? ` (${escape(c.description)})` : "";
      lines.push(`  - ${dateStr}${comment}`);
    }
  }
  return lines.join("\n") + "\n";
}

export function newPollHtml(
  band: Band,
  poll: Poll,
  candidates: BandEvent[]
): string {
  const title = escape(poll.type);
  const loc = poll.location
    ? `<span style="font-style: italic; font-size: 0.875em">${escape(
        poll.location
      )}</span><br>`
    : "";
  const desc = poll.description
    ? `<div style="font-size: 0.875em">${marked.parse(poll.description)}</div>`
    : "";
  const dateItems = candidates
    .map((c) => {
      const dateStr = formatStart(c.start);
      const comment = c.description ? ` — ${escape(c.description)}` : "";
      return `<li>${dateStr}${comment}</li>`;
    })
    .join("\n");
  const datesBlock =
    candidates.length > 0
      ? `<p style="margin-bottom: 0.25em"><strong>Föreslagna datum:</strong></p><ul style="margin-top: 0">${dateItems}</ul>`
      : "";

  return `<html>
<body>
<p>En ny datumomröstning har skapats för ${escape(band.display_name)}.</p>
<div style="margin-top: 1em">
  <span style="font-weight: 600">${title}</span><br>
  ${loc}
  ${desc}
  ${datesBlock}
</div>
</body>
</html>`;
}

export function resolvedPollText(band: Band, event: BandEvent): string {
  return `Datum har valts för en omröstning i ${escape(band.display_name)}.

${eventRowText(event)}
`;
}

export function resolvedPollHtml(band: Band, event: BandEvent): string {
  return `<html>
<body>
<p>Datum har valts för en omröstning i ${escape(band.display_name)}.</p>
<table border=0 style="margin-top: 1em">
${eventRowHtml(event)}
</table>
</body>
</html>`;
}
