import { isCallToMethod } from '@sentry/bundler-plugins/rewriter';
import type { BaseNode, ProgramBody } from './transform';

// The entry of a Void app builds each Workflow class of `workflows/` with this helper. Void adds these
// Workflows to the Worker config in code, so no config file names them.
const WORKFLOW_FACTORY = '__createWorkflowEntrypoint';

/** Names of the `export const X = __createWorkflowEntrypoint(...)` statements in the entry of a Void app. */
export function voidWorkflowExports(ast: ProgramBody): string[] {
  const names: string[] = [];
  for (const node of ast.body) {
    if (node.type !== 'ExportNamedDeclaration') continue;
    const { declaration } = node as BaseNode & {
      declaration?: { declarations?: Array<{ id?: { name?: string }; init?: BaseNode | null }> } | null;
    };
    for (const { id, init } of declaration?.declarations ?? []) {
      if (id?.name && init && isCallToMethod(init, WORKFLOW_FACTORY)) names.push(id.name);
    }
  }
  return names;
}
