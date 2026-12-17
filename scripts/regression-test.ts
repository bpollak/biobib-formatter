/**
 * Regression test for the BioBib Formatter async pipeline.
 *
 * Mirrors the browser flow:
 *   1. Upload the .docx CV directly to Vercel Blob via server-side put()
 *      (requires BLOB_READ_WRITE_TOKEN).
 *   2. POST { blobUrl, fileName } to /api/upload → expect { jobId } in <5s.
 *   3. Poll /api/status/<jobId> every 3s until terminal or the shared job deadline.
 *   4. Download /api/download/<jobId> and verify the .docx zip signature.
 *
 * Usage:
 *   BLOB_READ_WRITE_TOKEN=... npm run test:regression -- path/to/cv.docx
 *   BLOB_READ_WRITE_TOKEN=... npm run test:regression -- path/to/cv.docx --roundtrip
 *   BLOB_READ_WRITE_TOKEN=... npm run test:regression -- path/to/cv.docx \
 *     --roundtrip --profile continetti --review-period-start 2020-01-01
 *   BIOBIB_URL=https://biobib-formatter.vercel.app BLOB_READ_WRITE_TOKEN=... \
 *     npm run test:regression -- path/to/cv.docx
 *
 * Exit code 0 = pass, 1 = fail.
 */

import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { put } from '@vercel/blob';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { passChecks } from './pass-checks';
import { POLL_TIMEOUT_MS } from '../lib/jobs/deadlines';
import type { SliceKey } from '../lib/pipeline/slices';
import { renderedCitationCheck, renderedIdentifierChecks, sourceIdentifierChecks } from './source-acceptance';
import { inspectTableValues } from './docx-table-checks';
import { MAX_FILE_SIZE_BYTES } from '../lib/constants';
import {
  normalizeRecordForComparison,
  normalizeServiceRecordForComparison,
} from '../lib/text-utils';
import {
  evaluateRegressionProfile,
  isRegressionProfileName,
} from './regression-profiles';
import type { RegressionProfileName } from './regression-profiles';

interface Check {
  name: string;
  pass: boolean;
  detail?: string;
}

const checks: Check[] = [];
const record = (name: string, pass: boolean, detail?: string) => {
  checks.push({ name, pass, detail });
  const icon = pass ? 'PASS' : 'FAIL';
  console.log(`[${icon}] ${name}${detail ? ` — ${detail}` : ''}`);
};

const POLL_INTERVAL_MS = 3000;

type SliceState = 'pending' | 'done' | 'failed';

interface StatusResponse {
  state: 'pending' | 'merging' | 'complete' | 'failed' | 'failed_partial';
  slices: Record<SliceKey, SliceState>;
  result?: {
    sections?: Record<string, unknown[]>;
    gaps?: unknown[];
    reviewNotes?: unknown[];
    metadata?: Record<string, unknown>;
  };
  error?: string;
  startedAt: number;
  aiModel?: string;
}

interface PipelineRun {
  jobId: string;
  status: StatusResponse;
  output: Buffer;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (!options) {
    console.error(
      'Usage: npm run test:regression -- <path-to-cv.docx> [--roundtrip] ' +
      '[--profile continetti|nieh] [--review-period-start YYYY-MM-DD]',
    );
    process.exit(2);
  }
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    console.error('BLOB_READ_WRITE_TOKEN must be set (pull from Vercel: `vercel env pull`).');
    process.exit(2);
  }

  const { roundtrip, profile, reviewPeriodStart } = options;
  const absPath = resolve(options.cvPath);
  const baseUrl = (process.env.BIOBIB_URL || 'http://localhost:3000').replace(/\/$/, '');
  console.log(`Target: ${baseUrl}`);
  console.log(`CV:     ${absPath}\n`);
  if (profile) console.log(`Profile: ${profile}`);
  if (reviewPeriodStart) console.log(`Review period start: ${reviewPeriodStart}\n`);

  // 1. File checks
  const info = await stat(absPath);
  const sizeMb = info.size / 1024 / 1024;
  const validFile = absPath.toLowerCase().endsWith('.docx') && info.isFile();
  record('CV file exists and is .docx', validFile, `${sizeMb.toFixed(2)} MB`);
  record(`CV under app size limit (${MAX_FILE_SIZE_BYTES / 1024 / 1024} MB)`, info.size <= MAX_FILE_SIZE_BYTES);
  if (!validFile || info.size > MAX_FILE_SIZE_BYTES) return finish();

  const fileBytes = await readFile(absPath);
  const sourceText = (await mammoth.extractRawText({ buffer: fileBytes })).value;
  const run = { baseUrl, sourceText, profile, reviewPeriodStart, roundtrip };
  const firstPass = await runPipelinePass(fileBytes, basename(absPath), run, 'First pass');
  if (roundtrip && firstPass) {
    await runRoundtripVerification(absPath, run, firstPass);
  }
  finish();
}

interface RunOptions {
  baseUrl: string;
  sourceText: string;
  profile?: RegressionProfileName;
  reviewPeriodStart?: string;
  roundtrip: boolean;
}

async function runRoundtripVerification(
  sourcePath: string,
  run: RunOptions,
  firstPass: PipelineRun,
): Promise<void> {
  const { baseUrl } = run;
  console.log('\nRoundtrip verification: submitting the generated DOCX again...');
  const sourceStem = basename(sourcePath, extname(sourcePath));
  const artifactDir = await mkdtemp(join(tmpdir(), 'biobib-roundtrip-'));
  const firstOutputPath = join(artifactDir, `${sourceStem}-first-pass.docx`);
  await writeFile(firstOutputPath, firstPass.output);

  const secondPass = await runPipelinePass(
    firstPass.output,
    `${sourceStem}-first-pass.docx`,
    run,
    'Second pass',
  );
  if (!secondPass) return;

  const secondOutputPath = join(artifactDir, `${sourceStem}-second-pass.docx`);
  await writeFile(secondOutputPath, secondPass.output);

  const firstSections = firstPass.status.result?.sections ?? {};
  const secondSections = secondPass.status.result?.sections ?? {};
  const firstDuplicates = duplicateInventory(firstSections);
  const secondDuplicates = duplicateInventory(secondSections);
  const firstCounts = sectionCounts(firstSections);
  const secondCounts = sectionCounts(secondSections);
  const firstResult = firstPass.status.result;
  const secondResult = secondPass.status.result;
  record(
    'First pass has no high-confidence cross-section or publication duplicates',
    firstDuplicates.length === 0,
    firstDuplicates.join(' | '),
  );
  record(
    'Second pass has no high-confidence cross-section or publication duplicates',
    secondDuplicates.length === 0,
    secondDuplicates.join(' | '),
  );
  record(
    'Second pass does not introduce new exact duplicate keys',
    secondDuplicates.every(item => firstDuplicates.includes(item)),
    `${firstDuplicates.length} first-pass; ${secondDuplicates.length} second-pass`,
  );
  record(
    'Second pass preserves every structured BioBib section exactly',
    stableStringify(firstResult?.sections) === stableStringify(secondResult?.sections),
  );
  record(
    'Second pass preserves the manual-completion gap array exactly',
    stableStringify(firstResult?.gaps) === stableStringify(secondResult?.gaps),
  );
  record(
    'Second pass preserves placement and duplication review notes exactly',
    stableStringify(firstResult?.reviewNotes ?? []) === stableStringify(secondResult?.reviewNotes ?? []),
  );
  record(
    'Second pass retains stable identity and bibliography counts',
    secondCounts.employment === firstCounts.employment &&
      secondCounts.education === firstCounts.education &&
      countWithinTolerance(secondCounts.peerReviewedJournals, firstCounts.peerReviewedJournals, 0.02) &&
      countWithinTolerance(secondCounts.otherPublications, firstCounts.otherPublications, 0.1),
    `employment ${firstCounts.employment}→${secondCounts.employment}; education ${firstCounts.education}→${secondCounts.education}; journals ${firstCounts.peerReviewedJournals}→${secondCounts.peerReviewedJournals}; other publications ${firstCounts.otherPublications}→${secondCounts.otherPublications}`,
  );
  record(
    'Second pass retains Section II content within 10%',
    countWithinTolerance(secondCounts.sectionII, firstCounts.sectionII, 0.1),
    `${firstCounts.sectionII}→${secondCounts.sectionII}`,
  );

  const reportPath = join(artifactDir, `${sourceStem}-roundtrip-report.json`);
  await writeFile(reportPath, JSON.stringify({
    generatedAt: new Date().toISOString(),
    sourcePath,
    baseUrl,
    firstPass: {
      jobId: firstPass.jobId,
      state: firstPass.status.state,
      counts: firstCounts,
      duplicates: firstDuplicates,
      outputPath: firstOutputPath,
    },
    secondPass: {
      jobId: secondPass.jobId,
      state: secondPass.status.state,
      counts: secondCounts,
      duplicates: secondDuplicates,
      outputPath: secondOutputPath,
    },
    checks,
  }, null, 2));
  record('Roundtrip artifacts and comparison report written', true, artifactDir);
}

function recordProfileChecks(
  profile: RegressionProfileName,
  sections: Record<string, unknown[]>,
  metadata: Record<string, unknown> | undefined,
  label: string,
): void {
  console.log(`\n${label} semantic acceptance profile: ${profile}`);
  for (const check of evaluateRegressionProfile(profile, sections, metadata)) {
    record(`${label}: ${check.name}`, check.pass, check.detail);
  }
}

function parseArguments(args: string[]): {
  cvPath: string;
  roundtrip: boolean;
  profile?: RegressionProfileName;
  reviewPeriodStart?: string;
} | null {
  let cvPath = '';
  let profile: RegressionProfileName | undefined;
  let reviewPeriodStart: string | undefined;
  let roundtrip = false;

  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (value === '--roundtrip') {
      roundtrip = true;
      continue;
    }
    if (value === '--profile') {
      const candidate = args[index + 1];
      if (!candidate || !isRegressionProfileName(candidate)) return null;
      profile = candidate;
      index += 1;
      continue;
    }
    if (value === '--review-period-start') {
      const candidate = args[index + 1];
      if (!candidate || !isValidDate(candidate)) return null;
      reviewPeriodStart = candidate;
      index += 1;
      continue;
    }
    if (value.startsWith('--') || cvPath) return null;
    cvPath = value;
  }

  return cvPath ? { cvPath, roundtrip, profile, reviewPeriodStart } : null;
}

function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function countWithinTolerance(actual: number, expected: number, tolerance: number): boolean {
  if (expected === 0) return actual === 0;
  return Math.abs(actual - expected) / expected <= tolerance;
}

function stableStringify(value: unknown): string {
  return JSON.stringify(sortObjectKeys(value));
}

function sortObjectKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortObjectKeys);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, sortObjectKeys(item)]),
  );
}

async function runPipelinePass(
  fileBytes: Buffer,
  fileName: string,
  run: RunOptions,
  label: 'First pass' | 'Second pass',
): Promise<PipelineRun | null> {
  const { baseUrl, profile, reviewPeriodStart, sourceText } = run;
  const first = label === 'First pass';
  let blobUrl: string;
  try {
    const blob = await put(fileName, fileBytes, {
      access: 'public',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      addRandomSuffix: true,
    });
    blobUrl = blob.url;
    record(`${label}: uploaded DOCX`, true);
  } catch (error) {
    record(`${label}: uploaded DOCX`, false, (error as Error).message);
    return null;
  }

  const uploadStartedAt = Date.now();
  const uploadResponse = await fetch(`${baseUrl}/api/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // The second pass must recover the date from the document on its own.
    body: JSON.stringify({ blobUrl, fileName, ...(first && reviewPeriodStart ? { reviewPeriodStart } : {}) }),
  });
  const uploadSeconds = (Date.now() - uploadStartedAt) / 1000;
  record(`${label}: upload dispatcher reached`, uploadResponse.ok, `status ${uploadResponse.status}`);
  record(`${label}: upload dispatcher remains fast`, uploadSeconds < 5, `${uploadSeconds.toFixed(2)}s`);

  const uploadBody = (await uploadResponse.json()) as { jobId?: string; error?: string };
  if (!uploadResponse.ok || !uploadBody.jobId) {
    record(`${label}: response has jobId`, false, uploadBody.error ?? '(no error field)');
    return null;
  }
  const jobId = uploadBody.jobId;
  record(`${label}: response has jobId`, true, jobId);

  const status = await pollForTerminalStatus(baseUrl, jobId, label);
  if (!status) return null;
  record(
    `${label}: job completed without total failure`,
    status.state !== 'failed',
    status.state === 'failed' ? status.error ?? '(no error message)' : status.state,
  );
  if (status.state === 'failed') return null;
  const mode = first ? 'extraction' : 'snapshot';
  for (const check of passChecks(status, run.roundtrip ? mode : undefined)) {
    record(`${label}: ${check.name}`, check.pass, check.detail);
  }
  if (status.state !== 'complete') return null;
  const result = status.result;
  record(`${label}: response has result.sections`, !!result?.sections);
  record(`${label}: response has result.gaps array`, Array.isArray(result?.gaps));
  if (!result?.sections) return null;
  recordSectionPresence(result.sections, label);
  if (profile) recordProfileChecks(profile, result.sections, result.metadata, label);
  for (const check of sourceIdentifierChecks(sourceText, result.sections, profile)) {
    record(`${label}: ${check.name}`, check.pass, check.detail);
  }
  if (reviewPeriodStart) {
    record(`${label}: structured result retains the exact review-period start date`,
      result.metadata?.reviewPeriodStart === reviewPeriodStart,
      String(result.metadata?.reviewPeriodStart ?? 'missing'));
  }

  const download = await fetch(`${baseUrl}/api/download/${jobId}`);
  record(`${label}: download endpoint returns 2xx`, download.ok, `status ${download.status}`);
  if (!download.ok) return null;

  const output = Buffer.from(await download.arrayBuffer());
  const isDocx = output.slice(0, 2).toString('hex') === '504b';
  record(`${label}: downloaded file is a valid DOCX`, isDocx, `${output.length} bytes`);
  if (!isDocx) return null;
  await recordDocxChecks(output, label, run, result.sections);
  return { jobId, status, output };
}

async function pollForTerminalStatus(
  baseUrl: string,
  jobId: string,
  label: string,
): Promise<StatusResponse | null> {
  const startedAt = Date.now();
  let lastStatus: StatusResponse | null = null;
  const printedTransitions = new Set<string>();

  while (Date.now() - startedAt < POLL_TIMEOUT_MS) {
    await sleep(POLL_INTERVAL_MS);
    const response = await fetch(`${baseUrl}/api/status/${jobId}`, { cache: 'no-store' });
    if (!response.ok) {
      record(`${label}: status endpoint reachable`, false, `status ${response.status}`);
      return null;
    }
    const status = (await response.json()) as StatusResponse;
    lastStatus = status;
    for (const [slice, state] of Object.entries(status.slices ?? {})) {
      const transition = `${slice}:${state}`;
      if (state !== 'pending' && !printedTransitions.has(transition)) {
        printedTransitions.add(transition);
        const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
        console.log(`       [${elapsed}s] ${label} slice "${slice}" → ${state}`);
      }
    }
    if (status.state !== 'pending' && status.state !== 'merging') break;
  }

  if (!lastStatus) {
    record(`${label}: reached terminal status`, false, 'no status received');
    return null;
  }
  record(
    `${label}: reached terminal status`,
    lastStatus.state !== 'pending' && lastStatus.state !== 'merging',
    `state=${lastStatus.state} in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
  );
  return lastStatus;
}

function recordSectionPresence(sections: Record<string, unknown[]>, label: string): void {
  const counts = sectionCounts(sections);
  record(`${label}: employment entries extracted`, counts.employment > 0, `${counts.employment} entries`);
  record(`${label}: education entries extracted`, counts.education > 0, `${counts.education} entries`);
  record(`${label}: peer-reviewed publications extracted`, counts.peerReviewedJournals > 0, `${counts.peerReviewedJournals} entries`);
  record(`${label}: Section II content extracted`, counts.sectionII > 0, `${counts.sectionII} entries`);
  record(`${label}: Section III non-journal publications extracted`, counts.otherPublications > 0, `${counts.otherPublications} entries`);
}

async function recordDocxChecks(
  buffer: Buffer, label: string, run: RunOptions, sections: Record<string, unknown[]>,
): Promise<void> {
  const outputText = await docxText(buffer);
  const citationCheck = renderedCitationCheck(sections, outputText);
  for (const check of [citationCheck, ...renderedIdentifierChecks(run.sourceText, outputText)]) {
    record(`${label} DOCX: ${check.name}`, check.pass, check.detail);
  }
  if (run.reviewPeriodStart) {
    record(`${label}: DOCX displays the exact review-period start date`,
      outputText.includes(`New since last review date: ${run.reviewPeriodStart}`));
  }
  record(`${label}: DOCX does not expose source-number metadata`, !/\bsource\s+no\.?\b/i.test(outputText));
  record(`${label}: DOCX does not expose BioBib section metadata`, !/\bBioBib section:/i.test(outputText));
  record(`${label}: DOCX does not expose review-material metadata`, !/\breview material:/i.test(outputText));
  record(`${label}: DOCX does not render duplicate article labels`, !/\bARTICLE\s+ARTICLE\b/i.test(outputText));
  await recordTableValues(buffer, `${label}: DOCX`);
}

async function recordTableValues(buffer: Buffer, label: string): Promise<void> {
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file('word/document.xml')?.async('string') ?? '';
  const result = inspectTableValues(xml);
  record(`${label} table cells contain source values or explicit review text`, result.pass,
    `${result.cells} data cells checked; ${result.blanks} unexplained blanks`);
}

function sectionCounts(sections: Record<string, unknown[]>): Record<string, number> & {
  employment: number;
  education: number;
  peerReviewedJournals: number;
  sectionII: number;
  otherPublications: number;
} {
  const count = (key: string) => Array.isArray(sections[key]) ? sections[key].length : 0;
  const counts: Record<string, number> = {};
  for (const [key, value] of Object.entries(sections)) {
    if (Array.isArray(value)) counts[key] = value.length;
  }
  return {
    ...counts,
    employment: count('employment'),
    education: count('education'),
    peerReviewedJournals: count('peerReviewedJournals'),
    sectionII: [
      'universityService', 'publicService', 'professionalActivities', 'memberships',
      'awards', 'teaching', 'studentInstructionalActivities', 'studentInstructionalGroups',
      'grants', 'externalProfessionalActivities', 'consulting', 'reviewerActivities',
      'presentations', 'invitedPresentations', 'diversityContributions', 'outreach',
      'clinicalActivities', 'otherActivities', 'externalReviews',
    ].reduce((total, key) => total + count(key), 0),
    otherPublications: [
      'reviewAndInvited', 'books', 'chapters', 'refereedProceedings', 'otherArticles',
      'otherProceedings', 'abstracts', 'popularWorks', 'additionalProducts', 'theses',
      'patents', 'workInProgress',
    ].reduce((total, key) => total + count(key), 0),
  };
}

function duplicateInventory(sections: Record<string, unknown[]>): string[] {
  const duplicates = new Set<string>();
  const serviceKeys = new Set(
    asRecords(sections.universityService).map(item =>
      normalizeServiceRecordForComparison(
        stringField(item, 'description'),
        stringField(item, 'dates'),
      ),
    ),
  );
  for (const item of [
    ...asStrings(sections.professionalActivities),
    ...asStrings(sections.externalProfessionalActivities),
  ]) {
    const key = normalizeServiceRecordForComparison(item);
    if (key && serviceKeys.has(key)) duplicates.add(`service/external:${key}`);
  }

  const publicationSections = [
    'peerReviewedJournals', 'reviewAndInvited', 'books', 'chapters',
    'refereedProceedings', 'otherArticles', 'otherProceedings', 'abstracts',
    'popularWorks', 'additionalProducts', 'theses', 'patents',
  ];
  for (const section of publicationSections) {
    addRepeatedPublicationKeys(section, sections[section], duplicates);
  }
  addRepeatedPublicationKeys('workInProgress', sections.workInProgress, duplicates);
  addRepeatedStringKeys(
    'external-professional-activities',
    [
      ...asStrings(sections.professionalActivities),
      ...asStrings(sections.externalProfessionalActivities),
    ],
    duplicates,
  );
  return [...duplicates].sort();
}

function addRepeatedPublicationKeys(
  section: string,
  value: unknown,
  duplicates: Set<string>,
): void {
  const seen = new Set<string>();
  for (const item of asRecords(value)) {
    const key = publicationKey(stringField(item, 'citation'));
    if (!key) continue;
    if (seen.has(key)) duplicates.add(`${section}:${key}`);
    seen.add(key);
  }
}

function addRepeatedStringKeys(
  section: string,
  values: string[],
  duplicates: Set<string>,
): void {
  const seen = new Set<string>();
  for (const value of values) {
    const key = normalizeRecordForComparison(value);
    if (!key) continue;
    if (seen.has(key)) duplicates.add(`${section}:${key}`);
    seen.add(key);
  }
}

function publicationKey(value: string): string {
  return normalizeRecordForComparison(
    value.replace(
      /(?:\s+)\*{1,2}\s*(?:co[- ]author|co[- ]corresponding author|corresponding author|senior author)[^.]*\.?$/i,
      '',
    ),
  );
}

function asRecords(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> =>
      typeof item === 'object' && item !== null && !Array.isArray(item),
    )
    : [];
}

function asStrings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function stringField(value: Record<string, unknown>, key: string): string {
  return typeof value[key] === 'string' ? value[key] : '';
}

function finish() {
  const failed = checks.filter(c => !c.pass);
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed.`);
  if (failed.length) {
    console.log('\nFailures:');
    for (const c of failed) console.log(`  - ${c.name}${c.detail ? ` (${c.detail})` : ''}`);
    process.exit(1);
  }
  process.exit(0);
}

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function docxText(buffer: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const documentXml = await zip.file('word/document.xml')?.async('string');
  if (!documentXml) throw new Error('word/document.xml missing from generated DOCX');

  return documentXml
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/\s+\n/g, '\n')
    .trim();
}

main().catch(err => {
  console.error('Unexpected error:', err);
  process.exit(1);
});
