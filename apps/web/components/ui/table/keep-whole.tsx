// A date or a document number never breaks in the middle (RAD-277): the browser breaks at its hyphens and slashes.
// Only the date inside a longer text is held together, so names and notes still wrap.
import { cloneElement, isValidElement, type ReactNode } from 'react';

const WHOLE = /(\d{2}-\d{2}-\d{4}|^[A-Z]{1,8}[-/][\dA-Z/-]*\d$)/;

export function keepWhole(content: ReactNode): ReactNode {
  // A link's own words, such as a document number or a day's date.
  if (isValidElement<{ children?: ReactNode }>(content) && typeof content.props.children === 'string') {
    return cloneElement(content, undefined, keepWhole(content.props.children));
  }
  if (typeof content !== 'string' || !WHOLE.test(content)) return content;
  // split() with a capture puts the matches at the odd places. One element round them all, so a cell that lays its
  // children side by side still sees one piece of text.
  return <span>{content.split(WHOLE).map((part, i) => (i % 2 === 1 ? <span key={i} className="kit-date">{part}</span> : part))}</span>;
}
