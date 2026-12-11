/* eslint-disable max-lines */
import type {
  BaseNode,
  CallExpressionNode,
  ClassDeclarationNode,
  ImportDeclarationNode,
  ProgramBody,
  VariableDeclarationNode,
} from './ast';
import { collectPatternNames, exportedName } from './ast';

/** A read of a binding that the module imports. */
export interface ImportedReference {
  /** The module specifier of the import. */
  module: string;
  /** The export the binding stands for. `default` for a default import. */
  name: string;
  /**
   * The expression that reads the binding: an identifier, or a member
   * expression on a namespace import (`ns.name`). In a JSX element name it
   * is a `JSXIdentifier` or a `JSXMemberExpression`.
   */
  node: BaseNode;
  /** The call when `node` is its callee. */
  call?: CallExpressionNode;
  /** Whether `node` is the local name of an `export { ... }` specifier. */
  exported?: boolean;
}

type Wanted = (module: string, name: string) => boolean;

interface ImportedBindings {
  named: Map<string, { module: string; name: string }>;
  namespaces: Map<string, string>;
}

type AnyNode = BaseNode & Record<string, unknown>;
type Handler = (node: AnyNode, parent: AnyNode | undefined, key: string | undefined) => void;

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const KEYED_TYPES = new Set([
  'Property',
  'MethodDefinition',
  'PropertyDefinition',
  'AccessorProperty',
  'TSAbstractMethodDefinition',
  'TSAbstractPropertyDefinition',
]);
// TypeScript nodes that hold a runtime expression. Every other TypeScript
// node only holds types.
const TS_EXPRESSION_TYPES = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'TSInstantiationExpression',
  'TSExportAssignment',
]);
const SKIPPED_KEYS = new Set(['type', 'start', 'end', 'range', 'loc']);

/**
 * Every read of a binding that the module imports, for the imports that
 * `wanted` accepts by module specifier and export name. A namespace import
 * counts when it is read with a static member (`ns.name`, `ns['name']`).
 * A read that a local declaration of the same name shadows does not count.
 * Type-only imports do not count.
 */
export function findImportedReferences(ast: ProgramBody, wanted: Wanted): ImportedReference[] {
  const bindings = collectImportedBindings(ast, wanted);
  if (bindings.named.size === 0 && bindings.namespaces.size === 0) return [];

  const references: ImportedReference[] = [];
  const scopes: Set<string>[] = [];
  const shadowed = (name: string): boolean => scopes.some(scope => scope.has(name));

  const visitPattern = (pattern: unknown): void => {
    // Only default values and computed keys in a pattern read bindings.
    if (!isNode(pattern)) return;
    switch (pattern.type) {
      case 'AssignmentPattern':
        visitPattern(pattern.left);
        visit(pattern.right, pattern, 'right');
        break;
      case 'ObjectPattern':
        for (const property of (pattern.properties as AnyNode[] | undefined) ?? []) {
          if (property.type === 'RestElement') {
            visitPattern(property.argument);
            continue;
          }
          if (property.computed) visit(property.key, property, 'key');
          visitPattern(property.value);
        }
        break;
      case 'ArrayPattern':
        for (const element of (pattern.elements as unknown[] | undefined) ?? []) visitPattern(element);
        break;
      case 'RestElement':
        visitPattern(pattern.argument);
        break;
      case 'TSParameterProperty':
        visitPattern(pattern.parameter);
        break;
      case 'Identifier':
        break;
      default:
        // An assignment target such as `obj.prop` in `[obj.prop] = list`.
        visit(pattern, undefined, undefined);
    }
  };

  const visitChildren = (node: AnyNode): void => {
    for (const key of Object.keys(node)) {
      if (SKIPPED_KEYS.has(key)) continue;
      const value = node[key];
      if (Array.isArray(value)) {
        for (const child of value) visit(child, node, key);
      } else {
        visit(value, node, key);
      }
    }
  };

  const withScope = (names: string[], body: () => void): void => {
    scopes.push(new Set(names));
    body();
    scopes.pop();
  };

  const record = (
    reference: Omit<ImportedReference, 'call'>,
    parent: AnyNode | undefined,
    key: string | undefined,
  ): void => {
    const call = parent?.type === 'CallExpression' && key === 'callee' ? (parent as CallExpressionNode) : undefined;
    if (call) references.push({ ...reference, call });
    else if (parent?.type === 'ExportSpecifier') references.push({ ...reference, exported: true });
    else references.push(reference);
  };

  const visitEach = (node: AnyNode, key: string): void => {
    for (const child of (node[key] as unknown[] | undefined) ?? []) visit(child, node, key);
  };

  const visitFunction: Handler = node => {
    const names: string[] = [];
    for (const param of (node.params as AnyNode[] | undefined) ?? []) collectPatternNames(param, names);
    const id = node.id as AnyNode | null | undefined;
    if (node.type === 'FunctionExpression' && id) names.push(id.name as string);
    collectVarNames(node.body, names);
    withScope(names, () => {
      for (const param of (node.params as AnyNode[] | undefined) ?? []) visitPattern(param);
      visitEach(node, 'decorators');
      visit(node.body, node, 'body');
    });
  };

  const visitClass: Handler = node => {
    const id = (node as unknown as ClassDeclarationNode).id;
    const visitParts = (): void => {
      visitEach(node, 'decorators');
      visit(node.superClass, node, 'superClass');
      visit(node.body, node, 'body');
    };
    if (node.type === 'ClassExpression' && id) withScope([id.name], visitParts);
    else visitParts();
  };

  const visitBlock: Handler = node => withScope(lexicalNames(node.body), () => visitChildren(node));
  const visitFor: Handler = node => {
    const head = (node.type === 'ForStatement' ? node.init : node.left) as AnyNode | null | undefined;
    withScope(head ? lexicalNames([head]) : [], () => visitChildren(node));
  };
  const visitKeyed: Handler = node => {
    if (node.computed) visit(node.key, node, 'key');
    visitEach(node, 'decorators');
    visit(node.value, node, 'value');
  };
  const skip: Handler = () => undefined;

  const handlers: Record<string, Handler> = {
    Identifier: (node, parent, key) => {
      const name = node.name as string;
      const imported = bindings.named.get(name);
      if (imported && isReadPosition(parent, key) && !shadowed(name)) record({ ...imported, node }, parent, key);
    },
    MemberExpression: (node, parent, key) => {
      const object = node.object as AnyNode | undefined;
      const objectName = object?.type === 'Identifier' ? (object.name as string) : undefined;
      const namespace = objectName !== undefined ? bindings.namespaces.get(objectName) : undefined;
      const name = namespace !== undefined ? staticMemberName(node) : undefined;
      if (namespace !== undefined && name !== undefined && !shadowed(objectName as string)) {
        if (wanted(namespace, name)) record({ module: namespace, name, node }, parent, key);
        return;
      }
      visit(node.object, node, 'object');
      if (node.computed) visit(node.property, node, 'property');
    },
    // A JSX element name reads a binding when it is capitalized (`<A>`) or
    // a member of a namespace import (`<ns.A>`).
    JSXIdentifier: (node, parent, key) => {
      const name = node.name as string;
      const imported = bindings.named.get(name);
      const isElementName =
        (parent?.type === 'JSXOpeningElement' || parent?.type === 'JSXClosingElement') && key === 'name';
      if (imported && isElementName && !/^[a-z]/.test(name) && !shadowed(name)) {
        record({ ...imported, node }, parent, key);
      }
    },
    JSXMemberExpression: (node, parent, key) => {
      const object = node.object as AnyNode | undefined;
      const objectName = object?.type === 'JSXIdentifier' ? (object.name as string) : undefined;
      const namespace = objectName !== undefined ? bindings.namespaces.get(objectName) : undefined;
      const name = (node.property as AnyNode | undefined)?.name as string | undefined;
      if (namespace !== undefined && name !== undefined && !shadowed(objectName as string)) {
        if (wanted(namespace, name)) record({ module: namespace, name, node }, parent, key);
      }
    },
    FunctionDeclaration: visitFunction,
    FunctionExpression: visitFunction,
    ArrowFunctionExpression: visitFunction,
    ClassDeclaration: visitClass,
    ClassExpression: visitClass,
    BlockStatement: visitBlock,
    StaticBlock: visitBlock,
    TSModuleBlock: visitBlock,
    ForStatement: visitFor,
    ForInStatement: visitFor,
    ForOfStatement: visitFor,
    SwitchStatement: node => {
      visit(node.discriminant, node, 'discriminant');
      const statements = ((node.cases as AnyNode[] | undefined) ?? []).flatMap(
        switchCase => (switchCase.consequent as unknown[] | undefined) ?? [],
      );
      withScope(lexicalNames(statements), () => visitEach(node, 'cases'));
    },
    CatchClause: node => {
      const names: string[] = [];
      collectPatternNames(node.param as AnyNode | null | undefined, names);
      withScope(names, () => {
        visitPattern(node.param);
        visit(node.body, node, 'body');
      });
    },
    VariableDeclarator: node => {
      visitPattern(node.id);
      visit(node.init, node, 'init');
    },
    AssignmentExpression: node => {
      visitPattern(node.left);
      visit(node.right, node, 'right');
    },
    ImportDeclaration: skip,
    ExportAllDeclaration: skip,
    MetaProperty: skip,
    ExportNamedDeclaration: node => {
      if (!node.source) visitChildren(node);
    },
    ExportSpecifier: node => visit(node.local, node, 'local'),
    LabeledStatement: node => visit(node.body, node, 'body'),
    BreakStatement: skip,
    ContinueStatement: skip,
    Property: visitKeyed,
    MethodDefinition: visitKeyed,
    PropertyDefinition: visitKeyed,
    AccessorProperty: visitKeyed,
    TSAbstractMethodDefinition: visitKeyed,
    TSAbstractPropertyDefinition: visitKeyed,
    TSModuleDeclaration: node => visit(node.body, node, 'body'),
    TSParameterProperty: node => visitPattern(node.parameter),
  };

  function visit(value: unknown, parent: AnyNode | undefined, key: string | undefined): void {
    if (!isNode(value)) return;
    const handler = handlers[value.type];
    if (handler) {
      handler(value, parent, key);
    } else if (TS_EXPRESSION_TYPES.has(value.type)) {
      visit(value.expression, value, 'expression');
    } else if (!value.type.startsWith('TS')) {
      visitChildren(value);
    }
  }

  for (const statement of ast.body) visit(statement, undefined, undefined);
  return references;
}

function collectImportedBindings(ast: ProgramBody, wanted: Wanted): ImportedBindings {
  const bindings: ImportedBindings = { named: new Map(), namespaces: new Map() };

  for (const node of ast.body) {
    if (node.type !== 'ImportDeclaration') continue;
    const importNode = node as ImportDeclarationNode;
    const module = importNode.source?.value;
    if (typeof module !== 'string' || importNode.importKind === 'type') continue;

    for (const specifier of importNode.specifiers ?? []) {
      const local = specifier.local?.name;
      if (!local || specifier.importKind === 'type') continue;
      if (specifier.type === 'ImportNamespaceSpecifier') {
        bindings.namespaces.set(local, module);
        continue;
      }
      const name = specifier.type === 'ImportDefaultSpecifier' ? 'default' : exportedName(specifier.imported);
      if (name !== undefined && wanted(module, name)) bindings.named.set(local, { module, name });
    }
  }

  return bindings;
}

/** Whether an identifier at `parent[key]` reads a binding rather than naming a key or label. */
function isReadPosition(parent: AnyNode | undefined, key: string | undefined): boolean {
  if (!parent) return true;
  if (parent.type === 'MemberExpression' && key === 'property') return !!parent.computed;
  if (KEYED_TYPES.has(parent.type) && key === 'key') return !!parent.computed;
  return true;
}

function staticMemberName(node: AnyNode): string | undefined {
  const property = node.property as AnyNode | undefined;
  if (!property) return undefined;
  if (!node.computed) return property.type === 'Identifier' ? (property.name as string) : undefined;
  return property.type === 'Literal' && typeof property.value === 'string' ? property.value : undefined;
}

/** The names that `let`, `const`, class and function declarations among `statements` bind in their block. */
function lexicalNames(statements: unknown): string[] {
  const names: string[] = [];
  if (!Array.isArray(statements)) return names;
  for (const statement of statements as AnyNode[]) {
    if (!isNode(statement)) continue;
    if (statement.type === 'VariableDeclaration' && statement.kind !== 'var') {
      for (const declarator of (statement as unknown as VariableDeclarationNode).declarations ?? []) {
        collectPatternNames(declarator.id, names);
      }
    } else if (
      statement.type === 'FunctionDeclaration' ||
      statement.type === 'ClassDeclaration' ||
      statement.type === 'TSEnumDeclaration'
    ) {
      const id = statement.id as AnyNode | null | undefined;
      if (id?.type === 'Identifier') names.push(id.name as string);
    }
  }
  return names;
}

/** Adds the names that `var` declarations in a function body bind, without entering nested functions. */
function collectVarNames(body: unknown, names: string[]): void {
  if (Array.isArray(body)) {
    for (const child of body) collectVarNames(child, names);
    return;
  }
  if (!isNode(body) || FUNCTION_TYPES.has(body.type)) return;
  if (body.type === 'VariableDeclaration' && body.kind === 'var') {
    for (const declarator of (body as unknown as VariableDeclarationNode).declarations ?? []) {
      collectPatternNames(declarator.id, names);
    }
  }
  for (const key of Object.keys(body)) {
    if (!SKIPPED_KEYS.has(key)) collectVarNames(body[key], names);
  }
}

function isNode(value: unknown): value is AnyNode {
  return !!value && typeof value === 'object' && typeof (value as BaseNode).type === 'string';
}
