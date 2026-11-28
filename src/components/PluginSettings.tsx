import { useState } from 'react';
import { FolderPlus, Trash2 } from 'lucide-react';
import { installPlugin, uninstallPlugin } from '../lib/api';
import type { PluginSummary } from '../types';

interface PluginSettingsProps {
  plugins: PluginSummary[] | null;
  listError: string | null;
  onRefresh: () => Promise<void>;
}

export function PluginSettings({ plugins, listError, onRefresh }: PluginSettingsProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const managePlugins = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="min-h-0 flex-1 overflow-y-auto p-6">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <p className="text-sm text-gray-600">选择含 plugin.json 的目录安装，再到 Agent 属性中启用。</p>
        <button
          type="button"
          onClick={() => void managePlugins(async () => {
            if (await installPlugin()) await onRefresh();
          })}
          disabled={busy || (!plugins && !listError)}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          <FolderPlus className="h-4 w-4" />
          安装插件
        </button>
      </div>
      {error && <p role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {listError && (
        <div role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">
          {listError}
          <button type="button" disabled={busy} onClick={() => void managePlugins(onRefresh)} className="ml-2 underline">
            重试
          </button>
        </div>
      )}
      {!plugins && !listError && <p role="status" className="text-sm text-gray-500">正在读取插件…</p>}
      {plugins?.length === 0 && <p className="rounded-lg border border-dashed border-gray-300 p-6 text-sm text-gray-500">还没有安装插件。</p>}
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
                })}
                aria-label={'卸载 ' + plugin.id}
                className="flex shrink-0 items-center gap-1 self-start px-1 text-sm text-red-700 hover:text-red-900 disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" />
                卸载
              </button>
            </div>
            {plugin.skills.length > 0 && (
              <p className="mt-2 break-words text-sm text-gray-600">技能 · {plugin.skills.join('、')}</p>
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
