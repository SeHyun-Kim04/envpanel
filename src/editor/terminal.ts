import { StringDecoder } from 'node:string_decoder';
import type { EnvLocale } from '../types';
import { messagesFor } from '../messages';

export type KeyEvent =
  | { type: 'key'; key: string }
  | { type: 'text'; text: string }
  | { type: 'paste'; text: string };

export interface TerminalInput {
  readonly isTTY?: boolean;
  readonly isRaw?: boolean;
  setRawMode?(mode: boolean): unknown;
  pause(): unknown;
  resume(): unknown;
  on(
    event: 'data' | 'end',
    listener: ((chunk: Buffer | string) => void) | (() => void),
  ): this;
  removeListener(
    event: 'data' | 'end',
    listener: ((chunk: Buffer | string) => void) | (() => void),
  ): this;
}

export interface TerminalOutput {
  readonly isTTY?: boolean;
  readonly columns?: number;
  readonly rows?: number;
  write(chunk: string): boolean;
  on(event: 'resize', listener: () => void): this;
  removeListener(event: 'resize', listener: () => void): this;
}

export type TerminalAbortReason =
  'interrupt' | 'terminate' | 'input-end' | 'signal';

export type TerminalFrame = {
  screen: string;
  cursor?: { x: number; y: number };
};

export interface TerminalOptions {
  locale?: EnvLocale;
  stdin?: TerminalInput;
  stdout?: TerminalOutput;
  render: () => TerminalFrame;
  onEvent: (event: KeyEvent) => void;
  onResize?: (cols: number, rows: number) => void;
  onAbort?: (reason: TerminalAbortReason) => void;
  signal?: AbortSignal;
}

export interface TerminalSession {
  readonly done: Promise<void>;
  redraw(): void;
  stop(): void;
}

export const ESCAPE_DELAY_MS = 100;

export class TerminalParser {
  private buffer = '';
  private paste = false;
  private pasted = '';

  constructor(private readonly emit: (event: KeyEvent) => void) {}

  feed(chunk: string): void {
    this.buffer += chunk;
    this.parse();
  }

  hasBareEscape(): boolean {
    return this.buffer === '\u001b';
  }

  escapeTimeout(): void {
    if (this.buffer === '\u001b') {
      this.buffer = '';
      this.emit({ type: 'key', key: 'esc' });
    } else this.parse();
  }

  private parse(): void {
    while (this.buffer.length) {
      if (this.paste) {
        const end = this.buffer.indexOf('\u001b[201~');
        if (end < 0) {
          const keep = Math.min(this.buffer.length, 5);
          this.pasted += this.buffer.slice(0, this.buffer.length - keep);
          this.buffer = this.buffer.slice(this.buffer.length - keep);
          return;
        }
        this.pasted += this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 6);
        this.emit({
          type: 'paste',
          text: this.pasted.replaceAll('\r', '').replaceAll('\n', ''),
        });
        this.pasted = '';
        this.paste = false;
        continue;
      }

      const first = String.fromCodePoint(this.buffer.codePointAt(0) ?? 0);
      if (first === '\u001b') {
        if (this.buffer.length === 1) return;
        if (this.buffer[1] === '[') {
          const finalIndex = this.findCsiFinal(this.buffer, 2);
          if (finalIndex < 0) return;
          const body = this.buffer.slice(2, finalIndex);
          const final = this.buffer[finalIndex];
          this.buffer = this.buffer.slice(finalIndex + 1);
          this.handleCsi(body, final);
          continue;
        }
        if (this.buffer[1] === 'O') {
          if (this.buffer.length < 3) return;
          const code = this.buffer[2];
          this.buffer = this.buffer.slice(3);
          const key = (
            { P: 'f1', Q: 'f2', R: 'f3', S: 'f4' } as Record<string, string>
          )[code];
          if (key) this.emit({ type: 'key', key });
          continue;
        }
        this.buffer = this.buffer.slice(1);
        this.emit({ type: 'key', key: 'esc' });
        continue;
      }

      const code = first.charCodeAt(0);
      this.buffer = this.buffer.slice(first.length);
      if (code === 0x7f || code === 0x08) {
        this.emit({ type: 'key', key: 'backspace' });
        continue;
      }
      if (code === 0x0d || code === 0x0a) {
        this.emit({ type: 'key', key: 'enter' });
        continue;
      }
      if (code === 0x09) {
        this.emit({ type: 'key', key: 'tab' });
        continue;
      }
      if (code === 0x20) {
        this.emit({ type: 'key', key: 'space' });
        continue;
      }
      if (code >= 1 && code <= 26) {
        this.emit({
          type: 'key',
          key: `ctrl-${String.fromCharCode(96 + code)}`,
        });
        continue;
      }
      if (code >= 0x20) this.emit({ type: 'text', text: first });
    }
  }

  private findCsiFinal(value: string, start: number): number {
    for (let index = start; index < value.length; index++) {
      const code = value.charCodeAt(index);
      if (code >= 0x40 && code <= 0x7e) return index;
    }
    return -1;
  }

  private handleCsi(body: string, final: string): void {
    if (body === '200' && final === '~') {
      this.paste = true;
      this.pasted = '';
      return;
    }
    const simple: Record<string, string> = {
      A: 'up',
      B: 'down',
      C: 'right',
      D: 'left',
      H: 'home',
      F: 'end',
    };
    if (final in simple && !body) {
      this.emit({ type: 'key', key: simple[final] });
      return;
    }
    if (body === '' && final === 'Z') {
      this.emit({ type: 'key', key: 'shift-tab' });
      return;
    }
    if (final === '~') {
      const key = (
        {
          '1': 'home',
          '4': 'end',
          '3': 'delete',
          '5': 'pageup',
          '6': 'pagedown',
          '15': 'f5',
          '17': 'f6',
          '18': 'f7',
          '19': 'f8',
          '20': 'f9',
          '21': 'f10',
        } as Record<string, string>
      )[body];
      if (key) this.emit({ type: 'key', key });
    }
  }
}

export function tokenBytes(token: string): Buffer {
  const controls: Record<string, string> = {
    up: '\u001b[A',
    down: '\u001b[B',
    right: '\u001b[C',
    left: '\u001b[D',
    tab: '\t',
    'shift-tab': '\u001b[Z',
    enter: '\r',
    esc: '\u001b',
    space: ' ',
    backspace: '\x7f',
    delete: '\u001b[3~',
    home: '\u001b[H',
    end: '\u001b[F',
    pageup: '\u001b[5~',
    pagedown: '\u001b[6~',
    f1: '\u001bOP',
    f2: '\u001bOQ',
    f3: '\u001bOR',
    f4: '\u001bOS',
    f5: '\u001b[15~',
    f6: '\u001b[17~',
    f7: '\u001b[18~',
    f8: '\u001b[19~',
    f9: '\u001b[20~',
    f10: '\u001b[21~',
  };
  if (controls[token]) return Buffer.from(controls[token]);
  if (/^ctrl-[a-z]$/.test(token))
    return Buffer.from([token.charCodeAt(5) - 96]);
  if (token.startsWith('text:')) return Buffer.from(token.slice(5));
  if (token.startsWith('paste:'))
    return Buffer.from(`\u001b[200~${token.slice(6)}\u001b[201~`);
  throw new Error(messagesFor('ko').setup.unknownKeyToken(token));
}

export function startTerminal(options: TerminalOptions): TerminalSession {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  if (options.signal?.aborted) {
    options.onAbort?.('signal');
    return { done: Promise.resolve(), redraw: () => undefined, stop: () => undefined };
  }
  if (!stdin.isTTY || !stdout.isTTY || typeof stdin.setRawMode !== 'function')
    throw new Error(messagesFor(options.locale ?? 'ko').setup.terminalRequired());

  const wasRaw = stdin.isRaw ?? false;
  const decoder = new StringDecoder('utf8');
  const parser = new TerminalParser(options.onEvent);
  let escapeTimer: NodeJS.Timeout | undefined;
  let finished = false;
  let restored = false;
  let resolveDone: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const restore = (): void => {
    if (restored) return;
    restored = true;
    try {
      stdin.setRawMode?.(wasRaw);
    } catch {
      // The terminal may already be closed.
    }
    try {
      stdout.write('\u001b[?2004l\u001b[0m\u001b[?25h\u001b[?1049l');
    } catch {
      // The output stream may already be closed.
    }
  };

  const clearEscapeTimer = (): void => {
    if (!escapeTimer) return;
    clearTimeout(escapeTimer);
    escapeTimer = undefined;
  };

  const cleanup = (): void => {
    if (finished) return;
    finished = true;
    clearEscapeTimer();
    stdin.removeListener('data', onData);
    stdin.removeListener('end', onEnd);
    stdout.removeListener('resize', onResize);
    process.removeListener('SIGINT', onInterrupt);
    process.removeListener('SIGTERM', onTerminate);
    process.removeListener('exit', onExit);
    process.removeListener('uncaughtExceptionMonitor', onExceptionMonitor);
    options.signal?.removeEventListener('abort', onAbortSignal);
    try {
      stdin.pause();
    } catch {
      // The input stream may already be closed.
    }
    restore();
    resolveDone();
  };

  const draw = (): void => {
    if (finished) return;
    const frame = options.render();
    stdout.write(frame.screen);
    if (frame.cursor)
      stdout.write(
        `\u001b[${frame.cursor.y + 1};${frame.cursor.x + 1}H\u001b[?25h`,
      );
    else stdout.write('\u001b[?25l');
  };

  const abort = (reason: TerminalAbortReason): void => {
    if (finished) return;
    try {
      options.onAbort?.(reason);
    } finally {
      cleanup();
    }
  };

  const onData = (chunk: Buffer | string): void => {
    const decoded = typeof chunk === 'string' ? chunk : decoder.write(chunk);
    parser.feed(decoded);
    if (parser.hasBareEscape()) {
      clearEscapeTimer();
      escapeTimer = setTimeout(() => {
        escapeTimer = undefined;
        parser.escapeTimeout();
        draw();
      }, ESCAPE_DELAY_MS);
    } else clearEscapeTimer();
    draw();
  };
  const onEnd = (): void => abort('input-end');
  const onResize = (): void => {
    options.onResize?.(stdout.columns ?? 80, stdout.rows ?? 24);
    draw();
  };
  const onInterrupt = (): void => abort('interrupt');
  const onTerminate = (): void => abort('terminate');
  const onAbortSignal = (): void => abort('signal');
  const onExit = (): void => restore();
  const onExceptionMonitor = (): void => restore();

  try {
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
    stdin.on('end', onEnd);
    stdout.on('resize', onResize);
    process.on('SIGINT', onInterrupt);
    process.on('SIGTERM', onTerminate);
    process.on('exit', onExit);
    process.on('uncaughtExceptionMonitor', onExceptionMonitor);
    options.signal?.addEventListener('abort', onAbortSignal, { once: true });
    stdout.write('\u001b[?1049h\u001b[?25l\u001b[?2004h');
    draw();
  } catch (error) {
    cleanup();
    throw error;
  }

  return { done, redraw: draw, stop: cleanup };
}
