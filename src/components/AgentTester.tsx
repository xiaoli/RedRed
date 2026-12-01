import { useState } from 'react';
import { Play, X, Loader2 } from 'lucide-react';
import { executeAgent } from '../lib/api';
import { asError, errorText, useListFormatter, useMessages } from '../lib/i18n';
import { useSystemStore } from '../stores/useSystemStore';
import type { AgentNodeData, AgentResult } from '../types';
import { AgentResultView } from './AgentResultView';
import { LanguageSelect } from './LanguageSelect';

interface AgentTesterProps {
  nodeData: AgentNodeData;
  projectId: string;
  onClose: () => void;
}

export function AgentTester({ nodeData, projectId, onClose }: AgentTesterProps) {
  const messages = useMessages();
  const { node, run } = messages;
  const list = useListFormatter();
  const model = useSystemStore((state) => state.getModelById(nodeData.modelId)?.model.name);
  const [message, setMessage] = useState('');
  const [result, setResult] = useState<AgentResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  const handleExecute = async () => {
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      setResult(await executeAgent(nodeData, message, projectId));
    } catch (problem) {
      setError(asError(problem));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="test-title" className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg bg-white shadow-xl">
        <header className="flex items-center justify-between gap-3 border-b border-gray-200 px-6 py-4">
          <div className="min-w-0">
            <h2 id="test-title" className="break-words text-lg font-semibold text-gray-800">{run.testTitle(nodeData.label)}</h2>
            <p className="break-words text-xs text-gray-600">
              {model ?? (nodeData.modelId ? node.modelNotConfigured(nodeData.modelId) : node.noModel)}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <LanguageSelect />
            <button onClick={onClose} disabled={running} aria-label={run.closeTest} className="text-gray-500 hover:text-gray-700 disabled:opacity-40">
              <X className="h-5 w-5" />
            </button>
          </div>
        </header>
        <div className="space-y-4 overflow-y-auto p-6">
          {nodeData.pluginIds && nodeData.pluginIds.length > 0 && (
            <p className="break-words text-sm text-gray-600">{run.enabledPlugins(list.format(nodeData.pluginIds))}</p>
          )}
          {!!nodeData.knowledgeIds?.length && <p className="text-sm text-slate-600">{messages.knowledge.modelUse}</p>}
          <label htmlFor="test-input" className="block text-sm font-medium text-gray-700">{run.testMessage}</label>
          <textarea
            id="test-input"
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            rows={4}
            disabled={running}
            className="w-full rounded-lg border border-gray-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <button
            type="button"
            onClick={() => void handleExecute()}
            disabled={running || !model || !message.trim()}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            {running ? run.testing : run.startTest}
          </button>
          {error && <p role="alert" className="break-words rounded-lg bg-red-50 p-3 text-sm text-red-800">{run.testError(errorText(error, messages))}</p>}
          {result && <AgentResultView result={result} />}
        </div>
      </div>
    </div>
  );
}
