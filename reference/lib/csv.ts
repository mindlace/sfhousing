import { createReadStream } from 'node:fs';

/**
 * RFC 4180 reader as a byte-level state machine: quoted fields may hold commas, newlines and "".
 * The bytes of ",", quote, CR and LF never occur inside a UTF-8 multi-byte character, so a field's
 * bytes are collected and decoded whole. A final record with no newline still counts.
 */
class CsvMachine {
  private field: number[] = [];
  private fields: string[] = [];
  private quoted = false;
  /** A quote seen inside a quoted field: either the end of it or the first of a "" pair. */
  private pendingQuote = false;
  private started = false;
  private afterCr = false;
  private index = 0;
  private readonly decoder = new TextDecoder();

  constructor(private readonly each: (fields: string[], index: number) => void) {}

  push(chunk: Uint8Array): void {
    for (const b of chunk) this.byte(b);
  }

  private endField(): void {
    this.fields.push(this.decoder.decode(Uint8Array.from(this.field)));
    this.field = [];
  }

  private endRecord(): void {
    this.endField();
    this.each(this.fields, this.index++);
    this.fields = [];
    this.started = false;
    this.quoted = false;
    this.pendingQuote = false;
  }

  private byte(b: number): void {
    if (this.afterCr) {
      this.afterCr = false;
      if (b === 0x0a) return;
    }
    if (this.quoted) {
      if (this.pendingQuote) {
        this.pendingQuote = false;
        if (b === 0x22) {
          this.field.push(0x22);
          return;
        }
        this.quoted = false;
        // fall through: the byte follows the closing quote
      } else {
        if (b === 0x22) this.pendingQuote = true;
        else this.field.push(b);
        return;
      }
    }
    this.started = true;
    if (b === 0x22 && this.field.length === 0) this.quoted = true;
    else if (b === 0x2c) this.endField();
    else if (b === 0x0a) this.endRecord();
    else if (b === 0x0d) {
      this.afterCr = true;
      this.endRecord();
    } else this.field.push(b);
  }

  finish(): number {
    if (this.quoted && this.pendingQuote) this.quoted = false;
    if (this.started || this.field.length > 0 || this.fields.length > 0) this.endRecord();
    return this.index;
  }
}

/** Calls `each` for every record (header records included) in file order; resolves to the count. */
export async function streamCsv(
  path: string,
  each: (fields: string[], index: number) => void
): Promise<number> {
  const m = new CsvMachine(each);
  for await (const chunk of createReadStream(path)) m.push(chunk as Buffer);
  return m.finish();
}

export function parseCsvText(text: string): string[][] {
  const out: string[][] = [];
  const m = new CsvMachine((f) => out.push(f));
  m.push(new TextEncoder().encode(text));
  m.finish();
  return out;
}
