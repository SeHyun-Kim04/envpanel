import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as assert from 'node:assert/strict';
import { Project } from '../src/project';
import { runScan } from '../src/scan';
import type { EnvScanResult } from '../src/types';

type ConsumerResult = { pre: string; expr: string; expectKey?: boolean; expect?: 'none' };
type Consumer = (env: string, key: string) => ConsumerResult;
type Files = Record<string, string>;
type Transport = (id: string, consumer: Consumer, key: string) => Files;

const consumers: Record<string, Consumer> = {
  dot: (e, k) => ({ pre: '', expr: `${e}.${k}`, expectKey: true }),
  bracket: (e, k) => ({ pre: '', expr: `${e}['${k}']`, expectKey: true }),
  destructure: (e, k) => ({ pre: `const { ${k}: picked } = ${e};`, expr: 'picked', expectKey: true }),
  optional: (e, k) => ({ pre: '', expr: `${e}?.${k}`, expectKey: true }),
  inop: (e, k) => ({ pre: '', expr: `'${k}' in ${e}`, expectKey: true }),
  constkey: (e, k) => ({ pre: `const name = '${k}';`, expr: `${e}[name]`, expectKey: true }),
  hasown: (e, k) => ({ pre: '', expr: `${e}.hasOwnProperty('${k}')`, expectKey: true }),
  reflect: (e, k) => ({ pre: '', expr: `Reflect.get(${e}, '${k}')`, expectKey: true }),
  objectkeys: (e) => ({ pre: '', expr: `Object.keys(${e})`, expectKey: false }),
  external: (e) => ({ pre: '', expr: `externalThing(${e})`, expectKey: false }),
  compare: (e, k) => ({ pre: '', expr: `${e}.${k} === 'true'`, expectKey: true }),
  nullish: (e, k) => ({ pre: '', expr: `${e}.${k} ?? 'fallback'`, expectKey: true }),
  template: (e, k) => ({ pre: '', expr: `\`\u0024{${e}.${k}}\``, expectKey: true }),
  typeofread: (e, k) => ({ pre: '', expr: `typeof ${e}.${k}`, expectKey: true }),
  spreadread: (e, k) => ({ pre: `const copied = { ...${e} };`, expr: `copied.${k}`, expectKey: true }),
  entries: (e) => ({ pre: `for (const [name, value] of Object.entries(${e})) console.log(name, value);`, expr: '0', expectKey: false }),
  stringify: (e) => ({ pre: '', expr: `JSON.stringify(${e})`, expectKey: false }),
  write: (e, k) => ({ pre: `${e}.${k} = 'x';`, expr: '0', expect: 'none' }),
  remove: (e, k) => ({ pre: `delete ${e}.${k};`, expr: '0', expect: 'none' }),
};

const use = (consumer: Consumer, env: string, key: string) => {
  const result = consumer(env, key);
  return { pre: result.pre, expr: result.expr };
};
const body = (consumer: Consumer, env: string, key: string) => {
  const result = use(consumer, env, key);
  return `${result.pre} return ${result.expr};`;
};

const transports: Record<string, Transport> = {
  direct: (id, c, k) => ({ [`${id}.ts`]: `export function f_${id}() { ${body(c, 'process.env', k)} }\n` }),
  alias: (id, c, k) => ({ [`${id}.ts`]: `const e = process.env;\nexport function f_${id}() { ${body(c, 'e', k)} }\n` }),
  objectbox: (id, c, k) => ({ [`${id}.ts`]: `const o = { e: process.env };\nexport function f_${id}() { ${body(c, 'o.e', k)} }\n` }),
  arraybox: (id, c, k) => ({ [`${id}.ts`]: `const a = [process.env];\nexport function f_${id}() { ${body(c, 'a[0]', k)} }\n` }),
  fnreturn: (id, c, k) => ({ [`${id}.ts`]: `function g() { return process.env; }\nexport function f_${id}() { const e = g(); ${body(c, 'e', k)} }\n` }),
  arrowreturn: (id, c, k) => ({ [`${id}.ts`]: `const g = () => process.env;\nexport function f_${id}() { const e = g(); ${body(c, 'e', k)} }\n` }),
  asyncreturn: (id, c, k) => ({ [`${id}.ts`]: `async function g() { return process.env; }\nexport async function f_${id}() { const e = await g(); ${body(c, 'e', k)} }\n` }),
  param: (id, c, k) => ({ [`${id}.ts`]: `function h(e: any) { ${body(c, 'e', k)} }\nexport const v_${id} = h(process.env);\n` }),
  objparam: (id, c, k) => ({ [`${id}.ts`]: `function h({ e }: any) { ${body(c, 'e', k)} }\nexport const v_${id} = h({ e: process.env });\n` }),
  defaultparam: (id, c, k) => ({ [`${id}.ts`]: `export function h_${id}(e: any = process.env) { ${body(c, 'e', k)} }\n` }),
  typedparam: (id, c, k) => ({ [`${id}.ts`]: `export function h_${id}(e: NodeJS.ProcessEnv) { ${body(c, 'e', k)} }\n` }),
  typedmember: (id, c, k) => ({ [`${id}.ts`]: `export function h_${id}(o: { vars: NodeJS.ProcessEnv }) { ${body(c, 'o.vars', k)} }\n` }),
  classfield: (id, c, k) => ({ [`${id}.ts`]: `class C { e = process.env; m() { ${body(c, 'this.e', k)} } }\nexport const v_${id} = new C().m();\n` }),
  privatefield: (id, c, k) => ({ [`${id}.ts`]: `class C { #e = process.env; m() { ${body(c, 'this.#e', k)} } }\nexport const v_${id} = new C().m();\n` }),
  ctorassign: (id, c, k) => ({ [`${id}.ts`]: `class C { e: any; constructor() { this.e = process.env; } m() { ${body(c, 'this.e', k)} } }\nexport const v_${id} = new C().m();\n` }),
  ctorparam: (id, c, k) => ({ [`${id}.ts`]: `class C { constructor(private readonly e: any) {} m() { ${body(c, 'this.e', k)} } }\nexport const v_${id} = new C(process.env).m();\n` }),
  getter: (id, c, k) => ({ [`${id}.ts`]: `class C { get e() { return process.env; } m() { ${body(c, 'this.e', k)} } }\nexport const v_${id} = new C().m();\n` }),
  staticfield: (id, c, k) => ({ [`${id}.ts`]: `class C { static e = process.env; }\nexport function f_${id}() { ${body(c, 'C.e', k)} }\n` }),
  objgetter: (id, c, k) => ({ [`${id}.ts`]: `const o = { get e() { return process.env; } };\nexport function f_${id}() { ${body(c, 'o.e', k)} }\n` }),
  spreadcopy: (id, c, k) => ({ [`${id}.ts`]: `const e = { ...process.env };\nexport function f_${id}() { ${body(c, 'e', k)} }\n` }),
  assigncopy: (id, c, k) => ({ [`${id}.ts`]: `const e = Object.assign({}, process.env);\nexport function f_${id}() { ${body(c, 'e', k)} }\n` }),
  nested: (id, c, k) => ({ [`${id}.ts`]: `const o = { inner: { e: process.env } };\nconst { inner: { e } } = o;\nexport function f_${id}() { ${body(c, 'e', k)} }\n` }),
  renamed: (id, c, k) => ({ [`${id}.ts`]: `const o = { e: process.env };\nconst { e: renamed } = o;\nexport function f_${id}() { ${body(c, 'renamed', k)} }\n` }),
  ternary: (id, c, k) => ({ [`${id}.ts`]: `declare const flag: boolean;\nconst e = flag ? process.env : {};\nexport function f_${id}() { ${body(c, 'e', k)} }\n` }),
  logical: (id, c, k) => ({ [`${id}.ts`]: `declare const given: any;\nconst e = given || process.env;\nexport function f_${id}() { ${body(c, 'e', k)} }\n` }),
  mapbox: (id, c, k) => ({ [`${id}.ts`]: `const m = new Map();\nm.set('e', process.env);\nexport function f_${id}() { const e = m.get('e'); ${body(c, 'e', k)} }\n` }),
  promise: (id, c, k) => ({ [`${id}.ts`]: `export const p_${id} = Promise.resolve(process.env).then((e) => { ${body(c, 'e', k)} });\n` }),
  foreach: (id, c, k) => ({ [`${id}.ts`]: `export const v_${id} = [process.env].map((e) => { ${body(c, 'e', k)} });\n` }),
  closure: (id, c, k) => ({ [`${id}.ts`]: `export function make_${id}() { const e = process.env; return () => { ${body(c, 'e', k)} }; }\n` }),
  generator: (id, c, k) => ({ [`${id}.ts`]: `function* g() { yield process.env; }\nexport function f_${id}() { for (const e of g()) { ${body(c, 'e', k)} } }\n` }),
  callapply: (id, c, k) => ({ [`${id}.ts`]: `function h(e: any) { ${body(c, 'e', k)} }\nexport const v_${id} = h.call(null, process.env);\n` }),
  bound: (id, c, k) => ({ [`${id}.ts`]: `function h(this: any, e: any) { ${body(c, 'e', k)} }\nconst b = h.bind(null);\nexport const v_${id} = b(process.env);\n` }),
  importnamed: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const e = process.env;\n', [`${id}.ts`]: `import { e } from './${id}_lib';\nexport function f_${id}() { ${body(c, 'e', k)} }\n` }),
  importdefault: (id, c, k) => ({ [`${id}_lib.ts`]: 'export default process.env;\n', [`${id}.ts`]: `import e from './${id}_lib';\nexport function f_${id}() { ${body(c, 'e', k)} }\n` }),
  importns: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const e = process.env;\n', [`${id}.ts`]: `import * as ns from './${id}_lib';\nexport function f_${id}() { ${body(c, 'ns.e', k)} }\n` }),
  reexport: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const e = process.env;\n', [`${id}_mid.ts`]: `export * from './${id}_lib';\n`, [`${id}.ts`]: `import { e } from './${id}_mid';\nexport function f_${id}() { ${body(c, 'e', k)} }\n` }),
  importfn: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const getEnv = () => process.env;\n', [`${id}.ts`]: `import { getEnv } from './${id}_lib';\nexport function f_${id}() { const e = getEnv(); ${body(c, 'e', k)} }\n` }),
  dynimport: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const e = process.env;\n', [`${id}.ts`]: `export async function f_${id}() { const { e } = await import('./${id}_lib'); ${body(c, 'e', k)} }\n` }),
  dynthen: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const e = process.env;\n', [`${id}.ts`]: `export const p_${id} = import('./${id}_lib').then((m) => { ${body(c, 'm.e', k)} });\n` }),
  requiremember: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const e = process.env;\n', [`${id}.ts`]: `export function f_${id}() { const e = require('./${id}_lib').e; ${body(c, 'e', k)} }\n` }),
  importmeta: (id, c, k) => ({ [`${id}.ts`]: `const e = import.meta.env;\nexport function f_${id}() { ${body(c, 'e', k)} }\n` }),
  nodeprocess: (id, c, k) => ({ [`${id}.ts`]: `import { env } from 'node:process';\nexport function f_${id}() { ${body(c, 'env', k)} }\n` }),
  optsdestructure: (id, c, k) => ({ [`${id}.ts`]: `function h({ env, cwd }: { env: NodeJS.ProcessEnv; cwd: string }) { ${body(c, 'env', k)} }\nexport const v_${id} = h({ env: process.env, cwd: '.' });\n` }),
  optsinner: (id, c, k) => ({ [`${id}.ts`]: `function h(opts: any) { const { e } = opts; ${body(c, 'e', k)} }\nexport const v_${id} = h({ e: process.env });\n` }),
  optsmember: (id, c, k) => ({ [`${id}.ts`]: `function h(opts: any) { ${body(c, 'opts.e', k)} }\nexport const v_${id} = h({ e: process.env });\n` }),
  optsdefault: (id, c, k) => ({ [`${id}.ts`]: `export function h_${id}({ e = process.env }: { e?: NodeJS.ProcessEnv } = {}) { ${body(c, 'e', k)} }\n` }),
  arrowparam: (id, c, k) => ({ [`${id}.ts`]: `const h = (e: any) => { ${body(c, 'e', k)} };\nexport const v_${id} = h(process.env);\n` }),
  methodparam: (id, c, k) => ({ [`${id}.ts`]: `class S { run(e: any) { ${body(c, 'e', k)} } }\nexport const v_${id} = new S().run(process.env);\n` }),
  injected: (id, c, k) => ({ [`${id}.ts`]: `class S { constructor(private readonly cfg: any) {} m() { ${body(c, 'this.cfg.env', k)} } }\nexport const v_${id} = new S({ env: process.env }).m();\n` }),
  returnobj: (id, c, k) => ({ [`${id}.ts`]: `function cfg() { return { e: process.env }; }\nexport function f_${id}() { const { e } = cfg(); ${body(c, 'e', k)} }\n` }),
  returnobjmember: (id, c, k) => ({ [`${id}.ts`]: `function cfg() { return { e: process.env }; }\nexport function f_${id}() { ${body(c, 'cfg().e', k)} }\n` }),
  clone: (id, c, k) => ({ [`${id}.ts`]: `const e = structuredClone(process.env);\nexport function f_${id}() { ${body(c, 'e', k)} }\n` }),
  freeze: (id, c, k) => ({ [`${id}.ts`]: `const e = Object.freeze(process.env);\nexport function f_${id}() { ${body(c, 'e', k)} }\n` }),
  asserted: (id, c, k) => ({ [`${id}.ts`]: `const e = process.env as Record<string, string | undefined>;\nexport function f_${id}() { ${body(c, 'e', k)} }\n` }),
  exportedobj: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const config = { env: process.env };\n', [`${id}.ts`]: `import { config } from './${id}_lib';\nexport function f_${id}() { ${body(c, 'config.env', k)} }\n` }),
  crossparam: (id, c, k) => ({ [`${id}_lib.ts`]: `export function read(e: any) { ${body(c, 'e', k)} }\n`, [`${id}.ts`]: `import { read } from './${id}_lib';\nexport const v_${id} = read(process.env);\n` }),
  crossdefaultfn: (id, c, k) => ({ [`${id}_lib.ts`]: `export default function read(e: any) { ${body(c, 'e', k)} }\n`, [`${id}.ts`]: `import read from './${id}_lib';\nexport const v_${id} = read(process.env);\n` }),
  processdestructure: (id, c, k) => ({ [`${id}.ts`]: `const { env } = process;\nexport function f_${id}() { ${body(c, 'env', k)} }\n` }),
  processalias: (id, c, k) => ({ [`${id}.ts`]: `const p = process;\nexport function f_${id}() { ${body(c, 'p.env', k)} }\n` }),
  globalprocess: (id, c, k) => ({ [`${id}.ts`]: `export function f_${id}() { ${body(c, 'globalThis.process.env', k)} }\n` }),
  processbracket: (id, c, k) => ({ [`${id}.ts`]: `export function f_${id}() { ${body(c, "process['env']", k)} }\n` }),
  lateassign: (id, c, k) => ({ [`${id}.ts`]: `let e: any;\ne = process.env;\nexport function f_${id}() { ${body(c, 'e', k)} }\n` }),
  forof: (id, c, k) => ({ [`${id}.ts`]: `export function f_${id}() { for (const e of [process.env]) { ${body(c, 'e', k)} } }\n` }),
  arraydestructure: (id, c, k) => ({ [`${id}.ts`]: `const [e] = [process.env];\nexport function f_${id}() { ${body(c, 'e', k)} }\n` }),
  inherited: (id, c, k) => ({ [`${id}.ts`]: `class B { e = process.env; }\nclass C extends B { m() { ${body(c, 'this.e', k)} } }\nexport const v_${id} = new C().m();\n` }),
  objmethod: (id, c, k) => ({ [`${id}.ts`]: `const o = { env() { return process.env; } };\nexport function f_${id}() { const e = o.env(); ${body(c, 'e', k)} }\n` }),
  staticmethod: (id, c, k) => ({ [`${id}.ts`]: `class C { static env() { return process.env; } }\nexport function f_${id}() { const e = C.env(); ${body(c, 'e', k)} }\n` }),
  callbackarg: (id, c, k) => ({ [`${id}.ts`]: `function run(cb: (e: any) => unknown) { return cb(process.env); }\nexport const v_${id} = run((e) => { ${body(c, 'e', k)} });\n` }),
  importwrap: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const raw = () => process.env;\n', [`${id}_mid.ts`]: `import { raw } from './${id}_lib';\nexport const wrap = () => raw();\n`, [`${id}.ts`]: `import { wrap } from './${id}_mid';\nexport function f_${id}() { const e = wrap(); ${body(c, 'e', k)} }\n` }),
  importwrapf: (id, c, k) => ({ [`${id}_lib.ts`]: 'export function raw() { return process.env; }\n', [`${id}_mid.ts`]: `import { raw } from './${id}_lib';\nexport const wrap = () => raw();\n`, [`${id}.ts`]: `import { wrap } from './${id}_mid';\nexport function f_${id}() { const e = wrap(); ${body(c, 'e', k)} }\n` }),
  nswrap: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const raw = () => process.env;\n', [`${id}_mid.ts`]: `import * as m from './${id}_lib';\nexport const wrap = () => m.raw();\n`, [`${id}.ts`]: `import { wrap } from './${id}_mid';\nexport function f_${id}() { const e = wrap(); ${body(c, 'e', k)} }\n` }),
  spreadextra: (id, c, k) => ({ [`${id}.ts`]: `const e = { ...process.env, EXTRA: '1' };\nexport function f_${id}() { ${body(c, 'e', k)} }\n` }),
  cjsrequire: (id, c, k) => ({ [`${id}_lib.js`]: 'module.exports = { e: process.env };\n', [`${id}.ts`]: `const { e } = require('./${id}_lib');\nexport function f_${id}() { ${body(c, 'e', k)} }\n` }),
  reexportnamed: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const e = process.env;\n', [`${id}_mid.ts`]: `export { e } from './${id}_lib';\n`, [`${id}.ts`]: `import { e } from './${id}_mid';\nexport function f_${id}() { ${body(c, 'e', k)} }\n` }),
  reexportdefault: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const e = process.env;\n', [`${id}_mid.ts`]: `export { e as default } from './${id}_lib';\n`, [`${id}.ts`]: `import e from './${id}_mid';\nexport function f_${id}() { ${body(c, 'e', k)} }\n` }),
  defaultobj: (id, c, k) => ({ [`${id}_lib.ts`]: 'export default { env: process.env };\n', [`${id}.ts`]: `import cfg from './${id}_lib';\nexport function f_${id}() { ${body(c, 'cfg.env', k)} }\n` }),
  diservice: (id, c, k) => ({ [`${id}.ts`]: `class Config { readonly env = process.env; }\nclass Service { constructor(private readonly config: Config) {} m() { ${body(c, 'this.config.env', k)} } }\nexport const v_${id} = new Service(new Config()).m();\n` }),
  typedctor: (id, c, k) => ({ [`${id}.ts`]: `export class S_${id} { constructor(private readonly env: NodeJS.ProcessEnv) {} m() { ${body(c, 'this.env', k)} } }\n` }),
  arrowobjparam: (id, c, k) => ({ [`${id}.ts`]: `const h = ({ e }: any) => { ${body(c, 'e', k)} };\nexport const v_${id} = h({ e: process.env });\n` }),
  arrowreturnobj: (id, c, k) => ({ [`${id}.ts`]: `const cfg = () => ({ e: process.env });\nexport function f_${id}() { const { e } = cfg(); ${body(c, 'e', k)} }\n` }),
};

const crossFileTransports: Record<string, Transport> = {
  xobj: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const o = { e: process.env };\n', [`${id}.ts`]: `import { o } from './${id}_lib';\nexport function f_${id}() { ${body(c, 'o.e', k)} }\n` }),
  xarr: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const a = [process.env];\n', [`${id}.ts`]: `import { a } from './${id}_lib';\nexport function f_${id}() { ${body(c, 'a[0]', k)} }\n` }),
  xfn: (id, c, k) => ({ [`${id}_lib.ts`]: 'export function g() { return process.env; }\n', [`${id}.ts`]: `import { g } from './${id}_lib';\nexport function f_${id}() { const e = g(); ${body(c, 'e', k)} }\n` }),
  xobjfn: (id, c, k) => ({ [`${id}_lib.ts`]: 'export function make() { return { env: process.env }; }\n', [`${id}.ts`]: `import { make } from './${id}_lib';\nexport function f_${id}() { ${body(c, 'make().env', k)} }\n` }),
  xmadelocal: (id, c, k) => ({ [`${id}_lib.ts`]: 'export function make() { return { env: process.env }; }\n', [`${id}.ts`]: `import { make } from './${id}_lib';\nconst made = make();\nexport function f_${id}() { ${body(c, 'made.env', k)} }\n` }),
  xmade: (id, c, k) => ({ [`${id}_lib.ts`]: 'export function make() { return { env: process.env }; }\n', [`${id}_mid.ts`]: `import { make } from './${id}_lib';\nexport const made = make();\n`, [`${id}.ts`]: `import { made } from './${id}_mid';\nexport function f_${id}() { ${body(c, 'made.env', k)} }\n` }),
  xbase: (id, c, k) => ({ [`${id}_lib.ts`]: 'export class Base { env = process.env; }\n', [`${id}.ts`]: `import { Base } from './${id}_lib';\nclass Sub extends Base { m() { ${body(c, 'this.env', k)} } }\nexport const v_${id} = new Sub().m();\n` }),
  xbasenonew: (id, c, k) => ({ [`${id}_lib.ts`]: 'export class Base { env = process.env; }\n', [`${id}.ts`]: `import { Base } from './${id}_lib';\nexport class Sub_${id} extends Base { m() { ${body(c, 'this.env', k)} } }\n` }),
  xbase2: (id, c, k) => ({ [`${id}_lib.ts`]: 'export class Base { env = process.env; }\n', [`${id}_mid.ts`]: `import { Base } from './${id}_lib';\nexport class Mid extends Base {}\n`, [`${id}.ts`]: `import { Mid } from './${id}_mid';\nexport class Leaf_${id} extends Mid { m() { ${body(c, 'this.env', k)} } }\n` }),
  xbasector: (id, c, k) => ({ [`${id}_lib.ts`]: 'export class Base { protected env: NodeJS.ProcessEnv; constructor() { this.env = process.env; } }\n', [`${id}.ts`]: `import { Base } from './${id}_lib';\nexport class Sub_${id} extends Base { m() { ${body(c, 'this.env', k)} } }\n` }),
  xstatic: (id, c, k) => ({ [`${id}_lib.ts`]: 'export class C { static env = process.env; }\n', [`${id}.ts`]: `import { C } from './${id}_lib';\nexport function f_${id}() { ${body(c, 'C.env', k)} }\n` }),
  xgetter: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const holder = { get env() { return process.env; } };\n', [`${id}.ts`]: `import { holder } from './${id}_lib';\nexport function f_${id}() { ${body(c, 'holder.env', k)} }\n` }),
  xnsvalue: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const e = process.env;\n', [`${id}_mid.ts`]: `import * as a from './${id}_lib';\nexport const ns = a;\n`, [`${id}.ts`]: `import { ns } from './${id}_mid';\nexport function f_${id}() { ${body(c, 'ns.e', k)} }\n` }),
  xstarns: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const e = process.env;\n', [`${id}_mid.ts`]: `export * as cfg from './${id}_lib';\n`, [`${id}.ts`]: `import { cfg } from './${id}_mid';\nexport function f_${id}() { ${body(c, 'cfg.e', k)} }\n` }),
  xrename: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const e = process.env;\n', [`${id}_mid.ts`]: `export { e as env2 } from './${id}_lib';\n`, [`${id}.ts`]: `import { env2 } from './${id}_mid';\nexport function f_${id}() { ${body(c, 'env2', k)} }\n` }),
  xmidfn: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const e = process.env;\n', [`${id}_mid.ts`]: `import { e } from './${id}_lib';\nexport function get() { return e; }\n`, [`${id}.ts`]: `import { get } from './${id}_mid';\nexport function f_${id}() { const e = get(); ${body(c, 'e', k)} }\n` }),
  xmidobj: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const e = process.env;\n', [`${id}_mid.ts`]: `import { e } from './${id}_lib';\nexport const box = { e };\n`, [`${id}.ts`]: `import { box } from './${id}_mid';\nexport function f_${id}() { ${body(c, 'box.e', k)} }\n` }),
  xtype: (id, c, k) => ({ [`${id}_types.ts`]: 'export type Env = NodeJS.ProcessEnv;\n', [`${id}.ts`]: `import type { Env } from './${id}_types';\nexport function f_${id}(e: Env) { ${body(c, 'e', k)} }\n` }),
  xtype2: (id, c, k) => ({ [`${id}_types.ts`]: 'export type Env = NodeJS.ProcessEnv;\n', [`${id}_mid.ts`]: `import type { Env } from './${id}_types';\nexport type Env2 = Env;\n`, [`${id}.ts`]: `import type { Env2 } from './${id}_mid';\nexport function f_${id}(e: Env2) { ${body(c, 'e', k)} }\n` }),
  xiface2: (id, c, k) => ({ [`${id}_types.ts`]: 'export interface BaseEnv extends NodeJS.ProcessEnv { X?: string }\n', [`${id}_mid.ts`]: `import type { BaseEnv } from './${id}_types';\nexport interface MidEnv extends BaseEnv { Y?: string }\n`, [`${id}.ts`]: `import type { MidEnv } from './${id}_mid';\nexport function f_${id}(e: MidEnv) { ${body(c, 'e', k)} }\n` }),
  xtypeof: (id, c, k) => ({ [`${id}_types.ts`]: 'export type Env = typeof process.env;\n', [`${id}.ts`]: `import type { Env } from './${id}_types';\nexport function f_${id}(e: Env) { ${body(c, 'e', k)} }\n` }),
  xtypemember: (id, c, k) => ({ [`${id}_types.ts`]: 'export interface Deps { env: NodeJS.ProcessEnv; cwd: string }\n', [`${id}.ts`]: `import type { Deps } from './${id}_types';\nexport function f_${id}(deps: Deps) { ${body(c, 'deps.env', k)} }\n` }),
  xdi: (id, c, k) => ({ [`${id}_lib.ts`]: 'export class Config { readonly env = process.env; }\n', [`${id}.ts`]: `import { Config } from './${id}_lib';\nexport class Service_${id} { constructor(private readonly config: Config) {} m() { ${body(c, 'this.config.env', k)} } }\n` }),
  xdinew: (id, c, k) => ({ [`${id}_lib.ts`]: 'export class Config { readonly env = process.env; }\n', [`${id}.ts`]: `import { Config } from './${id}_lib';\nclass Service { constructor(private readonly config: Config) {} m() { ${body(c, 'this.config.env', k)} } }\nexport const v_${id} = new Service(new Config()).m();\n` }),
  xinstance: (id, c, k) => ({ [`${id}_lib.ts`]: 'class Config { env = process.env; }\nexport const config = new Config();\n', [`${id}.ts`]: `import { config } from './${id}_lib';\nexport function f_${id}() { ${body(c, 'config.env', k)} }\n` }),
  xfrozen: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const env = Object.freeze({ ...process.env });\n', [`${id}.ts`]: `import { env } from './${id}_lib';\nexport function f_${id}() { ${body(c, 'env', k)} }\n` }),
  xdyn: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const o = { e: process.env };\n', [`${id}.ts`]: `export async function f_${id}() { const { o } = await import('./${id}_lib'); ${body(c, 'o.e', k)} }\n` }),
  xcallback: (id, c, k) => ({ [`${id}_lib.ts`]: 'export function withEnv<T>(cb: (e: NodeJS.ProcessEnv) => T): T { return cb(process.env); }\n', [`${id}.ts`]: `import { withEnv } from './${id}_lib';\nexport const v_${id} = withEnv((e) => { ${body(c, 'e', k)} });\n` }),
  xmethod: (id, c, k) => ({ [`${id}_lib.ts`]: `export class Reader { read(e: any) { ${body(c, 'e', k)} } }\n`, [`${id}.ts`]: `import { Reader } from './${id}_lib';\nexport const v_${id} = new Reader().read(process.env);\n` }),
  xparamobj: (id, c, k) => ({ [`${id}_lib.ts`]: `export function read({ e }: any) { ${body(c, 'e', k)} }\n`, [`${id}.ts`]: `import { read } from './${id}_lib';\nexport const v_${id} = read({ e: process.env });\n` }),
  xstaticmethod: (id, c, k) => ({ [`${id}_lib.ts`]: 'export class C { static env() { return process.env; } }\n', [`${id}.ts`]: `import { C } from './${id}_lib';\nexport function f_${id}() { const e = C.env(); ${body(c, 'e', k)} }\n` }),
  xobjmethod: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const o = { env() { return process.env; } };\n', [`${id}.ts`]: `import { o } from './${id}_lib';\nexport function f_${id}() { const e = o.env(); ${body(c, 'e', k)} }\n` }),
  xcjsfn: (id, c, k) => ({ [`${id}_lib.js`]: 'exports.getEnv = () => process.env;\n', [`${id}.ts`]: `const { getEnv } = require('./${id}_lib');\nexport function f_${id}() { const e = getEnv(); ${body(c, 'e', k)} }\n` }),
  xdefaultfn: (id, c, k) => ({ [`${id}_lib.ts`]: 'export default function () { return process.env; }\n', [`${id}.ts`]: `import getEnv from './${id}_lib';\nexport function f_${id}() { const e = getEnv(); ${body(c, 'e', k)} }\n` }),
  xdefaultclass: (id, c, k) => ({ [`${id}_lib.ts`]: 'export default class { env = process.env; }\n', [`${id}.ts`]: `import C from './${id}_lib';\nexport function f_${id}() { const e = new C().env; ${body(c, 'e', k)} }\n` }),
  xdestructexport: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const { env } = process;\n', [`${id}.ts`]: `import { env } from './${id}_lib';\nexport function f_${id}() { ${body(c, 'env', k)} }\n` }),
};

type Combination = { id: string; key: string; files: string[]; expect: 'key' | 'flag' | 'none' };
const MIN_COMBINATION_KEYS = 949;
const MIN_CROSS_FILE_COMBINATION_KEYS = 403;
const ALLOWED_CROSS_FILE_SILENT = new Set<string>();

const callAndTypeTransports: Record<string, Transport> = {
  methodlocal: (id, c, k) => ({ [`${id}.ts`]: `class S { run(e: any) { ${body(c, 'e', k)} } }\nconst s = new S();\nexport const v_${id} = s.run(process.env);\n` }),
  methodinherit: (id, c, k) => ({ [`${id}.ts`]: `class B { run(e: any) { ${body(c, 'e', k)} } }\nclass S extends B {}\nexport const v_${id} = new S().run(process.env);\n` }),
  methodthis: (id, c, k) => ({ [`${id}.ts`]: `class S { run(e: any) { ${body(c, 'e', k)} } go() { return this.run(process.env); } }\nexport const v_${id} = new S().go();\n` }),
  staticmethod: (id, c, k) => ({ [`${id}.ts`]: `class S { static run(e: any) { ${body(c, 'e', k)} } }\nexport const v_${id} = S.run(process.env);\n` }),
  objmethod: (id, c, k) => ({ [`${id}.ts`]: `const o = { run(e: any) { ${body(c, 'e', k)} } };\nexport const v_${id} = o.run(process.env);\n` }),
  applyarr: (id, c, k) => ({ [`${id}.ts`]: `function h(e: any) { ${body(c, 'e', k)} }\nexport const v_${id} = h.apply(null, [process.env]);\n` }),
  callthis: (id, c, k) => ({ [`${id}.ts`]: `function h(this: any, e: any) { ${body(c, 'e', k)} }\nexport const v_${id} = h.call({}, process.env);\n` }),
  boundarg: (id, c, k) => ({ [`${id}.ts`]: `function h(e: any) { ${body(c, 'e', k)} }\nconst b = h.bind(null, process.env);\nexport const v_${id} = b();\n` }),
  boundsecond: (id, c, k) => ({ [`${id}.ts`]: `function h(a: number, e: any) { ${body(c, 'e', k)} }\nconst b = h.bind(null, 1);\nexport const v_${id} = b(process.env);\n` }),
  callbacknamed: (id, c, k) => ({ [`${id}.ts`]: `function use(e: any) { ${body(c, 'e', k)} }\nfunction run(cb: (e: any) => unknown) { return cb(process.env); }\nexport const v_${id} = run(use);\n` }),
  callbackconst: (id, c, k) => ({ [`${id}.ts`]: `const run = (cb: (e: any) => unknown) => cb(process.env);\nexport const v_${id} = run(function (e: any) { ${body(c, 'e', k)} });\n` }),
  callbacksecond: (id, c, k) => ({ [`${id}.ts`]: `function run(n: number, cb: (e: any) => unknown) { return cb(process.env); }\nexport const v_${id} = run(1, (e) => { ${body(c, 'e', k)} });\n` }),
  xiface3: (id, c, k) => ({ [`${id}_types.ts`]: 'export interface BaseEnv extends NodeJS.ProcessEnv { X?: string }\n', [`${id}.ts`]: `import type { BaseEnv } from './${id}_types';\ninterface LocalEnv extends BaseEnv { Y?: string }\nexport function f_${id}(e: LocalEnv) { ${body(c, 'e', k)} }\n` }),
  xtypeof2: (id, c, k) => ({ [`${id}_types.ts`]: 'export type Env = typeof process.env;\n', [`${id}_mid.ts`]: `import type { Env } from './${id}_types';\nexport type Env2 = Env;\n`, [`${id}.ts`]: `import type { Env2 } from './${id}_mid';\nexport function f_${id}(e: Env2) { ${body(c, 'e', k)} }\n` }),
  xtypeofvalue: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const env = process.env;\n', [`${id}_types.ts`]: `import { env } from './${id}_lib';\nexport type Env = typeof env;\n`, [`${id}.ts`]: `import type { Env } from './${id}_types';\nexport function f_${id}(e: Env) { ${body(c, 'e', k)} }\n` }),
  xifacemember: (id, c, k) => ({ [`${id}_types.ts`]: 'export interface Base extends NodeJS.ProcessEnv {}\nexport interface Deps { env: Base; cwd: string }\n', [`${id}.ts`]: `import type { Deps } from './${id}_types';\nexport function f_${id}(deps: Deps) { ${body(c, 'deps.env', k)} }\n` }),
  xmethodlocal: (id, c, k) => ({ [`${id}_lib.ts`]: `export class Reader { read(e: any) { ${body(c, 'e', k)} } }\n`, [`${id}.ts`]: `import { Reader } from './${id}_lib';\nconst r = new Reader();\nexport const v_${id} = r.read(process.env);\n` }),
  xcallbackuntyped: (id, c, k) => ({ [`${id}_lib.ts`]: 'export function withEnv(cb: any) { return cb(process.env); }\n', [`${id}.ts`]: `import { withEnv } from './${id}_lib';\nexport const v_${id} = withEnv((e: any) => { ${body(c, 'e', k)} });\n` }),
  xcallbackdefault: (id, c, k) => ({ [`${id}_lib.ts`]: 'export default function withEnv(cb: (e: any) => unknown) { return cb(process.env); }\n', [`${id}.ts`]: `import withEnv from './${id}_lib';\nexport const v_${id} = withEnv((e) => { ${body(c, 'e', k)} });\n` }),
  xbound: (id, c, k) => ({ [`${id}_lib.ts`]: `export function h(e: any) { ${body(c, 'e', k)} }\n`, [`${id}.ts`]: `import { h } from './${id}_lib';\nconst b = h.bind(null);\nexport const v_${id} = b(process.env);\n` }),
  xstarns2: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const e = process.env;\n', [`${id}_mid.ts`]: `export * as cfg from './${id}_lib';\n`, [`${id}_mid2.ts`]: `export * from './${id}_mid';\n`, [`${id}.ts`]: `import { cfg } from './${id}_mid2';\nexport function f_${id}() { ${body(c, 'cfg.e', k)} }\n` }),
  xnsimport: (id, c, k) => ({ [`${id}_lib.ts`]: 'export const e = process.env;\n', [`${id}.ts`]: `import * as lib from './${id}_lib';\nexport function f_${id}() { ${body(c, 'lib.e', k)} }\n` }),
};

function comparable(result: EnvScanResult) {
  return { keys: result.keys, unknownReads: result.unknownReads, unreadFiles: result.unreadFiles };
}

describe('scan transport and consumer combinations', () => {
  it('accounts for all 418 call and type transport shapes in all analysis modes', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-call-type-combinations-'));
    try {
      const manifest: Combination[] = [];
      for (const [transportName, transport] of Object.entries(callAndTypeTransports)) {
        for (const [consumerName, consumer] of Object.entries(consumers)) {
          const id = `${transportName}__${consumerName}`;
          const key = `K_${transportName.toUpperCase()}_${consumerName.toUpperCase()}`;
          const files = transport(id, consumer, key);
          for (const [name, content] of Object.entries(files)) {
            const target = path.join(root, 'src', name);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, content, 'utf8');
          }
          const generated = consumer('ENV_PLACEHOLDER', key);
          manifest.push({ id, key, files: Object.keys(files).map((name) => `src/${name}`), expect: generated.expect || (generated.expectKey ? 'key' : 'flag') });
        }
      }
      expect(manifest).toHaveLength(418);
      const run = (parseAll: boolean, reference = false) => {
        const fallback: unknown[] = [];
        const unaccounted: unknown[] = [];
        const filterMisses: unknown[] = [];
        const result = runScan(new Project({ fields: {}, scan: { include: ['src'] } }), { rootDir: root }, {
          parseAll,
          reference,
          onFallback: (site) => fallback.push(site),
          onUnaccounted: (site) => unaccounted.push(site),
          onFilterMiss: (site) => filterMisses.push(site),
        });
        expect(fallback).toEqual([]);
        expect(unaccounted).toEqual([]);
        expect(filterMisses).toEqual([]);
        return result;
      };
      const result = run(false);
      const parseAllResult = run(true);
      expect(comparable(result)).toEqual(comparable(parseAllResult));
      expect(comparable(result)).toEqual(comparable(run(false, true)));
      const keys = new Set(result.keys.map(({ key }) => key));
      const flags = new Set(result.unknownReads.map(({ file }) => file));
      const failures: string[] = [];
      for (const item of manifest) {
        const hasKey = keys.has(item.key);
        const hasFlag = item.files.some((file) => flags.has(file));
        if (item.expect === 'key' && !hasKey) failures.push(`${item.id}:${hasFlag ? 'flag' : 'silent'}`);
        if (item.expect === 'flag' && (hasKey || !hasFlag)) failures.push(`${item.id}:${hasKey ? 'key' : 'silent'}`);
        if (item.expect === 'none' && (hasKey || hasFlag)) failures.push(`${item.id}:${hasKey ? 'key' : 'flag'}`);
      }
      const falseKeys = result.keys.filter(({ key }) => !key.startsWith('K_')).map(({ key }) => key);
      assert.deepEqual(failures, [], `Incorrect transport outcomes: ${failures.join(', ')}`);
      assert.deepEqual(falseKeys, [], `Unexpected keys: ${falseKeys.join(', ')}`);
      expect(result.keys.filter(({ key }) => key.startsWith('K_'))).toHaveLength(286);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 180000);

  it('accounts for all 1520 source and read shapes in all analysis modes', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-combinations-'));
    try {
      const manifest: Combination[] = [];
      for (const [transportName, transport] of Object.entries(transports)) {
        for (const [consumerName, consumer] of Object.entries(consumers)) {
          const id = `${transportName}__${consumerName}`;
          const key = `K_${transportName.toUpperCase()}_${consumerName.toUpperCase()}`;
          const files = transport(id, consumer, key);
          for (const [name, content] of Object.entries(files)) {
            const target = path.join(root, 'src', name);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, content, 'utf8');
          }
          const generated = consumer('ENV_PLACEHOLDER', key);
          manifest.push({ id, key, files: Object.keys(files).map((name) => `src/${name}`), expect: generated.expect || (generated.expectKey ? 'key' : 'flag') });
        }
      }

      expect(manifest).toHaveLength(1520);
      const run = (parseAll: boolean, reference = false) => {
        const fallback: unknown[] = [];
        const unaccounted: unknown[] = [];
        const filterMisses: unknown[] = [];
        const parsed: string[] = [];
        const result = runScan(new Project({ fields: {}, scan: { include: ['src'] } }), { rootDir: root }, {
          parseAll,
          reference,
          onFallback: (site) => fallback.push(site),
          onUnaccounted: (site) => unaccounted.push(site),
          onFilterMiss: (site) => filterMisses.push(site),
          onParse: (file) => parsed.push(file),
        });
        expect(fallback).toEqual([]);
        expect(unaccounted).toEqual([]);
        expect(filterMisses).toEqual([]);
        return result;
      };

      const result = run(false);
      const allParsed = run(true);
      const reference = run(false, true);
      expect(comparable(result)).toEqual(comparable(allParsed));
      expect(comparable(result)).toEqual(comparable(reference));
      const keySet = new Set(result.keys.map(({ key }) => key));
      const flagsByFile = new Set(result.unknownReads.map(({ file }) => file));
      const silent: string[] = [];
      const falseReads: string[] = [];
      const falseKeys = result.keys.filter(({ key }) => !key.startsWith('K_')).map(({ key }) => key);
      let keyCount = 0;
      let flagCount = 0;
      for (const item of manifest) {
        const hasKey = keySet.has(item.key);
        const hasFlag = item.files.some((file) => flagsByFile.has(file));
        if (item.expect === 'none') {
          if (hasKey) falseReads.push(item.id);
          continue;
        }
        if (hasKey) keyCount++;
        else if (hasFlag) flagCount++;
        else silent.push(item.id);
      }

      assert.deepEqual(silent, [], `SILENT combinations: ${silent.join(', ')}`);
      assert.deepEqual(falseReads, [], `FALSE_READ combinations: ${falseReads.join(', ')}`);
      assert.deepEqual(falseKeys, [], `Unexpected keys: ${falseKeys.join(', ')}`);
      assert.ok(keyCount >= MIN_COMBINATION_KEYS,
        `key=${keyCount}, flag=${flagCount}, minimum=${MIN_COMBINATION_KEYS}`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 180000);

  it('accounts for 684 cross-file source and read shapes in all analysis modes', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-cross-combinations-'));
    try {
      const manifest: Combination[] = [];
      for (const [transportName, transport] of Object.entries(crossFileTransports)) {
        for (const [consumerName, consumer] of Object.entries(consumers)) {
          const id = `${transportName}__${consumerName}`;
          const key = `K_${transportName.toUpperCase()}_${consumerName.toUpperCase()}`;
          const files = transport(id, consumer, key);
          for (const [name, content] of Object.entries(files)) {
            const target = path.join(root, 'src', name);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, content, 'utf8');
          }
          const generated = consumer('ENV_PLACEHOLDER', key);
          manifest.push({ id, key, files: Object.keys(files).map((name) => `src/${name}`), expect: generated.expect || (generated.expectKey ? 'key' : 'flag') });
        }
      }

      expect(Object.keys(crossFileTransports)).toHaveLength(36);
      expect(manifest).toHaveLength(684);
      const run = (parseAll: boolean, reference = false) => {
        const fallback: unknown[] = [];
        const unaccounted: unknown[] = [];
        const filterMisses: unknown[] = [];
        const result = runScan(new Project({ fields: {}, scan: { include: ['src'] } }), { rootDir: root }, {
          parseAll,
          reference,
          onFallback: (site) => fallback.push(site),
          onUnaccounted: (site) => unaccounted.push(site),
          onFilterMiss: (site) => filterMisses.push(site),
        });
        expect(fallback).toEqual([]);
        expect(unaccounted).toEqual([]);
        expect(filterMisses).toEqual([]);
        return result;
      };

      const result = run(false);
      const allParsed = run(true);
      const reference = run(false, true);
      expect(comparable(result)).toEqual(comparable(allParsed));
      expect(comparable(result)).toEqual(comparable(reference));
      const keySet = new Set(result.keys.map(({ key }) => key));
      const flagsByFile = new Set(result.unknownReads.map(({ file }) => file));
      const silent: string[] = [];
      const falseReads: string[] = [];
      const falseKeys = result.keys.filter(({ key }) => !key.startsWith('K_')).map(({ key }) => key);
      let keyCount = 0;
      let flagCount = 0;
      for (const item of manifest) {
        const hasKey = keySet.has(item.key);
        const hasFlag = item.files.some((file) => flagsByFile.has(file));
        if (item.expect === 'none') {
          if (hasKey) falseReads.push(item.id);
          continue;
        }
        if (hasKey) keyCount++;
        else if (hasFlag) flagCount++;
        else silent.push(item.id);
      }

      const unapprovedSilent = silent.filter((id) => !ALLOWED_CROSS_FILE_SILENT.has(id.split('__')[0]));
      assert.deepEqual(unapprovedSilent, [], `SILENT combinations: ${unapprovedSilent.join(', ')}`);
      assert.deepEqual(falseReads, [], `FALSE_READ combinations: ${falseReads.join(', ')}`);
      assert.deepEqual(falseKeys, [], `Unexpected keys: ${falseKeys.join(', ')}`);
      assert.ok(keyCount >= MIN_CROSS_FILE_COMBINATION_KEYS,
        `key=${keyCount}, flag=${flagCount}, SILENT=${silent.length}, minimum=${MIN_CROSS_FILE_COMBINATION_KEYS}`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 180000);

  it('reports every env value passed into a call the scan cannot follow', () => {
    const escapes: Record<string, { imports?: string; expr: string }> = {
      objarg: { expr: 'externalThing({ env: process.env })' },
      arrarg: { expr: 'externalThing([process.env])' },
      spreadarg: { expr: 'externalThing({ ...process.env })' },
      nestedarg: { expr: 'externalThing({ nested: { env: process.env } })' },
      newunknown: { expr: "new Worker('w.js', { env: process.env })" },
      spawnopts: { imports: "import { spawn } from 'child_process';\n", expr: "spawn('x', [], { env: process.env })" },
      applyunknown: { imports: "import { h } from 'some-pkg';\n", expr: 'h.apply(null, [process.env])' },
      spreadcallunknown: { imports: "import { h } from 'some-pkg';\n", expr: 'h(...[process.env])' },
      direct: { expr: 'externalThing(process.env)' },
      maparg: { expr: "externalThing(new Map([['e', process.env]]))" },
      closurearg: { expr: 'externalThing(() => process.env)' },
      getterarg: { expr: 'externalThing({ get e() { return process.env; } })' },
      awaitarg: { expr: 'externalThing(Promise.resolve({ env: process.env }))' },
    };
    const placements: Record<string, (id: string, expression: string) => string> = {
      infunction: (id, expression) => `export function f_${id}() { return ${expression}; }\n`,
      bare: (_id, expression) => `${expression};\n`,
      localconst: (id, expression) => `const v_${id} = ${expression};\nexport const used_${id} = typeof v_${id};\n`,
      exportconst: (id, expression) => `export const v_${id} = ${expression};\n`,
      exportdefault: (_id, expression) => `export default ${expression};\n`,
      classfield: (id, expression) => `export class C_${id} { v = ${expression}; }\n`,
      exportarrow: (id, expression) => `export const g_${id} = () => ${expression};\n`,
    };
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-no-silent-escapes-'));
    try {
      const files = new Map<string, string>();
      for (const [escapeName, escape] of Object.entries(escapes)) {
        for (const [placementName, place] of Object.entries(placements)) {
          const id = `${escapeName}__${placementName}`;
          files.set(`src/${id}.ts`, (escape.imports || '') + place(id, escape.expr));
        }
      }
      expect(files).toHaveProperty('size', 91);
      for (const [relative, content] of files) {
        const target = path.join(root, relative);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content, 'utf8');
      }

      const run = (parseAll: boolean, reference = false) => {
        const fallback: unknown[] = [];
        const unaccounted: unknown[] = [];
        const filterMisses: unknown[] = [];
        const result = runScan(new Project({ fields: {}, scan: { include: ['src'] } }), { rootDir: root }, {
          parseAll,
          reference,
          onFallback: (site) => fallback.push(site),
          onUnaccounted: (site) => unaccounted.push(site),
          onFilterMiss: (site) => filterMisses.push(site),
        });
        expect(fallback).toEqual([]);
        expect(unaccounted).toEqual([]);
        expect(filterMisses).toEqual([]);
        return result;
      };
      const result = run(false);
      const allParsed = run(true);
      const reference = run(false, true);
      expect(comparable(result)).toEqual(comparable(allParsed));
      expect(comparable(result)).toEqual(comparable(reference));
      const silent = [...files.keys()].filter((file) => !result.unknownReads.some((read) => read.file === file));
      expect(silent).toEqual([]);
      expect(result.keys).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 180000);
});
