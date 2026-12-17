import { describe, expect, it } from 'vitest';
import { PUBLISHED } from '$lib/history/published';
import { gateEnvOf, historyDataKey, historyKey, historyOn, HISTORY_KEY_RE } from './history-gate';

describe('the history page gate', () => {
  it('historyOn is on for "on" and for development, off otherwise', () => {
    expect(historyOn({ HISTORY_PAGE: 'on', ENVIRONMENT: 'production' })).toBe(true);
    expect(historyOn({ HISTORY_PAGE: 'on', ENVIRONMENT: 'staging' })).toBe(true);
    expect(historyOn({ HISTORY_PAGE: 'off', ENVIRONMENT: 'development' })).toBe(true);
    expect(historyOn({ ENVIRONMENT: 'development' })).toBe(true);
    expect(historyOn({ HISTORY_PAGE: 'off', ENVIRONMENT: 'production' })).toBe(false);
    expect(historyOn({ HISTORY_PAGE: 'off', ENVIRONMENT: 'staging' })).toBe(false);
    expect(historyOn({ HISTORY_PAGE: 'ON', ENVIRONMENT: 'production' })).toBe(false);
    expect(historyOn({ HISTORY_PAGE: 'true', ENVIRONMENT: 'production' })).toBe(false);
    expect(historyOn({ HISTORY_PAGE: '', ENVIRONMENT: '' })).toBe(false);
    expect(historyOn({})).toBe(false);
  });

  it('historyKey reads HISTORY_KEY only in development', () => {
    const key = 'abcdef0123456789';
    expect(historyKey({ HISTORY_KEY: key, ENVIRONMENT: 'development' })).toBe(key);
    expect(historyKey({ HISTORY_KEY: key, ENVIRONMENT: 'production' })).toBe(PUBLISHED.key);
    expect(historyKey({ HISTORY_KEY: key, ENVIRONMENT: 'staging' })).toBe(PUBLISHED.key);
    expect(historyKey({ HISTORY_KEY: key })).toBe(PUBLISHED.key);
    expect(historyKey({ ENVIRONMENT: 'development' })).toBe(PUBLISHED.key);
    expect(historyKey({ HISTORY_KEY: '', ENVIRONMENT: 'development' })).toBe(PUBLISHED.key);
    expect(() => historyKey({ HISTORY_KEY: 'nope', ENVIRONMENT: 'development' })).toThrow(
      /HISTORY_KEY/
    );
    expect(PUBLISHED.key).toMatch(HISTORY_KEY_RE);
  });

  it('gateEnvOf counts the vite dev server as development and keeps only strings', () => {
    const deployed = { HISTORY_PAGE: 'off', ENVIRONMENT: 'production', HISTORY_KEY: 7 };
    expect(gateEnvOf(deployed, false)).toEqual({ HISTORY_PAGE: 'off', ENVIRONMENT: 'production' });
    expect(gateEnvOf(deployed, true).ENVIRONMENT).toBe('development');
    expect(gateEnvOf(undefined, false)).toEqual({});
    expect(historyOn(gateEnvOf(deployed, false))).toBe(false);
  });

  it('historyDataKey takes a key and a served path only', () => {
    const key = '0123456789abcdef';
    expect(historyDataKey(key, 'history.json')).toBe(`history/${key}/history.json`);
    expect(historyDataKey(key, 'panel/0.json')).toBe(`history/${key}/panel/0.json`);
    expect(historyDataKey(key, 'panel/63.json')).toBe(`history/${key}/panel/63.json`);
    for (const path of [
      'report.md',
      '../history.json',
      'panel/../history.json',
      'panel/x.json',
      'panel/1.json/..',
      '',
      'history.json/'
    ])
      expect(historyDataKey(key, path)).toBeNull();
    for (const bad of ['0123456789ABCDEF', '0123456789abcde', '0123456789abcdef0', '..'])
      expect(historyDataKey(bad, 'history.json')).toBeNull();
  });
});
