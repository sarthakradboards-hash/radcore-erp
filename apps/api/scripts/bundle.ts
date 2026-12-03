// RAD-175 (ADR-004 §7): the api's build for the Vercel test copy only (vercel.json's `api` service runs it; production
// runs src/main.ts as it is). Our workspace packages export TypeScript sources, which Node strips at run time only
// outside node_modules, and a Vercel function holds them under node_modules, so they're bundled here into plain ESM:
// - dist/vercel.mjs: the function (src/vercel.ts) with every @radcore package and relative file in it. Every npm
//   package stays external and loads from node_modules, which Vercel's file tracing follows from the imports.
// - dist/render-thread.mjs: the print pool's thread, found beside the bundle.
// - dist/fonts/: the four Noto Sans files the printouts use. render.ts finds them by package name at run time
//   (import.meta.resolve), which file tracing can't see, so in the bundle it reads them here by path instead.
// - dist/fixtures/common-passwords.txt: the development list the review copy checks passwords with, where
//   common-passwords.ts looks for it beside the bundle (the real list is for staging and production).
// Every run-time path is rewritten in the bundle only (`moved`), and the build fails if its source text has changed.
// The import isolate's threads aren't built: imports need the worker, which the test copy refuses (needs_worker).
import { cpSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build, type BuildOptions, type Plugin } from 'esbuild';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const PLATFORM = '../../../packages/lib-platform/src/';
const FONTS = ['latin-400-normal', 'latin-700-normal', 'latin-ext-400-normal', 'latin-ext-700-normal'];

/** Every bare import is external except our own packages, which are TypeScript and must be bundled. */
const npmExternal: Plugin = {
  name: 'npm-external',
  setup(b) {
    // Go regexps have no lookahead, so relative, absolute (a Windows drive too) and entry paths are told apart here.
    b.onResolve({ filter: /.*/ }, (args) => (args.kind === 'entry-point' || /^([./]|[A-Za-z]:[\\/])/.test(args.path)
      || args.path.startsWith('@radcore/') ? undefined : { path: args.path, external: true }));
  },
};

/** Source text to change in the bundle only: a file, and each exact text and its replacement there. */
const MOVES: { file: RegExp; from: string; to: string }[] = [
  { file: /[\\/]print[\\/]pool\.ts$/, from: "new URL('./render-thread.ts', import.meta.url)", to: "new URL('./render-thread.mjs', import.meta.url)" },
  { file: /[\\/]print[\\/]render\.ts$/, from: 'new URL(import.meta.resolve(`@fontsource/noto-sans/files/noto-sans-${name}.woff`))',
    to: 'new URL(`./fonts/noto-sans-${name}.woff`, import.meta.url)' },
];
const moved: Plugin = {
  name: 'moved',
  setup(b) {
    for (const { file, from, to } of MOVES) {
      b.onLoad({ filter: file }, (args) => {
        const source = readFileSync(args.path, 'utf8');
        if (!source.includes(from)) throw new Error(`${args.path} no longer has ${from}: update scripts/bundle.ts`);
        return { contents: source.replace(from, to), loader: 'ts' };
      });
    }
  },
};

const common: BuildOptions = { bundle: true, platform: 'node', format: 'esm', target: 'node24', logLevel: 'info', plugins: [npmExternal, moved] };
await build({ ...common, entryPoints: [here('../src/vercel.ts')], outfile: here('../dist/vercel.mjs') });
await build({ ...common, entryPoints: [here(`${PLATFORM}print/render-thread.ts`)], outfile: here('../dist/render-thread.mjs') });
for (const font of FONTS) {
  cpSync(fileURLToPath(import.meta.resolve(`@fontsource/noto-sans/files/noto-sans-${font}.woff`)), here(`../dist/fonts/noto-sans-${font}.woff`));
}
cpSync(here(`${PLATFORM}auth/fixtures/common-passwords.txt`), here('../dist/fixtures/common-passwords.txt'));
