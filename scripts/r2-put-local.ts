import { execFileSync } from 'node:child_process';

/** Upload one file to local R2 at `key`, the whole key in the bucket (no shell interpolation). */
export function putLocal(key: string, file: string): void {
  execFileSync(
    'npx',
    ['wrangler', 'r2', 'object', 'put', `sfhousing/${key}`, '--local', '--file', file],
    { stdio: 'inherit' }
  );
}
