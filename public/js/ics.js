// A calendar reminder for a time capsule, built on the device and downloaded as a plain .ics file.
// It contains the date and the site address only: no letter text, title or id, because calendar
// apps often sync events to a provider's servers.

const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const compact = (day) => day.replaceAll('-', '');
const stamp = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');

/** RFC 5545 line folding: no line longer than 75 octets. */
function fold(line) {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out = []; let cur = '';
  for (const ch of line) {
    if (enc.encode(cur + ch).length > (out.length ? 74 : 75)) { out.push(cur); cur = ch; } else cur += ch;
  }
  out.push(cur);
  return out.map((x, i) => (i ? ` ${x}` : x)).join('\r\n');
}

const nextDay = (day) => new Date(Date.parse(`${day}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10);

export function capsuleIcs({ day, origin, uid, now = new Date() }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('bad_day');
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Dear Stranger//Capsule reminder//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}@dear-stranger.invalid`,
    `DTSTAMP:${stamp(now)}`,
    `DTSTART;VALUE=DATE:${compact(day)}`,
    `DTEND;VALUE=DATE:${compact(nextDay(day))}`,
    `SUMMARY:${esc('A letter you sealed on Dear Stranger opens today')}`,
    `DESCRIPTION:${esc('Open My desk on the device you wrote it on. This reminder does not contain the letter, its title or its link.')}`,
    origin ? `URL:${origin}/me?tab=written` : null,
    'TRANSP:TRANSPARENT',
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc('A letter you sealed on Dear Stranger opens today')}`, 'TRIGGER:PT9H', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR',
  ].filter(Boolean);
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

/**
 * A reminder you own: a plain recurring calendar event, built on this device.
 * It ends by itself (26 weeks or 12 months) so it never keeps nudging you after you stop caring.
 */
export function reminderIcs({ every, start, origin, uid, now = new Date() }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) throw new Error('bad_day');
  const rule = every === 'month' ? 'FREQ=MONTHLY;COUNT=12' : 'FREQ=WEEKLY;COUNT=26';
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Dear Stranger//Reading reminder//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}@dear-stranger.invalid`,
    `DTSTAMP:${stamp(now)}`,
    `DTSTART;VALUE=DATE:${compact(start)}`,
    `DTEND;VALUE=DATE:${compact(nextDay(start))}`,
    `RRULE:${rule}`,
    `SUMMARY:${esc('Read a letter on Dear Stranger, if you feel like it')}`,
    `DESCRIPTION:${esc('You asked for this reminder. Delete the event any time. It holds no letters and nothing about you.')}`,
    origin ? `URL:${origin}/` : null,
    'TRANSP:TRANSPARENT',
    'END:VEVENT', 'END:VCALENDAR',
  ].filter(Boolean);
  return `${lines.map(fold).join('\r\n')}\r\n`;
}
