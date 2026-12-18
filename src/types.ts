export type Values = Readonly<Record<string, string>>;
export type EnvLocale = 'ko' | 'en';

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
  /** 이 키 대신 쓸 수 있는 다른 키. 하나에 값이 있으면 이 키가 비어 있어도 채워진 것으로 본다. fields에 선언한 키만 쓴다. */
  alternatives?: readonly string[];
  /** 이 키의 옛 이름. 새 이름이 비어 있고 옛 이름에 값이 있으면 채워진 것으로 보고 새 이름을 권장한다. fields에 없는 이름만 쓴다. */
  renamedFrom?: string | readonly string[];
}

/** 값으로 켜지는 기능 묶음. 모든 키가 채워지면 켜짐, 일부 키에만 값이 있으면 일부만, 값이 없으면 꺼짐으로 본다. */
export interface EnvFeature {
  name: string;
  keys: readonly string[];
}

/** when 스위치가 켜졌거나 env 실행 환경일 때 권장하는 키. when과 env 중 하나만 쓴다. */
export type EnvRecommendation<TEnvironment extends string = string> = {
  keys: readonly string[];
  purpose: string;
} & (
  | { when: string; env?: never }
  | { env: TEnvironment | readonly TEnvironment[]; when?: never }
);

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
  /** 화면 문구 언어. 생략하면 'ko'. */
  locale?: EnvLocale;
  /** 코드 점검(scan) 범위와 규칙 */
  scan?: EnvScanConfig;
  title?: string;
  groupHeaders?: Record<string, string>;
  environment?: { key: string; values: readonly TEnvironment[] };
  /** 값으로 켜지는 기능 묶음이다. */
  features?: readonly EnvFeature[];
  /** --file을 생략했을 때 읽을 파일. 함수에는 선택한 환경이 전달된다. 같은 키는 앞 파일이 우선한다. */
  defaultFiles?: readonly string[] | ((env: string) => readonly string[]);
  /** 기동 검사는 통과하지만 해당 기능을 쓰려면 더 필요한 값 */
  recommendations?: readonly EnvRecommendation<TEnvironment>[];
  validate?: (values: Values) => ValidationIssue[];
  warnings?: (values: Values) => string[];
  isRetired?: (key: string) => boolean;
  /** fields에 없지만 라이브러리가 읽는 키인지 판정한다. */
  isLibraryKey?: (key: string) => boolean;
}

export interface EnvScanConfig {
  /** 읽을 폴더나 파일. rootDir 기준 상대 경로. 기본 ['src'] */
  include?: readonly string[];
  /** 더 건너뛸 파일. rootDir 기준 상대 경로('/' 구분)를 받아 true면 건너뛴다. 폴더를 훑어 찾은 파일에만 쓴다 */
  exclude?: (file: string) => boolean;
  /** 점검 범위 밖에 있어 코드를 읽을 수 없는 함수 중 첫 인자로 env 키 이름을 받는 함수. 예: 'env.get' */
  calls?: readonly string[];
  /** 선언하지 않고 코드에서 읽어도 되는 키 */
  ignore?: readonly string[] | ((key: string) => boolean);
}

export interface EnvCodeSite { file: string; line: number }
export interface EnvCodeKey { key: string; sites: EnvCodeSite[] }
export interface EnvUnknownRead { file: string; line: number; text: string }
export interface EnvScanResult {
  locale?: EnvLocale;
  /** 읽은 범위. include의 표시 경로 */
  include: string[];
  /** 읽은 소스 파일 수 */
  fileCount: number;
  /** 코드가 읽는 모든 키 */
  keys: EnvCodeKey[];
  /** 실패: 선언에 없고 허용되지도 않은 키 */
  undeclaredKeys: EnvCodeKey[];
  /** 실패: isRetired가 true인데 코드가 읽는 키 */
  retiredKeys: EnvCodeKey[];
  /** 경고: 코드만 보고 키를 알 수 없는 읽기 */
  unknownReads: EnvUnknownRead[];
  /** 경고: 파싱하지 못한 파일 */
  unreadFiles: { file: string; line: number; message: string }[];
  /** 정보: 선언했지만 코드에서 찾지 못한 키 */
  unreadFields: string[];
}

export interface EnvOptions {
  rootDir?: string;
  file?: string;
  /** 읽을 파일 목록. setup은 첫 파일에만 쓰고 나머지는 값만 읽는다. file과 함께 쓸 수 없다. */
  files?: readonly string[];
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
