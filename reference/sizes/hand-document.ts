/** A public document that something read by hand rests on. */
import { z } from 'zod';

export const documentSchema = z.strictObject({ title: z.string().min(1), url: z.url() });
export type HandDocument = z.infer<typeof documentSchema>;
