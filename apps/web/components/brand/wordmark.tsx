// The RADBOARDS wordmark (RAD-207), drawn as strokes in the text colour so it follows the theme: capitals of one weight, the
// A's without a crossbar and the O open at the top right, after the company's own mark. Named for screen readers; the
// shell's brand link shows it beside nothing else.
const LETTERS: readonly (readonly [number, string])[] = [
  [0, 'M5 43V5h15a11 11 0 0 1 0 22H5 M20 27l12 16'], // R
  [44, 'M3 43L19 5l16 38'], // A
  [90, 'M5 5v38h8a19 19 0 0 0 0-38z'], // D
  [134, 'M5 5v38 M5 5h12a9.5 9.5 0 0 1 0 19H5 M5 24h14a9.5 9.5 0 0 1 0 19H5'], // B
  [172, 'M37 16A18.5 18.5 0 1 1 26.5 6.5'], // O, open top right
  [220, 'M3 43L19 5l16 38'], // A
  [266, 'M5 43V5h15a11 11 0 0 1 0 22H5 M20 27l12 16'], // R
  [310, 'M5 5v38h8a19 19 0 0 0 0-38z'], // D
  [354, 'M31 11c-4-6-24-7-24 4 0 13 25 7 25 20 0 11-21 10-27 3'], // S
];

export function Wordmark({ label, className }: { label: string; className?: string }) {
  return (
    <svg className={className} role="img" aria-label={label} viewBox="0 0 392 48" fill="none" stroke="currentColor" strokeWidth="5">
      {LETTERS.map(([x, d]) => <path key={x} d={d} transform={`translate(${x} 0)`} />)}
    </svg>
  );
}
