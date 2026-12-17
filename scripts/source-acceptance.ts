import type { ProfileCheck } from './regression-profiles';

/** Independent identifier checks do not rely on the pipeline's record segmentation. */
export function sourceIdentifierChecks(source: string, sections: Record<string, unknown>, profile?: string): { name: string; pass: boolean; detail: string }[] {
  const citations = Object.values(sections).filter(Array.isArray).flatMap(items => items.flatMap(item =>
    item && typeof item === 'object' && 'citation' in item && typeof item.citation === 'string'
      ? [[item.citation, 'contributionNote' in item && typeof item.contributionNote === 'string' ? item.contributionNote : ''].filter(Boolean).join(' ')] : []));
  const output = citations.join('\n');
  const checks = identifierChecks(source, output);
  if (profile === 'nieh') {
    // This acceptance CV's numbered conference bibliography is the documented
    // abstract set. Verify every source citation independently of the parser,
    // rather than treating a matching total or a cloud response as ground truth.
    const block = source.match(/conference\s+presentations\s*\n([\s\S]*?)(?=\n\s*technical service to organizations)/i)?.[1];
    const expected = (block ?? '').split(/\n\s*\n/).map(value => value.trim()).filter(value => /^\(?\d+[.)]\s*/.test(value));
    const normalizeCitation = (value: string) => value.replace(/^\(?\d+[.)]\s*/, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const abstracts = (Array.isArray(sections.abstracts) ? sections.abstracts : []).map(item =>
      item && typeof item === 'object' && 'citation' in item ? normalizeCitation(String(item.citation)) : '');
    const used = new Set<number>();
    let retained = 0;
    for (const citation of expected) {
      const index = abstracts.findIndex((output, index) => !used.has(index) && output.includes(normalizeCitation(citation)));
      if (index !== -1) { used.add(index); retained++; }
    }
    checks.push({ name: 'Every numbered source conference citation survives as a separate abstract', pass: expected.length > 0 && retained === expected.length, detail: `${retained}/${expected.length} source citations retained` });
  }
  return checks;
}

function identifiers(text: string) {
  const pmids = new Set([...text.matchAll(/\bPMID\s*:?\s*(\d{7,9})\b/gi)].map(match => match[1]));
  const dois = new Set([...text.matchAll(/\b10\.\d{4,9}\/[^\s<>"]+/gi)].map(match => {
    let doi = match[0].toLowerCase().replace(/[.,;:]+$/, '');
    // Keep balanced parentheses that belong to the DOI suffix.
    let extra = doi.split(')').length - doi.split('(').length;
    while (extra-- > 0 && doi.endsWith(')')) doi = doi.slice(0, -1);
    return doi;
  }));
  return { pmids, dois };
}

function identifierChecks(source: string, output: string) {
  const expected = identifiers(source);
  const actual = identifiers(output);
  function check(name: string, required: Set<string>, found: Set<string>) {
    const missing = [...required].filter(id => !found.has(id));
    return {
      name: `All source ${name} identifiers survive in the bibliography`,
      pass: missing.length === 0,
      detail: `${required.size - missing.length}/${required.size}; missing: ${missing.join(', ') || 'none'}`,
    };
  }
  return [check('PMID', expected.pmids, actual.pmids), check('DOI', expected.dois, actual.dois)];
}

function bibliographyText(documentText: string) {
  return documentText.split(/^Section III [–-] Bibliography\s*$/im)[1]
    ?.split(/^(?:Document link:|Conversion Review Summary\s*$)/im)[0] ?? '';
}

/** Count only identifiers visible in Section III, never copies in review notes. */
export function renderedIdentifierChecks(source: string, documentText: string): ProfileCheck[] {
  const bibliography = bibliographyText(documentText);
  return [
    { name: 'Section III bibliography present', pass: Boolean(bibliography.trim()) },
    ...identifierChecks(source, bibliography),
  ];
}

/** Match each structured citation to a distinct numbered Word paragraph. */
export function renderedCitationCheck(sections: object, documentText: string): ProfileCheck {
  const normalize = (value: string) => value.trim().replace(/\s+/g, ' ');
  const rendered = new Map<string, number>();
  for (const line of bibliographyText(documentText).split('\n')) {
    const match = line.match(/^\s*\*?\d+\.\s+(.+)$/);
    if (!match) continue;
    const key = normalize(match[1]);
    rendered.set(key, (rendered.get(key) ?? 0) + 1);
  }

  let total = 0;
  const missing: string[] = [];
  for (const [section, entries] of Object.entries(sections)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (typeof entry?.citation !== 'string') continue;
      if (section === 'theses' && entry.isFacultyThesis === false) continue;
      total++;
      const key = normalize(entry.citation);
      const available = rendered.get(key) ?? 0;
      if (available) rendered.set(key, available - 1);
      else missing.push(`${section} #${entry.number}`);
    }
  }
  return {
    name: 'Every structured citation is printed in full with a single list prefix',
    pass: total > 0 && !missing.length,
    detail: `${total - missing.length}/${total} citations matched` + (missing.length ? `; unmatched: ${missing.join(', ')}` : ''),
  };
}
