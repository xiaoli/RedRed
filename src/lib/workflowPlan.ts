import type { AgentRole, AgentSettings } from '../types';

export type PlannedRoleChoice = { kind: 'existing'; roleId: string } | { kind: 'new'; name: string };

type ConditionFieldType = 'boolean' | 'string';

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

// The planner adds required output fields to Agents whose output controls a condition.
export function requiredOutputFields(schema: AgentSettings['outputSchema']): Map<string, ConditionFieldType> {
  const fields = new Map<string, ConditionFieldType>();
  const properties = record(schema?.properties);
  if (!properties || !Array.isArray(schema?.required)) return fields;

  for (const field of schema.required) {
    if (typeof field !== 'string') continue;
    const propertyType = record(properties[field])?.type;
    const type = Array.isArray(propertyType) && propertyType.length === 1 ? propertyType[0] : propertyType;
    if (type === 'boolean' || type === 'string') fields.set(field, type);
  }
  return fields;
}

export function fitsPlannedOutput(role: AgentRole, plannedSchema: AgentSettings['outputSchema']): boolean {
  const required = requiredOutputFields(plannedSchema);
  if (required.size === 0) return true;
  const available = requiredOutputFields(role.data.outputSchema);
  return [...required].every(([field, type]) => available.get(field) === type);
}
