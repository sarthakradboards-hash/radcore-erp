// RAD-175 (ADR-004 §7): the api's build for the Vercel test copy only. Node won't strip TypeScript under node_modules,
// where a Vercel function holds our packages, so dist/vercel.mjs bundles every @radcore package (npm packages stay
// external, found by file tracing) and dist/render-thread.mjs is the print pool's thread, beside it.
// Files read by path at run time aren't shipped (includeFiles didn't bring them), so `moved` inlines them: the Noto Sans
// fonts, the development common-password list, and pdfkit's sRGB profile; the build fails if their source text changed.
// pdfkit (via @react-pdf, with its own older @noble) is bundled, since its run-time require of #standard-fonts/* isn't
// traced; those become static imports. No import threads: imports need the worker, which the test copy refuses.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type BuildOptions, type Plugin } from 'esbuild';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const PLATFORM = '../../../packages/lib-platform/src/';
// The fonts are the ones render.ts registers, in its `for (… of [['Family', 'package', 'file'], …] as const)`, so a new one
// is embedded by being added there; a missing file fails in fontPath, and a loop this can't find fails here.
const registered = /of \[(\[.*?\])\] as const/s.exec(readFileSync(here(`${PLATFORM}print/render.ts`), 'utf8'))?.[1];
if (registered === undefined) throw new Error("render.ts's font list is not in the form scripts/bundle.ts reads");
const FONTS = [...registered.matchAll(/\['\w+', '([\w-]+)', '([\w-]+)'\]/g)].flatMap(([, pkg, file]) => ['400', '700'].map((w) => `${pkg}/${file}-${w}-normal`));
const inPdfkit = (path: string) => /[\\/]node_modules[\\/]pdfkit[\\/]/.test(path);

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

const fontPath = (font: string) => fileURLToPath(import.meta.resolve(`@fontsource/${font.split('/')[0]}/files/${font.split('/')[1]}.woff`));
const importAs = (name: string, path: string) => `import ${name} from ${JSON.stringify(path)};`;

// Bundle-only source edits: a file, an exact text and its replacement, and lines put first.
const MOVES: { file: RegExp; from: string; to: string; head?: string }[] = [
  { file: /[\\/]print[\\/]pool\.ts$/, from: "new URL('./render-thread.ts', import.meta.url)", to: "new URL('./render-thread.mjs', import.meta.url)" },
  { file: /[\\/]print[\\/]render\.ts$/,
    from: "readFileSync(new URL(import.meta.resolve(`@fontsource/${pkg}/files/${name}.woff`))).toString('base64')",
    to: '__notoSans[name]',
    head: `${FONTS.map((f, i) => importAs(`__notoSans${i}`, fontPath(f))).join('\n')}
const __notoSans: Record<string, string> = { ${FONTS.map((f, i) => `'${f.split('/')[1]}': __notoSans${i}`).join(', ')} };` },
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
