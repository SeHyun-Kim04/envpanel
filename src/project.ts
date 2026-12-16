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
  private readonly renamedFromByKey = new Map<string, string[]>();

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
    const renamed = new Map<string, string>();
    for (const [key, field] of Object.entries(fields)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`잘못된 env 키 이름: ${key}`);
      for (const alternative of field.alternatives ?? []) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alternative)) {
          throw new Error(`잘못된 대체 env 키 이름: ${alternative}`);
        }
        if (alternative === key) throw new Error(`${key}의 대체 키는 자기 자신일 수 없습니다.`);
        if (!this.keys.includes(alternative)) throw new Error(`${key}의 대체 키가 fields에 없습니다: ${alternative}`);
      }
      const oldNames = field.renamedFrom === undefined
        ? []
        : typeof field.renamedFrom === 'string'
          ? [field.renamedFrom]
          : [...new Set(field.renamedFrom)];
      this.renamedFromByKey.set(key, oldNames);
      for (const oldKey of oldNames) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(oldKey)) {
          throw new Error(`잘못된 옛 env 키 이름: ${oldKey}`);
        }
        if (oldKey === key) throw new Error(`${key}의 옛 이름은 자기 자신일 수 없습니다.`);
        if (this.keys.includes(oldKey)) throw new Error(`옛 이름은 fields에 있는 이름을 쓸 수 없습니다: ${oldKey}`);
        if (renamed.has(oldKey) && renamed.get(oldKey) !== key) {
          throw new Error(`옛 이름을 두 번 지정할 수 없습니다: ${oldKey}`);
        }
        renamed.set(oldKey, key);
      }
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
    for (const recommendation of recommendations) {
      if (recommendation.keys.some((key) => !this.keys.includes(key))) {
        throw new Error('추가 설정에 지정한 스위치 또는 키가 없습니다.');
      }
      if (recommendation.when !== undefined) {
        if (!this.toggles.includes(recommendation.when)) {
          throw new Error('추가 설정에 지정한 스위치 또는 키가 없습니다.');
        }
      } else if (recommendation.env !== undefined) {
        const environments = typeof recommendation.env === 'string'
          ? [recommendation.env]
          : recommendation.env;
        if (!environment || !environments.length || environments.some((value) => !environment.values.includes(value))) {
          throw new Error('환경 권장에 지정한 환경 또는 키가 없습니다.');
        }
      }
    }
    const featureNames = new Set<string>();
    for (const feature of config.features ?? []) {
      if (featureNames.has(feature.name)) throw new Error(`기능 묶음 이름이 겹칩니다: ${feature.name}`);
      featureNames.add(feature.name);
      if (!feature.name.trim() || !feature.keys.length || feature.keys.some((key) => !this.keys.includes(key))) {
        throw new Error('기능 묶음에 지정한 이름 또는 키가 없습니다.');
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

  storedValue(key: string, values: Values): string | undefined {
    if (values[key] !== undefined) return values[key];
    return this.oldNames(key)
      .map((oldKey) => values[oldKey])
      .find((value) => value !== undefined);
  }

  enabled(key: string, values: Values): boolean {
    return (this.storedValue(key, values) ?? this.suggestion(key)) === 'true';
  }

  filled(key: string, values: Values): boolean {
    return hasValue(values[key]) || this.oldNames(key).some((oldKey) => hasValue(values[oldKey]));
  }

  satisfied(key: string, values: Values): boolean {
    if (this.filled(key, values)) return true;
    return (this.config.fields[key].alternatives ?? []).some((alternative) => this.filled(alternative, values));
  }

  private oldNames(key: string): string[] {
    return this.renamedFromByKey.get(key) ?? [];
  }

  features(values: Values): {
    name: string;
    keys: string[];
    state: 'on' | 'partial' | 'off';
    missing: string[];
  }[] {
    return (this.config.features ?? []).map(({ name, keys }) => {
      const missing = keys.filter((key) => !this.satisfied(key, values));
      const hasFilledKey = keys.some((key) => this.filled(key, values));
      const state: 'on' | 'partial' | 'off' = missing.length === 0 ? 'on' : hasFilledKey ? 'partial' : 'off';
      return {
        name,
        keys: [...keys],
        state,
        missing: state === 'partial' ? [...missing] : [],
      };
    });
  }

  legacyInUse(values: Values): { key: string; preferred: string }[] {
    const used: { key: string; preferred: string }[] = [];
    for (const preferred of this.keys) {
      if (hasValue(values[preferred])) continue;
      for (const key of this.oldNames(preferred)) {
        if (hasValue(values[key])) used.push({ key, preferred });
      }
    }
    return used;
  }

  renamedTo(key: string): string | undefined {
    return this.keys.find((preferred) => this.oldNames(preferred).includes(key));
  }

  isRetiredKey(key: string, values: Values): boolean {
    return !this.keys.includes(key) && !!this.config.isRetired?.(key) &&
      !this.legacyInUse(values).some((item) => item.key === key);
  }

  required(key: string, values: Values): boolean {
    const { required } = this.config.fields[key];
    if (typeof required !== 'object') return !!required;
    if ('when' in required) return this.enabled(required.when, values);
    const environments = typeof required.env === 'string' ? [required.env] : required.env;
    return environments.includes(this.env);
  }

  recommendations(values: Values) {
    const pending: {
      keys: string[];
      purpose: string;
      when?: string;
      env?: string | readonly string[];
    }[] = [];
    for (const item of this.config.recommendations ?? []) {
      if (item.when !== undefined && !this.enabled(item.when, values)) continue;
      if (item.env !== undefined) {
        const environments = typeof item.env === 'string' ? [item.env] : item.env;
        if (!environments.includes(this.env)) continue;
      }
      const keys = item.keys.filter((key) => !this.satisfied(key, values));
      if (keys.length) pending.push({ ...item, keys });
    }
    return pending;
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
    const feature = this.config.features?.find((item) => item.keys.includes(key));
    if (feature) return `생략 가능 (${feature.name} 기능에 함께 필요)`;
    const recommendation = this.config.recommendations?.find((item) => item.keys.includes(key));
    if (recommendation?.when !== undefined) return `생략 가능 (${recommendation.purpose} 시 필요)`;
    if (recommendation?.env !== undefined) {
      const environments = typeof recommendation.env === 'string'
        ? [recommendation.env]
        : recommendation.env;
      const label = `${environments.join(', ')}에서 권장`;
      return environments.includes(this.env) ? label : `생략 가능 (${label})`;
    }
    return '생략 가능';
  }

  help(key: string): string[] {
    const { description, source, docsUrl, generate, protect, alternatives } = this.config.fields[key];
    const oldNames = this.oldNames(key);
    return [
      ...(description ? [description] : []),
      ...(source ? [`준비 방법: ${source}`] : []),
      ...(docsUrl ? [docsUrl] : []),
      ...(alternatives?.length
        ? [`대체 키: ${alternatives.join(', ')}. 이 중 하나에 값이 있으면 비워 둘 수 있습니다.`]
        : []),
      ...(oldNames.length
        ? [`옛 이름: ${oldNames.join(', ')}. 옛 이름에 값이 있어도 채워진 것으로 보지만 새 이름을 권장합니다.`]
        : []),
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
