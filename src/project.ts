import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import type { EnvConfig, EnvKeyGroup, EnvUnit, EnvValue, Values } from './types';
import { checkValue, ruleText } from './values';

const SECRET_KEY = /(SECRET|PASSWORD|TOKEN|PRIVATE_KEY|API_KEY|INVOKE_URL|_KEY$|_KEY_)/;

export function randomSecret(): string {
  return randomBytes(32).toString('base64url');
}

export function hasValue(value: string | undefined): value is string {
  return !!value?.trim();
}

export function displayTarget(root: string, target: string): string {
  const relative = path.relative(root, target);
  if (relative === '') return path.basename(target);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return target;
  return relative;
}

/** 설정, 점검, 안내가 같은 필수 조건과 공개 가능한 기본값을 사용한다. */
export class Project {
  readonly groups: EnvKeyGroup[];
  readonly keys: string[];
  readonly toggles: string[];
  readonly env: string;

  constructor(
    readonly config: EnvConfig,
    env?: string,
  ) {
    const { fields, environment, recommendations = [] } = config;
    this.env = env ?? environment?.values[0] ?? '';
    this.keys = Object.keys(fields);
    this.toggles = this.keys.filter((key) => fields[key].toggle);
    if (environment) {
      if (!this.keys.includes(environment.key) || !environment.values.length) {
        throw new Error('환경 키와 지원하는 환경을 지정하세요.');
      }
      if (!environment.values.includes(this.env))
        throw new Error(`지원하지 않는 --env 값입니다: ${this.env}`);
    }

    const groups = new Map<string, EnvKeyGroup>();
    for (const [key, field] of Object.entries(fields)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`잘못된 env 키 이름: ${key}`);
      if (typeof field.required === 'object') {
        if ('when' in field.required && !this.toggles.includes(field.required.when)) {
          throw new Error(`${key}의 필수 조건에 지정한 스위치가 없습니다: ${field.required.when}`);
        }
        if ('env' in field.required) {
          const environments =
            typeof field.required.env === 'string' ? [field.required.env] : field.required.env;
          if (
            !environment ||
            !environments.length ||
            environments.some((value) => !environment.values.includes(value))
          ) {
            throw new Error(`${key}의 필수 조건에 지정한 환경이 없습니다.`);
          }
        }
      }
      const name = field.group ?? '기타';
      if (!groups.has(name))
        groups.set(name, { name, keys: [], sectionComment: config.groupHeaders?.[name] });
      groups.get(name)!.keys.push(key);
    }
    for (const { when, keys } of recommendations) {
      if (!this.toggles.includes(when) || keys.some((key) => !this.keys.includes(key))) {
        throw new Error('추가 설정에 지정한 스위치 또는 키가 없습니다.');
      }
    }
    this.groups = [...groups.values()];
  }

  secret(key: string): boolean {
    const field = this.config.fields[key];
    return !!field.generate || !!field.protect || (field.secret ?? SECRET_KEY.test(key));
  }

  suggestion(key: string): string | undefined {
    if (this.secret(key)) return undefined;
    if (this.config.environment?.key === key) return this.env;
    const fallback = this.config.fields[key].default;
    return typeof fallback === 'function' ? fallback(this.env) : fallback;
  }

  valueOf(key: string): EnvValue {
    const field = this.config.fields[key];
    if (field.toggle) return { type: 'boolean' };
    if (this.config.environment?.key === key) {
      return { type: 'choice', options: this.config.environment.values };
    }
    return field.value ?? { type: 'text' };
  }

  unitOf(key: string): EnvUnit | undefined {
    return this.config.fields[key].unit;
  }

  rule(key: string): string | undefined {
    return ruleText(this.valueOf(key), this.unitOf(key));
  }

  enabled(key: string, values: Values): boolean {
    return (values[key] ?? this.suggestion(key)) === 'true';
  }

  required(key: string, values: Values): boolean {
    const { required } = this.config.fields[key];
    if (typeof required !== 'object') return !!required;
    if ('when' in required) return this.enabled(required.when, values);
    const environments = typeof required.env === 'string' ? [required.env] : required.env;
    return environments.includes(this.env);
  }

  recommendations(values: Values) {
    return (this.config.recommendations ?? [])
      .filter((item) => this.enabled(item.when, values))
      .map((item) => ({ ...item, keys: item.keys.filter((key) => !hasValue(values[key])) }))
      .filter((item) => item.keys.length);
  }

  effectiveValues(values: Values): Values {
    const environment = this.config.environment;
    return environment ? { ...values, [environment.key]: this.env } : values;
  }

  validate(values: Values) {
    const configuredIssues = [...(this.config.validate?.(this.effectiveValues(values)) ?? [])];
    const templateIssues = [] as { key: string; type: string; message: string }[];
    for (const key of this.keys) {
      const raw = values[key];
      if (this.toggles.includes(key)) {
        if (raw !== undefined && !['true', 'false'].includes(raw)) {
          templateIssues.push({ key, type: 'boolean', message: 'true 또는 false를 입력하세요.' });
        }
        continue;
      }
      if (raw === undefined || !raw.trim()) continue;
      const issue = checkValue(this.valueOf(key), raw);
      if (issue) templateIssues.push({ key, ...issue });
    }
    const templateByKey = new Map<string, (typeof templateIssues)[number]>();
    for (const issue of templateIssues) {
      if (!templateByKey.has(issue.key)) templateByKey.set(issue.key, issue);
    }
    const configuredByKey = new Map<string, (typeof configuredIssues)[number]>();
    for (const issue of configuredIssues) {
      if (!configuredByKey.has(issue.key)) configuredByKey.set(issue.key, issue);
    }
    return [
      ...[...configuredByKey].filter(([key]) => !templateByKey.has(key)).map(([, issue]) => issue),
      ...templateByKey.values(),
    ];
  }

  label(key: string, values: Values = {}): string {
    const { required } = this.config.fields[key];
    if (key === this.config.environment?.key) return '실행 환경';
    if (required === true) return '필수';
    if (typeof required === 'object') {
      if ('when' in required) return `${required.when}=true일 때 필수`;
      if (this.required(key, values)) return `${this.env}에서 필수`;
      const environments = typeof required.env === 'string' ? [required.env] : required.env;
      return `생략 가능 (${environments.join(', ')}에서는 필수)`;
    }
    const usage = this.config.recommendations?.find((item) => item.keys.includes(key));
    return usage ? `생략 가능 (${usage.purpose} 시 필요)` : '생략 가능';
  }

  help(key: string): string[] {
    const { description, source, docsUrl, generate, protect } = this.config.fields[key];
    return [
      ...(description ? [description] : []),
      ...(source ? [`준비 방법: ${source}`] : []),
      ...(docsUrl ? [docsUrl] : []),
      ...(generate
        ? [
            protect
              ? '기존 키 입력이 기본입니다. 비어 있을 때 새 환경임을 확인해야 새 키를 생성합니다.'
              : '필수값이 비어 있으면 자동 생성합니다. 기존 값은 유지합니다.',
          ]
        : []),
      ...(protect && !generate
        ? ['기존 키를 보호하며 교체하지 않습니다. 비어 있으면 기존 키 입력이 기본입니다.']
        : []),
    ];
  }

  guide(onlyKey?: string): string[] {
    if (onlyKey && !this.keys.includes(onlyKey)) throw new Error(`등록되지 않은 환경 변수입니다: ${onlyKey}`);
    const lines = [`환경 변수 안내${this.env ? ` (${this.env})` : ''}. .env를 읽거나 변경하지 않습니다.`];
    for (const group of this.groups) {
      if (onlyKey && !group.keys.includes(onlyKey)) continue;
      lines.push('', group.sectionComment?.replace(/^#\s*/, '') ?? `[${group.name}]`);
      for (const key of onlyKey ? [onlyKey] : group.keys) {
        const value = this.suggestion(key);
        const fallback = this.required(key, {}) ? '추천' : '기본값';
        lines.push(`  [${this.label(key)}] ${key}${value ? ` (${fallback} ${value})` : ''}`);
        const rule = this.rule(key);
        if (rule) lines.push(`    ${rule}`);
        for (const line of this.help(key)) lines.push(`    ${line}`);
      }
    }
    return lines;
  }
}
