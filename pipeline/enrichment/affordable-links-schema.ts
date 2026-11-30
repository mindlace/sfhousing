/**
 * Schema of `pipeline/enrichment/affordable-links.json`: joins neither the lot nor the address
 * makes, each decided with a reason. Pipeline only (zod).
 */
import { z } from 'zod';
import { BuildError } from '../lib/build-error';
import { issueList } from './mohcd-reports-schema';

/**
 * ids: 'AFF:<City or State id>', 'state:<CA-yy-nnn>', 'mohcd:<project as printed>',
 * 'project:<in-flight id>'. `PROJECT_NONE` as the second id of an 'AFF:' record says the record is
 * none of the projects on its lot, and 'part:<project id>' that it is one building of that larger
 * filing (R1).
 */
export interface AffordableLink {
  a: string;
  b: string;
  reason: string;
}
export const PROJECT_NONE = 'project:none';
export const PART_PREFIX = 'part:';
export interface AffordableLinksFile {
  schema: 1;
  links: AffordableLink[];
}

const linkId = z
  .string()
  .regex(
    /^(AFF:\S.*|state:CA-\d{2}-\d{3}|mohcd:\S.*|project:\S.*|part:\S.*)$/,
    'id is of no known form'
  );

export const AffordableLinksFileSchema = z
  .strictObject({
    schema: z.literal(1),
    links: z.array(
      z.strictObject({ a: linkId, b: linkId, reason: z.string().trim().min(1, 'reason is empty') })
    )
  })
  .superRefine((f, ctx) => {
    const seen = new Set<string>();
    f.links.forEach((l, i) => {
      if (l.a === PROJECT_NONE || (l.b === PROJECT_NONE && !l.a.startsWith('AFF:'))) {
        ctx.addIssue({
          code: 'custom',
          path: ['links', i],
          message: `${PROJECT_NONE} is the second id of a link from an AFF: record`
        });
      }
      if (l.a.startsWith(PART_PREFIX) || (l.b.startsWith(PART_PREFIX) && !l.a.startsWith('AFF:'))) {
        ctx.addIssue({
          code: 'custom',
          path: ['links', i],
          message: `${PART_PREFIX}<project> is the second id of a link from an AFF: record`
        });
      }
      if (l.a === l.b) {
        ctx.addIssue({
          code: 'custom',
          path: ['links', i],
          message: `link joins ${l.a} to itself`
        });
      }
      const key = [l.a, l.b].sort().join('\n');
      if (seen.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['links', i],
          message: `duplicate link ${l.a} and ${l.b}`
        });
      }
      seen.add(key);
    });
  });

export function parseAffordableLinks(json: unknown, path: string): AffordableLinksFile {
  const r = AffordableLinksFileSchema.safeParse(json);
  if (r.success) return r.data;
  throw new BuildError(issueList(r.error, path));
}
