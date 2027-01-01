// A month as screens say it: "2026-11", or a date in it, as "November 2026" (RAD-277). Stored and sent values stay as
// they are, and printouts and exports don't use this.
const MONTH = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

export const monthText = (month: string): string => (month === '' ? '' : MONTH.format(new Date(`${month.slice(0, 7)}-01T00:00:00Z`)));

/** Stored text that may be a month, as screens say it; any other text as it is. */
export const monthSaid = (text: string): string => (/^\d{4}-(0[1-9]|1[0-2])$/.test(text) ? monthText(text) : text);
