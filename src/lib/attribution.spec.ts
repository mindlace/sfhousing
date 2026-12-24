import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import pkg from '../../package.json';
import { SOFTWARE } from './attribution';

describe('SOFTWARE credits', () => {
  it('credits luma.gl, a direct runtime dependency at ~9.4.0', () => {
    expect(SOFTWARE).toContainEqual({ name: 'luma.gl', license: 'MIT', url: 'https://luma.gl' });
    expect((pkg.dependencies as Record<string, string>)['@luma.gl/engine']).toBe('~9.4.0');
  });

  it('credits the meshing libraries, runtime dependencies', () => {
    const deps = pkg.dependencies as Record<string, string>;
    for (const name of ['@mapbox/vector-tile', 'pbf', 'earcut']) expect(deps[name]).toBeDefined();
    expect((pkg.devDependencies as Record<string, string>)['pbf']).toBeUndefined();
    expect(deps['maplibre-gl']).toMatch(/^\^6\./);
    expect(SOFTWARE).toContainEqual({
      name: '@mapbox/vector-tile',
      license: 'BSD-3-Clause',
      url: 'https://github.com/mapbox/vector-tile-js'
    });
    expect(SOFTWARE).toContainEqual({
      name: 'pbf',
      license: 'BSD-3-Clause',
      url: 'https://github.com/mapbox/pbf'
    });
    expect(SOFTWARE).toContainEqual({
      name: 'earcut',
      license: 'ISC',
      url: 'https://github.com/mapbox/earcut'
    });
  });

  it('credits fdlibm', () => {
    expect(SOFTWARE).toContainEqual({
      name: 'fdlibm (exp, log)',
      license: 'Sun Microsystems permissive notice',
      url: 'https://www.netlib.org/fdlibm/'
    });
  });

  it('credits bs58 and uuid', () => {
    expect(SOFTWARE).toContainEqual({
      name: 'bs58',
      license: 'MIT',
      url: 'https://github.com/cryptocoinjs/bs58'
    });
    expect(SOFTWARE).toContainEqual({
      name: 'uuid',
      license: 'MIT',
      url: 'https://github.com/uuidjs/uuid'
    });
  });

  it('credits unique-names-generator and the Unicode confusables data', () => {
    expect(SOFTWARE).toContainEqual({
      name: 'unique-names-generator',
      license: 'MIT',
      url: 'https://github.com/andreasonny83/unique-names-generator'
    });
    expect(SOFTWARE).toContainEqual({
      name: 'Unicode confusables data (UTS #39)',
      license: 'Unicode License v3',
      url: 'https://www.unicode.org/license.txt'
    });
  });

  it('credits better-svelte-email and aws4fetch', () => {
    expect(SOFTWARE).toContainEqual({
      name: 'better-svelte-email',
      license: 'MIT',
      url: 'https://github.com/Konixy/better-svelte-email'
    });
    expect(SOFTWARE).toContainEqual({
      name: 'aws4fetch',
      license: 'MIT',
      url: 'https://github.com/mhart/aws4fetch'
    });
  });

  it('credits Better Auth, better-call, Kysely and SimpleWebAuthn', () => {
    expect(SOFTWARE).toContainEqual({
      name: 'Better Auth',
      license: 'MIT',
      url: 'https://better-auth.com'
    });
    expect(SOFTWARE).toContainEqual({
      name: 'better-call',
      license: 'MIT',
      url: 'https://github.com/Bekacru/better-call'
    });
    expect(SOFTWARE).toContainEqual({ name: 'Kysely', license: 'MIT', url: 'https://kysely.dev' });
    expect(SOFTWARE).toContainEqual({
      name: 'SimpleWebAuthn',
      license: 'MIT',
      url: 'https://simplewebauthn.dev'
    });
  });

  it('credits Barlow, the reward card faces, self-hosted from @fontsource', () => {
    expect(SOFTWARE).toContainEqual({
      name: 'Barlow',
      license: 'OFL-1.1',
      url: 'https://github.com/jpt/barlow'
    });
    const deps = pkg.dependencies as Record<string, string>;
    expect(deps['@fontsource/barlow-condensed']).toBeDefined();
    expect(deps['@fontsource/barlow-semi-condensed']).toBeDefined();
  });

  it('keeps the fdlibm notice through minification', () => {
    const src = readFileSync(new URL('./timelapse/math.ts', import.meta.url), 'utf8');
    expect(src.startsWith('/*!')).toBe(true);
    expect(src).toContain('Copyright (C) 1993 by Sun Microsystems');
  });
});
