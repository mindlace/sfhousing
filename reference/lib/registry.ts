import { housingProductionReader, unitCompletionsReader } from '../readers/completions';
import { devPipelineReader } from '../readers/dev-pipeline';
import { inspectionsReader } from '../readers/inspections';
import { permitsReader } from '../readers/permits';
import {
  planningProjectsReader,
  planningRecordsReader,
  planningReviewReader
} from '../readers/planning';
import { censusReader } from '../readers/census';
import { housingInventoryReader, outsidePermitsReader } from '../readers/hand';
import { stateA2Reader, stateAReader } from '../readers/state';
import type { ReaderEntry } from './reader';

export const PERMIT_SOURCES = ['datasf-permits-newcon', 'datasf-permits-named'] as const;

/** Run in this order; the permit readers come first because they fill Scope.permits. */
export const READERS: ReaderEntry[] = [
  permitsReader('datasf-permits-newcon'),
  permitsReader('datasf-permits-named'),
  planningProjectsReader,
  planningRecordsReader,
  planningReviewReader,
  devPipelineReader,
  unitCompletionsReader,
  housingProductionReader,
  inspectionsReader,
  stateA2Reader,
  stateAReader,
  censusReader,
  housingInventoryReader,
  outsidePermitsReader
];
