import { describe, expect, it } from 'vitest';
import { parsePanelBucket } from '../../src/lib/history/file';
import { panelBucketOf, panelBuckets, PANEL_BUCKETS } from './panel';
import { buildRecord } from './record';
import { claimOf, eventItem, imageEvent, imagerySite, testInput, thingItem } from './test-input';

describe('panel buckets', () => {
  it('spreads projects over the buckets by their id, the same every time', () => {
    const buckets = new Set<number>();
    for (let i = 0; i < 1000; i++)
      buckets.add(panelBucketOf(`permit:2015${String(i).padStart(8, '0')}`));
    expect(buckets.size).toBe(PANEL_BUCKETS);
    expect(panelBucketOf('case:2017-008051CUA')).toBe(panelBucketOf('case:2017-008051CUA'));
  });

  it("puts each project's claims, links, titles and quotes in its bucket", () => {
    const key = 'permit:201912130001';
    const input = testInput({
      items: [
        thingItem(key, 'building', { lots: '0835004' }),
        eventItem(key, 'permit-issued', '2021-08-25', {
          from: [
            'datasf-permits-named#201912130001:issued',
            'datasf-permits-unit-change#201912130001:issued'
          ]
        }),
        eventItem(key, 'authorised', '2023-03-16', {
          support: 'corroborated',
          from: [
            'datasf-permits-named#201912130001:fcd',
            'hcd-apr-table-a2#2023:201912130001:issued'
          ]
        }),
        eventItem(key, 'reported', '2023', { id: `event#${key}:reported:2023` }),
        imageEvent(key, 'work-seen', '2022-07', {
          after: '2022-06',
          site: '0835004',
          from: ['hand-imagery#0835004~8:reading', 'hand-imagery#0835004~7:reading']
        }),
        imageEvent(key, 'pause-stated', '2023-02', {
          site: '0835004',
          from: ['hand-site-documents#0835004~1:document']
        }),
        imagerySite({ site: '0835004', lots: ['0835004'], buildings: [key] })
      ],
      claims: [
        claimOf('hand-imagery', '0835004~8:reading', {
          about: { type: 'lot', id: '0835004' },
          event: 'image-reading',
          values: {
            source: 'google-earth',
            link: 'https://earth.google.com/web/@37.77,-122.42',
            note: 'Cranes and a pit.',
            readBy: 'person',
            role: 'earth'
          }
        }),
        claimOf('hand-imagery', '0835004~7:reading', {
          about: { type: 'lot', id: '0835004' },
          event: 'image-reading',
          values: { source: 'naip', link: 'https://example.org/naip/item', readBy: 'model' }
        }),
        claimOf('hand-site-documents', '0835004~1:document', {
          about: { type: 'lot', id: '0835004' },
          event: 'site-document',
          values: {
            title: 'Lendlease halts construction',
            url: 'https://example.org/halts',
            quote: 'In February, Lendlease halted construction.',
            address: '30 North Van Ness Avenue',
            checkedBy: 'second-reader'
          }
        })
      ]
    });
    const record = buildRecord(input, '2026-12-04');
    const buckets = panelBuckets(input, record);
    expect([...buckets.keys()]).toEqual([panelBucketOf(key)]);
    const bucket = parsePanelBucket(buckets.get(panelBucketOf(key)));
    expect(Object.keys(bucket)).toEqual([key]);
    const [thing] = bucket[key];
    expect(thing.id).toBe(key);
    expect(thing.events).toEqual([
      {
        event: 'permit-issued',
        when: { day: '2021-08-25' },
        support: 'single',
        sources: [
          { name: 'Label of datasf-permits-named' },
          { name: 'Label of datasf-permits-unit-change' }
        ]
      },
      {
        event: 'work-seen',
        when: { month: '2022-07' },
        range: { after: { month: '2022-06' } },
        support: 'single',
        sources: [
          { name: 'Google Earth', link: 'https://earth.google.com/web/@37.77,-122.42' },
          { name: 'NAIP aerial photo', link: 'https://example.org/naip/item' }
        ]
      },
      {
        event: 'pause-stated',
        when: { month: '2023-02' },
        support: 'single',
        sources: [
          {
            name: 'Label of hand-site-documents',
            link: 'https://example.org/halts',
            title: 'Lendlease halts construction',
            quote: 'In February, Lendlease halted construction.'
          }
        ]
      },
      {
        event: 'authorised',
        when: { day: '2023-03-16' },
        support: 'corroborated',
        sources: [{ name: 'Label of datasf-permits-named' }, { name: 'Label of hcd-apr-table-a2' }]
      },
      {
        event: 'reported',
        when: { year: 2023 },
        support: 'single',
        sources: [{ name: 'Label of datasf-permits-newcon' }]
      }
    ]);
    // No reader, checker or note reaches the panel.
    expect(JSON.stringify(bucket)).not.toMatch(/person|model|second-reader|Cranes/);
  });

  it('drops a link that is not http(s), keeping the source', () => {
    const key = 'permit:201912130002';
    const input = testInput({
      items: [
        thingItem(key, 'building', { lots: '0835005' }),
        eventItem(key, 'permit-issued', '2021-08-25'),
        imageEvent(key, 'work-seen', '2022-07', {
          site: '0835005',
          from: ['hand-imagery#0835005~1:reading', 'hand-imagery#0835005~2:reading']
        }),
        imagerySite({ site: '0835005', lots: ['0835005'], buildings: [key] })
      ],
      claims: [
        claimOf('hand-imagery', '0835005~1:reading', {
          about: { type: 'lot', id: '0835005' },
          event: 'image-reading',
          values: { source: 'naip', link: 'javascript:alert(1)' }
        }),
        claimOf('hand-imagery', '0835005~2:reading', {
          about: { type: 'lot', id: '0835005' },
          event: 'image-reading',
          values: { source: 'google-earth', link: 'ftp://example.org/item' }
        })
      ]
    });
    const buckets = panelBuckets(input, buildRecord(input, '2026-12-04'));
    const bucket = parsePanelBucket(buckets.get(panelBucketOf(key)));
    expect(bucket[key][0].events.find((e) => e.event === 'work-seen')!.sources).toEqual([
      { name: 'NAIP aerial photo' },
      { name: 'Google Earth' }
    ]);
  });
});
