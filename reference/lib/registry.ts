import { permitsReader } from '../readers/permits';
import type { ReaderEntry } from './reader';

export const PERMIT_SOURCES = ['datasf-permits-newcon', 'datasf-permits-named'] as const;

/** Run in this order; the permit readers come first because they fill Scope.permits. */
export const READERS: ReaderEntry[] = [
  permitsReader('datasf-permits-newcon'),
  permitsReader('datasf-permits-named')
];
