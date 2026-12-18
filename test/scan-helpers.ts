import { Project } from '../src/project';
import { runScan } from '../src/scan';
import type { EnvConfig, EnvScanResult } from '../src/types';

export function scanAt(
  root: string,
  fields: EnvConfig['fields'] = {},
  config: EnvConfig = { fields },
): EnvScanResult {
  const run = (parseAll: boolean, reference = false) => {
    const fallbackSites: Array<{ file: string; line: number; key: string }> = [];
    const unaccountedSites: Array<{ file: string; line: number; text: string }> = [];
    const filterMisses: Array<{ file: string; line: number; text: string }> = [];
    const result = runScan(new Project({ ...config, fields }), { rootDir: root }, {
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
  const comparable = ({ keys, unknownReads, unreadFiles }: EnvScanResult) => ({ keys, unknownReads, unreadFiles });
  expect(comparable(result)).toEqual(comparable(complete));
  expect(comparable(result)).toEqual(comparable(reference));
  return result;
}

