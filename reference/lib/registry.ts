import { housingProductionReader, unitCompletionsReader } from '../readers/completions';
import { devPipelineReader } from '../readers/dev-pipeline';
import { inspectionsReader } from '../readers/inspections';
import { permitsReader } from '../readers/permits';
import { permitsCitedReader } from '../readers/permits-cited';
import { permitsUseReader } from '../readers/permits-use';
import { planningFloorAreaReader } from '../readers/planning-floor-area';
import {
  planningProjectsReader,
  planningRecordsReader,
  planningReviewReader
} from '../readers/planning';
import { censusReader } from '../readers/census';
import { housingInventoryReader, outsidePermitsReader } from '../readers/hand';
import { officeAllocationsReader, officesLostReader } from '../readers/office-lists';
import { imageryReader, partnerChecksReader, siteDocumentsReader } from '../readers/imagery';
import { stateA2Reader, stateAReader } from '../readers/state';
import type { ReaderEntry } from './reader';

/**
 * Run in this order. Every reader's claims about a permit fill Scope.permits, and inspections
 * are kept only for those permits, so the inspections reader runs after every reader that can
 * make a claim about a permit and scopes (the hand readers included). The record's own permit
 * extract (`scopes: false`) runs after every source whose claims name the permits it asked for,
 * so Scope.named holds them, and its claims do not widen Scope.permits: the inspections kept are
 * the same with it as without. The two whole-type permit sources (demolitions, unit-changing
 * alterations) follow it and scope: their permits' inspections are kept, and they are not
 * extracts, so the cited extract's claims are what they were without them. The permits' uses
 * and Planning's floor areas (`scopes: false`) follow, so Scope.held holds everything the others
 * are about. The City's office lists (`scopes: false`) run last, so what they name changes no other
 * reader's claims. `split` says how the build files a reader's claims (reference/lib/reader.ts); the
 * default is the year of the row's key.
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
  { ...censusReader, split: 'none' },
  { ...housingInventoryReader, split: 'none' },
  { ...outsidePermitsReader, split: 'none' },
  { ...imageryReader, split: 'none' },
  { ...partnerChecksReader, split: 'none' },
  { ...siteDocumentsReader, split: 'none' },
  permitsCitedReader,
  permitsReader('datasf-permits-demolition'),
  permitsReader('datasf-permits-unit-change'),
  { ...inspectionsReader, split: 'about-year' },
  permitsUseReader,
  planningFloorAreaReader,
  officeAllocationsReader,
  officesLostReader
];
