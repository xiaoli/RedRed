import codeReview from '../../examples/code-review.workflow.json';
import parallelNotes from '../../examples/parallel-notes.workflow.json';
import quickSummary from '../../examples/quick-summary.workflow.json';
import trialLaunchChecklist from '../../examples/trial-launch-checklist.workflow.json';
import { codeReviewEn, parallelNotesEn, quickSummaryEn, trialLaunchChecklistEn } from '../locales/workflowExamples.en';
import type { Workflow } from '../types';
import type { Locale } from './i18n';
import { normalizeWorkflow } from './workflowFile';

interface ExampleText {
  name: string;
  description: string;
  nodes: Record<string, { label: string; role?: string; systemPrompt?: string; defaultValue?: string }>;
}

function translateExample(workflow: Workflow, { name, description, nodes }: ExampleText): Workflow {
  return normalizeWorkflow({
    ...workflow,
    metadata: { ...workflow.metadata, name, description },
    nodes: workflow.nodes.map((node) => ({ ...node, data: { ...node.data, ...nodes[node.id] } })),
  });
}

const [notes, review, summary, checklist] = [parallelNotes, codeReview, quickSummary, trialLaunchChecklist].map(normalizeWorkflow);

const examples: Record<Locale, Workflow[]> = {
  en: [
    translateExample(notes, parallelNotesEn),
    translateExample(review, codeReviewEn),
    translateExample(summary, quickSummaryEn),
    translateExample(checklist, trialLaunchChecklistEn),
  ],
  'zh-CN': [notes, review, summary, checklist],
};

export const meetingExampleId = notes.id;
export const defaultExampleId = meetingExampleId;
export const codeReviewExampleId = review.id;

export function getWorkflowExamples(locale: Locale) {
  return examples[locale];
}
