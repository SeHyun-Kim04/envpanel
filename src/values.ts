import type { EnvUnit, EnvValue } from './types';

type UnknownRecord = Record<string, unknown>;

const DURATION_PATTERN =
  /^(\d+(\.\d+)?)\s*(ms|msecs?|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|weeks?|y|yrs?|years?)$/i;

function asRecord(value: unknown): UnknownRecord | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as UnknownRecord)
    : undefined;
}

function stringDefault(value: unknown): string | undefined {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return undefined;
}

function records(value: unknown): UnknownRecord[] {
  if (!Array.isArray(value)) return [];
  return value.map(asRecord).filter((record): record is UnknownRecord => record !== undefined);
}

function ruleLimit(rules: UnknownRecord[], name: string): number | undefined {
  const rule = rules.find((item) => item.name === name);
  const args = asRecord(rule?.args);
  return typeof args?.limit === 'number' ? args.limit : undefined;
}

function clampLower(current: number | undefined, minimum: number): number {
  return current === undefined ? minimum : Math.max(current, minimum);
}

function clampUpper(current: number | undefined, maximum: number): number {
  return current === undefined ? maximum : Math.min(current, maximum);
}

/** Read only the JSON shape returned by Joi's describe() method. */
export function valueFromJoi(description: unknown): { value?: EnvValue; default?: string } {
  const schema = asRecord(description);
  if (!schema) return {};

  const flags = asRecord(schema.flags);
  const defaultValue = stringDefault(flags?.default);
  const result: { value?: EnvValue; default?: string } = {};
  if (defaultValue !== undefined) result.default = defaultValue;

  if (schema.type === 'boolean') {
    result.value = { type: 'boolean' };
    return result;
  }
  if (schema.type === 'number') {
    const rules = records(schema.rules);
    const isPort = rules.some((rule) => rule.name === 'port');
    const isInteger = isPort || rules.some((rule) => rule.name === 'integer');
    const isPositive = rules.some((rule) => {
      if (rule.name === 'positive') return true;
      const args = asRecord(rule.args);
      return rule.name === 'sign' && args?.sign === 'positive';
    });
    let min = ruleLimit(rules, 'min');
    let max = ruleLimit(rules, 'max');

    if (isPort) {
      min = clampLower(min, 0);
      max = clampUpper(max, 65_535);
    }
    if (isInteger && isPositive) min = clampLower(min, 1);

    result.value = {
      type: 'number',
      ...(isInteger ? { integer: true } : {}),
      ...(min === undefined ? {} : { min }),
      ...(max === undefined ? {} : { max }),
    };
    return result;
  }
  if (schema.type === 'string' && flags?.only === true) {
    const options = Array.isArray(schema.allow)
      ? schema.allow.filter((item): item is string => typeof item === 'string' && item.length > 0)
      : [];
    result.value = { type: 'choice', options };
  }
  return result;
}

export function checkValue(
  value: EnvValue,
  raw: string,
): { type: string; message: string } | undefined {
  if (!raw.trim()) return undefined;

  if (value.type === 'boolean') {
    return ['true', 'false'].includes(raw)
      ? undefined
      : { type: 'boolean', message: 'true 또는 false를 입력하세요.' };
  }
  if (value.type === 'choice') {
    return value.options.includes(raw)
      ? undefined
      : {
          type: 'value.choice',
          message: `${value.options.join(', ')} 중 하나를 입력하세요.`,
        };
  }
  if (value.type === 'number') {
    const number = Number(raw);
    if (!Number.isFinite(number)) {
      return { type: 'number.base', message: '숫자만 입력할 수 있습니다' };
    }
    if (value.integer && !Number.isInteger(number)) {
      return { type: 'number.integer', message: '정수로 입력해 주세요' };
    }
    if (
      value.min !== undefined &&
      value.max !== undefined &&
      (number < value.min || number > value.max)
    ) {
      return {
        type: 'number.range',
        message: `${value.min}~${value.max} 사이여야 합니다`,
      };
    }
    if (value.min !== undefined && number < value.min) {
      return { type: 'number.min', message: `${value.min} 이상이어야 합니다` };
    }
    if (value.max !== undefined && number > value.max) {
      return { type: 'number.max', message: `${value.max} 이하여야 합니다` };
    }
    return undefined;
  }
  if (value.type === 'duration' && !DURATION_PATTERN.test(raw)) {
    return {
      type: 'duration.format',
      message: '숫자와 단위로 적어 주세요. 예: 15m, 7d',
    };
  }
  return undefined;
}

export function ruleText(value: EnvValue, unit?: EnvUnit): string | undefined {
  let rule: string | undefined;
  if (value.type === 'boolean') rule = 'true 또는 false';
  else if (value.type === 'choice') rule = `${value.options.join(', ')} 중 하나`;
  else if (value.type === 'number') {
    const kind = value.integer ? '정수' : '숫자';
    if (value.min !== undefined && value.max !== undefined) {
      rule = `${value.min}~${value.max} 사이의 ${kind}`;
    } else if (value.min !== undefined) {
      rule = `${value.min} 이상의 ${kind}`;
    } else if (value.max !== undefined) {
      rule = `${value.max} 이하의 ${kind}`;
    } else {
      rule = kind;
    }
    if (unit) rule += ` (${unitLabel(unit)} 단위)`;
  } else if (value.type === 'duration') {
    rule = '숫자와 단위(s, m, h, d)로 적습니다. 예: 15m, 7d';
  }
  return rule;
}

export function unitLabel(unit: EnvUnit): string {
  const labels: Record<EnvUnit, string> = {
    ms: '밀리초',
    s: '초',
    min: '분',
    h: '시간',
    day: '일',
    KB: 'KB',
    MB: 'MB',
    GB: 'GB',
  };
  return labels[unit];
}

export function switchStates(value: EnvValue): { on: string; off: string } | undefined {
  if (value.type === 'boolean') return { on: 'true', off: 'false' };
  if (
    value.type === 'choice' &&
    value.options.length === 2 &&
    value.options.includes('on') &&
    value.options.includes('off')
  ) {
    return { on: 'on', off: 'off' };
  }
  return undefined;
}

type DurationValue = { milliseconds: number };

function parseDuration(raw: string): DurationValue | undefined {
  const match = DURATION_PATTERN.exec(raw);
  if (!match) return undefined;

  const amount = Number(match[1]);
  const unit = match[3].toLowerCase();
  let multiplier: number;
  if (/^(ms|msec|msecs|millisecond|milliseconds)$/.test(unit)) {
    multiplier = 1;
  } else if (/^(s|sec|secs|second|seconds)$/.test(unit)) {
    multiplier = 1_000;
  } else if (/^(m|min|mins|minute|minutes)$/.test(unit)) {
    multiplier = 60_000;
  } else if (/^(h|hr|hrs|hour|hours)$/.test(unit)) {
    multiplier = 3_600_000;
  } else if (/^(d|day|days)$/.test(unit)) {
    multiplier = 86_400_000;
  } else if (/^(w|week|weeks)$/.test(unit)) {
    multiplier = 604_800_000;
  } else {
    multiplier = 31_557_600_000;
  }
  return { milliseconds: amount * multiplier };
}

function timeParts(seconds: number): { text: string; units: string[] } | undefined {
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  const units: [number, string][] = [
    [86_400, '일'],
    [3_600, '시간'],
    [60, '분'],
    [1, '초'],
  ];
  let remaining = seconds;
  const parts: string[] = [];
  const labels: string[] = [];
  for (const [size, label] of units) {
    const count = size === 1 ? Number(remaining.toFixed(3)) : Math.floor(remaining / size);
    if (count > 0) {
      parts.push(`${count}${label}`);
      labels.push(label);
      remaining = Number((remaining - count * size).toFixed(3));
      if (parts.length === 2) break;
    }
  }
  return parts.length ? { text: parts.join(' '), units: labels } : undefined;
}

function durationNote(raw: string): string | undefined {
  const duration = parseDuration(raw);
  if (!duration) return undefined;
  return timeParts(duration.milliseconds / 1_000)?.text;
}

function numberNote(unit: EnvUnit | undefined, raw: string): string | undefined {
  if (!unit || !raw.trim()) return undefined;
  const number = Number(raw);
  if (!Number.isFinite(number)) return undefined;

  let seconds: number;
  if (unit === 'ms') {
    if (number < 1_000) return undefined;
    seconds = number / 1_000;
    if (seconds < 60) return `${seconds}초`;
  } else if (unit === 's') {
    if (number < 60) return undefined;
    seconds = number;
  } else if (unit === 'min') {
    seconds = number * 60;
  } else if (unit === 'h') {
    seconds = number * 3_600;
  } else if (unit === 'day') {
    seconds = number * 86_400;
  } else {
    return undefined;
  }

  const result = timeParts(seconds);
  if (!result) return undefined;
  const sameUnit: Partial<Record<EnvUnit, string>> = {
    min: '분',
    h: '시간',
    day: '일',
  };
  if (result.units.length === 1 && result.units[0] === sameUnit[unit]) return undefined;
  return result.text;
}

export function valueNote(
  value: EnvValue,
  unit: EnvUnit | undefined,
  raw: string,
): string | undefined {
  if (value.type === 'duration') return durationNote(raw);
  if (value.type === 'number') return numberNote(unit, raw);
  return undefined;
}
