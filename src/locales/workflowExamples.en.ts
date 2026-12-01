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
  description: 'Summarize a short text with one Agent. Open Run history to check progress and view the result.',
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

export const trialLaunchChecklistEn = {
  name: 'Trial Launch Checklist',
  description: 'Review a checklist with a missing deadline against the launch notes. Automatically revise it after rejection and deliver it once it passes review.',
  nodes: {
    brief: {
      label: 'Launch notes and draft',
      defaultValue: [
        'Launch notes',
        '- Lin will send five trial invitations by Monday at 10:00.',
        '- Zhou will check the demo environment by Tuesday at 16:00.',
        '- Chen will summarize the first round of trial feedback by Wednesday at 12:00.',
        '',
        'Starter draft',
        '- Send five trial invitations | Lin | Monday 10:00',
        '- Check the demo environment | Zhou | To be filled in',
        '- Summarize the first round of trial feedback | Chen | Wednesday 12:00',
      ].join('\n'),
    },
    draft: {
      label: 'Draft and revise',
      role: 'Checklist writer',
      systemPrompt: 'Return an English Markdown checklist with a task, owner, and deadline on each line. On the first round, format the starter draft and keep blanks and “To be filled in” as supplied so the reviewer can flag them. When you receive a previous draft and review feedback, address every item of feedback using the launch notes and preserve the correct details. Return only the full checklist each time.',
    },
    review: {
      label: 'Review checklist',
      role: 'Launch reviewer',
      systemPrompt: 'Review the latest checklist from “Draft and revise” against the launch notes in “Launch notes and draft”. Verify every task, owner, and deadline. Reject missing, invented, or duplicate tasks and any incorrect or unfilled owner or deadline. When rejecting, set accepted to false and explain every needed change in English in feedback, using the facts from the notes. Set accepted to true only when all rows are complete and correct, and use an empty string for feedback in that case. Return only the JSON object with accepted and feedback.',
    },
    accepted: { label: 'Passed review?' },
    checklist: { label: 'Approved checklist' },
  },
};
