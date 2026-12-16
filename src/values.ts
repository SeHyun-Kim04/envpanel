import type { EnvLocale, EnvUnit, EnvValue } from './types';
import { messagesFor } from './messages';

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
  locale: EnvLocale = 'ko',
): { type: string; message: string } | undefined {
  if (!raw.trim()) return undefined;
  const messages = messagesFor(locale).values;

  if (value.type === 'boolean') {
    return ['true', 'false'].includes(raw)
      ? undefined
      : { type: 'boolean', message: messages.invalidBooleanInput() };
  }
  if (value.type === 'choice') {
    return value.options.includes(raw)
      ? undefined
      : {
          type: 'value.choice',
          message: messages.invalidChoiceInput(value.options.join(', ')),
        };
  }
  if (value.type === 'number') {
    const number = Number(raw);
    if (!Number.isFinite(number)) {
      return { type: 'number.base', message: messages.invalidNumber() };
    }
    if (value.integer && !Number.isInteger(number)) {
      return { type: 'number.integer', message: messages.invalidInteger() };
    }
    if (
      value.min !== undefined &&
      value.max !== undefined &&
      (number < value.min || number > value.max)
    ) {
      return {
        type: 'number.range',
        message: messages.outsideRange(value.min, value.max),
      };
    }
    if (value.min !== undefined && number < value.min) {
      return { type: 'number.min', message: messages.belowMinimum(value.min) };
    }
    if (value.max !== undefined && number > value.max) {
      return { type: 'number.max', message: messages.aboveMaximum(value.max) };
    }
    return undefined;
  }
  if (value.type === 'duration' && !DURATION_PATTERN.test(raw)) {
    return {
      type: 'duration.format',
      message: messages.invalidDuration(),
    };
  }
  return undefined;
}

export function ruleText(value: EnvValue, unit?: EnvUnit, locale: EnvLocale = 'ko'): string | undefined {
  const messages = messagesFor(locale).values;
  let rule: string | undefined;
  if (value.type === 'boolean') rule = messages.booleanRule();
  else if (value.type === 'choice') rule = messages.choiceRule(value.options.join(', '));
  else if (value.type === 'number') {
    const kind = value.integer ? messages.integerKind() : messages.numberKind();
    if (value.min !== undefined && value.max !== undefined) {
      rule = messages.numberRangeRule(value.min, value.max, kind);
    } else if (value.min !== undefined) {
      rule = messages.numberMinRule(value.min, kind);
    } else if (value.max !== undefined) {
      rule = messages.numberMaxRule(value.max, kind);
    } else {
      rule = kind;
    }
    if (unit) rule += messages.numberUnitRule(unit);
  } else if (value.type === 'duration') {
    rule = messages.durationRule();
  }
  return rule;
}

export function unitLabel(unit: EnvUnit, locale: EnvLocale = 'ko'): string {
  return messagesFor(locale).values.unitLabel(unit);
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

type TimeUnit = 'day' | 'hour' | 'minute' | 'second';

function timeParts(seconds: number, locale: EnvLocale): { text: string; units: TimeUnit[] } | undefined {
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  const units: [number, TimeUnit][] = [
    [86_400, 'day'],
    [3_600, 'hour'],
    [60, 'minute'],
    [1, 'second'],
  ];
  let remaining = seconds;
  const parts: string[] = [];
  const labels: TimeUnit[] = [];
  const messages = messagesFor(locale).values;
  for (const [size, label] of units) {
    const count = size === 1 ? Number(remaining.toFixed(3)) : Math.floor(remaining / size);
    if (count > 0) {
      parts.push(messages.timePart(count, label));
      labels.push(label);
      remaining = Number((remaining - count * size).toFixed(3));
      if (parts.length === 2) break;
    }
  }
  return parts.length ? { text: parts.join(' '), units: labels } : undefined;
}

function durationNote(raw: string, locale: EnvLocale): string | undefined {
  const duration = parseDuration(raw);
  if (!duration) return undefined;
  return timeParts(duration.milliseconds / 1_000, locale)?.text;
}

function numberNote(unit: EnvUnit | undefined, raw: string, locale: EnvLocale): string | undefined {
  if (!unit || !raw.trim()) return undefined;
  const number = Number(raw);
  if (!Number.isFinite(number)) return undefined;

  let seconds: number;
  if (unit === 'ms') {
    if (number < 1_000) return undefined;
    seconds = number / 1_000;
    if (seconds < 60) return messagesFor(locale).values.timePart(seconds, 'second');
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

  const result = timeParts(seconds, locale);
  if (!result) return undefined;
  const sameUnit: Partial<Record<EnvUnit, TimeUnit>> = {
    min: 'minute',
    h: 'hour',
    day: 'day',
  };
  if (result.units.length === 1 && result.units[0] === sameUnit[unit]) return undefined;
  return result.text;
}

export function valueNote(
  value: EnvValue,
  unit: EnvUnit | undefined,
  raw: string,
  locale: EnvLocale = 'ko',
): string | undefined {
  if (value.type === 'duration') return durationNote(raw, locale);
  if (value.type === 'number') return numberNote(unit, raw, locale);
  return undefined;
}
