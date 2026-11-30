export const parallelNotesEn = {
  name: 'Meeting Minutes',
  description: 'Extract decisions and action items in parallel, build a checklist when needed, and compile the meeting minutes.',
  nodes: {
    notes: {
      label: 'Meeting notes',
      defaultValue: 'The team decided to move the trial launch up to next Wednesday and invite five users first. Lin will send the invitations on Monday. Zhou will check the demo environment on Tuesday. Pricing will be discussed at the next meeting.',
    },
    decisions: {
      label: 'Extract decisions',
      role: 'Meeting notes editor',
      systemPrompt: 'Extract agreed decisions and topics left open for discussion. Keep the dates and quantities from the notes. Write in English.',
    },
    actions: {
      label: 'Extract action items',
      role: 'Action items editor',
      systemPrompt: 'Extract explicit action items, their owners, and deadlines. Use an empty string for unknown owners or deadlines. Set has_action_items to true only if action_items contains at least one entry. Decisions and discussion topics do not count as action items. Write the field values in English.',
    },
    'has-actions': { label: 'Any action items?' },
    checklist: {
      label: 'Build action checklist',
      role: 'Meeting checklist editor',
      systemPrompt: 'Turn the upstream JSON action_items into a checklist. Keep each task, owner, and deadline. Write in English.',
    },
    combine: {
      label: 'Compile minutes',
      role: 'Meeting minutes editor',
      systemPrompt: 'Write concise meeting minutes in English from the upstream results. Use Markdown headings and lists for decisions, action items, and topics to discuss. Include the action checklist when available. If upstream JSON has has_action_items set to false, write “None” for action items.',
    },
    summary: { label: 'Meeting minutes' },
  },
};

export const codeReviewEn = {
  name: 'Code Review',
  description: 'Review code and use the findings to propose a refactor with steps to verify it.',
  nodes: {
    'input-1': { label: 'Source code' },
    'agent-1': {
      label: 'Code reviewer',
      role: 'Senior code reviewer',
      systemPrompt: 'Review the source using the enabled review skill. Describe specific findings and how to verify them. Write the review in English.',
    },
    'agent-2': {
      label: 'Code refactoring',
      role: 'Code refactoring specialist',
      systemPrompt: 'Use the source and upstream review to provide a summary of changes, revised code, and verification steps. Write the explanation in English.',
    },
    'output-1': { label: 'Review report' },
  },
};

export const quickSummaryEn = {
  name: 'Quick Summary',
  description: 'Summarize a short text with one Agent. The background service keeps running when you quit RedRed. Open Run history to see the same run.',
  nodes: {
    source: {
      label: 'Source text',
      defaultValue: 'The team will invite five users to try the app on Friday. Lin will send the invitations and Zhou will check the demo environment. The team will review feedback at next week’s meeting.',
    },
    summarize: {
      label: 'Summarize text',
      role: 'Text editor',
      systemPrompt: 'Summarize the source in one English sentence. Keep the key dates, quantities, and responsibilities.',
    },
    summary: { label: 'Summary' },
  },
};
