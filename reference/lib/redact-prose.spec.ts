import { describe, expect, it } from 'vitest';
import { PROSE_CONTACT_RULE, redactProse } from './redact-prose';

/** The text after the rule, for each made-up text. */
const after = (texts: string[]): string[] => texts.map((t) => redactProse(t).text);
const kept = (texts: string[]) => expect(after(texts)).toEqual(texts);

describe('the prose contact rule', () => {
  it('is named apart from contact/v1', () => {
    expect(PROSE_CONTACT_RULE).toBe('contact-prose/v1');
  });

  it('replaces a seven-digit telephone, with its extension, and counts it', () => {
    expect(redactProse('call (555-0142) or 555.0143 x12, room 9,555-0144 ext. 7')).toEqual({
      text: 'call ([phone]) or [phone], room 9,[phone]',
      localPhone: 3,
      name: 0
    });
  });

  it('replaces ten digits run together after a Bay Area code', () => {
    expect(after(['dial 4155550142 to renew'])).toEqual(['dial [phone] to renew']);
  });

  it('leaves permit numbers, project numbers, sizes, ratings and lots alone', () => {
    kept([
      'ref pa# 2019-555-0142 and 201905550142',
      'proj: 240-0142: transit center',
      'prj-555-0142',
      'spaces approx 440-1430 sf in size',
      'permit #555-0142',
      'per correction notice for pa#2013.555.0142',
      'under pa#204.0903.3342',
      'antennas 850/1900',
      'app# 2020 113 8886',
      'blk&lot 4025/002,013,014',
      'planning code sec 790.1084, sec 790.108'
    ]);
  });

  it('replaces a name that directly follows a contact word, and counts it', () => {
    expect(redactProse('contact person pat q example [phone]')).toEqual({
      text: 'contact person [name] [phone]',
      localPhone: 0,
      name: 1
    });
    expect(
      after([
        'approved-contact pat example [phone].',
        'point of contact: pat example.',
        '(staff contact: pat example)',
        'told to contact pat li.',
        '3/1/09 contacted the applicant pat example. she will',
        'project manager pat example (555-0142)',
        'person who submitted, pat example at [phone]',
        'submitted by pat example.',
        'attn: pat example (n/a)',
        'review only-attention: pat example. n/a',
        'CONTACT PAT EXAMPLE'
      ])
    ).toEqual([
      'approved-contact [name] [phone].',
      'point of contact: [name].',
      '(staff contact: [name])',
      'told to contact [name].',
      '3/1/09 contacted the applicant [name]. she will',
      'project manager [name] ([phone])',
      'person who submitted, [name] at [phone]',
      'submitted by [name].',
      'attn: [name] (n/a)',
      'review only-attention: [name]. n/a',
      'CONTACT [name]'
    ]);
  });

  it('replaces a name a text is routed or forwarded to, past a title of office', () => {
    expect(
      after([
        'route to pat example.',
        'please route this application to pat example.',
        'route to fire inspector: pat example. ok',
        'plans to be routed to housing inpsector pat example. (room 3)',
        'pls route to dcp plan checker pat example.',
        'route to n.e duadrant planner pat example c.u.',
        'please route to pat example through sam sample at pcd.',
        '(route plans to pat example associated with',
        'please forward to pat example, planner for',
        'to be routed to "pat" at sf planning dept.',
        'routed to pat-example/sffd.',
        'rout to pat example: for shoring',
        'foward to pat example.',
        'route building permit to pat example, planner.'
      ])
    ).toEqual([
      'route to [name].',
      'please route this application to [name].',
      'route to fire inspector: [name]. ok',
      'plans to be routed to housing inpsector [name]. (room 3)',
      'pls route to dcp plan checker [name].',
      'route to n.e duadrant planner [name] c.u.',
      'please route to [name] through [name] at pcd.',
      '(route plans to [name] associated with',
      'please forward to [name], planner for',
      'to be routed to "[name]" at sf planning dept.',
      'routed to [name]/sffd.',
      'rout to [name]: for shoring',
      'foward to [name].',
      'route building permit to [name], planner.'
    ]);
  });

  it('replaces a name beside a telephone, on either side', () => {
    expect(redactProse('pat example 4155550142 renew expired application')).toEqual({
      text: '[name] [phone] renew expired application',
      localPhone: 1,
      name: 1
    });
    expect(
      after([
        'pat q example (555-0142)',
        'per p.q. example, 555.0142.',
        'leave word for pat example at [phone]',
        'pat example - [phone] x12',
        'call [phone] pat example for access',
        '(555-0142), pat example'
      ])
    ).toEqual([
      '[name] ([phone])',
      'per [name], [phone].',
      'leave word for [name] at [phone]',
      '[name] - [phone] x12',
      'call [phone] [name] for access',
      '([phone]), [name]'
    ]);
  });

  it('replaces a name given for questions', () => {
    expect(
      after([
        'route to pat example for review, q q sample for questions',
        'for questions call pat example.',
        'for any questions, contact pat example.',
        'for questions: pat example'
      ])
    ).toEqual([
      'route to [name] for review, [name] for questions',
      'for questions call [name].',
      'for any questions, contact [name].',
      'for questions: [name]'
    ]);
  });

  it('takes no street, city, room or work beside a telephone for a name', () => {
    kept([
      '555 main st oakland [phone]',
      'include [phone] and family room',
      '[phone] renew expired application',
      'gh# [phone]. ** maher',
      '[phone]th floor: add sprinklers',
      '(room 312,[phone])',
      'call for questions before work',
      'see plans for questions'
    ]);
  });

  it('replaces a mistyped telephone after a label that says it is one', () => {
    expect(redactProse('Inspector : Pat Example, Phone # 414. 555 01425  Drawings')).toEqual({
      text: 'Inspector : Pat Example, Phone # [phone]  Drawings',
      localPhone: 1,
      name: 0
    });
    kept(['add 4 phone rooms, 555 sq ft', 'mobile phone 2 antennas', 'phone # 12']);
  });

  it('takes a given name that is also half of a place', () => {
    expect(redactProse('contact francisco example for access').text).toBe(
      'contact [name] for access'
    );
    kept(['contact San Francisco Recreation', 'san francisco port [phone]']);
  });

  it("leaves the words of the Planning cases' prose alone", () => {
    kept([
      'new accessible routes to all levels. This includes',
      'extend this transit route to allow riders to travel',
      'update routes to better meet current travel patterns',
      'access routes to critical water and power',
      'the 97 Route Permit to include up to 8,000 units',
      'a Class III bike route to Class II and Class IV lanes',
      'is moving forward to make minor improvements',
      'the overhead contact wires powering the trains',
      'bring up existing contact wire tension along 3rd St',
      'the MUNI overhead contact system wires.',
      'Overhead Contact System Pole Replacement',
      'verify there is no contact. If there is contact, stop',
      'an underground parking facility containing 800-1000 stall within or near',
      'Project Manager, San Francisco Recreation and Park Department',
      '(routed to redevelopment agecy 5/ 18)',
      '(secondary contact: school operator- [phone])'
    ]);
  });

  it('leaves offices, things, firms and names in prose alone', () => {
    kept([
      'contact fire dept before work',
      'contact bay area air quality management',
      'contact bldg insp at the start',
      'must contact district inspector prior to start',
      'install 1 contact relay; 1 duct detector',
      'constant contact remodel of floor 1',
      'owner to provide contact information',
      'she will contact me when she can',
      'neighborhood contact. total of 3 bedrooms',
      'attention needed for final location',
      'route to dph **',
      'route to health for compliance',
      'route to original plan check',
      'route to building and housing for approval',
      'routed to a new fuel storage tank',
      'route to be determined',
      'route to planning for preservation sign-off',
      'submitted by the permit holder on 01/06/05',
      'submitted by sample example arch. related to',
      'submitted by applicant as a r-3',
      'approved by pat example on',
      'as requested by inspector pat example',
      'forward to backyard',
      'route to extg bathrooms',
      'path of travel route to public right of way',
      'bolts to be routed to umb phase i',
      'wood contact along south entry wall',
      'foward to slightly expand bathroom'
    ]);
  });
});
