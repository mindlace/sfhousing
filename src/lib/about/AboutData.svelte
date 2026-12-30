<!--
  About, part 3: data and licences. The dataset version, the manifest's sources (a family of
  them, such as the Census releases, as one row: sourceRows), every notice
  and the software credits. The Overture
  notice is built from the manifest's `overture:*` sources (overtureNotice). Without a manifest
  it shows the version alone and the fixed notices. Headings at `level` and `level + 1`; colours
  only from --about-muted and --about-line, which the container sets (docs/dev/about.md).
-->
<script lang="ts">
  import { REPO_URL } from '$lib/config';
  import {
    CITED_REPORTS,
    FRONT_CREDITS,
    IMAGERY_CREDITS,
    SOFTWARE,
    isoDate,
    withReports
  } from '$lib/attribution';
  import type { ManifestSources } from '$lib/data/manifest';
  import { ABOUT_ID, PART_HEADING } from './copy';
  import { LICENCE_LINK, carsNotice, listJoin, overtureNotice, sourceRows } from './credits';

  let {
    level,
    datasetVersion,
    manifest
  }: {
    level: 2 | 3;
    datasetVersion: string;
    manifest: ManifestSources | null;
  } = $props();

  const sub = $derived(`h${level + 1}`);
  const hasScenario = $derived(!!manifest?.scenarios?.fzp);
  const hasPolicy = $derived(!!manifest?.scenarios?.fzp?.policy);
  /** With car data, the car sources the dataset has (carsNotice); null for none. */
  const cars = $derived(manifest?.scenarios?.fzp?.cars ? carsNotice(manifest.sources) : null);
  /** One row per source, or per family of them (the Census, the DMV, a GTFS operator's years). */
  const rows = $derived(sourceRows(manifest?.sources ?? []));
  /** The cited reports whose URL the sources table does not already show. */
  const reports = $derived(
    withReports(
      rows.map((r) => ({ label: r.label, url: r.url })),
      CITED_REPORTS
    ).slice(rows.length)
  );
  const hasTransit = $derived(manifest?.sources.some((s) => s.id.startsWith('gtfs-')) ?? false);
  // "from A and B under the ODbL, C under X and D under CC BY 4.0": each clause's words before
  // its licence, joined as a list; none gives "under the ODbL" alone.
  const clauses = $derived(
    overtureNotice(manifest?.sources ?? []).map((c, i, all) => ({
      license: c.license,
      lead: `${i === 0 ? 'from ' : i === all.length - 1 ? ' and ' : ', '}${listJoin(c.names)} under `
    }))
  );
</script>

{#snippet licence(id: string)}{#if LICENCE_LINK[id]}<a
      class="underline"
      href={LICENCE_LINK[id].url}
      rel="noopener noreferrer"
    >
      {LICENCE_LINK[id].text}
    </a>{:else}{id}{/if}{/snippet}

<section id={ABOUT_ID.data}>
  <svelte:element this={`h${level}`} class="text-lg font-semibold">
    {PART_HEADING.data}
  </svelte:element>

  {#if manifest}
    <p class="mt-3">
      Dataset version <code>{manifest.datasetVersion}</code>, built {isoDate(manifest.builtAt)}.
    </p>
    <svelte:element this={sub} class="mt-4 font-semibold">Sources</svelte:element>
    <div class="mt-2 overflow-x-auto">
      <table class="w-full text-left">
        <caption class="sr-only">Data sources for this dataset version</caption>
        <thead>
          <tr class="border-b border-(--about-line)">
            <th scope="col" class="pr-4 pb-1">Source</th>
            <th scope="col" class="pr-4 pb-1">Licence</th>
            <th scope="col" class="pb-1">Retrieved</th>
          </tr>
        </thead>
        <tbody>
          {#each rows as source (source.key)}
            <tr>
              <td class="pr-4">
                <a
                  class="inline-flex min-h-6 items-center underline"
                  href={source.url}
                  rel="noopener noreferrer"
                >
                  {source.label}
                </a>
              </td>
              <td class="pr-4">{source.license}</td>
              <td class="whitespace-nowrap text-(--about-muted)">{isoDate(source.retrievedAt)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {:else}
    <p class="mt-3">Dataset version <code>{datasetVersion}</code>.</p>
    <p class="mt-3">Source list unavailable for this dataset version.</p>
  {/if}

  {#if reports.length > 0}
    <svelte:element this={sub} class="mt-4 font-semibold">Reports</svelte:element>
    <ul class="mt-2 list-disc space-y-1 pl-5">
      {#each reports as r (r.url)}
        <li>
          <a
            class="inline-flex min-h-6 items-center underline"
            href={r.url}
            rel="noopener noreferrer"
          >
            {r.label}
          </a>
        </li>
      {/each}
    </ul>
  {/if}

  <svelte:element this={sub} class="mt-4 font-semibold">Licences and notices</svelte:element>
  <ul class="mt-2 list-disc space-y-2 pl-5">
    <li>
      Map data © <a
        class="underline"
        href="https://www.openstreetmap.org/copyright"
        rel="noopener noreferrer"
      >
        OpenStreetMap contributors
      </a>, available under the Open Database License (ODbL).
    </li>
    <li>
      Buildings and bridges © Overture Maps Foundation, {#each clauses as c (c.license)}{c.lead}{@render licence(
          c.license
        )}{:else}under {@render licence('ODbL-1.0')}{/each}.
    </li>
    <li>Basemap by Protomaps (protomaps.com): BSD-3-Clause code, ODbL data.</li>
    <li>
      Building outlines from
      <a class="underline" href="https://data.sfgov.org/d/ynuv-fyni" rel="noopener noreferrer">
        DataSF Building Footprints
      </a>
      (datasf.org), placed by the 2023 USGS LiDAR; Overture Maps where the City has none or the City's
      is out of date.
    </li>
    <li>
      Parcels, land use and neighborhoods from DataSF (datasf.org), Public Domain Dedication and
      License (PDDL) / public domain.
    </li>
    {#if hasScenario}
      <li>
        Housing project records (building permits, Planning applications, approvals and completions,
        the development pipeline), the assessor's secured roll, the City Lands inventory of
        city-owned land and the Family Zoning Plan height districts from DataSF, under PDDL, CC0 or
        public domain. The simulation's comparison estimates are cited from SF Planning and the SF
        Controller's Office.
      </li>
    {/if}
    {#if hasTransit}
      <li>
        Transit stops and schedules from SFMTA Muni, BART and Caltrain GTFS feeds. These are facts,
        credited as a courtesy; vehicle capacities are agency planning figures.
      </li>
    {/if}
    {#if hasPolicy}
      <li>
        Street centerlines and historic resource status from DataSF, under PDDL. SB 79 exemption
        parcel tables from San Francisco Board of Supervisors File No. 260132 (Ordinance No.
        082-26), SF public record (Board File 260132). Zoning rules follow California Government
        Code §§65912.155–65912.162 (SB 79, 2025) and San Francisco Planning Code §207.11.
      </li>
    {/if}
    {#if cars}
      <li>{cars}</li>
    {/if}
    {#each IMAGERY_CREDITS as credit (credit.url)}
      <li>
        <a class="underline" href={credit.url} rel="noopener noreferrer">{credit.text}</a>.
      </li>
    {/each}
    {#each FRONT_CREDITS as credit (credit.url)}
      <li>
        <a class="underline" href={credit.url} rel="noopener noreferrer">{credit.text}</a>. House
        fronts are typical of their kind: some are read from photos, most are estimated.
      </li>
    {/each}
    <li>
      Derived data files under <code>/data/</code> that incorporate OpenStreetMap or Overture data are
      made available under the ODbL 1.0.
    </li>
  </ul>

  <svelte:element this={sub} class="mt-4 font-semibold">Software</svelte:element>
  <ul class="mt-2 list-disc space-y-1 pl-5">
    {#each SOFTWARE as sw (sw.name)}
      <li>
        <a class="underline" href={sw.url} rel="noopener noreferrer">{sw.name}</a>, {sw.license}
      </li>
    {/each}
  </ul>
  <p class="mt-3">
    This project's <a class="underline" href={REPO_URL}>code</a> is
    <a class="underline" href="{REPO_URL}/blob/main/LICENSE">MIT licensed</a>.
  </p>
</section>
