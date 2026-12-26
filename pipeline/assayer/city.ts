// Makes the city's tables when they are missing, and prints their path; exit 1 when it cannot.
// Making them takes about a minute and 5 GB, so the assayer runs this once, before its workers and
// in a process of its own. The server stops it after ten minutes and tells what it said till then.
//
//   tsx pipeline/assayer/city.ts --options <json>
import { parseArgs } from 'node:util';
import { cityFile, openCity, smallFits } from '../steps/towers-building.js';
import type { WorkerOptions } from './asks.js';

const { values } = parseArgs({ options: { options: { type: 'string' } } });
if (!values.options) throw new Error('usage: city.ts --options <json>');
const options = JSON.parse(values.options) as WorkerOptions;
const o = { ...options, fixture: options.byName, err: console.error };
try {
  (await openCity(o, options.cityDir)).close();
  await smallFits(o, options.cityDir);
  console.log(await cityFile(o, options.cityDir));
} catch (error) {
  // the server tells its clients what is said here
  console.error((error as Error).message);
  process.exitCode = 1;
}
