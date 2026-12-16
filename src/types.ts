export type Values = Readonly<Record<string, string>>;

export type EnvUnit = 'ms' | 's' | 'min' | 'h' | 'day' | 'KB' | 'MB' | 'GB';
export type EnvValue =
  | { type: 'text' }
  | { type: 'boolean' }
  | { type: 'choice'; options: readonly string[] }
  | { type: 'number'; integer?: boolean; min?: number; max?: number }
  | { type: 'duration' };

export type RequiredCondition<TEnvironment extends string = string> =
  | boolean
  | { when: string }
  | { env: TEnvironment | readonly TEnvironment[] };

export interface EnvField<TEnvironment extends string = string> {
  group?: string;
  description?: string;
  /** 발급처, 설정 위치 또는 입력 방법. 공개 가능한 안내만 적는다. */
  source?: string;
  /** 별도 줄에 표시할 발급처 또는 문서 주소 */
  docsUrl?: string;
  required?: RequiredCondition<TEnvironment>;
  /** true/false로 저장하는 기능 스위치의 표시 이름 */
  toggle?: string;
  value?: EnvValue;
  unit?: EnvUnit;
  default?: string | ((env: string) => string | undefined);
  secret?: boolean;
  /** 필수인데 비어 있을 때 실행한다. 생성값은 항상 마스킹한다. */
  generate?: () => string;
  /** 기존 암호화 키를 유지한다. 비어 있을 때만 입력할 수 있으며 생성은 새 환경 확인 후에만 허용한다. */
  protect?: boolean;
}

export interface EnvKeyGroup {
  name: string;
  keys: string[];
  sectionComment?: string;
}

export interface ValidationIssue {
  key: string;
  type: string;
  /** 실제 입력값을 포함하지 않는 안내 문구 */
  message?: string;
}

export interface EnvConfig<TEnvironment extends string = string> {
  fields: Record<string, EnvField<TEnvironment>>;
  title?: string;
  groupHeaders?: Record<string, string>;
  environment?: { key: string; values: readonly TEnvironment[] };
  /** 기동 검사는 통과하지만 해당 기능을 쓰려면 더 필요한 값 */
  recommendations?: { when: string; keys: string[]; purpose: string }[];
  validate?: (values: Values) => ValidationIssue[];
  warnings?: (values: Values) => string[];
  isRetired?: (key: string) => boolean;
}

export interface EnvOptions {
  rootDir?: string;
  file?: string;
  env?: string;
}

export interface SetupPrompts {
  input(options: { message: string; default?: string }): Promise<string>;
  password(options: { message: string; mask: string }): Promise<string>;
  select(options: { message: string; choices: { name: string; value: string }[] }): Promise<string>;
  checkbox(options: {
    message: string;
    pageSize?: number;
    choices: { name: string; value: string }[];
  }): Promise<string[]>;
  confirm(options: { message: string; default: boolean }): Promise<boolean>;
}

export interface SetupOptions extends EnvOptions {
  clean?: boolean;
  prompts?: SetupPrompts;
  output?: (line: string) => void;
  mode?: 'auto' | 'editor' | 'prompts';
  terminal?: {
    stdin?: import('./editor/terminal').TerminalInput;
    stdout?: import('./editor/terminal').TerminalOutput;
    signal?: AbortSignal;
  };
}
