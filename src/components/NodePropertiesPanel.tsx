import { useId, useState } from 'react';
import { X } from 'lucide-react';
import { resolveAgent } from '../lib/agentRoles';
import { asError, errorText, useMessages } from '../lib/i18n';
import type { AgentNode, AgentNodeData, AgentRole } from '../types';
import { AgentSettingsFields, createAgentSettingsDraft, validateAgentSettingsDraft, type AgentSettingsResources } from './AgentSettingsFields';

interface NodePropertiesPanelProps extends AgentSettingsResources {
  nodeData: AgentNode['data'];
  roles: readonly AgentRole[];
  readOnly?: boolean;
  onClose: () => void;
  onSave: (data: AgentNodeData, role?: AgentRole, newRoleName?: string) => void;
  onDeleteRole: (roleId: string) => void;
}

export function NodePropertiesPanel({
  nodeData,
  roles,
  readOnly = false,
  onClose,
  onSave,
  onDeleteRole,
  ...resources
}: NodePropertiesPanelProps) {
  const messages = useMessages();
  const { canvas, common, node: text } = messages;
  const id = useId();
  const errorId = id + '-save-error';
  const roleId = 'roleId' in nodeData ? nodeData.roleId : undefined;
  const savedRole = roles.find(({ id }) => id === roleId);
  function savedSettingsDraft() {
    const { label: _label, ...settings } = resolveAgent(nodeData, roles);
    return createAgentSettingsDraft(settings);
  }

  const [savedData, setSavedData] = useState(nodeData);
  const [label, setLabel] = useState(nodeData.label);
  const [draft, setDraft] = useState(savedSettingsDraft);
  const [selectedRole, setSelectedRole] = useState(savedRole);
  const [newRoleName, setNewRoleName] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<Error | null>(null);
  const currentRole = roles.find(({ id }) => id === selectedRole?.id);
  const roleChanged = selectedRole !== currentRole;

  if (savedData !== nodeData) {
    setSavedData(nodeData);
    setLabel(nodeData.label);
    setDraft(savedSettingsDraft());
    setSelectedRole(savedRole);
    setNewRoleName(null);
    setSaveError(null);
  }

  function selectRole(nextRoleId: string) {
    setSaveError(null);
    const role = roles.find(({ id }) => id === nextRoleId);
    setSelectedRole(role);
    if (role) setDraft(createAgentSettingsDraft(role.data));
  }

  async function save() {
    const roleName = newRoleName?.trim();
    if (saving || readOnly || (newRoleName !== null ? !roleName : roleChanged)) return;
    setSaveError(null);
    setSaving(true);
    try {
      const settings = await validateAgentSettingsDraft(draft, selectedRole?.data);
      onSave({ label, ...settings }, roleName ? undefined : selectedRole, roleName);
    } catch (problem) {
      setSaveError(asError(problem));
    } finally {
      setSaving(false);
    }
  }

  return (
    <aside className="w-80 shrink-0 overflow-y-auto border-l border-gray-200 bg-white lg:w-96">
      <div className="sticky top-0 flex items-center justify-between border-b border-gray-200 bg-white px-4 py-3">
        <h3 className="font-semibold text-gray-800">{canvas.properties.agent}</h3>
        <button type="button" onClick={onClose} disabled={saving} aria-label={text.closeProperties} className="text-gray-500 hover:text-gray-700 disabled:opacity-50">
          <X aria-hidden="true" className="h-5 w-5" />
        </button>
      </div>

      <fieldset disabled={saving || readOnly} className="space-y-4 p-4">
        <label className="block space-y-1.5 text-sm font-medium text-gray-700">
          <span>{text.name}</span>
          <input value={label} onChange={(event) => setLabel(event.target.value)}
            className="w-full rounded-lg border border-gray-300 px-3 py-2" />
        </label>

        {(!readOnly || roles.length > 0) && (
          <div className="space-y-2">
            <label htmlFor={id + '-role'} className="block text-sm font-medium text-gray-700">{text.projectRole}</label>
            <select id={id + '-role'} value={selectedRole?.id ?? ''} onChange={(event) => selectRole(event.target.value)}
              className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2">
              <option value="">{text.independentAgent}</option>
              {selectedRole && !currentRole && (
                <option value={selectedRole.id} disabled>{text.missingProjectRole(selectedRole.name)}</option>
              )}
              {roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
            </select>
            {roleChanged && newRoleName === null ? (
              <button type="button" onClick={() => selectRole(currentRole?.id ?? '')} className="text-sm font-medium text-blue-700 hover:underline">
                {currentRole ? text.reloadProjectRole : text.independentAgent}
              </button>
            ) : selectedRole && newRoleName === null && <p className="text-xs leading-5 text-gray-600">{text.projectRoleHint}</p>}
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {newRoleName === null && <button type="button" onClick={() => {
                setNewRoleName(selectedRole?.name ?? (draft.role.trim() || label));
              }} className="text-sm font-medium text-blue-700 hover:underline">
                {text.saveAsProjectRole}
              </button>}
              {currentRole && currentRole === selectedRole && currentRole.id === roleId && <button type="button" onClick={() => {
                if (window.confirm(text.removeProjectRoleConfirm(currentRole.name))) onDeleteRole(currentRole.id);
              }} className="text-sm font-medium text-red-700 hover:underline">
                {text.removeProjectRole}
              </button>}
            </div>
          </div>
        )}

        {newRoleName !== null && (
          <div className="flex items-end gap-2">
            <label className="min-w-0 flex-1 space-y-1.5 text-sm font-medium text-gray-700">
              <span>{text.projectRoleName}</span>
              <input autoFocus value={newRoleName} onChange={(event) => setNewRoleName(event.target.value)}
                placeholder={text.projectRoleNamePlaceholder} className="w-full rounded-lg border border-gray-300 px-3 py-2" />
            </label>
            <button type="button" onClick={() => setNewRoleName(null)} className="rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50">
              {common.cancel}
            </button>
          </div>
        )}

        <AgentSettingsFields key={selectedRole?.id} {...resources} draft={draft} schemaErrorId={saveError ? errorId : undefined}
          onChange={(next) => { setDraft(next); setSaveError(null); }} />

        {saveError && <p id={errorId} role="alert" className="break-words text-sm text-red-700">{errorText(saveError, messages)}</p>}
        {!readOnly && <div className="flex gap-2 border-t border-gray-200 pt-4">
          <button type="button" disabled={newRoleName !== null ? !newRoleName.trim() : roleChanged} onClick={() => void save()}
            className="flex-1 rounded-lg bg-blue-600 px-4 py-2 text-white hover:bg-blue-700 disabled:opacity-50">
            {saving ? text.validating : newRoleName !== null ? text.saveAsProjectRole : common.save}
          </button>
          <button type="button" onClick={onClose} className="rounded-lg border border-gray-300 px-4 py-2 text-gray-700 hover:bg-gray-50">
            {common.cancel}
          </button>
        </div>}
      </fieldset>
    </aside>
  );
}
