import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Project } from '../src/project';
import { runScan } from '../src/scan';

const source = ("import processDefault from 'node:process';\nimport * as proc from 'node:process';\nimport { env } from 'node:process';\nimport { ConfigService } from '@nestjs/config';\n\n// shape: P01\nconst a01 = process.env; export const p01 = a01.P01_KEY\n// shape: P02\nexport const { P02_KEY } = process.env\n// shape: P03\nexport const { P03_KEY: r03 } = process.env\n// shape: P04\nexport const { P04_KEY = 'x' } = process.env\n// shape: P05\nenv.P05_KEY\n// shape: P06\nproc.env.P06_KEY\n// shape: P07\nprocessDefault.env.P07_KEY\n// shape: P08\nReflect.get(process.env, 'P08_KEY')\n// shape: P09\nprocess['env'].P09_KEY\n// shape: P10\nglobalThis.process.env.P10_KEY\n// shape: P11\nglobal.process.env.P11_KEY\n// shape: P12\n'P12_KEY' in process.env\n// shape: P13\n({ ...process.env }).P13_KEY\n// shape: P14\nexport function f14(i: NodeJS.ProcessEnv) { return i.P14_KEY }\n// shape: P15\nexport function f15(i: NodeJS.ProcessEnv) { return i['P15_KEY'] }\n// shape: P16\nObject.keys(process.env).filter((k) => k.startsWith('P16_KEY'))\n// shape: P17\nObject.entries(process.env).find(([k]) => k === 'P17_KEY')\n// shape: P18\nnew Map(Object.entries(process.env)).get('P18_KEY')\n// shape: P19\nconst k19 = 'P19_KEY'; process.env[k19]\n// shape: P20\nconst t20 = { a: 'P20_KEY' } as const; process.env[t20.a]\n// shape: P21\nfunction r21(n: string) { return process.env[n] } export const p21 = r21('P21_KEY')\n// shape: P22\nclass C22 { constructor(private readonly cfg: ConfigService) {} v() { return this.cfg.get<string>('P22_KEY') } }\n// shape: P23\nclass C23 { constructor(private readonly cfg: ConfigService) {} v() { const { cfg } = this; return cfg.getOrThrow<string>('P23_KEY') } }\n// shape: P24\nexport const p24 = (c: ConfigService) => c.get('P24_KEY')\n// shape: P25\nexport function f25(c: ConfigService) { const g = c.get.bind(c); return g('P25_KEY') }\n// shape: P26\nexport function f26(c: ConfigService, n: string) { return c.get(`P26_${n}`) }\n// shape: P27\n(() => process.env)().P27_KEY\n// shape: P28\nfunction f28(): NodeJS.ProcessEnv { return process.env } export const p28 = f28().P28_KEY\n// shape: P29\n(process.env as Record<string, string>).P29_KEY\n// shape: P30\nprocess.env!.P30_KEY\n// shape: P31\nconst p31a = process; p31a.env.P31_KEY\n// shape: P32\nconst { env: e32 } = process; e32.P32_KEY\n// shape: P33\nObject.assign({}, process.env).P33_KEY\n// shape: P34\nJSON.parse(JSON.stringify(process.env)).P34_KEY\n// shape: P35\nfunction f35(i: any) { return i.P35_KEY } export const p35 = f35(process.env)\n// shape: P36\n(process as any).env.P36_KEY\n// shape: P37\ndeclare function o37(): string; declare const c37: boolean; process.env[c37 ? 'P37_KEY' : o37()]\n// shape: P38\nconst b38 = ['P38_BASE']; const a38 = ['P38_KEY', ...b38]; a38.map((k) => process.env[k])\n// shape: P39\nconst envKey = 'P39_KEY'; const t39 = { envKey }; process.env[t39.envKey]\n// shape: P40\nprocess.env.p40_key\n// shape: P41\nprocess.env.P41_KEY ??= 'x'\n").replace(/\n\/\/ shape:/g, ';\n// shape:');
const shapes = [...source.matchAll(/^\/\/ shape: (P\d+)$/gm)].map((match, index, all) => {
  const markerLine = source.slice(0, match.index).split('\n').length;
  const startLine = markerLine + 1;
  const endLine = index + 1 < all.length
    ? source.slice(0, all[index + 1].index).split('\n').length - 1
    : source.split('\n').length;
  return { id: match[1], startLine, endLine };
});

describe('environment scan syntax shapes', () => {
  it.each(shapes)('$id', ({ id, startLine, endLine }) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-shapes-'));
    try {
      const file = path.join(root, 'src', 'shapes.ts');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, source, 'utf8');
      const run = (parseAll: boolean, reference = false) => {
        const fallbackSites: Array<{ file: string; line: number; key: string }> = [];
        const unaccountedSites: Array<{ file: string; line: number; text: string }> = [];
        const filterMisses: Array<{ file: string; line: number; text: string }> = [];
        const result = runScan(new Project({ fields: {} }), { rootDir: root }, {
          parseAll,
          reference,
          onFallback: (site) => fallbackSites.push(site),
          onUnaccounted: (site) => unaccountedSites.push(site),
          onFilterMiss: (site) => filterMisses.push(site),
        });
        expect(fallbackSites).toEqual([]);
        expect(unaccountedSites).toEqual([]);
        expect(filterMisses).toEqual([]);
        return result;
      };
      const result = run(false);
      const complete = run(true);
      const reference = run(false, true);
      expect({ keys: result.keys, unknownReads: result.unknownReads, unreadFiles: result.unreadFiles }).toEqual({
        keys: complete.keys, unknownReads: complete.unknownReads, unreadFiles: complete.unreadFiles,
      });
      expect({ keys: result.keys, unknownReads: result.unknownReads, unreadFiles: result.unreadFiles }).toEqual({
        keys: reference.keys, unknownReads: reference.unknownReads, unreadFiles: reference.unreadFiles,
      });
      const matching = result.keys.flatMap((item) => item.sites
        .filter((site) => site.file === 'src/shapes.ts' && site.line >= startLine && site.line <= endLine)
        .map(() => item.key));
      const expectedKey = (key: string) => key.toLowerCase().startsWith(id.toLowerCase() + '_');
      const unknown = result.unknownReads.some((item) => item.file === 'src/shapes.ts' &&
        item.line >= startLine && item.line <= endLine);
      if (['P16', 'P17', 'P18', 'P25', 'P26'].includes(id)) {
        expect(matching).toEqual([]);
        expect(unknown).toBe(true);
      } else if (id === 'P37') {
        expect(matching.some(expectedKey)).toBe(true);
        expect(unknown).toBe(true);
      } else {
        expect(matching.some(expectedKey)).toBe(true);
        expect(unknown).toBe(false);
      }
      if (id === 'P38') expect(matching.map((key) => key.toLowerCase())).toEqual(['p38_base', 'p38_key']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
