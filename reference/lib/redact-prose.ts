import { redact } from './redact';
import type { Claim } from './claim';

/**
 * The contact rule for the descriptions of every source that keeps them: what `contact/v1`
 * leaves, and here a seven-digit telephone, and a person given as the one to reach: after such
 * a word, beside a telephone, or for questions. Any other name written in the text's own prose
 * stays. It works on `description` alone.
 */
export const PROSE_CONTACT_RULE = 'contact-prose/v1';

// A telephone's exchange starts 2 to 9. What stands before it must not make it part of a longer
// number or name a permit or project; what stands after must not make it a size.
const LOCAL_PHONE =
  /(?<![\d\-./#])(?<!\b(?:proj|prj|project|case|permit|app|appl|pa|ref|no|job|nov|sec|section|code)\b[\s.:#]{0,3})[2-9]\d{2}[-.]\d{4}(?![\d]|[-./]\d|\s?(?:sf\b|s\.f|sq\b|sqft|square|stalls?\b))(?:\s?(?:x|ext\.?|extension)\s?\d{1,5}\b)?/gi;
// A number a label says is a telephone's, with a digit too many or a mark out of place.
const LABELLED_PHONE =
  /(?<=\b(?:phone|telephone|tel) ?# ?)\d{3}[-. ]{1,2}\d{3}[-. ]{1,2}\d{4,5}(?!\d)/gi;
const RUN_TOGETHER =
  /(?<![\w\-./#$])(?:341|408|415|510|628|650|669|707|925)[2-9]\d{6}(?![\w\-./])/g;

/** Words after which a person is named as the one to reach. */
const TRIGGER = [
  String.raw`\bcontact(?:ed)?`,
  String.raw`\bproject manager`,
  String.raw`\bperson who submitted`,
  String.raw`\bsubmitted by`,
  String.raw`\battn`,
  String.raw`\battention`,
  // With the spellings the permits hold.
  String.raw`\b(?:rout(?:e[ds]?)?|for?ward(?:ed)?)(?: (?:this|these|the|building))*(?: (?:application|permit|plans|drawings))? to`
].join('|');
/** Titles of office that may stand between such words and the name. */
const TITLE = [
  'the applicant',
  'applicant',
  'person',
  'planner',
  'inspector',
  'inpsector',
  'checker',
  'plan',
  'fire',
  'housing',
  'district',
  'dcp',
  'n\\.e',
  'duadrant',
  'quadrant'
].join('|');
const LEAD = new RegExp(`(?:${TRIGGER})(?:[\\s:,."]+(?:${TITLE})\\b)*[\\s:,."]+`, 'gi');

/** A word that is no part of a person's name: an office, a thing, or the grammar around them. */
const NOT_A_NAME = new Set(
  (
    'a agecy all allow along am an and any applicant arch architect architects ' +
    'architecture area assoc associates at ave avenue back backyard bay be before better ' +
    'bldg blvd bsm building by call center central check city class co company ' +
    'construction county critical dbi dcp department dept design dispatch district dph ' +
    'dpw east eg electric engineer engineering existing expand expired extg family field ' +
    'final fire floor for from gh health her high him his housing if in inc ' +
    'include information insp inspection inspector is it llc make manager me monitoring ' +
    'my new no north not oakland of office on operator or original our owner pcd permit ' +
    'person phase pid plan planner planning plans pm points project protection public pv ' +
    'questions redevelopment relay remodel renew right road room see services sf sffd ' +
    'sfpuc slightly south st staff station street suite system th that the their them ' +
    'these they this those to total umb unit us was we west will wire wires with work you ' +
    'your'
  ).split(' ')
);

const WORD = String.raw`[a-z][a-z'\-]*[a-z]`;
// A first and a last name, with any initials between.
const FULL = new RegExp(`^(${WORD})(?: [a-z]\\.?(?= ))* (${WORD})(?![\\w'])`, 'i');
// One word alone, where its marks show it is a name: quoted, or before the office it works in.
const LONE = new RegExp(`^(${WORD})(?="|/sffd\\b)`, 'i');
const THROUGH = /^ through /i;
const FIRM = /^ (?:arch|inc|llc|assoc|associates|co)\b/i;

/** A name as it stands beside a telephone: two words with any initials between, or initials and one. */
const PERSON = String.raw`(?<![\w'.\-])(?:(?:[a-z](?:\. ?| ))+${WORD}|${WORD}(?: [a-z]\.?(?= ))* ${WORD})(?![\w'])`;
/** Where a name stands without a word of contact before it: what is before, the name, what after. */
const BESIDE = [
  // Before a telephone, and after one.
  new RegExp(`()(${PERSON})(?=(?:\\s*[,:\\-–]\\s*|\\s+)(?:at )?\\(?\\[phone\\])`, 'gi'),
  new RegExp(`(\\[phone\\]\\)?(?:\\s*[,:\\-–]\\s*|\\s+))(${PERSON})`, 'gi'),
  // Given for questions, before the words or after them.
  new RegExp(`()(${PERSON})(?= for (?:any )?questions\\b)`, 'gi'),
  new RegExp(`(\\bfor (?:any )?questions[\\s:,]+(?:(?:please )?call )?)(${PERSON})`, 'gi')
];

/** Whether these words may be a person's name, by the words no name holds. Francisco is a given
 *  name too, so only the city's whole name counts, its first half perhaps in `before`. */
function mayBeName(words: string, before = ''): boolean {
  if (/\bsan francisco\b/i.test(before.slice(-4) + words)) return false;
  return !words.split(/[\s.]+/).some((w) => NOT_A_NAME.has(w.toLowerCase()) && w.length > 1);
}

function redactBeside(text: string): { text: string; name: number } {
  let name = 0;
  let out = text;
  for (const pattern of BESIDE) {
    out = out.replace(
      pattern,
      (whole: string, before: string, words: string, at: number, all: string) => {
        if (!mayBeName(words, all.slice(0, at) + before)) return whole;
        name++;
        return `${before}[name]`;
      }
    );
  }
  return { text: out, name };
}

/** The length of the name at the start of `text`, or 0. */
function nameAt(text: string, quoted: boolean): number {
  const m = FULL.exec(text) ?? LONE.exec(text);
  if (!m) return 0;
  if (m.length === 2 && !quoted && !text.startsWith('/', m[0].length)) return 0;
  if (!mayBeName(m[0])) return 0;
  return FIRM.test(text.slice(m[0].length)) ? 0 : m[0].length;
}

function redactNames(text: string): { text: string; name: number } {
  let out = '';
  let done = 0;
  let name = 0;
  for (const lead of text.matchAll(LEAD)) {
    let at = lead.index + lead[0].length;
    if (at < done) continue;
    for (;;) {
      const length = nameAt(text.slice(at), text[at - 1] === '"');
      if (length === 0) break;
      out += `${text.slice(done, at)}[name]`;
      name++;
      done = at + length;
      const next = THROUGH.exec(text.slice(done));
      if (!next) break;
      at = done + next[0].length;
    }
  }
  return { text: out + text.slice(done), name };
}

/** Run after `redactText`: a name beside a telephone is found once the telephones are marked. */
export function redactProse(text: string): { text: string; localPhone: number; name: number } {
  let localPhone = 0;
  const count = (): string => {
    localPhone++;
    return '[phone]';
  };
  const led = redactNames(text);
  const marked = led.text
    .replace(LABELLED_PHONE, count)
    .replace(LOCAL_PHONE, count)
    .replace(RUN_TOGETHER, count);
  const beside = redactBeside(marked);
  return { text: beside.text, localPhone, name: led.name + beside.name };
}

/** `redact`, then `redactProse` over each claim's description, its counts beside the others. */
export function redactWithProse(claims: Claim[]): {
  claims: Claim[];
  counts: Record<string, number>;
} {
  const first = redact(claims);
  const counts = { ...first.counts, localPhone: 0, name: 0 };
  const out = first.claims.map((c) => {
    if (c.values.description === undefined) return c;
    const r = redactProse(c.values.description);
    counts.localPhone += r.localPhone;
    counts.name += r.name;
    return { ...c, values: { ...c.values, description: r.text } };
  });
  return { claims: out, counts };
}
