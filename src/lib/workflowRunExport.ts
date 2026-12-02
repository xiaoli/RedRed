import type { AgentResult, WorkflowNodeAttempt, WorkflowNodeRun, WorkflowRun } from '../types';

function fenced(text: string, language = '') {
  const longestFence = Math.max(2, ...Array.from(text.matchAll(/`+/g), (match) => match[0].length));
  const fence = '`'.repeat(longestFence + 1);
  return `${fence}${language}\n${text}\n${fence}`;
}

function formatResult(result: AgentResult) {
  const sections = [`#### Output\n\n${fenced(result.output)}`];
  if (result.jsonOutput) sections.push(`#### Structured output\n\n${fenced(JSON.stringify(result.jsonOutput, null, 2), 'json')}`);
  if (result.skills.length) sections.push(`Skills\n\n${result.skills.map((skill) => `- ${skill}`).join('\n')}`);
  if (result.toolCalls.length) sections.push(`Tool calls\n\n${result.toolCalls.map((tool) => `- ${tool}`).join('\n')}`);
  return sections.join('\n\n');
}

function formatAttempt(attempt: WorkflowNodeAttempt, heading: string) {
  const sections = [`${heading}\n\nStatus: ${attempt.status}`];
  if (attempt.reviewRound !== undefined) sections.push(`Review round: ${attempt.reviewRound}`);
  if (attempt.selectedBranch) sections.push(`Selected branch: ${attempt.selectedBranch}`);
  if (attempt.error) sections.push(`Error\n\n${fenced(attempt.error)}`);
  if (attempt.result) sections.push(formatResult(attempt.result));
  return sections.join('\n\n');
}

function formatNode(node: WorkflowNodeRun) {
  const sections = [formatAttempt(node, `## ${node.label}`)];
  if (node.previousAttempts?.length) {
    sections.push(...node.previousAttempts.map((attempt, index) =>
      formatAttempt(attempt, `### ${attempt.reviewRound === undefined ? `Attempt ${index + 1}` : `Review round ${attempt.reviewRound}`}`),
    ));
  }
  return sections.join('\n\n');
}

export function workflowRunMarkdown(run: WorkflowRun) {
  const sections = [
    `# ${run.workflowName}`,
    `Run ID: ${run.id}\n\nStatus: ${run.status}\n\nStarted: ${new Date(run.startedAt).toISOString()}\n\nFinished: ${run.finishedAt === null ? 'Not finished' : new Date(run.finishedAt).toISOString()}`,
  ];
  const inputSections = Object.entries(run.inputs ?? {}).map(([id, value]) => {
    const label = run.nodes.find((node) => node.id === id)?.label ?? id;
    return `### ${label}\n\n${fenced(value)}`;
  });
  if (inputSections.length) sections.push(`## Inputs\n\n${inputSections.join('\n\n')}`);
  if (run.trigger?.type === 'schedule') sections.push(`Scheduled for: ${new Date(run.trigger.scheduledAt).toISOString()}`);
  if (run.resumeCount) sections.push(`Continued: ${run.resumeCount}`);
  if (run.error) sections.push(`## Run error\n\n${fenced(run.error)}`);
  sections.push(...run.nodes.map(formatNode));
  return sections.join('\n\n---\n\n') + '\n';
}

export function safeFileName(value: string) {
  return value
    .normalize('NFKC')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/\.+$/g, '')
    .trim()
    .slice(0, 100) || 'workflow-result';
}
