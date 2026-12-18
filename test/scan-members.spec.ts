import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { scanAt } from './scan-helpers';

const roots: string[] = [];

function makeRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-members-'));
  roots.push(root);
  return root;
}

function write(root: string, relative: string, content: string): void {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  jest.restoreAllMocks();
});

describe('environment paths assigned to object members', () => {
  it('keeps keys through local property assignments and Object.assign', () => {
    const root = makeRoot();
    write(root, 'src/main.ts', [
      'const member: any = {};',
      'member.e = process.env;',
      'member.e.M_MEMBER;',
      'const nested: any = {};',
      'nested.a.b = process.env;',
      'nested.a.b.M_NESTED;',
      "const name = 'e';",
      'const computed: any = {};',
      'computed[name] = process.env;',
      'computed.e.M_COMPUTED;',
      'const overwritten: any = { e: {} };',
      'overwritten.e = process.env;',
      'overwritten.e.M_OVERWRITE;',
      'const boxed: any = {};',
      'boxed.e = { inner: process.env };',
      'boxed.e.inner.M_BOX;',
      'const alias = member.e;',
      'alias.M_ALIAS;',
      'const { e } = member;',
      'e.M_DESTRUCT;',
      'const holder: any = {};',
      'function init() { holder.e = process.env; }',
      'init();',
      'holder.e.M_INFUNCTION;',
      'const array: any[] = [];',
      'array[0] = process.env;',
      'array[0].M_ARRAYINDEX;',
      'const assigned: any = {};',
      'Object.assign(assigned, { e: process.env });',
      'assigned.e.M_OBJECTASSIGN;',
      'class StaticAssignments {}',
      'StaticAssignments.e = process.env;',
      'StaticAssignments.e.M_STATICASSIGN;',
      'class InstanceAssignments {}',
      'const instance: any = new InstanceAssignments();',
      'instance.e = process.env;',
      'instance.e.M_INSTANCEASSIGN;',
      'const nullish: any = {};',
      'nullish.e ??= process.env;',
      'nullish.e.M_NULLISH;',
      'const logicalOr: any = {};',
      'logicalOr.e ||= process.env;',
      'logicalOr.e.M_LOGICAL_OR;',
      'const logicalAnd: any = {};',
      'logicalAnd.e &&= process.env;',
      'logicalAnd.e.M_LOGICAL_AND;',
      'const initial: any = { a: process.env };',
      'initial.b = 1;',
      'initial.a.M_MUTATED_INITIAL;',
      'const listBox = { a: process.env, list: [] as number[] };',
      'listBox.list.push(1);',
      'listBox.a.M_MUTATED_BY_PUSH;',
      "import { exported } from './exported';",
      'exported.e.M_EXPORTED_MEMBER;',
      'export const values = [member.e.M_EXPORTED_LOCAL, array[0].M_EXPORTED_ARRAY];',
    ].join('\n'));
    write(root, 'src/exported.ts', [
      'export const exported: any = {};',
      'exported.e = process.env;',
    ].join('\n'));

    const result = scanAt(root);
    const keys = new Set(result.keys.map(({ key }) => key));
    expect([...keys].sort()).toEqual([
      'M_ALIAS', 'M_ARRAYINDEX', 'M_BOX', 'M_COMPUTED', 'M_DESTRUCT', 'M_EXPORTED_ARRAY',
      'M_EXPORTED_LOCAL', 'M_EXPORTED_MEMBER', 'M_INFUNCTION', 'M_INSTANCEASSIGN',
      'M_LOGICAL_AND', 'M_LOGICAL_OR', 'M_MEMBER', 'M_MUTATED_BY_PUSH', 'M_MUTATED_INITIAL',
      'M_NESTED', 'M_NULLISH', 'M_OBJECTASSIGN', 'M_OVERWRITE', 'M_STATICASSIGN',
    ].sort());
    expect(result.unknownReads).toEqual([]);
  });

  it('keeps alarms for dynamic, parameter, imported, prototype, and this targets', () => {
    const root = makeRoot();
    const lines = [
      "import { exported } from './imported-target';",
      'let dynamicName: string;',
      'const dynamic: any = {};',
      'dynamic[dynamicName] = process.env;',
      'function assignParameter(parameter: any) { parameter.e = process.env; }',
      'function assignObjectParameter(parameter: any) { Object.assign(parameter, { e: process.env }); }',
      'exported.e = process.env;',
      'class PrototypeAssignments {}',
      'PrototypeAssignments.prototype.e = process.env;',
      'class ThisAssignments { method() { this.e = process.env; return this.e.M_THIS; } }',
    ];
    write(root, 'src/main.ts', lines.join('\n'));
    write(root, 'src/imported-target.ts', 'export const exported: any = {};');

    const result = scanAt(root);
    expect(result.keys).toEqual([]);
    const unknownLines = new Set(result.unknownReads.filter((item) => item.file === 'src/main.ts').map((item) => item.line));
    for (const line of [4, 5, 6, 7, 9, 10]) expect(unknownLines.has(line)).toBe(true);
  });
});
