import codeReview from '../../examples/code-review.workflow.json';
import parallelNotes from '../../examples/parallel-notes.workflow.json';
import { normalizeWorkflow } from './workflowFile';

export const workflowExamples = [parallelNotes, codeReview].map(normalizeWorkflow);

export const defaultExample = workflowExamples[0];
