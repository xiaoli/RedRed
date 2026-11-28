import { useListFormatter, useMessages } from '../lib/i18n';
import type { AgentResult } from '../types';

export function AgentResultView({ result }: { result: AgentResult }) {
  const { run } = useMessages();
  const list = useListFormatter();
  return (
    <div className="space-y-3">
      <pre
        aria-label={result.jsonOutput ? run.jsonOutput : undefined}
        className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-slate-50 p-3 text-sm leading-relaxed text-slate-900"
      >
        {result.output || run.emptyOutput}
      </pre>
      {result.skills.length > 0 && (
        <p className="break-words text-xs text-slate-600">{run.loadedSkills(list.format(result.skills))}</p>
      )}
      {result.toolCalls.length > 0 && (
        <div className="text-xs text-slate-600">
          <p className="font-medium">{run.toolCalls}</p>
          <ol className="list-decimal space-y-1 break-words pl-5">
            {result.toolCalls.map((call, index) => <li key={index}>{call}</li>)}
          </ol>
        </div>
      )}
    </div>
  );
}
