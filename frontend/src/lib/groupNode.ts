import type { NodeSpec, WorkflowGroupDefinition, WorkflowNodeDTO } from '@/types/workflow'

export function groupNodeType(group: WorkflowGroupDefinition): string {
  return `managed_${group.id}`.replace(/[^a-zA-Z0-9_]/g, '_')
}

export function groupToNodeSpec(group: WorkflowGroupDefinition, label = group.name): NodeSpec {
  return {
    type: groupNodeType(group),
    category: 'group',
    shortcut: 'toolbox',
    section: '节点组',
    label,
    icon: 'Boxes',
    description: `${group.nodes.length} 个节点 · ${group.inputs.length} 输入 · ${group.outputs.length} 输出`,
    inputs: group.inputs,
    outputs: group.outputs,
    config: group.config ?? [],
    executor: 'in_process',
    credits: { min: 0 },
    enabled: true,
    sort_order: 0,
    admin: {
      managed: true,
      editable: true,
      group,
    },
  }
}

export function specGroup(spec?: NodeSpec): WorkflowGroupDefinition | undefined {
  return spec?.admin?.group
}

export function instantiateSpecNode(
  spec: NodeSpec,
  nodeKey: string,
  position: { x: number; y: number },
): WorkflowNodeDTO {
  const group = specGroup(spec)
  return {
    node_key: nodeKey,
    type: group ? 'group_node' : spec.type,
    position_x: position.x,
    position_y: position.y,
    config_json: group ? { groupId: group.id, group, publishedType: spec.type } : {},
    inputs: group?.inputs ?? spec.inputs,
    outputs: group?.outputs ?? spec.outputs,
    status: 'idle',
    result: null,
  }
}
