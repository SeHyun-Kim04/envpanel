import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import type { EnvConfig, EnvKeyGroup, EnvLocale, EnvUnit, EnvValue, Values } from './types';
import { checkValue, ruleText } from './values';
import { isLocale, messagesFor } from './messages';
import type { Messages } from './messages/types';

const SECRET_KEY = /(SECRET|PASSWORD|TOKEN|PRIVATE_KEY|API_KEY|INVOKE_URL|_KEY$|_KEY_)/;

export type RequirementCode =
  | 'environment'
  | 'required'
  | 'conditional'
  | 'environment-required'
  | 'optional-required-environments'
  | 'optional-feature'
  | 'optional-purpose'
  | 'recommended-environments'
  | 'optional-recommended-environments'
  | 'optional';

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
  readonly locale: EnvLocale;
  readonly messages: Messages;
  readonly groups: EnvKeyGroup[];
  readonly keys: string[];
  readonly toggles: string[];
  readonly env: string;
  private readonly renamedFromByKey = new Map<string, string[]>();

  constructor(
    readonly config: EnvConfig,
    env?: string,
  ) {
    const requestedLocale = (config as EnvConfig & { locale?: unknown }).locale;
    if (requestedLocale !== undefined && !isLocale(requestedLocale)) {
      throw new Error(messagesFor('en').errors.unsupportedLocale(String(requestedLocale)));
    }
    this.locale = requestedLocale ?? 'ko';
    this.messages = messagesFor(this.locale);
    const { fields, environment, recommendations = [] } = config;
    this.env = env ?? environment?.values[0] ?? '';
    this.keys = Object.keys(fields);
    this.toggles = this.keys.filter((key) => fields[key].toggle);
    if (environment) {
      if (!this.keys.includes(environment.key) || !environment.values.length) {
        throw new Error(this.messages.config.environmentRequired());
      }
      if (!environment.values.includes(this.env))
        throw new Error(this.messages.config.unsupportedEnvironment(this.env));
    }

    const groups = new Map<string, EnvKeyGroup>();
    const renamed = new Map<string, string>();
    for (const [key, field] of Object.entries(fields)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(this.messages.config.invalidKey(key));
      for (const alternative of field.alternatives ?? []) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alternative)) {
          throw new Error(this.messages.config.invalidAlternativeKey(alternative));
        }
        if (alternative === key) throw new Error(this.messages.config.selfAlternative(key));
        if (!this.keys.includes(alternative)) throw new Error(this.messages.config.alternativeNotField(key, alternative));
      }
      const oldNames = field.renamedFrom === undefined
        ? []
        : typeof field.renamedFrom === 'string'
          ? [field.renamedFrom]
          : [...new Set(field.renamedFrom)];
      this.renamedFromByKey.set(key, oldNames);
      for (const oldKey of oldNames) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(oldKey)) {
          throw new Error(this.messages.config.invalidOldKey(oldKey));
        }
        if (oldKey === key) throw new Error(this.messages.config.selfOldName(key));
        if (this.keys.includes(oldKey)) throw new Error(this.messages.config.oldNameIsField(oldKey));
        if (renamed.has(oldKey) && renamed.get(oldKey) !== key) {
          throw new Error(this.messages.config.duplicateOldName(oldKey));
        }
        renamed.set(oldKey, key);
      }
      if (typeof field.required === 'object') {
        if ('when' in field.required && !this.toggles.includes(field.required.when)) {
          throw new Error(this.messages.config.requiredSwitchMissing(key, field.required.when));
        }
        if ('env' in field.required) {
          const environments =
            typeof field.required.env === 'string' ? [field.required.env] : field.required.env;
          if (
            !environment ||
            !environments.length ||
            environments.some((value) => !environment.values.includes(value))
          ) {
            throw new Error(this.messages.config.requiredEnvironmentMissing(key));
          }
        }
      }
      const name = field.group ?? this.messages.config.defaultGroup();
      if (!groups.has(name))
        groups.set(name, { name, keys: [], sectionComment: config.groupHeaders?.[name] });
      groups.get(name)!.keys.push(key);
    }
    for (const recommendation of recommendations) {
      if (recommendation.keys.some((key) => !this.keys.includes(key))) {
        throw new Error(this.messages.config.recommendationKeysMissing());
      }
      if (recommendation.when !== undefined) {
        if (!this.toggles.includes(recommendation.when)) {
          throw new Error(this.messages.config.recommendationKeysMissing());
        }
      } else if (recommendation.env !== undefined) {
        const environments = typeof recommendation.env === 'string'
          ? [recommendation.env]
          : recommendation.env;
        if (!environment || !environments.length || environments.some((value) => !environment.values.includes(value))) {
          throw new Error(this.messages.config.environmentRecommendationMissing());
        }
      }
    }
    const featureNames = new Set<string>();
    for (const feature of config.features ?? []) {
      if (featureNames.has(feature.name)) throw new Error(this.messages.config.duplicateFeatureName(feature.name));
      featureNames.add(feature.name);
      if (!feature.name.trim() || !feature.keys.length || feature.keys.some((key) => !this.keys.includes(key))) {
        throw new Error(this.messages.config.featureNameOrKeysMissing());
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
    return ruleText(this.valueOf(key), this.unitOf(key), this.locale);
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
          templateIssues.push({ key, type: 'boolean', message: this.messages.values.invalidBooleanInput() });
        }
        continue;
      }
      if (raw === undefined || !raw.trim()) continue;
      const issue = checkValue(this.valueOf(key), raw, this.locale);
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

  requirementCode(key: string, values: Values = {}): RequirementCode {
    const { required } = this.config.fields[key];
    if (key === this.config.environment?.key) return 'environment';
    if (required === true) return 'required';
    if (typeof required === 'object') {
      if ('when' in required) return 'conditional';
      if (this.required(key, values)) return 'environment-required';
      return 'optional-required-environments';
    }
    const feature = this.config.features?.find((item) => item.keys.includes(key));
    if (feature) return 'optional-feature';
    const recommendation = this.config.recommendations?.find((item) => item.keys.includes(key));
    if (recommendation?.when !== undefined) return 'optional-purpose';
    if (recommendation?.env !== undefined) {
      const environments = typeof recommendation.env === 'string'
        ? [recommendation.env]
        : recommendation.env;
      return environments.includes(this.env) ? 'recommended-environments' : 'optional-recommended-environments';
    }
    return 'optional';
  }

  label(key: string, values: Values = {}): string {
    const { required } = this.config.fields[key];
    switch (this.requirementCode(key, values)) {
      case 'environment': return this.messages.config.environmentLabel();
      case 'required': return this.messages.config.requiredLabel();
      case 'conditional':
        return this.messages.config.requiredWhen((required as { when: string }).when);
      case 'environment-required': return this.messages.config.requiredInEnvironment(this.env);
      case 'optional-required-environments': {
        const environments = typeof (required as { env: string | readonly string[] }).env === 'string'
          ? [(required as { env: string }).env]
          : (required as { env: readonly string[] }).env;
        return this.messages.config.optionalRequiredInEnvironments(environments.join(', '));
      }
      case 'optional-feature': {
        const feature = this.config.features?.find((item) => item.keys.includes(key))!;
        return this.messages.config.optionalWithFeature(feature.name);
      }
      case 'optional-purpose': {
        const recommendation = this.config.recommendations?.find((item) => item.keys.includes(key))!;
        return this.messages.config.optionalForPurpose(recommendation.purpose);
      }
      case 'recommended-environments':
      case 'optional-recommended-environments': {
        const recommendation = this.config.recommendations?.find((item) => item.keys.includes(key))!;
        const environments = typeof recommendation.env === 'string'
          ? [recommendation.env]
          : recommendation.env!;
        const label = this.messages.config.recommendedInEnvironments(environments.join(', '));
        return this.requirementCode(key, values) === 'recommended-environments'
          ? label
          : this.messages.config.optionalLabel(label);
      }
      case 'optional': return this.messages.config.optionalLabel();
    }
  }

  help(key: string): string[] {
    const { description, source, docsUrl, generate, protect, alternatives } = this.config.fields[key];
    const oldNames = this.oldNames(key);
    return [
      ...(description ? [description] : []),
      ...(source ? [this.messages.config.howToGet(source)] : []),
      ...(docsUrl ? [docsUrl] : []),
      ...(alternatives?.length
        ? [this.messages.config.alternativeKeys(alternatives.join(', '))]
        : []),
      ...(oldNames.length
        ? [this.messages.config.oldNames(oldNames.join(', '))]
        : []),
      ...(generate
        ? [
            protect
              ? this.messages.config.generateProtected()
              : this.messages.config.generateValue(),
          ]
        : []),
      ...(protect && !generate
        ? [this.messages.config.protectValue()]
        : []),
    ];
  }

  guide(onlyKey?: string): string[] {
    if (onlyKey && !this.keys.includes(onlyKey)) throw new Error(this.messages.guide.unknownEnvironmentKey(onlyKey));
    const lines = [this.messages.guide.title(this.env)];
    for (const group of this.groups) {
      if (onlyKey && !group.keys.includes(onlyKey)) continue;
      lines.push('', group.sectionComment?.replace(/^#\s*/, '') ?? `[${group.name}]`);
      for (const key of onlyKey ? [onlyKey] : group.keys) {
        const value = this.suggestion(key);
        const fallback = this.required(key, {}) ? this.messages.guide.suggestedLabel() : this.messages.guide.defaultLabel();
        lines.push(`  [${this.label(key)}] ${key}${value ? ` (${fallback} ${value})` : ''}`);
        const rule = this.rule(key);
        if (rule) lines.push(`    ${rule}`);
        for (const line of this.help(key)) lines.push(`    ${line}`);
      }
    }
    return lines;
  }
}
