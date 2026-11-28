import { useState, useEffect } from 'react';
import type { ReasoningParams, ReasoningParamType } from '../types';
import { useMessages } from '../lib/i18n';
import { HelpCircle } from 'lucide-react';

const openAIEfforts = ['low', 'medium', 'high'] as const;
const claudeEfforts = [...openAIEfforts, 'xhigh', 'max'] as const;
const geminiBudgets = [1024, 2048, 4096, 8192] as const;

interface ReasoningParamsEditorProps {
  type: ReasoningParamType;
  value: ReasoningParams;
  onChange: (params: ReasoningParams) => void;
}

export function ReasoningParamsEditor({ type, value, onChange }: ReasoningParamsEditorProps) {
  const { reasoning } = useMessages();
  const [showTooltip, setShowTooltip] = useState(false);

  // 当类型改变时，重置为默认值
  useEffect(() => {
    if (value.type !== type) {
      switch (type) {
        case 'openai-reasoning':
          onChange({ type: 'openai-reasoning', effort: 'medium' });
          break;
        case 'claude-effort':
          onChange({ type: 'claude-effort', effort: 'medium' });
          break;
        case 'gemini-thinking':
          onChange({ type: 'gemini-thinking', budgetTokens: 2048 });
          break;
        case 'temperature':
        default:
          onChange({ type: 'temperature', value: 0.7 });
          break;
      }
    }
  }, [type, value.type, onChange]);

  return (
    <div className="space-y-3">
      {/* 标题和说明 */}
      <div className="flex items-start justify-between">
        <div className="flex-1">
          <label className="text-sm font-medium text-gray-700 flex items-center gap-2">
            {reasoning.labels[type]}
            <button
              type="button"
              aria-label={reasoning.help(reasoning.labels[type])}
              onFocus={() => setShowTooltip(true)}
              onBlur={() => setShowTooltip(false)}
              onMouseEnter={() => setShowTooltip(true)}
              onMouseLeave={() => setShowTooltip(false)}
              className="text-gray-400 hover:text-gray-600"
            >
              <HelpCircle className="w-4 h-4" />
            </button>
          </label>
          {showTooltip && (
            <div className="mt-1 text-xs text-gray-500 bg-gray-50 p-2 rounded border border-gray-200">
              {reasoning.descriptions[type]}
            </div>
          )}
        </div>
      </div>

      {/* 参数控制 */}
      {type === 'temperature' && value.type === 'temperature' && (
        <TemperatureControl value={value.value} onChange={(v) => onChange({ ...value, value: v })} />
      )}

      {type === 'openai-reasoning' && value.type === 'openai-reasoning' && (
        <OpenAIReasoningControl
          value={value.effort}
          onChange={(effort) => onChange({ ...value, effort })}
        />
      )}

      {type === 'claude-effort' && value.type === 'claude-effort' && (
        <ClaudeEffortControl
          value={value.effort}
          onChange={(effort) => onChange({ ...value, effort })}
        />
      )}

      {type === 'gemini-thinking' && value.type === 'gemini-thinking' && (
        <GeminiThinkingControl
          value={value.budgetTokens}
          onChange={(budgetTokens) => onChange({ ...value, budgetTokens })}
        />
      )}
    </div>
  );
}

// Temperature 滑块
function TemperatureControl({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const { reasoning } = useMessages();
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-sm">
        <span className="text-gray-600">{reasoning.current}</span>
        <span className="font-mono font-medium">{value.toFixed(2)}</span>
      </div>
      <input
        type="range"
        aria-label={reasoning.labels.temperature}
        min="0"
        max="2"
        step="0.1"
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full h-2 bg-gray-200 rounded-lg appearance-none cursor-pointer accent-blue-600"
      />
      <div className="flex justify-between text-xs text-gray-500">
        <span>{reasoning.deterministic}</span>
        <span>{reasoning.balanced}</span>
        <span>{reasoning.creative}</span>
      </div>
    </div>
  );
}

// OpenAI Reasoning Effort 选择器
function OpenAIReasoningControl({
  value,
  onChange,
}: {
  value: 'low' | 'medium' | 'high';
  onChange: (v: 'low' | 'medium' | 'high') => void;
}) {
  const { reasoning } = useMessages();
  return (
    <div className="space-y-2">
      {openAIEfforts.map((effort) => (
        <label
          key={effort}
          className={`flex items-start p-3 border rounded-lg cursor-pointer transition-colors ${
            value === effort
              ? 'border-blue-500 bg-blue-50'
              : 'border-gray-200 hover:border-gray-300 bg-white'
          }`}
        >
          <input
            type="radio"
            name="openai-reasoning"
            value={effort}
            checked={value === effort}
            onChange={() => onChange(effort)}
            className="mt-1 mr-3"
          />
          <div className="flex-1">
            <div className="font-medium text-sm">{reasoning.effort[effort]}</div>
            <div className="text-xs text-gray-500 mt-0.5">{reasoning.openaiEffort[effort]}</div>
          </div>
        </label>
      ))}
    </div>
  );
}

// Claude Effort 选择器
function ClaudeEffortControl({
  value,
  onChange,
}: {
  value: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  onChange: (v: 'low' | 'medium' | 'high' | 'xhigh' | 'max') => void;
}) {
  const { reasoning } = useMessages();
  return (
    <div className="space-y-2">
      {claudeEfforts.map((effort) => (
        <label
          key={effort}
          className={`flex items-start p-3 border rounded-lg cursor-pointer transition-colors ${
            value === effort
              ? 'border-purple-500 bg-purple-50'
              : 'border-gray-200 hover:border-gray-300 bg-white'
          }`}
        >
          <input
            type="radio"
            name="claude-effort"
            value={effort}
            checked={value === effort}
            onChange={() => onChange(effort)}
            className="mt-1 mr-3"
          />
          <div className="flex-1">
            <div className="font-medium text-sm">{reasoning.effort[effort]}</div>
            <div className="text-xs text-gray-500 mt-0.5">{reasoning.claudeEffort[effort]}</div>
          </div>
        </label>
      ))}
    </div>
  );
}

// Gemini Thinking Budget 控制器
function GeminiThinkingControl({
  value,
  onChange,
}: {
  value: number;
  onChange: (v: number) => void;
}) {
  const { reasoning } = useMessages();
  const [customValue, setCustomValue] = useState(value.toString());

  const handlePresetClick = (preset: number) => {
    onChange(preset);
    setCustomValue(preset.toString());
  };

  const handleCustomChange = (val: string) => {
    setCustomValue(val);
    const num = parseInt(val);
    if (!isNaN(num) && num >= 1024 && num <= 8192) {
      onChange(num);
    }
  };

  return (
    <div className="space-y-3">
      {/* 预设选项 */}
      <div className="grid grid-cols-2 gap-2">
        {geminiBudgets.map((budget) => (
          <button
            key={budget}
            type="button"
            onClick={() => handlePresetClick(budget)}
            className={`p-2 border rounded-lg text-left transition-colors ${
              value === budget
                ? 'border-green-500 bg-green-50'
                : 'border-gray-200 hover:border-gray-300 bg-white'
            }`}
          >
            <div className="font-medium text-sm">{reasoning.geminiPresets[budget].label}</div>
            <div className="text-xs text-gray-500 mt-0.5">{reasoning.geminiPresets[budget].description}</div>
          </button>
        ))}
      </div>

      {/* 自定义输入 */}
      <div className="space-y-1">
        <label htmlFor="gemini-budget" className="text-xs text-gray-600">{reasoning.customBudget}</label>
        <input
          id="gemini-budget"
          type="number"
          min="1024"
          max="8192"
          step="256"
          value={customValue}
          onChange={(e) => handleCustomChange(e.target.value)}
          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500"
        />
      </div>
    </div>
  );
}
