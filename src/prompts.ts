import * as tty from 'node:tty';
import { checkbox, confirm, input, password, select } from '@inquirer/prompts';
import type { Messages, PromptKeyAction } from './messages/types';
import type { SetupPrompts } from './types';

const hasColors = tty.WriteStream.prototype.hasColors?.() ?? false;
const bold = hasColors
  ? (value: string) => `\u001B[1m${value}\u001B[22m`
  : (value: string) => value;
const dim = hasColors
  ? (value: string) => `\u001B[2m${value}\u001B[22m`
  : (value: string) => value;

function localizedAction(action: string, messages: Messages): string {
  switch (action as PromptKeyAction) {
    case 'navigate':
    case 'select':
    case 'all':
    case 'invert':
    case 'submit':
      return messages.setup.promptKeyAction(action as PromptKeyAction);
    default:
      return action;
  }
}

export function keysHelpTip(messages: Messages): (keys: [key: string, action: string][]) => string {
  return (keys) => keys
    .map(([key, action]) => `${bold(key)} ${dim(localizedAction(action, messages))}`)
    .join(dim(' • '));
}

export function defaultPrompts(messages: Messages): SetupPrompts {
  const helpTip = keysHelpTip(messages);
  return {
    input,
    password,
    select: (options) => select({
      ...options,
      theme: { style: { keysHelpTip: helpTip } },
    }),
    checkbox: (options) => checkbox({
      ...options,
      theme: { style: { keysHelpTip: helpTip } },
    }),
    confirm,
  };
}
