import * as Joi from 'joi';
import {
  checkValue,
  ruleText,
  switchStates,
  unitLabel,
  valueFromJoi,
  valueNote,
  type EnvUnit,
  type EnvValue,
} from '../src';
import { runCheck } from '../src/check';
import { Project } from '../src/project';

describe('environment values', () => {
  it('reads Joi description types, rules, choices, defaults, positive, and port', () => {
    expect(valueFromJoi(Joi.number().integer().min(1).max(200).describe())).toEqual({
      value: { type: 'number', integer: true, min: 1, max: 200 },
    });
    expect(valueFromJoi(Joi.string().valid('on', 'off').describe())).toEqual({
      value: { type: 'choice', options: ['on', 'off'] },
    });
    expect(valueFromJoi(Joi.boolean().default(false).describe())).toEqual({
      value: { type: 'boolean' },
      default: 'false',
    });
    expect(valueFromJoi(Joi.number().default(5432).describe())).toEqual({
      value: { type: 'number' },
      default: '5432',
    });
    expect(valueFromJoi(Joi.string().valid('development', 'production', 'test').default('development').describe())).toEqual({
      value: { type: 'choice', options: ['development', 'production', 'test'] },
      default: 'development',
    });
    expect(valueFromJoi(Joi.number().integer().positive().min(0).describe())).toEqual({
      value: { type: 'number', integer: true, min: 1 },
    });
    expect(valueFromJoi(Joi.number().port().describe())).toEqual({
      value: { type: 'number', integer: true, min: 0, max: 65_535 },
    });
    expect(valueFromJoi({
      type: 'string',
      flags: { only: true, default: true },
      allow: ['on', '', null, 'off', 1],
    })).toEqual({ value: { type: 'choice', options: ['on', 'off'] }, default: 'true' });
    expect(valueFromJoi({ type: 'string' })).toEqual({});
    expect(valueFromJoi(null)).toEqual({});
  });

  it('checks boolean, choice, number, duration, and blank values', () => {
    const boolean: EnvValue = { type: 'boolean' };
    expect(checkValue(boolean, 'true')).toBeUndefined();
    expect(checkValue(boolean, 'false')).toBeUndefined();
    expect(checkValue(boolean, 'yes')).toEqual({
      type: 'boolean',
      message: 'true 또는 false를 입력하세요.',
    });

    const choice: EnvValue = { type: 'choice', options: ['on', 'off'] };
    expect(checkValue(choice, 'off')).toBeUndefined();
    expect(checkValue(choice, 'maybe')).toEqual({
      type: 'value.choice',
      message: 'on, off 중 하나를 입력하세요.',
    });

    const boundedInteger: EnvValue = { type: 'number', integer: true, min: 1, max: 200 };
    expect(checkValue(boundedInteger, 'bad')).toEqual({
      type: 'number.base',
      message: '숫자만 입력할 수 있습니다',
    });
    expect(checkValue(boundedInteger, '1.5')).toEqual({
      type: 'number.integer',
      message: '정수로 입력해 주세요',
    });
    expect(checkValue(boundedInteger, '0')).toEqual({
      type: 'number.range',
      message: '1~200 사이여야 합니다',
    });
    expect(checkValue(boundedInteger, '201')?.type).toBe('number.range');
    expect(checkValue({ type: 'number', min: 1 }, '0')).toEqual({
      type: 'number.min',
      message: '1 이상이어야 합니다',
    });
    expect(checkValue({ type: 'number', max: 8 }, '9')).toEqual({
      type: 'number.max',
      message: '8 이하여야 합니다',
    });
    expect(checkValue({ type: 'number' }, '1.5')).toBeUndefined();

    expect(checkValue({ type: 'duration' }, '15')).toEqual({
      type: 'duration.format',
      message: '숫자와 단위로 적어 주세요. 예: 15m, 7d',
    });
    for (const raw of ['15m', '15 mins', '2 days', '1.5h', '1Y']) {
      expect(checkValue({ type: 'duration' }, raw)).toBeUndefined();
    }
    for (const raw of ['15', '15x', 'm', '-1m']) {
      expect(checkValue({ type: 'duration' }, raw)?.type).toBe('duration.format');
    }
    expect(checkValue({ type: 'duration' }, '')).toBeUndefined();
    expect(checkValue({ type: 'duration' }, '   ')).toBeUndefined();
    expect(checkValue({ type: 'text' }, 'anything')).toBeUndefined();
  });

  it('builds rule text for every value type and unit', () => {
    expect(ruleText({ type: 'text' })).toBeUndefined();
    expect(ruleText({ type: 'boolean' })).toBe('true 또는 false');
    expect(ruleText({ type: 'choice', options: ['on', 'off'] })).toBe('on, off 중 하나');
    expect(ruleText({ type: 'number', integer: true, min: 1, max: 200 })).toBe('1~200 사이의 정수');
    expect(ruleText({ type: 'number', integer: true, min: 1 })).toBe('1 이상의 정수');
    expect(ruleText({ type: 'number', integer: true, max: 8 })).toBe('8 이하의 정수');
    expect(ruleText({ type: 'number', integer: true })).toBe('정수');
    expect(ruleText({ type: 'number', min: 1 })).toBe('1 이상의 숫자');
    expect(ruleText({ type: 'number', integer: true, min: 1 }, 's')).toBe('1 이상의 정수 (초 단위)');
    expect(ruleText({ type: 'duration' })).toBe('숫자와 단위(s, m, h, d)로 적습니다. 예: 15m, 7d');

    const labels: [EnvUnit, string][] = [
      ['ms', '밀리초'], ['s', '초'], ['min', '분'], ['h', '시간'], ['day', '일'],
      ['KB', 'KB'], ['MB', 'MB'], ['GB', 'GB'],
    ];
    for (const [unit, label] of labels) expect(unitLabel(unit)).toBe(label);
  });

  it('returns switch values only for booleans and the exact on/off choice', () => {
    expect(switchStates({ type: 'boolean' })).toEqual({ on: 'true', off: 'false' });
    expect(switchStates({ type: 'choice', options: ['off', 'on'] })).toEqual({ on: 'on', off: 'off' });
    expect(switchStates({ type: 'choice', options: ['on', 'off', 'auto'] })).toBeUndefined();
    expect(switchStates({ type: 'text' })).toBeUndefined();
  });

  it('projects templates, prioritizes template errors, and puts rules first in missing help', () => {
    const project = new Project({
      fields: {
        FEATURE: { toggle: 'Feature' },
        NODE_ENV: {},
        MODE: { value: { type: 'choice', options: ['a', 'b'] } },
        LIMIT: { required: true, value: { type: 'number', integer: true, min: 1, max: 10 }, unit: 'MB' },
        EXTRA: {},
        CONDITIONAL: { required: { when: 'FEATURE' } },
        PRODUCTION_ONLY: { required: { env: 'production' } },
      },
      environment: { key: 'NODE_ENV', values: ['development', 'production'] },
      validate: () => [
        { key: 'LIMIT', type: 'custom', message: 'old limit issue' },
        { key: 'OTHER', type: 'custom', message: 'keep this issue' },
      ],
    }, 'development');

    expect(project.valueOf('FEATURE')).toEqual({ type: 'boolean' });
    expect(project.valueOf('NODE_ENV')).toEqual({
      type: 'choice',
      options: ['development', 'production'],
    });
    expect(project.valueOf('MODE')).toEqual({ type: 'choice', options: ['a', 'b'] });
    expect(project.valueOf('EXTRA')).toEqual({ type: 'text' });
    expect(project.unitOf('LIMIT')).toBe('MB');
    expect(project.rule('LIMIT')).toBe('1~10 사이의 정수 (MB 단위)');
    expect(project.label('CONDITIONAL')).toBe('FEATURE=true일 때 필수');
    expect(project.label('PRODUCTION_ONLY')).toBe('생략 가능 (production에서는 필수)');
    expect(project.label('MODE')).toBe('생략 가능');

    expect(project.validate({ FEATURE: '', NODE_ENV: 'development', MODE: 'bad', LIMIT: '11' })).toEqual([
      { key: 'OTHER', type: 'custom', message: 'keep this issue' },
      { key: 'FEATURE', type: 'boolean', message: 'true 또는 false를 입력하세요.' },
      { key: 'MODE', type: 'value.choice', message: 'a, b 중 하나를 입력하세요.' },
      { key: 'LIMIT', type: 'number.range', message: '1~10 사이여야 합니다' },
    ]);

    const report = runCheck(project, { rootDir: '/tmp/env-values-report-no-file' });
    expect(report.missingHelp.find((item) => item.key === 'LIMIT')?.help[0]).toBe(project.rule('LIMIT'));
  });

  it('explains durations and time-based numbers using up to two units', () => {
    expect(valueNote({ type: 'duration' }, undefined, '15m')).toBe('15분');
    expect(valueNote({ type: 'duration' }, undefined, '7d')).toBe('7일');
    expect(valueNote({ type: 'duration' }, undefined, '90m')).toBe('1시간 30분');
    expect(valueNote({ type: 'duration' }, undefined, '1.5h')).toBe('1시간 30분');
    expect(valueNote({ type: 'duration' }, undefined, '1Y')).toBe('365일 6시간');
    expect(valueNote({ type: 'duration' }, undefined, '15')).toBeUndefined();
    expect(valueNote({ type: 'duration' }, undefined, '')).toBeUndefined();

    const number: EnvValue = { type: 'number' };
    expect(valueNote(number, 'ms', '999')).toBeUndefined();
    expect(valueNote(number, 'ms', '1500')).toBe('1.5초');
    expect(valueNote(number, 'ms', '60000')).toBe('1분');
    expect(valueNote(number, 's', '59')).toBeUndefined();
    expect(valueNote(number, 's', '5400')).toBe('1시간 30분');
    expect(valueNote(number, 's', '90000')).toBe('1일 1시간');
    expect(valueNote(number, 'min', '30')).toBeUndefined();
    expect(valueNote(number, 'min', '90')).toBe('1시간 30분');
    expect(valueNote(number, 'h', '1')).toBeUndefined();
    expect(valueNote(number, 'h', '25')).toBe('1일 1시간');
    expect(valueNote(number, 'day', '30')).toBeUndefined();
    expect(valueNote(number, 'day', '1.5')).toBe('1일 12시간');
    expect(valueNote(number, 'KB', '1024')).toBeUndefined();
    expect(valueNote(number, 'MB', '10')).toBeUndefined();
    expect(valueNote(number, 'GB', '1')).toBeUndefined();
    expect(valueNote(number, 's', 'not-a-number')).toBeUndefined();
  });
});
