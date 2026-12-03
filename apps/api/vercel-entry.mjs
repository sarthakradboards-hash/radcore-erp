// RAD-175 (ADR-004 §7): the api service's entrypoint on the Vercel test copy (vercel.json). Vercel checks that the
// entrypoint exists before it runs the service's buildCommand, so it can't be the built bundle itself: this committed
// stub hands on the bundle that `npm run build:vercel` writes to dist/ (scripts/bundle.ts), and file tracing follows
// the import into it. Production never loads this file.
export { default } from './dist/vercel.mjs';
