import codeReview from '../../examples/code-review.workflow.json';
import parallelNotes from '../../examples/parallel-notes.workflow.json';
import { codeReviewEn, parallelNotesEn } from '../locales/workflowExamples.en';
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

const [notes, review] = [parallelNotes, codeReview].map(normalizeWorkflow);

const examples: Record<Locale, Workflow[]> = {
  en: [translateExample(notes, parallelNotesEn), translateExample(review, codeReviewEn)],
  'zh-CN': [notes, review],
};

export const meetingExampleId = notes.id;
export const defaultExampleId = meetingExampleId;

export function getWorkflowExamples(locale: Locale) {
  return examples[locale];
}
