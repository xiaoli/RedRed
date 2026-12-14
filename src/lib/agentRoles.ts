import type { AgentNode, AgentNodeData, AgentRole, AgentSettings, WorkflowNode } from '../types';
import { LocalizedError } from './i18n';

export const emptyAgentSettings: AgentSettings = { role: '', modelId: '', systemPrompt: '', pluginIds: [] };

export function resolveAgent(data: AgentNode['data'], roles: readonly AgentRole[]): AgentNodeData {
  if (!('roleId' in data)) return data;
  const role = roles.find(({ id }) => id === data.roleId);
  if (!role) throw new LocalizedError(({ file }) => file.missingAgentRole(data.roleId));
  return { ...role.data, label: data.label };
}

export function referencedRoleIds(nodes: readonly WorkflowNode[]) {
  return new Set(nodes.flatMap((node) =>
    node.type === 'agent' && 'roleId' in node.data ? [node.data.roleId] : []));
}
