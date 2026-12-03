// RAD-175 (ADR-004 §7): the api's build for the Vercel test copy only (vercel.json's `api` service runs it; production
// runs src/main.ts as it is). Our workspace packages export TypeScript sources, which Node strips at run time only
// outside node_modules, and a Vercel function holds them under node_modules, so they're bundled here into plain ESM:
// - dist/vercel.mjs: the function (src/vercel.ts) with every @radcore package and relative file in it. Every npm
//   package stays external and loads from node_modules as usual: native argon2, the PDF library and the fonts.
// - dist/render-thread.mjs: the print pool's thread. The pool finds it beside the bundle: its
//   `new URL('./render-thread.ts', import.meta.url)` is pointed at the .mjs in the bundle only.
// - dist/fixtures/common-passwords.txt: the development list the review copy checks passwords with, where
//   common-passwords.ts looks for it beside the bundle (the real list is for staging and production).
// The import isolate's threads aren't built: imports need the worker, which the test copy refuses (needs_worker).
import { cpSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'esbuild';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const PLATFORM = '../../../packages/lib-platform/src/';

/** Every bare import is external except our own packages, which are TypeScript and must be bundled. */
const npmExternal: Plugin = {
  name: 'npm-external',
  setup(b) {
    // Go regexps have no lookahead, so relative, absolute (a Windows drive too) and entry paths are told apart here.
    b.onResolve({ filter: /.*/ }, (args) => (args.kind === 'entry-point' || /^([./]|[A-Za-z]:[\\/])/.test(args.path)
      || args.path.startsWith('@radcore/') ? undefined : { path: args.path, external: true }));
  },
};

/** The print pool's thread entry, renamed for the bundle; the one place it's named is pool.ts's default. */
const threadEntry: Plugin = {
  name: 'thread-entry',
  setup(b) {
    b.onLoad({ filter: /[\\/]print[\\/]pool\.ts$/ }, (args) => {
      const source = readFileSync(args.path, 'utf8');
      const entry = "new URL('./render-thread.ts', import.meta.url)";
      if (!source.includes(entry)) throw new Error(`pool.ts no longer has ${entry}: update scripts/bundle.ts`);
      return { contents: source.replace(entry, "new URL('./render-thread.mjs', import.meta.url)"), loader: 'ts' };
    });
  },
};

const common = { bundle: true, platform: 'node', format: 'esm', target: 'node24', logLevel: 'info' } as const;
await build({ ...common, entryPoints: [here('../src/vercel.ts')], outfile: here('../dist/vercel.mjs'), plugins: [npmExternal, threadEntry] });
await build({ ...common, entryPoints: [here(`${PLATFORM}print/render-thread.ts`)], outfile: here('../dist/render-thread.mjs'), plugins: [npmExternal] });
cpSync(here(`${PLATFORM}auth/fixtures/common-passwords.txt`), here('../dist/fixtures/common-passwords.txt'));
