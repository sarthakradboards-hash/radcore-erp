// RAD-175 (ADR-004 §7): the api's build for the Vercel test copy only (vercel.json's `api` service runs it; production
// runs src/main.ts as it is). Our workspace packages export TypeScript sources, which Node strips at run time only
// outside node_modules, and a Vercel function holds them under node_modules, so they're bundled here into plain ESM:
// - dist/vercel.mjs: the function (src/vercel.ts) with every @radcore package and relative file in it. npm packages
//   stay external and load from node_modules, which Vercel's file tracing follows from the imports, except pdfkit (below).
// - dist/render-thread.mjs: the print pool's thread, found beside the bundle.
// Files read by path at run time aren't shipped with the function (includeFiles didn't bring dist/'s extras), so they're
// inlined into the bundle (`moved`): the four Noto Sans files the printouts use (render.ts finds them by package name,
// import.meta.resolve), the development common-password list the review copy checks passwords with (the real list is
// for staging and production), and pdfkit's sRGB colour profile (PDF/A only).
// pdfkit is bundled, not external: it loads its standard fonts with a run-time require of its own imports-map names
// (#standard-fonts/*), which file tracing doesn't follow and includeFiles didn't reach. In the bundle those loaders
// become static imports, so the fonts are inlined. pdfkit comes in through @react-pdf, which is bundled to reach it; its
// own @noble packages (a major below the repo's) come with it. Their other dependencies (fontkit, yoga…) stay external.
// Every run-time path is rewritten in the bundle only (`moved`), and the build fails if its source text has changed.
// The import isolate's threads aren't built: imports need the worker, which the test copy refuses (needs_worker).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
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

const fontPath = (font: string) => fileURLToPath(import.meta.resolve(`@fontsource/noto-sans/files/noto-sans-${font}.woff`));
const importAs = (name: string, path: string) => `import ${name} from ${JSON.stringify(path)};`;

/** Source text to change in the bundle only: a file, each exact text and its replacement there, and lines put first. */
const MOVES: { file: RegExp; from: string; to: string; head?: string }[] = [
  { file: /[\\/]print[\\/]pool\.ts$/, from: "new URL('./render-thread.ts', import.meta.url)", to: "new URL('./render-thread.mjs', import.meta.url)" },
  { file: /[\\/]print[\\/]render\.ts$/,
    from: "readFileSync(new URL(import.meta.resolve(`@fontsource/noto-sans/files/noto-sans-${name}.woff`))).toString('base64')",
    to: '__notoSans[name]',
    head: `${FONTS.map((f, i) => importAs(`__notoSans${i}`, fontPath(f))).join('\n')}
const __notoSans: Record<string, string> = { ${FONTS.map((f, i) => `'${f}': __notoSans${i}`).join(', ')} };` },
  { file: /[\\/]auth[\\/]common-passwords\.ts$/, from: 'return read(COMMON_PASSWORDS_FIXTURE);', to: 'return parse(__commonPasswords);',
    head: importAs('__commonPasswords', here(`${PLATFORM}auth/fixtures/common-passwords.txt`)) },
];
const STANDARD_FONT = /require\$1\('#standard-fonts\/(\w+)'\)/g;
const ICC_READ = 'fs.readFileSync(ICC_PROFILE_PATH)';
const moved: Plugin = {
  name: 'moved',
  setup(b) {
    for (const { file, from, to, head } of MOVES) {
      b.onLoad({ filter: file }, (args) => {
        const source = readFileSync(args.path, 'utf8');
        if (!source.includes(from)) throw new Error(`${args.path} no longer has ${from}: update scripts/bundle.ts`);
        return { contents: `${head ?? ''}\n${source.replace(from, () => to)}`, loader: 'ts' };
      });
    }
    // pdfkit's 14 standard-font loaders, each `() => require$1('#standard-fonts/Name')`, become static imports.
    b.onLoad({ filter: /[\\/]pdfkit[\\/]js[\\/]pdfkit\.node\.mjs$/ }, (args) => {
      const source = readFileSync(args.path, 'utf8');
      const names = [...source.matchAll(STANDARD_FONT)].map((m) => m[1] ?? '');
      if (names.length !== 14) throw new Error(`pdfkit.node.mjs loads ${names.length} standard fonts, not 14: update scripts/bundle.ts`);
      const imports = names.map((n) => `import __standardFont${n} from './standard-fonts/${n}.mjs';`).join('\n');
      // Its sRGB colour profile (PDF/A only), read beside itself by path, is inlined the same way.
      if (!source.includes(ICC_READ)) throw new Error(`pdfkit.node.mjs no longer has ${ICC_READ}: update scripts/bundle.ts`);
      const icc = importAs('__iccProfile', join(dirname(args.path), 'data', 'sRGB_IEC61966_2_1.icc'));
      const contents = source.replace(STANDARD_FONT, (_, n: string) => `__standardFont${n}`).replace(ICC_READ, 'Buffer.from(__iccProfile)');
      return { contents: `${imports}\n${icc}\n${contents}`, loader: 'js' };
    });
  },
};

const common: BuildOptions = { bundle: true, platform: 'node', format: 'esm', target: 'node24', logLevel: 'info',
  loader: { '.woff': 'base64', '.txt': 'text', '.icc': 'binary' }, plugins: [npmExternal, moved] };
await build({ ...common, entryPoints: [here('../src/vercel.ts')], outfile: here('../dist/vercel.mjs') });
await build({ ...common, entryPoints: [here(`${PLATFORM}print/render-thread.ts`)], outfile: here('../dist/render-thread.mjs') });
