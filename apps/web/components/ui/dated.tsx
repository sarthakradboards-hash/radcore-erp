// A sentence with a date in it: the date is never broken at its hyphens, the words around it wrap as usual (RAD-278).
export const dated = (text: string) =>
  text.split(/(\d{2}-\d{2}-\d{4})/).map((part, i) => (i % 2 === 1 ? <span key={i} className="kit-date">{part}</span> : part));
