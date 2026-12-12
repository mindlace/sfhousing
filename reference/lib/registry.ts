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

/**
 * Run in this order. Every reader's claims about a permit fill Scope.permits, and inspections
 * are kept only for those permits, so the inspections reader runs last, after every reader that
 * can make a claim about a permit (the hand readers included).
 */
export const READERS: ReaderEntry[] = [
  permitsReader('datasf-permits-newcon'),
  permitsReader('datasf-permits-named'),
  planningProjectsReader,
  planningRecordsReader,
  planningReviewReader,
  devPipelineReader,
  unitCompletionsReader,
  housingProductionReader,
  stateA2Reader,
  stateAReader,
  censusReader,
  housingInventoryReader,
  outsidePermitsReader,
  inspectionsReader
];
