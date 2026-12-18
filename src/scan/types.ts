export type Node = any;
export type FileAst = any;
export type BabelParser = {
  parse(source: string, options: Record<string, unknown>): FileAst;
};
export type Scope = { parent?: Scope; kind: string; bindings: Map<string, Binding> };
export type BindingPath = Array<{ kind: 'object' | 'array'; key?: Node; index?: number; rest?: boolean }>;
export type BindingDefault = { node: Node; path: BindingPath };
export type Binding = {
  name: string;
  scope: Scope;
  node: Node;
  kind: string;
  init?: Node;
  pattern?: Node;
  path: BindingPath;
  defaults: BindingDefault[];
  assignments?: Array<{
    source: Node;
    path: BindingPath;
  }>;
  parameter?: { fn: Node; index: number };
  importSource?: string;
  importName?: string;
  changed?: boolean;
  mutated?: boolean;
  copy?: Node;
};
export type CallSite = { file: Info; call: Node; ownerCall?: Node; callbackValues?: Value[][] };
export type CallbackArgumentSite = { file: Info; call: Node; index: number };
export type ExportTarget = { file: Info; node?: Node; binding?: Binding; value?: Value };
export type EvaluationCache = WeakMap<Info, WeakMap<Node, FlowCache<CandidateResult>>>;
export type ScanState = {
  reference: boolean;
  rootDir?: string;
  moduleGraph?: Map<string, Info>;
  moduleAliases?: import('./modules').AliasConfig;
  activeTypeQueries: WeakSet<Node>;
  visitorKeys: Record<string, string[]>;
  sources: Map<string, string>;
  scanFiles: Set<string>;
  callTokenFiles: Map<string, string[]>;
  importTokenFiles: Map<string, string[]>;
  subclassTokenFiles: Map<string, string[]>;
  moduleSpecifierFiles: Map<string, string[]>;
  moduleConsumers: Map<string, string[]>;
  moduleConsumerExports: Map<string, Map<string, Set<string>>>;
  environmentExports: Set<string>;
  environmentFlowFiles: Set<string>;
  scanRelevantFiles: Set<string>;
  environmentReturnConsumers: WeakSet<Node>;
  ensureFile?: (file: string) => Info | undefined;
  ensureTokenFiles?: (token: string, purpose?: 'call' | 'import' | 'subclass') => void;
  ensureModuleConsumers?: (file: string, names?: string[]) => Info[];
  ensureFunctionConsumers?: (fn: { file: Info; node: Node }) => Info[];
  scheduleSourceExportSearch?: (file: Info) => void;
  indexParsedFile?: (file: Info) => void;
  onParse?: (file: string) => void;
  onFilterMiss?: (site: { file: string; line: number; text: string }) => void;
  callIndex: Map<string, CallSite[]>;
  targetNameCallIndex: Map<string, CallSite[]>;
  importedCallIndex: Map<string, CallSite[]>;
  callbackArgumentIndex: Map<string, CallbackArgumentSite[]>;
  callsByFile: Map<string, CallSite[]>;
  modulePathCache: Map<string, string | null>;
  candidates: Map<string, string[]>;
  fileExists: Map<string, boolean>;
  importValues: WeakMap<Binding, FlowCache<CandidateResult>>;
  bindingIds: WeakMap<Binding, number>;
  nextBindingId: number;
  exportValues: Map<string, FlowCache<ExportTarget | null>>;
  callSites: Map<string, FlowCache<CallSite[]>>;
  activeCallSiteSearch: Set<string>;
  functionTargets: WeakMap<Info, WeakMap<Node, FlowCache<Array<{ file: Info; node: Node }>>>>;
  bindingFunctionTargets: WeakMap<Binding, FlowCache<Array<{ file: Info; node: Node }>>>;
  callbackValueCache: WeakMap<Binding, FlowCache<CandidateResult>>;
  expressionValues: EvaluationCache;
  bindingValues: WeakMap<Binding, FlowCache<CandidateResult>>;
  sourceBindingValues: WeakMap<Binding, Map<string, FlowCache<boolean>>>;
  environmentPathBindings: WeakMap<Binding, FlowCache<string[][]>>;
  typeValues: EvaluationCache;
  classTypeValues: EvaluationCache;
  environmentTypeValues: WeakMap<Node, BooleanFlowCache>;
  typePathValues: WeakMap<Node, Map<string, BooleanFlowCache>>;
  classProperties: Map<string, FlowCache<CandidateResult>>;
  classChildren: Map<string, Array<{ file: Info; node: Node }>>;
  classParentSearchDone: Set<string>;
  sourceExportsSearched: Set<string>;
  tokenSearchActive: Set<string>;
  tokenSearchDone: Set<string>;
  moduleConsumerSearchDone: Set<string>;
  functionEnvReturnStack: Array<{ file: Info; fn: Node; key: string }>;
  functionEnvReturnActive: Map<string, number>;
  functionEnvReturnCycle: Map<string, { file: Info; fn: Node }>;
  sourceCycleVersion: number;
  flowBindings: Map<string, WeakSet<Binding>>;
  environmentPaths: Map<Binding, string[][]>;
  environmentPathsCache: WeakMap<Node, FlowCache<string[][]>>;
  environmentPathsContextCache: WeakMap<Node, Map<string, FlowCache<string[][]>>>;
  environmentPathsCacheEnabled: boolean;
  parameterPatternFlows: WeakMap<Node, 'process' | 'env'>;
  resolutionConfigs: Map<string, import('./modules').AliasConfig>;
  packageImports: Map<string, Record<string, unknown>>;
  exportNameTextCache: Map<string, boolean>;
  returnSourceStack: string[];
  returnSourceActive: Map<string, number>;
  returnSourceCycle: Set<string>;
  wrapperValues: Map<string, FlowCache<Context>>;
  activeBindings: Binding[];
  activeBindingIndex: Map<Binding, number>;
  activeContainerExpansions: WeakMap<Info, WeakSet<Node>>;
  activeFunctions: Set<string>;
  cycleVersion: number;
  truncationVersion: number;
  depthTruncationVersion: number;
  valueTruncationVersion: number;
  flowVersion: number;
};
export type Info = {
  abs: string;
  display: string;
  source: string;
  environmentHintOffsets: number[];
  lineStarts: number[];
  ast: FileAst;
  scanNodes?: Node[];
  parents: WeakMap<Node, Node>;
  scopes: WeakMap<Node, Scope>;
  declarations: WeakSet<Node>;
  potentialEnv: WeakMap<Node, FlowCache<boolean>>;
  potentialConfig: WeakMap<Node, FlowCache<boolean>>;
  potentialProcess: WeakMap<Node, FlowCache<boolean>>;
  potentialEnvFlow: WeakMap<Node, FlowCache<boolean>>;
  potentialConfigFlow: WeakMap<Node, FlowCache<boolean>>;
  potentialProcessFlow: WeakMap<Node, FlowCache<boolean>>;
  functionEnvReturnCache: WeakMap<Node, FlowCache<boolean>>;
  returnSourceCache: WeakMap<Node, Map<string, FlowCache<boolean>>>;
  functionReturns: WeakMap<Node, Node[]>;
  fastEnvironmentCandidateCache: WeakMap<Node, FlowCache<boolean>>;
  environmentCandidateCache: WeakMap<Node, FlowCache<boolean>>;
  containsEnvironmentCache: WeakMap<Node, FlowCache<boolean>>;
  maybeEnvironmentSources: WeakMap<Node, FlowCache<boolean>>;
  maybeEnvironmentBindings: WeakMap<Binding, FlowCache<boolean>>;
  visitorKeys: Record<string, string[]>;
  state: ScanState;
  report: boolean;
};
export type Value =
  | { kind: 'string'; value: string }
  | { kind: 'number'; value: number }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'object'; file: Info; node: Node }
  | { kind: 'array'; file: Info; node: Node }
  | { kind: 'process' }
  | { kind: 'env'; label: string }
  | { kind: 'config'; label: string }
  | { kind: 'function'; file: Info; node: Node }
  | { kind: 'class'; file: Info; node: Node }
  | { kind: 'module'; file: Info; specifier: string }
  | { kind: 'enum'; file: Info; node: Node }
  | { kind: 'enum-member'; file: Info; node: Node }
  | { kind: 'unknown' };
export type Context = { parent?: Context; args: Map<Binding, Value[]>; depth: number };
export type CandidateResult = { values: Value[]; incomplete: boolean };
export type FlowCache<T> = {
  version: number;
  value: T;
  depthBudget?: number;
  depthTruncated?: boolean;
  valueTruncated?: boolean;
};
export type BooleanFlowCache = {
  version: number;
  value: boolean;
  cycleVersion: number;
  sourceCycleVersion: number;
  truncationVersion: number;
};
export type ReadKind = { kind: 'env' | 'config'; keyNode?: Node; site: Node; text: string; callee?: Node; result?: CandidateResult };
export type FallbackSite = { file: string; line: number; key: string };
export type UnaccountedSite = { file: string; line: number; text: string };

export const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
export const KEY_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const CALL_NAME = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;
export const CALL_KEY = /^[A-Z_][A-Z0-9_]*$/;
export const MAX_VALUES = 500;
export const MAX_DEPTH = 16;

export function createScanState(visitorKeys: Record<string, string[]>, reference = false): ScanState {
  return {
    reference,
    activeTypeQueries: new WeakSet(),
    visitorKeys,
    sources: new Map(),
    scanFiles: new Set(),
    callTokenFiles: new Map(),
    importTokenFiles: new Map(),
    subclassTokenFiles: new Map(),
    moduleSpecifierFiles: new Map(),
    moduleConsumers: new Map(),
    moduleConsumerExports: new Map(),
    environmentExports: new Set(),
    environmentFlowFiles: new Set(),
    scanRelevantFiles: new Set(),
    environmentReturnConsumers: new WeakSet(),
    callIndex: new Map(),
    targetNameCallIndex: new Map(),
    importedCallIndex: new Map(),
    callbackArgumentIndex: new Map(),
    callsByFile: new Map(),
    modulePathCache: new Map(),
    candidates: new Map(),
    fileExists: new Map(),
    importValues: new WeakMap(),
    bindingIds: new WeakMap(),
    nextBindingId: 1,
    exportValues: new Map(),
    callSites: new Map(),
    activeCallSiteSearch: new Set(),
    functionTargets: new WeakMap(),
    bindingFunctionTargets: new WeakMap(),
    callbackValueCache: new WeakMap(),
    expressionValues: new WeakMap(),
    bindingValues: new WeakMap(),
    sourceBindingValues: new WeakMap(),
    environmentPathBindings: new WeakMap(),
    typeValues: new WeakMap(),
    classTypeValues: new WeakMap(),
    environmentTypeValues: new WeakMap(),
    typePathValues: new WeakMap(),
    classProperties: new Map(),
    classChildren: new Map(),
    classParentSearchDone: new Set(),
    sourceExportsSearched: new Set(),
    tokenSearchActive: new Set(),
    tokenSearchDone: new Set(),
    moduleConsumerSearchDone: new Set(),
    functionEnvReturnStack: [],
    functionEnvReturnActive: new Map(),
    functionEnvReturnCycle: new Map(),
    sourceCycleVersion: 0,
    flowBindings: new Map([
      ['process', new WeakSet()], ['env', new WeakSet()], ['config', new WeakSet()],
    ]),
    environmentPaths: new Map(),
    environmentPathsCache: new WeakMap(),
    environmentPathsContextCache: new WeakMap(),
    environmentPathsCacheEnabled: false,
    parameterPatternFlows: new WeakMap(),
    resolutionConfigs: new Map(),
    packageImports: new Map(),
    exportNameTextCache: new Map(),
    returnSourceStack: [],
    returnSourceActive: new Map(),
    returnSourceCycle: new Set(),
    wrapperValues: new Map(),
    activeBindings: [],
    activeBindingIndex: new Map(),
    activeContainerExpansions: new WeakMap(),
    activeFunctions: new Set(),
    cycleVersion: 0,
    truncationVersion: 0,
    depthTruncationVersion: 0,
    valueTruncationVersion: 0,
    flowVersion: 0,
  };
}

