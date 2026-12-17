'use client';

import Box from '@mui/material/Box';
import Container from '@mui/material/Container';
import Typography from '@mui/material/Typography';
import Divider from '@mui/material/Divider';
import Chip from '@mui/material/Chip';
import Accordion from '@mui/material/Accordion';
import AccordionSummary from '@mui/material/AccordionSummary';
import AccordionDetails from '@mui/material/AccordionDetails';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ArticleIcon from '@mui/icons-material/Article';
import Link from 'next/link';
import { SLICE_KEYS } from '@/lib/pipeline/slices';
import { MAX_FILE_SIZE_MB } from '@/lib/constants';
import { RELEASE_NOTES } from '@/lib/release-notes';

const PAGE_MAX_WIDTH = 1170;

const PIPELINE_STEPS = [
  {
    title: '1. You upload a Word CV',
    body: 'The app accepts a .docx CV, checks that the file is valid and under the size limit, and reads the text from the Word document. The original uploaded CV file is removed after the text has been read.',
  },
  {
    title: '2. The CV is split into smaller review tasks',
    body: `The app divides the BioBib into ${SLICE_KEYS.length} review tasks and processes long sections in smaller batches of complete source records. Different tasks look for employment, education, service, grants, teaching, presentations, publications, abstracts, patents, and other BioBib sections.`,
  },
  {
    title: '3. UCSD TritonAI reviews each part',
    body: 'The app sends each smaller part to GLM 5.3 Flash through the UCSD TritonAI gateway. All extraction sections use the on-prem model.',
  },
  {
    title: '4. Progress is tracked while the work runs',
    body: 'Each task saves its result as it finishes. The progress screen checks those saved results, shows which parts are still running, complete, or failed, and can resume a saved job after a refresh or accidental tab close.',
  },
  {
    title: '5. The app assembles the BioBib',
    body: 'After the smaller parts finish, the app combines the results, copies citation text from the source, removes common duplicates, and checks that detected bibliography records survived assembly. An unresolved bibliography omission prevents the document from being marked complete.',
  },
  {
    title: '6. You download the draft',
    body: 'When processing is complete, the app shows a download button for the generated BioBib .docx. If a section could not be completed, the app can still return a partial draft with the completed sections and notes about what needs review.',
  },
];

const SLICE_GROUPS = [
  {
    label: 'Section I',
    items: [
      'Name, department, title, employment history, education, and areas of specialization.',
    ],
  },
  {
    label: 'Section II',
    items: [
      'University service, public service, memberships, awards, and honors.',
      'Teaching and student instructional activities, including advisees and postdocs when listed.',
      'Current and past contracts and grants.',
      'Professional activities, consulting, reviewer activity, and external reviews.',
      'Invited presentations, grouped by date range so long CVs can finish reliably.',
      'Diversity contributions, outreach, clinical activities, and other activities.',
    ],
  },
  {
    label: 'Section III',
    items: [
      'Peer-reviewed journal articles, grouped by date range.',
      'Review and invited articles, books, and book chapters.',
      'Refereed and other conference proceedings.',
      'Conference abstracts, grouped by date range.',
      'Popular works, additional research products, the faculty member\'s own thesis, patents, and work in progress.',
    ],
  },
];

const OUTPUT_RULES = [
  'Keeps the full citation text and annotations when applying matching subscript and superscript formatting in Word.',
  'Uses on-prem GLM 5.3 Flash through UCSD TritonAI for all section review work.',
  'Processes long sections in bounded batches and retries missing source records before assembly.',
  'Avoids adding extra publication details unless the CV clearly provides them.',
  'Removes many duplicate entries after the sections are combined.',
  'Tries to keep fellowships, visiting titles, senate offices, and service roles out of Section I employment when they are not true employment history.',
  'Keeps named scholars, named fellows, and other honorific appointments in Awards and Honors when the CV lists them alongside ordinary appointments.',
  'Reconciles refereed proceedings and abstracts across publication and presentation sections to reduce repeated or misplaced scholarly records.',
  'Creates a Word document with BioBib-style Section I tables, Section II subsections, grant tables, and Section III bibliography subsections.',
  'Creates a list of items that may need manual review or confirmation.',
];

const CURRENT_LIMITATIONS = [
  'The app can only use information it can read from the uploaded CV. It cannot reliably recreate details that are missing from the CV, such as exact month-level dates, professor step history, or entries that only appear in an older BioBib.',
  'The generated BioBib is a draft. Faculty or department staff should review section placement, dates, new-since-last-review markers, and any gap warnings before submission.',
  'The original uploaded CV file and parsed source text are removed after processing. Temporary job status, section results, and the generated BioBib remain available for recovery and download; automatic retention cleanup is not yet available.',
  'If one part fails after other parts succeed, the app can still return a partial BioBib using the completed sections instead of losing the whole conversion.',
];

const FAQ_ITEMS = [
  {
    q: 'What file formats are accepted?',
    a: `Upload a Word document (.docx) up to ${MAX_FILE_SIZE_MB} MB. If you have a PDF or an older .doc file, save it as a .docx in Word first.`,
  },
  {
    q: 'How do the two date settings work?',
    a: 'Activity history limits most Section II activities to the selected year and later. Teaching and mentoring, employment, education, and the bibliography cover all years. The optional last review date marks new entries without removing older ones.',
  },
  {
    q: 'Why does conversion take a few minutes?',
    a: `The app breaks the CV into ${SLICE_KEYS.length} review tasks and reviews several parts at the same time through UCSD TritonAI. Long sections may take more than ten minutes. You can reopen the recovery link to check progress.`,
  },
  {
    q: 'What AI model does it use?',
    a: 'All CV extraction sections use GLM 5.3 Flash, hosted on premises through UCSD TritonAI. The application does not automatically switch to a cloud model.',
  },
  {
    q: 'What does the app fill in?',
    a: 'It drafts employment, education, university service, memberships, awards, teaching and student activity, grants, professional activity, presentations, publications, abstracts, patents, and related BioBib sections when those details are available in the CV.',
  },
  {
    q: 'What happens if one section fails?',
    a: 'If most of the work completes but one section fails, the app can still create a partial draft. The result will show that some content needs review instead of discarding all completed work.',
  },
  {
    q: 'What happens if I refresh or close the page?',
    a: 'Use the recovery link in the address bar to check progress or return to the finished draft. You can also resume the saved job from the home page in the same browser. Keep the link private. Anyone with it can access the draft. Dismissing a saved job clears the browser reminder and leaves the link active.',
  },
  {
    q: 'Does the app preserve the uploaded CV?',
    a: 'The original uploaded CV file is removed after the app reads it, and the parsed source text is removed when conversion finishes. Temporary section results, status information, and the generated BioBib remain available for progress recovery and download.',
  },
  {
    q: 'Does this replace academic personnel review?',
    a: 'No. It generates a draft BioBib and gap list. Final review, correction, and submission still follow normal department, division, and Academic Personnel processes.',
  },
];

export default function AboutPage() {
  return (
    <Container maxWidth={false} sx={{ maxWidth: PAGE_MAX_WIDTH, py: 6 }}>
      <Box sx={{ mb: 5 }}>
        <Typography variant="h4" component="h1" fontWeight={700} sx={{ color: '#182B49' }} gutterBottom>
          Turn a faculty CV into a BioBib
        </Typography>
        <Typography variant="body1" color="text.secondary">
          The BioBib Formatter turns a faculty CV in Word format into a draft UCSD Academic
          Biography and Bibliography document. It breaks the CV into smaller pieces, reviews
          those pieces with UCSD TritonAI, combines the results, and creates a
          downloadable Word file.
        </Typography>
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', mt: 2 }}>
          <Chip label="Word CV input" size="small" />
          <Chip label={`${SLICE_KEYS.length} review tasks`} size="small" color="primary" />
          <Chip label="TritonAI review" size="small" />
          <Chip label="Progress tracking" size="small" />
          <Chip label="Word BioBib output" size="small" color="success" />
        </Box>
      </Box>

      <Divider sx={{ mb: 5 }} />

      <Box sx={{ mb: 5 }}>
        <Typography variant="h5" component="h2" fontWeight={600} sx={{ color: '#182B49', mb: 3 }}>
          Latest Update
        </Typography>
        <Box sx={{ mb: 2.5, pl: 2, borderLeft: '3px solid #C69214' }}>
          <Typography variant="body1" component="h3" fontWeight={700} sx={{ mb: 0.5 }}>
            {RELEASE_NOTES[0].title}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            <time dateTime={RELEASE_NOTES[0].releasedAtIso}>{RELEASE_NOTES[0].releasedAt}</time>
          </Typography>
          <Box component="ul" sx={{ pl: 3, mt: 1.25, mb: 0 }}>
            {RELEASE_NOTES[0].changes.map((change) => (
              <Box component="li" key={change} sx={{ mb: 0.75 }}>
                <Typography variant="body2" color="text.secondary">
                  {change}
                </Typography>
              </Box>
            ))}
          </Box>
        </Box>
        <Link
          href="/release-notes"
          style={{ color: '#00629B', fontWeight: 700, textDecoration: 'underline' }}
        >
          View all release notes
        </Link>
      </Box>

      <Divider sx={{ mb: 5 }} />

      <Box sx={{ mb: 5 }}>
        <Typography variant="h5" component="h2" fontWeight={600} sx={{ color: '#182B49', mb: 3 }}>
          What Happens During Conversion
        </Typography>
        {PIPELINE_STEPS.map((step) => (
          <Box key={step.title} sx={{ mb: 2.5, pl: 2, borderLeft: '3px solid #00629B' }}>
            <Typography variant="body1" component="h3" fontWeight={700} sx={{ mb: 0.5 }}>
              {step.title}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {step.body}
            </Typography>
          </Box>
        ))}
      </Box>

      <Divider sx={{ mb: 5 }} />

      <Box sx={{ mb: 5 }}>
        <Typography variant="h5" component="h2" fontWeight={600} sx={{ color: '#182B49', mb: 3 }}>
          What the App Looks For
        </Typography>
        {SLICE_GROUPS.map((group) => (
          <Box key={group.label} sx={{ mb: 3 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mb: 1.25 }}>
              <ArticleIcon sx={{ color: '#00629B' }} />
              <Typography variant="h6" component="h3" fontWeight={600} sx={{ color: '#182B49' }}>
                {group.label}
              </Typography>
            </Box>
            <Box component="ul" sx={{ pl: 3, mt: 0, mb: 0 }}>
              {group.items.map((item) => (
                <Box component="li" key={item} sx={{ mb: 0.75 }}>
                  <Typography variant="body2">{item}</Typography>
                </Box>
              ))}
            </Box>
          </Box>
        ))}
      </Box>

      <Divider sx={{ mb: 5 }} />

      <Box sx={{ mb: 5 }}>
        <Typography variant="h5" component="h2" fontWeight={600} sx={{ color: '#182B49', mb: 2 }}>
          What the Draft Does
        </Typography>
        <Box component="ul" sx={{ pl: 3, mt: 0 }}>
          {OUTPUT_RULES.map((rule) => (
            <Box component="li" key={rule} sx={{ mb: 0.75 }}>
              <Typography variant="body2">{rule}</Typography>
            </Box>
          ))}
        </Box>
      </Box>

      <Divider sx={{ mb: 5 }} />

      <Box sx={{ mb: 5 }}>
        <Typography variant="h5" component="h2" fontWeight={600} sx={{ color: '#182B49', mb: 2 }}>
          What Still Needs Review
        </Typography>
        <Box component="ul" sx={{ pl: 3, mt: 0 }}>
          {CURRENT_LIMITATIONS.map((item) => (
            <Box component="li" key={item} sx={{ mb: 0.75 }}>
              <Typography variant="body2" color="text.secondary">{item}</Typography>
            </Box>
          ))}
        </Box>
      </Box>

      <Divider sx={{ mb: 5 }} />

      <Box sx={{ mb: 5 }}>
        <Typography variant="h5" component="h2" fontWeight={600} sx={{ color: '#182B49', mb: 3 }}>
          Frequently Asked Questions
        </Typography>
        {FAQ_ITEMS.map((item) => (
          <Accordion
            key={item.q}
            disableGutters
            elevation={0}
            sx={{ border: '1px solid #e0e0e0', mb: 1, '&:before': { display: 'none' } }}
          >
            <AccordionSummary expandIcon={<ExpandMoreIcon />}>
              <Typography variant="body2" fontWeight={600}>{item.q}</Typography>
            </AccordionSummary>
            <AccordionDetails>
              <Typography variant="body2" color="text.secondary">{item.a}</Typography>
            </AccordionDetails>
          </Accordion>
        ))}
      </Box>

      <Divider sx={{ mb: 4 }} />

      <Box>
        <Typography variant="h6" component="h2" fontWeight={600} sx={{ color: '#182B49', mb: 1.5 }}>
          Official References
        </Typography>
        <Typography variant="body2" sx={{ mb: 0.75 }}>
          <a href="https://academicaffairs.ucsd.edu/_files/aps/forms/word/BioBib-instructions.docx" style={{ color: '#006A96' }}>
            UCSD BioBib Instructions (.docx) — Academic Personnel Services
          </a>
        </Typography>
        <Typography variant="body2" sx={{ mb: 0.75 }}>
          <a href="https://aps.ucsd.edu/tools/forms.html#appointment-for" style={{ color: '#006A96' }}>
            Academic Personnel Services — Forms &amp; Templates
          </a>
        </Typography>
      </Box>
    </Container>
  );
}
