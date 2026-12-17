import assert from 'node:assert/strict';
import { test } from 'node:test';
import { maxDuration } from '../app/api/slice/[jobId]/[sliceKey]/route';
import {
  SLICE_DURATION_SECONDS, SLICE_TIMEOUT_MS, FINALIZE_TIMEOUT_MS,
  FINAL_RESULT_PROPAGATION_MS, POLL_TIMEOUT_MS,
} from '../lib/jobs/deadlines';
import mammoth from 'mammoth';
import { parseCV } from '../lib/docx/reader';
import type { RichTextParagraph } from '../lib/types';
import { generateBioBibDocx } from '../lib/docx/writer';
import { mergeSlices } from '../lib/pipeline/converter';
import { SLICE_KEYS } from '../lib/pipeline/slices';
import { buildSectionSummary } from '../lib/section-summary';
import { passChecks } from './pass-checks';
import { renderedCitationCheck, renderedIdentifierChecks, sourceIdentifierChecks } from './source-acceptance';

test('every extracted field contributes to exactly one summary category', () => {
  const result = mergeSlices([]);
  assert.equal(buildSectionSummary(result).populated, 0);
  for (const key of Object.keys(result.sections)) {
    const value = key === 'specialization' ? 'Ecology' :
      key === 'studentInstructionalGroups' ? [{ heading: 'Students', entries: ['Example'] }] : ['Example'];
    const summary = buildSectionSummary({ ...result, sections: { ...result.sections, [key]: value } });
    assert.equal(summary.populated, 1, key);
    assert.equal(summary.sections.reduce((sum, section) => sum + section.count, 0), 1, key);
  }
});

test('older saved results can omit newly introduced categories', () => {
  const result = mergeSlices([]);
  for (const key of ['studentInstructionalGroups', 'otherArticles', 'workInProgress']) {
    Reflect.deleteProperty(result.sections, key);
  }
  result.sections.teaching = ['Teaching'];
  assert.equal(buildSectionSummary(result).populated, 1);
});

test('summary counts teaching, individual mentees, conference papers and abstracts', () => {
  const result = mergeSlices([]);
  result.sections.teaching = ['Course'];
  result.sections.studentInstructionalGroups = [{ heading: 'Advisees', entries: ['A', 'B'] }];
  result.sections.studentInstructionalActivities = ['Committee'];
  result.sections.refereedProceedings = [{ number: 1, type: 'proceedings', citation: 'Paper' }];
  result.sections.abstracts = [{ number: 2, type: 'abstract', citation: 'Conference abstract' }];
  const { sections, populated } = buildSectionSummary(result);
  assert.equal(populated, 2);
  assert.equal(sections.find(item => item.label.includes('Teaching'))?.count, 4);
  assert.equal(sections.find(item => item.label.includes('Other bibliography'))?.count, 2);
});

test('completion requires every expected task on both passes', () => {
  const slices = Object.fromEntries(SLICE_KEYS.map(key => [key, 'done']));
  const status = { state: 'complete', slices };
  assert(passChecks(status)[0].pass);
  assert(!passChecks({ ...status, state: 'failed_partial' })[0].pass);
  for (const state of ['pending', 'failed']) {
    assert(!passChecks({ ...status, slices: { ...slices, meta_and_I: state } })[0].pass);
  }
  delete slices.meta_and_I;
  assert(!passChecks(status)[0].pass);
  assert(!passChecks({ state: 'complete' })[0].pass);
});

test('roundtrip distinguishes extraction from embedded reprocessing', () => {
  const slices = Object.fromEntries(SLICE_KEYS.map(key => [key, 'done']));
  const fresh = { state: 'complete', slices, aiModel: 'On-prem model' };
  const embedded = { ...fresh, aiModel: 'Structured BioBib reprocessing' };
  assert(passChecks(fresh, 'extraction').every(check => check.pass));
  assert(passChecks(embedded, 'snapshot').every(check => check.pass));
  assert(passChecks(embedded, 'extraction').some(check => !check.pass));
  assert(passChecks(fresh, 'snapshot').some(check => !check.pass));
  assert(passChecks({ state: 'complete', slices }, 'extraction').some(check => !check.pass));
});

test('PMIDs cannot be satisfied by a longer identifier or unrelated digits', () => {
  const check = (citation: string) =>
    sourceIdentifierChecks('PMID 12345678', { books: [{ citation }] })[0].pass;
  assert(!check('PMID 123456789'));
  assert(!check('Grant #12345678'));
  assert(check('pmid: 12345678.'));
});

test('DOI matching preserves balanced suffixes while ignoring surrounding punctuation', () => {
  const check = (citation: string) =>
    sourceIdentifierChecks('DOI 10.1234/article(1)', { books: [{ citation }] })[1].pass;
  assert(check('(https://doi.org/10.1234/Article(1)).'));
  assert(!check('10.1234/article(1'));
});

test('a copy outside the rendered bibliography cannot mask a lost identifier', () => {
  const source = 'PMID: 12345678. DOI: 10.1234/example.';
  const document = [source, 'Section III – Bibliography', 'Paper.', 'Conversion Review Summary', source];
  assert.deepEqual(renderedIdentifierChecks(source, document.join('\n')).map(check => check.pass),
    [true, false, false]);
  assert(!renderedIdentifierChecks('', 'No bibliography')[0].pass);
});

test('identifiers in a generated Word bibliography survive in citations and author notes', async () => {
  const result = mergeSlices([]);
  result.sections.peerReviewedJournals = [{
    number: 1, type: 'journal', citation: 'Example paper. DOI: 10.1234/test.',
    contributionNote: 'Senior author. PMID: 12345678',
  }];
  const buffer = await generateBioBibDocx(result);
  const text = (await mammoth.extractRawText({ buffer })).value;
  const checks = renderedIdentifierChecks('PMID 12345678 DOI: 10.1234/test', text);
  assert.deepEqual(checks.filter(check => !check.pass), []);
});

test('formatting a partial source paragraph retains the annotation, typography and one list prefix on both passes', async () => {
  const result = mergeSlices([]);
  const citation = 'Example H2O study (2024). Highlighted in a review. DOI: 10.1234/note';
  result.sections.peerReviewedJournals = [{
    number: 1, type: 'journal', citation, isNewSinceLastReview: true, contributionNote: 'Highlighted in a review. DOI: 10.1234/note',
  }];
  let rich: RichTextParagraph[] = [{
    text: '9. Example H2O study (2024).',
    runs: [{ text: '9. Example H' }, { text: '2', verticalAlign: 'subscript' as const }, { text: 'O study (2024).' }],
  }];
  for (let pass = 0; pass < 2; pass++) {
    const parsed = await parseCV(await generateBioBibDocx(result, rich));
    assert(parsed.rawText.includes(`*1. ${citation}`));
    assert.equal(parsed.rawText.split('10.1234/note').length, 2);
    assert(renderedCitationCheck(result.sections, parsed.rawText).pass);
    rich = parsed.richTextParagraphs ?? [];
    assert(rich.some(p => p.runs.some(r => r.verticalAlign === 'subscript' && r.text === '2')));
  }
});

test('a similar formatted abstract must never replace a different abstract', async () => {
  const result = mergeSlices([]);
  const shared = 'Conference on Molecular Dynamics and Chemical Reactions in California, July 2023.';
  const citation = 'Author A, New results on water. ' + shared;
  result.sections.abstracts = [{ number: 1, type: 'abstract', citation }];
  const prefix = 'Author B, New results on H';
  const buffer = await generateBioBibDocx(result, [{
    text: prefix + '2O. ' + shared,
    runs: [{ text: prefix }, { text: '2', verticalAlign: 'subscript' }, { text: 'O. ' + shared }],
  }]);
  const text = (await mammoth.extractRawText({ buffer })).value;
  assert(text.includes(citation));
  assert(!text.includes('Author B'));
});

test('the Word gate rejects duplicated numbering, reused paragraphs and shortened titles', () => {
  const entry = { number: 1, citation: 'Full thesis title' };
  const check = (line: string, copies = 1) => renderedCitationCheck(
    { theses: Array(copies).fill(entry) }, 'Section III – Bibliography\n' + line,
  ).pass;
  assert(check('*1. Full thesis title'));
  assert(!check('*1. *1. Full thesis title'));
  assert(!check('1. Full thesis title', 2));
  assert(!check('1. thesis title'));
});

test('polling allows time for the full deployed worker, finalization and storage propagation', () => {
  assert.equal(maxDuration, SLICE_DURATION_SECONDS);
  assert(SLICE_TIMEOUT_MS > maxDuration * 1000);
  assert(POLL_TIMEOUT_MS > SLICE_TIMEOUT_MS + FINALIZE_TIMEOUT_MS + FINAL_RESULT_PROPAGATION_MS);
});
