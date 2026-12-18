import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { scanAt } from './scan-helpers';

type Files = Record<string, string>;
type Shape = (id: string, key: string) => Files;
type Outcome = 'key' | 'flag' | 'SILENT';
type CorpusCase = {
  id: string;
  key: string;
  files: string[];
  expect: 'key';
  expectedOutcome: 'key' | 'flag';
};

const roots: string[] = [];

function makeRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-scan-corpus-'));
  roots.push(root);
  return root;
}

function generateCorpus(
  root: string,
  suffix: '__call' | '__dot',
  shapes: Record<string, Shape>,
  flagShapes: Set<string>,
): CorpusCase[] {
  const src = path.join(root, 'src');
  fs.mkdirSync(src, { recursive: true });
  const cases: CorpusCase[] = [];

  for (const [name, shape] of Object.entries(shapes)) {
    const id = `${name}${suffix}`;
    const key = `K_${name.toUpperCase()}`;
    const generatedFiles = shape(id, key);
    for (const [file, content] of Object.entries(generatedFiles)) {
      const target = path.join(src, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, 'utf8');
    }
    cases.push({
      id,
      key,
      files: Object.keys(generatedFiles).map((file) => path.posix.join('src', file)),
      expect: 'key',
      expectedOutcome: flagShapes.has(name) ? 'flag' : 'key',
    });
  }

  fs.writeFileSync(
    path.join(root, 'manifest.json'),
    JSON.stringify(cases.map(({ id, key, files, expect }) => ({ id, key, files, expect })), null, 1),
    'utf8',
  );
  return cases;
}

function assertCorpus(
  cases: CorpusCase[],
  result: ReturnType<typeof scanAt>,
  expectedCounts: { key: number; flag: number },
): void {
  const recordedKeys = new Set(result.keys.map(({ key }) => key));
  const unknownFiles = new Set(result.unknownReads.map(({ file }) => file));
  const actual = cases.map(({ id, key, files }) => {
    const outcome: Outcome = recordedKeys.has(key)
      ? 'key'
      : files.some((file) => unknownFiles.has(file))
        ? 'flag'
        : 'SILENT';
    return { id, outcome };
  });

  // Keep every case in the diff so a changed classification names its id.
  expect(actual).toEqual(cases.map(({ id, expectedOutcome }) => ({ id, outcome: expectedOutcome })));

  const falseReads = result.keys.filter(({ key }) => !key.startsWith('K_'));
  expect(falseReads).toEqual([]);
  expect({
    key: actual.filter(({ outcome }) => outcome === 'key').length,
    flag: actual.filter(({ outcome }) => outcome === 'flag').length,
    SILENT: actual.filter(({ outcome }) => outcome === 'SILENT').length,
    FALSE_READ: falseReads.length,
  }).toEqual({ ...expectedCounts, SILENT: 0, FALSE_READ: 0 });
}

const READ = 'export function read(k: string) { return process.env[k]; }\n';
const READ_LOCAL = 'function read(k: string) { return process.env[k]; }\n';
const USE = 'function use(e: any) { return e.KEYNAME; }\n';

const callShapes: Record<string, Shape> = {
  direct: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}export const v = read('${key}');\n` }),
  constalias: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}const g = read;\nexport const v = g('${key}');\n` }),
  letalias: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}let g: any;\ng = read;\nexport const v = g('${key}');\n` }),
  objprop: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}const o = { read };\nexport const v = o.read('${key}');\n` }),
  objrename: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}const o = { g: read };\nexport const v = o.g('${key}');\n` }),
  objlater: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}const o: any = {};\no.g = read;\nexport const v = o.g('${key}');\n` }),
  arrayidx: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}const a = [read];\nexport const v = a[0]('${key}');\n` }),
  ternary: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}declare const flag: boolean;\nconst other = (k: string) => k;\nconst g = flag ? read : other;\nexport const v = g('${key}');\n` }),
  callmember: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}export const v = read.call(null, '${key}');\n` }),
  applymember: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}export const v = read.apply(null, ['${key}']);\n` }),
  bindcall: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}export const v = read.bind(null)('${key}');\n` }),
  bindalias: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}const b = read.bind(null);\nexport const v = b('${key}');\n` }),
  bindpartial: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}const b = read.bind(null, '${key}');\nexport const v = b();\n` }),
  mapcallback: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}export const v = ['${key}'].map(read);\n` }),
  foreachcallback: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}['${key}'].forEach(read);\n` }),
  wrapper: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}function runIt(f: (k: string) => unknown) { return f('${key}'); }\nexport const v = runIt(read);\n` }),
  wrapperarrow: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}const runIt = (f: any) => f('${key}');\nexport const v = runIt(read);\n` }),
  wrapperalias: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}function runIt(f: (k: string) => unknown) { return f('${key}'); }\nconst r = runIt;\nexport const v = r(read);\n` }),
  returnfn: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}const get = () => read;\nexport const v = get()('${key}');\n` }),
  curried: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}const make = (f: any) => (k: string) => f(k);\nexport const v = make(read)('${key}');\n` }),
  defaultparam: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}function runIt(f = read) { return f('${key}'); }\nexport const v = runIt();\n` }),
  mapstore: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}const m = new Map<string, any>([['r', read]]);\nexport const v = m.get('r')('${key}');\n` }),
  spreadargs: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}const args = ['${key}'] as const;\nexport const v = read(...args);\n` }),
  reflectapply: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}export const v = Reflect.apply(read, null, ['${key}']);\n` }),
  settimeout: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}setTimeout(read, 0, '${key}');\n` }),
  promisethen: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}export const v = Promise.resolve('${key}').then(read);\n` }),
  external: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}declare function externalThing(f: any): void;\nexternalThing(read);\nexport const K = '${key}';\n` }),
  nocaller: (id, key) => ({ [`${id}.ts`]: `${READ}export const K = '${key}';\n` }),
  iife: (id, key) => ({ [`${id}.ts`]: `export const v = ((k: string) => process.env[k])('${key}');\n` }),
  classmethod: (id, key) => ({ [`${id}.ts`]: `class A { read(k: string) { return process.env[k]; } }\nexport const v = new A().read('${key}');\n` }),
  classbound: (id, key) => ({ [`${id}.ts`]: `class A { read(k: string) { return process.env[k]; } }\nconst a = new A();\nconst g = a.read.bind(a);\nexport const v = g('${key}');\n` }),
  privatemethod: (id, key) => ({ [`${id}.ts`]: `class A { #read(k: string) { return process.env[k]; } go() { return this.#read('${key}'); } }\nexport const v = new A().go();\n` }),
  staticmethod: (id, key) => ({ [`${id}.ts`]: `class A { static read(k: string) { return process.env[k]; } }\nexport const v = A.read('${key}');\n` }),
  objmethod: (id, key) => ({ [`${id}.ts`]: `const o = { read(k: string) { return process.env[k]; } };\nexport const v = o.read('${key}');\n` }),
  destructalias: (id, key) => ({ [`${id}.ts`]: `${READ_LOCAL}const { read: g } = { read };\nexport const v = g('${key}');\n` }),
  importnamed: (id, key) => ({ [`${id}_lib.ts`]: READ, [`${id}.ts`]: `import { read } from './${id}_lib';\nexport const v = read('${key}');\n` }),
  importrename: (id, key) => ({ [`${id}_lib.ts`]: READ, [`${id}.ts`]: `import { read as g } from './${id}_lib';\nexport const v = g('${key}');\n` }),
  importdefault: (id, key) => ({ [`${id}_lib.ts`]: `${READ_LOCAL}export default read;\n`, [`${id}.ts`]: `import g from './${id}_lib';\nexport const v = g('${key}');\n` }),
  importns: (id, key) => ({ [`${id}_lib.ts`]: READ, [`${id}.ts`]: `import * as m from './${id}_lib';\nexport const v = m.read('${key}');\n` }),
  importalias: (id, key) => ({ [`${id}_lib.ts`]: READ, [`${id}.ts`]: `import { read } from './${id}_lib';\nconst g = read;\nexport const v = g('${key}');\n` }),
  importobj: (id, key) => ({ [`${id}_lib.ts`]: READ, [`${id}.ts`]: `import { read } from './${id}_lib';\nconst o = { read };\nexport const v = o.read('${key}');\n` }),
  importwrapper: (id, key) => ({ [`${id}_lib.ts`]: READ, [`${id}.ts`]: `import { read } from './${id}_lib';\nfunction runIt(f: (k: string) => unknown) { return f('${key}'); }\nexport const v = runIt(read);\n` }),
  reexport: (id, key) => ({ [`${id}_lib.ts`]: READ, [`${id}_mid.ts`]: `export { read } from './${id}_lib';\n`, [`${id}.ts`]: `import { read } from './${id}_mid';\nexport const v = read('${key}');\n` }),
  reexportrename: (id, key) => ({ [`${id}_lib.ts`]: READ, [`${id}_mid.ts`]: `export { read as g } from './${id}_lib';\n`, [`${id}.ts`]: `import { g } from './${id}_mid';\nexport const v = g('${key}');\n` }),
  reexportstar: (id, key) => ({ [`${id}_lib.ts`]: READ, [`${id}_mid.ts`]: `export * from './${id}_lib';\n`, [`${id}.ts`]: `import { read } from './${id}_mid';\nexport const v = read('${key}');\n` }),
  reexportlocal: (id, key) => ({ [`${id}_lib.ts`]: READ, [`${id}_mid.ts`]: `import { read } from './${id}_lib';\nexport const g = read;\n`, [`${id}.ts`]: `import { g } from './${id}_mid';\nexport const v = g('${key}');\n` }),
  reexportns: (id, key) => ({ [`${id}_lib.ts`]: READ, [`${id}_mid.ts`]: `import * as lib from './${id}_lib';\nexport { lib };\n`, [`${id}.ts`]: `import { lib } from './${id}_mid';\nexport const v = lib.read('${key}');\n` }),
  cjsdestruct: (id, key) => ({ [`${id}_lib.js`]: `function read(k) { return process.env[k]; }\nmodule.exports = { read };\n`, [`${id}.js`]: `const { read } = require('./${id}_lib');\nexports.v = read('${key}');\n` }),
  cjsobj: (id, key) => ({ [`${id}_lib.js`]: `function read(k) { return process.env[k]; }\nmodule.exports = { read };\n`, [`${id}.js`]: `const lib = require('./${id}_lib');\nexports.v = lib.read('${key}');\n` }),
  cjsdefault: (id, key) => ({ [`${id}_lib.js`]: `module.exports = function read(k) { return process.env[k]; };\n`, [`${id}.js`]: `const g = require('./${id}_lib');\nexports.v = g('${key}');\n` }),
  envwrapper: (id, key) => ({ [`${id}.ts`]: `${USE.replace('KEYNAME', key)}function runIt(f: (e: any) => unknown) { return f(process.env); }\nexport const v = runIt(use);\n` }),
  envwrapperalias: (id, key) => ({ [`${id}.ts`]: `${USE.replace('KEYNAME', key)}function runIt(f: (e: any) => unknown) { return f(process.env); }\nconst r = runIt;\nexport const v = r(use);\n` }),
  envwrapperobj: (id, key) => ({ [`${id}.ts`]: `${USE.replace('KEYNAME', key)}function runIt(f: (e: any) => unknown) { return f(process.env); }\nconst o = { runIt };\nexport const v = o.runIt(use);\n` }),
  envwrapperimport: (id, key) => ({ [`${id}_lib.ts`]: `export function runIt(f: (e: any) => unknown) { return f(process.env); }\n`, [`${id}.ts`]: `import { runIt } from './${id}_lib';\n${USE.replace('KEYNAME', key)}export const v = runIt(use);\n` }),
  envwrapperns: (id, key) => ({ [`${id}_lib.ts`]: `export function runIt(f: (e: any) => unknown) { return f(process.env); }\n`, [`${id}.ts`]: `import * as m from './${id}_lib';\n${USE.replace('KEYNAME', key)}export const v = m.runIt(use);\n` }),
  envwrapperreexport: (id, key) => ({ [`${id}_lib.ts`]: `export function runIt(f: (e: any) => unknown) { return f(process.env); }\n`, [`${id}_mid.ts`]: `export { runIt as go } from './${id}_lib';\n`, [`${id}.ts`]: `import { go } from './${id}_mid';\n${USE.replace('KEYNAME', key)}export const v = go(use);\n` }),
  envwrappercall: (id, key) => ({ [`${id}.ts`]: `${USE.replace('KEYNAME', key)}function runIt(f: (e: any) => unknown) { return f(process.env); }\nexport const v = runIt.call(null, use);\n` }),
  envwrapperbind: (id, key) => ({ [`${id}.ts`]: `${USE.replace('KEYNAME', key)}function runIt(f: (e: any) => unknown) { return f(process.env); }\nconst b = runIt.bind(null);\nexport const v = b(use);\n` }),
  envwrapperexternal: (id, key) => ({ [`${id}_lib.ts`]: `export function runIt(f: (e: any) => unknown) { return f(process.env); }\n`, [`${id}.ts`]: `export const K = '${key}';\n` }),
};

const reassignShapes: Record<string, Shape> = {
  letassign: (id, key) => ({ [`${id}.ts`]: `let e: any = {};\ne = process.env;\nexport const v = () => e.${key};\n` }),
  letnoinit: (id, key) => ({ [`${id}.ts`]: `let e: any;\ne = process.env;\nexport const v = () => e.${key};\n` }),
  varhoist: (id, key) => ({ [`${id}.ts`]: `var e: any;\ne = process.env;\nexport const v = () => e.${key};\n` }),
  orassign: (id, key) => ({ [`${id}.ts`]: `let e: any;\ne ||= process.env;\nexport const v = () => e.${key};\n` }),
  nullishassign: (id, key) => ({ [`${id}.ts`]: `let e: any;\ne ??= process.env;\nexport const v = () => e.${key};\n` }),
  andassign: (id, key) => ({ [`${id}.ts`]: `let e: any = {};\ne &&= process.env;\nexport const v = () => e.${key};\n` }),
  selfor: (id, key) => ({ [`${id}.ts`]: `let e: any = undefined;\ne = e || process.env;\nexport const v = () => e.${key};\n` }),
  arrdestructassign: (id, key) => ({ [`${id}.ts`]: `let e: any;\n[e] = [process.env];\nexport const v = () => e.${key};\n` }),
  objdestructassign: (id, key) => ({ [`${id}.ts`]: `let e: any;\n({ e } = { e: process.env });\nexport const v = () => e.${key};\n` }),
  objdestructrename: (id, key) => ({ [`${id}.ts`]: `let e: any;\n({ inner: e } = { inner: process.env });\nexport const v = () => e.${key};\n` }),
  chain2: (id, key) => ({ [`${id}.ts`]: `let a: any;\nlet b: any;\na = process.env;\nb = a;\nexport const v = () => b.${key};\n` }),
  chainedassign: (id, key) => ({ [`${id}.ts`]: `let a: any;\nlet b: any;\na = b = process.env;\nexport const v = () => a.${key};\n` }),
  comma: (id, key) => ({ [`${id}.ts`]: `let e: any;\n(0, e = process.env);\nexport const v = () => e.${key};\n` }),
  inloop: (id, key) => ({ [`${id}.ts`]: `let e: any = {};\nfor (const x of [1]) { e = process.env; }\nexport const v = () => e.${key};\n` }),
  infunction: (id, key) => ({ [`${id}.ts`]: `let e: any = {};\nfunction init() { e = process.env; }\ninit();\nexport const v = () => e.${key};\n` }),
  inarrow: (id, key) => ({ [`${id}.ts`]: `let e: any = {};\nconst init = () => { e = process.env; };\ninit();\nexport const v = () => e.${key};\n` }),
  paramreassign: (id, key) => ({ [`${id}.ts`]: `export function f(e: any) { e = process.env; return e.${key}; }\n` }),
  ternaryassign: (id, key) => ({ [`${id}.ts`]: `declare const flag: boolean;\nlet e: any;\ne = flag ? process.env : {};\nexport const v = () => e.${key};\n` }),
  objectassign: (id, key) => ({ [`${id}.ts`]: `let e: any = {};\ne = Object.assign({}, process.env);\nexport const v = () => e.${key};\n` }),
  spreadassign: (id, key) => ({ [`${id}.ts`]: `let e: any = {};\ne = { ...process.env };\nexport const v = () => e.${key};\n` }),
  boxassign: (id, key) => ({ [`${id}.ts`]: `let o: any = {};\no = { env: process.env };\nexport const v = () => o.env.${key};\n` }),
  awaitassign: (id, key) => ({ [`${id}.ts`]: `let e: any;\nexport async function f() { e = await Promise.resolve(process.env); return e.${key}; }\n` }),
  fnreturnassign: (id, key) => ({ [`${id}.ts`]: `function g() { return process.env; }\nlet e: any;\ne = g();\nexport const v = () => e.${key};\n` }),
  reassignaway: (id, key) => ({ [`${id}.ts`]: `let e: any = process.env;\nexport function reset() { e = {}; }\nexport const v = () => e.${key};\n` }),
  propassign: (id, key) => ({ [`${id}.ts`]: `const o: any = {};\no.e = process.env;\nexport const v = () => o.e.${key};\n` }),
  thisassign: (id, key) => ({ [`${id}.ts`]: `class C { e: any = {}; init() { this.e = process.env; } m() { return this.e.${key}; } }\nexport const c = new C();\n` }),
  destructinit: (id, key) => ({ [`${id}.ts`]: `let { env }: any = { env: {} };\nenv = process.env;\nexport const v = () => env.${key};\n` }),
  destructpath: (id, key) => ({ [`${id}.ts`]: `let { inner }: any = { inner: {} };\ninner = { deep: process.env };\nexport const v = () => inner.deep.${key};\n` }),
  exportlet: (id, key) => ({ [`${id}_lib.ts`]: 'export let cfg: any = {};\ncfg = process.env;\n', [`${id}.ts`]: `import { cfg } from './${id}_lib';\nexport const v = () => cfg.${key};\n` }),
  exportletpath: (id, key) => ({ [`${id}_lib.ts`]: 'export let cfg: any = {};\ncfg = { env: process.env };\n', [`${id}.ts`]: `import { cfg } from './${id}_lib';\nexport const v = () => cfg.env.${key};\n` }),
  exportletinit: (id, key) => ({ [`${id}_lib.ts`]: 'export let cfg: any = {};\nexport function init() { cfg = process.env; }\n', [`${id}.ts`]: `import { cfg, init } from './${id}_lib';\ninit();\nexport const v = () => cfg.${key};\n` }),
  exportletns: (id, key) => ({ [`${id}_lib.ts`]: 'export let cfg: any = {};\ncfg = process.env;\n', [`${id}.ts`]: `import * as lib from './${id}_lib';\nexport const v = () => lib.cfg.${key};\n` }),
  exportletreexport: (id, key) => ({ [`${id}_lib.ts`]: 'export let cfg: any = {};\ncfg = process.env;\n', [`${id}_mid.ts`]: `export { cfg } from './${id}_lib';\n`, [`${id}.ts`]: `import { cfg } from './${id}_mid';\nexport const v = () => cfg.${key};\n` }),
  exportletdefault: (id, key) => ({ [`${id}_lib.ts`]: 'let cfg: any = {};\ncfg = process.env;\nexport default cfg;\n', [`${id}.ts`]: `import cfg from './${id}_lib';\nexport const v = () => cfg.${key};\n` }),
  exportletchain: (id, key) => ({ [`${id}_lib.ts`]: 'let raw: any = {};\nraw = process.env;\nexport let cfg: any = {};\ncfg = raw;\n', [`${id}.ts`]: `import { cfg } from './${id}_lib';\nexport const v = () => cfg.${key};\n` }),
  cjsreassign: (id, key) => ({ [`${id}_lib.js`]: 'let cfg = {};\ncfg = process.env;\nmodule.exports = { cfg };\n', [`${id}.js`]: `const { cfg } = require('./${id}_lib');\nexports.v = () => cfg.${key};\n` }),
  keyreassign: (id, key) => ({ [`${id}.ts`]: `let name = 'X';\nname = '${key}';\nexport const v = () => process.env[name];\n` }),
  keyparamreassign: (id, key) => ({ [`${id}.ts`]: `export function f(k: string) { k = '${key}'; return process.env[k]; }\n` }),
};

const assignmentShapes: Record<string, Shape> = {
  a_nestedpattern: (id, key) => ({ [`${id}.ts`]: `let e: any;\n({ a: { e } } = { a: { e: process.env } });\nexport const v = () => e.${key};\n` }),
  a_defaultpattern: (id, key) => ({ [`${id}.ts`]: `let e: any;\n({ e = process.env } = {} as any);\nexport const v = () => e.${key};\n` }),
  a_restpattern: (id, key) => ({ [`${id}.ts`]: `let rest: any;\n({ ...rest } = process.env);\nexport const v = () => rest.${key};\n` }),
  a_arrayrest: (id, key) => ({ [`${id}.ts`]: `let rest: any[];\n[...rest] = [process.env];\nexport const v = () => rest[0].${key};\n` }),
  a_parenchain: (id, key) => ({ [`${id}.ts`]: `let a: any;\nlet b: any;\na = (b = process.env);\nexport const v = () => a.${key} + b.${key};\n` }),
  a_chainread2: (id, key) => ({ [`${id}.ts`]: `let a: any;\nlet b: any;\na = b = process.env;\nexport const v = () => b.${key};\n` }),
  a_forofassign: (id, key) => ({ [`${id}.ts`]: `let e: any;\nfor (e of [process.env]) { break; }\nexport const v = () => e.${key};\n` }),
  a_forinsource: (id, key) => ({ [`${id}.ts`]: `let e: any = {};\nfor (const name in { x: 1 }) { e = process.env; }\nexport const v = () => e.${key};\n` }),
  a_orassignpath: (id, key) => ({ [`${id}.ts`]: `let o: any;\no ||= { env: process.env };\nexport const v = () => o.env.${key};\n` }),
  a_nullishmember: (id, key) => ({ [`${id}.ts`]: `const o: any = {};\no.e ??= process.env;\nexport const v = () => o.e.${key};\n` }),
  a_assignexpr: (id, key) => ({ [`${id}.ts`]: `let e: any;\nexport const v = () => (e = process.env).${key};\n` }),
  a_ternarylogical: (id, key) => ({ [`${id}.ts`]: `declare const flag: boolean;\nlet e: any;\ne = flag && process.env;\nexport const v = () => e.${key};\n` }),
  m_member: (id, key) => ({ [`${id}.ts`]: `const o: any = {};\no.e = process.env;\nexport const v = () => o.e.${key};\n` }),
  m_nested: (id, key) => ({ [`${id}.ts`]: `const o: any = { a: {} };\no.a.b = process.env;\nexport const v = () => o.a.b.${key};\n` }),
  m_computedconst: (id, key) => ({ [`${id}.ts`]: `const o: any = {};\nconst name = 'e';\no[name] = process.env;\nexport const v = () => o.e.${key};\n` }),
  m_computeddyn: (id, key) => ({ [`${id}.ts`]: `declare const name: string;\nconst o: any = {};\no[name] = process.env;\nexport const v = () => o.e.${key};\n` }),
  m_overwrite: (id, key) => ({ [`${id}.ts`]: `const o: any = { e: {} };\no.e = process.env;\nexport const v = () => o.e.${key};\n` }),
  m_box: (id, key) => ({ [`${id}.ts`]: `const o: any = {};\no.e = { inner: process.env };\nexport const v = () => o.e.inner.${key};\n` }),
  m_alias: (id, key) => ({ [`${id}.ts`]: `const o: any = {};\no.e = process.env;\nconst e = o.e;\nexport const v = () => e.${key};\n` }),
  m_destructread: (id, key) => ({ [`${id}.ts`]: `const o: any = {};\no.e = process.env;\nconst { e } = o;\nexport const v = () => e.${key};\n` }),
  m_infunction: (id, key) => ({ [`${id}.ts`]: `const holder: any = {};\nfunction init() { holder.e = process.env; }\ninit();\nexport const v = () => holder.e.${key};\n` }),
  m_param: (id, key) => ({ [`${id}.ts`]: `function setEnv(p: any) { p.e = process.env; }\nconst o: any = {};\nsetEnv(o);\nexport const v = () => o.e.${key};\n` }),
  m_paramunknown: (id, key) => ({ [`${id}.ts`]: `export function setEnv(p: any) { p.e = process.env; }\nexport const K = '${key}';\n` }),
  m_importedtarget: (id, key) => ({ [`${id}_lib.ts`]: 'export const o: any = {};\n', [`${id}.ts`]: `import { o } from './${id}_lib';\no.e = process.env;\nexport const v = () => o.e.${key};\n` }),
  m_exportedset: (id, key) => ({ [`${id}_lib.ts`]: 'export const o: any = {};\no.e = process.env;\n', [`${id}.ts`]: `import { o } from './${id}_lib';\nexport const v = () => o.e.${key};\n` }),
  m_arrayindex: (id, key) => ({ [`${id}.ts`]: `const a: any[] = [];\na[0] = process.env;\nexport const v = () => a[0].${key};\n` }),
  m_arraypush: (id, key) => ({ [`${id}.ts`]: `const a: any[] = [];\na.push(process.env);\nexport const v = () => a[0].${key};\n` }),
  m_defineproperty: (id, key) => ({ [`${id}.ts`]: `const o: any = {};\nObject.defineProperty(o, 'e', { value: process.env });\nexport const v = () => o.e.${key};\n` }),
  m_reflectset: (id, key) => ({ [`${id}.ts`]: `const o: any = {};\nReflect.set(o, 'e', process.env);\nexport const v = () => o.e.${key};\n` }),
  m_objectassign: (id, key) => ({ [`${id}.ts`]: `const o: any = {};\nObject.assign(o, { e: process.env });\nexport const v = () => o.e.${key};\n` }),
  m_thismethod: (id, key) => ({ [`${id}.ts`]: `class C { e: any = {}; init() { this.e = process.env; } m() { return this.e.${key}; } }\nexport const c = new C();\n` }),
  m_thisarrow: (id, key) => ({ [`${id}.ts`]: `class C { e: any; init = () => { this.e = process.env; }; m() { return this.e.${key}; } }\nexport const c = new C();\n` }),
  m_thisnested: (id, key) => ({ [`${id}.ts`]: `class C { o: any = {}; init() { this.o.e = process.env; } m() { return this.o.e.${key}; } }\nexport const c = new C();\n` }),
  m_staticassign: (id, key) => ({ [`${id}.ts`]: `class C { static e: any; static init() { C.e = process.env; } }\nC.init();\nexport const v = () => C.e.${key};\n` }),
  m_instanceassign: (id, key) => ({ [`${id}.ts`]: `class C { e: any; }\nconst c = new C();\nc.e = process.env;\nexport const v = () => c.e.${key};\n` }),
  m_prototype: (id, key) => ({ [`${id}.ts`]: `function F(this: any) {}\nF.prototype.e = process.env;\nexport const v = () => new (F as any)().e.${key};\n` }),
  m_mapset: (id, key) => ({ [`${id}.ts`]: `const m = new Map<string, any>();\nm.set('e', process.env);\nexport const v = () => m.get('e').${key};\n` }),
  m_getterlater: (id, key) => ({ [`${id}.ts`]: `const o: any = {};\nObject.defineProperty(o, 'e', { get: () => process.env });\nexport const v = () => o.e.${key};\n` }),
};

const callFlags = new Set([
  'letalias', 'objlater', 'ternary', 'curried', 'defaultparam', 'mapstore', 'spreadargs', 'reflectapply',
  'settimeout', 'promisethen', 'external', 'nocaller', 'envwrapperexternal',
]);
const reassignFlags = new Set([
  'awaitassign', 'thisassign', 'cjsreassign', 'keyreassign', 'keyparamreassign',
]);
const assignmentFlags = new Set([
  'm_computeddyn', 'm_param', 'm_paramunknown', 'm_importedtarget', 'm_arraypush', 'm_defineproperty',
  'm_reflectset', 'm_thismethod', 'm_thisarrow', 'm_thisnested', 'm_prototype', 'm_mapset', 'm_getterlater',
]);

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('scan call-site corpus', () => {
  it('classifies all key-reader call shapes', () => {
    const root = makeRoot();
    const cases = generateCorpus(root, '__call', callShapes, callFlags);
    assertCorpus(cases, scanAt(root), { key: 46, flag: 13 });
  });
});

describe('scan reassignment corpus', () => {
  it('classifies all reassignment shapes', () => {
    const root = makeRoot();
    const cases = generateCorpus(root, '__dot', reassignShapes, reassignFlags);
    assertCorpus(cases, scanAt(root), { key: 33, flag: 5 });
  });
});

describe('scan property and pattern corpus', () => {
  it('classifies all member-assignment and pattern shapes', () => {
    const root = makeRoot();
    const cases = generateCorpus(root, '__dot', assignmentShapes, assignmentFlags);
    assertCorpus(cases, scanAt(root), { key: 25, flag: 13 });
  });
});
