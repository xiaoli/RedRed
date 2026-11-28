import { useState } from 'react';
import { FolderPlus, Trash2 } from 'lucide-react';
import { installPlugin, uninstallPlugin } from '../lib/api';
import { LocalizedError, asError, errorText, useListFormatter, useMessages } from '../lib/i18n';
import type { PluginSummary } from '../types';

interface PluginSettingsProps {
  plugins: PluginSummary[] | null;
  listError: Error | null;
  onRefresh: () => Promise<void>;
}

export function PluginSettings({ plugins, listError, onRefresh }: PluginSettingsProps) {
  const messages = useMessages();
  const { common, plugins: text } = messages;
  const list = useListFormatter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  const managePlugins = async (action: () => Promise<void>, errorKey: 'listError' | 'installError' | 'uninstallError') => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (problem) {
      const error = asError(problem);
      setError(new LocalizedError((messages) => messages.plugins[errorKey](errorText(error, messages))));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="min-h-0 flex-1 overflow-y-auto p-6">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <p className="text-sm text-gray-600">{text.installHint}</p>
        <button
          type="button"
          onClick={() => void managePlugins(async () => {
            if (await installPlugin()) await onRefresh();
          }, 'installError')}
          disabled={busy || (!plugins && !listError)}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          <FolderPlus className="h-4 w-4" />
          {text.install}
        </button>
      </div>
      {error && <p role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">{errorText(error, messages)}</p>}
      {listError && (
        <div role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">
          {text.listError(errorText(listError, messages))}
          <button type="button" disabled={busy} onClick={() => void managePlugins(onRefresh, 'listError')} className="ml-2 underline">
            {common.retry}
          </button>
        </div>
      )}
      {!plugins && !listError && <p role="status" className="text-sm text-gray-500">{text.loading}</p>}
      {plugins?.length === 0 && <p className="rounded-lg border border-dashed border-gray-300 p-6 text-sm text-gray-500">{text.empty}</p>}
      <ul className="space-y-3">
        {plugins?.map((plugin) => (
          <li key={plugin.id} className="rounded-lg border border-gray-200 p-4">
            <div className="flex justify-between gap-3">
              <div className="min-w-0 break-words">
                <h3 className="font-medium text-gray-900">
                  {plugin.id}
                  {plugin.version && <span className="ml-2 text-xs font-normal text-gray-500">{plugin.version}</span>}
                </h3>
                {plugin.description && <p className="mt-1 text-sm text-gray-600">{plugin.description}</p>}
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void managePlugins(async () => {
                  await uninstallPlugin(plugin.id);
                  await onRefresh();
                }, 'uninstallError')}
                aria-label={text.uninstallName(plugin.id)}
                className="flex shrink-0 items-center gap-1 self-start px-1 text-sm text-red-700 hover:text-red-900 disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" />
                {text.uninstall}
              </button>
            </div>
            {plugin.skills.length > 0 && (
              <p className="mt-2 break-words text-sm text-gray-600">{text.skills(list.format(plugin.skills))}</p>
            )}
            {plugin.connections.length > 0 && (
              <ul className="mt-2 space-y-1 text-sm text-gray-600">
                {plugin.connections.map((connection) => (
                  <li key={connection.name} className="break-words">MCP · {connection.name} · {connection.url}</li>
                ))}
              </ul>
            )}
            {plugin.warnings.length > 0 && (
              <ul className="mt-3 space-y-1 rounded bg-amber-50 p-2 text-xs text-amber-900">
                {plugin.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
