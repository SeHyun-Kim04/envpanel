import type { EnvLocale } from '../types';
import { en } from './en';
import { ko } from './ko';
import type { Messages } from './types';

const catalogs: Record<EnvLocale, Messages> = { ko, en };

export function messagesFor(locale: EnvLocale): Messages {
  return catalogs[locale];
}

export function isLocale(value: unknown): value is EnvLocale {
  return value === 'ko' || value === 'en';
}
