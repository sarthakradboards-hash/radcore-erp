// RAD-175 (ADR-004 §7): the api's build for the Vercel test copy only (vercel.json's `api` service runs it; production
// runs src/main.ts as it is). Our workspace packages export TypeScript sources, which Node strips at run time only
// outside node_modules, and a Vercel function holds them under node_modules, so they're bundled here into plain ESM:
// - dist/vercel.mjs: the function (src/vercel.ts) with every @radcore package and relative file in it. npm packages
//   stay external and load from node_modules, which Vercel's file tracing follows from the imports, except pdfkit (below).
// - dist/render-thread.mjs: the print pool's thread, found beside the bundle.
// - dist/fonts/: the four Noto Sans files the printouts use. render.ts finds them by package name at run time
//   (import.meta.resolve), which file tracing can't see, so in the bundle it reads them here by path instead.
// - dist/data/: pdfkit's sRGB colour profile, which it reads beside itself by path (PDF/A only).
// - dist/fixtures/common-passwords.txt: the development list the review copy checks passwords with, where
//   common-passwords.ts looks for it beside the bundle (the real list is for staging and production).
// pdfkit is bundled, not external: it loads its standard fonts with a run-time require of its own imports-map names
// (#standard-fonts/*), which file tracing doesn't follow and includeFiles didn't reach. In the bundle those loaders
// become static imports, so the fonts are inlined. pdfkit comes in through @react-pdf, which is bundled to reach it; its
// own @noble packages (a major below the repo's) come with it. Their other dependencies (fontkit, yoga…) stay external.
// Every run-time path is rewritten in the bundle only (`moved`), and the build fails if its source text has changed.
// The import isolate's threads aren't built: imports need the worker, which the test copy refuses (needs_worker).
import { cpSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build, type BuildOptions, type Plugin } from 'esbuild';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const PLATFORM = '../../../packages/lib-platform/src/';
const FONTS = ['latin-400-normal', 'latin-700-normal', 'latin-ext-400-normal', 'latin-ext-700-normal'];
const inPdfkit = (path: string) => /[\\/]node_modules[\\/]pdfkit[\\/]/.test(path);

/** Bare imports are external, except our own packages (TypeScript), @react-pdf and the pdfkit it uses, and pdfkit's @noble. */
const npmExternal: Plugin = {
  name: 'npm-external',
  setup(b) {
    // Go regexps have no lookahead, so relative, absolute (a Windows drive too) and entry paths are told apart here.
    const bundled = (path: string, importer: string) => path.startsWith('@radcore/') || path.startsWith('@react-pdf/')
      || path === 'pdfkit' || (inPdfkit(importer) && path.startsWith('@noble/'));
    b.onResolve({ filter: /.*/ }, (args) => (args.kind === 'entry-point' || /^([./]|[A-Za-z]:[\\/])/.test(args.path)
      || bundled(args.path, args.importer) ? undefined : { path: args.path, external: true }));
  },
};

/** Source text to change in the bundle only: a file, and each exact text and its replacement there. */
const MOVES: { file: RegExp; from: string; to: string }[] = [
  { file: /[\\/]print[\\/]pool\.ts$/, from: "new URL('./render-thread.ts', import.meta.url)", to: "new URL('./render-thread.mjs', import.meta.url)" },
  { file: /[\\/]print[\\/]render\.ts$/, from: 'new URL(import.meta.resolve(`@fontsource/noto-sans/files/noto-sans-${name}.woff`))',
    to: 'new URL(`./fonts/noto-sans-${name}.woff`, import.meta.url)' },
];
const STANDARD_FONT = /require\$1\('#standard-fonts\/(\w+)'\)/g;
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
    // pdfkit's 14 standard-font loaders, each `() => require$1('#standard-fonts/Name')`, become static imports.
    b.onLoad({ filter: /[\\/]pdfkit[\\/]js[\\/]pdfkit\.node\.mjs$/ }, (args) => {
      const source = readFileSync(args.path, 'utf8');
      const names = [...source.matchAll(STANDARD_FONT)].map((m) => m[1] ?? '');
      if (names.length !== 14) throw new Error(`pdfkit.node.mjs loads ${names.length} standard fonts, not 14: update scripts/bundle.ts`);
      const imports = names.map((n) => `import __standardFont${n} from './standard-fonts/${n}.mjs';`).join('\n');
      return { contents: `${imports}\n${source.replace(STANDARD_FONT, (_, n: string) => `__standardFont${n}`)}`, loader: 'js' };
    });
  },
};

const common: BuildOptions = { bundle: true, platform: 'node', format: 'esm', target: 'node24', logLevel: 'info', plugins: [npmExternal, moved] };
await build({ ...common, entryPoints: [here('../src/vercel.ts')], outfile: here('../dist/vercel.mjs') });
await build({ ...common, entryPoints: [here(`${PLATFORM}print/render-thread.ts`)], outfile: here('../dist/render-thread.mjs') });
for (const font of FONTS) {
  cpSync(fileURLToPath(import.meta.resolve(`@fontsource/noto-sans/files/noto-sans-${font}.woff`)), here(`../dist/fonts/noto-sans-${font}.woff`));
}
// From the install's root node_modules, where npm puts pdfkit (@react-pdf's, not a dependency of this workspace).
cpSync(here('../../../node_modules/pdfkit/js/data/sRGB_IEC61966_2_1.icc'), here('../dist/data/sRGB_IEC61966_2_1.icc'));
cpSync(here(`${PLATFORM}auth/fixtures/common-passwords.txt`), here('../dist/fixtures/common-passwords.txt'));
