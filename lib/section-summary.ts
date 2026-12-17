import type { BioBibSections, ConversionResult } from './types';

/** Count extracted records, before Word-specific grouping and formatting. */
export function buildSectionSummary(result: ConversionResult) {
  const s = result.sections;
  // Older saved jobs may predate some categories. Count only fields present.
  function count(...keys: (keyof BioBibSections)[]) {
    return keys.reduce((total, key) => {
      const value = s[key];
      if (key === 'studentInstructionalGroups') {
        return total + (s.studentInstructionalGroups ?? []).reduce((sum, group) => sum + group.entries.length, 0);
      }
      if (typeof value === 'string') return total + (value.trim() ? 1 : 0);
      return total + (value?.length ?? 0);
    }, 0);
  }

  const sections = [
    { label: 'I. Employment history', count: count('employment') },
    { label: 'I. Education', count: count('education') },
    { label: 'I. Specialization', count: count('specialization') },
    { label: 'II. University and public service', count: count('universityService', 'publicService') },
    { label: 'II. Memberships', count: count('memberships') },
    { label: 'II. Honors and awards', count: count('awards') },
    { label: 'II. Contracts and grants', count: count('grants') },
    {
      label: 'II. External professional activities',
      count: count(
        'professionalActivities', 'externalProfessionalActivities', 'consulting',
        'reviewerActivities', 'presentations', 'invitedPresentations',
      ),
    },
    { label: 'II. Diversity contributions', count: count('diversityContributions') },
    { label: 'II. Other activities', count: count('outreach', 'clinicalActivities', 'otherActivities') },
    {
      label: 'II. Teaching and mentoring',
      count: count('teaching', 'studentInstructionalActivities', 'studentInstructionalGroups'),
    },
    { label: 'II. External reviews', count: count('externalReviews') },
    { label: 'III. Refereed journal articles', count: count('peerReviewedJournals') },
    {
      label: 'III. Other bibliography entries',
      count: count(
        'reviewAndInvited', 'books', 'chapters', 'refereedProceedings', 'otherArticles',
        'otherProceedings', 'abstracts', 'popularWorks', 'additionalProducts', 'theses',
        'patents', 'workInProgress',
      ),
    },
  ];
  const gaps = {
    required: result.gaps.filter(g => g.severity === 'required').length,
    recommended: result.gaps.filter(g => g.severity === 'recommended').length,
    optional: result.gaps.filter(g => g.severity === 'optional').length,
  };
  return {
    sections,
    populated: sections.filter(section => section.count > 0).length,
    gaps,
    reviewNotes: result.reviewNotes?.length ?? 0,
  };
}
