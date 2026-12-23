// Runs the scan performance tests with their wall-clock limits enforced.
process.env.ENVPANEL_PERF_STRICT = '1';

require('jest').run(['test/scan-performance.spec.ts', '--runInBand', ...process.argv.slice(2)]);
