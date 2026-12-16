import { EventEmitter } from 'node:events';
import {
  borderLine,
  drawFrame,
  makeCanvas,
  serializeCanvas,
} from '../src/editor/canvas';
import { fit, visibleWidth, wrap } from '../src/editor/text';
import {
  ESCAPE_DELAY_MS,
  startTerminal,
  TerminalParser,
  tokenBytes,
  type TerminalInput,
  type TerminalOutput,
} from '../src/editor/terminal';

class FakeStdin extends EventEmitter implements TerminalInput {
  readonly isTTY = true;
  isRaw = false;
  rawModes: boolean[] = [];
  pauseCount = 0;

  setRawMode(mode: boolean): this {
    this.isRaw = mode;
    this.rawModes.push(mode);
    return this;
  }

  pause(): this {
    this.pauseCount++;
    return this;
  }

  resume(): this {
    return this;
  }

  send(chunk: Buffer | string): void {
    this.emit('data', chunk);
  }

  endInput(): void {
    this.emit('end');
  }
}

class FakeStdout extends EventEmitter implements TerminalOutput {
  readonly isTTY = true;
  columns = 80;
  rows = 24;
  writes: string[] = [];

  write(chunk: string): boolean {
    this.writes.push(chunk);
    return true;
  }
}

describe('environment editor text and terminal base', () => {
  it('measures ANSI text and wide characters, then fits without splitting a wide glyph', () => {
    expect(visibleWidth('\u001b[31m한글A\u001b[0m')).toBe(5);
    expect(fit('한글ABCDE', 5)).toBe('한...');
    expect(fit('long', 2)).toBe('..');
    expect(fit('anything', 0)).toBe('');
  });

  it('wraps by visible columns, expands tabs, and preserves display separators', () => {
    expect(wrap('가나다\t라\nab · cd', 4)).toEqual([
      '가나',
      '다  ',
      '라',
      'ab ·',
      ' cd',
    ]);
    expect(wrap('가나다', 0)).toEqual(['']);
  });

  it('draws wide cells and clears both columns when an occupied pair is overwritten', () => {
    const canvas = makeCanvas(8, 3);
    canvas.setCell(2, 1, '한', [40, 97]);
    expect(canvas.cells[1][2]).toEqual({ char: '한', style: [40, 97] });
    expect(canvas.cells[1][3]).toEqual({
      char: '',
      style: [40, 97],
      continuation: true,
    });

    canvas.fill(3, 1, 1, [47, 30]);
    expect(canvas.cells[1][2].char).toBe(' ');
    expect(canvas.cells[1][3]).toEqual({ char: ' ', style: [47, 30] });
  });

  it('draws quiet frames and titled border lines', () => {
    const canvas = makeCanvas(12, 5);
    borderLine(canvas, 0, 0, 12, '┌', '─', '┐', [49, 2], '설정');
    drawFrame(canvas, { x: 1, y: 1, w: 10, h: 4 }, '항목', true);
    expect(canvas.cells[0][0].char).toBe('┌');
    expect(canvas.cells[0].map((cell) => cell.char).join('')).toContain(
      ' 설정 ',
    );
    expect(canvas.cells[1][1].char).toBe('┌');
    expect(
      canvas.cells[1].some((cell) => cell.style.join(',') === '49,1,39'),
    ).toBe(true);
  });

  it('serializes rows with resets and omits the bottom right cell to avoid terminal wrapping', () => {
    const canvas = makeCanvas(5, 2);
    canvas.drawText(0, 0, 'OK', 4);
    canvas.setCell(4, 1, 'X', [49, 39]);
    const output = serializeCanvas(canvas);
    expect(output.startsWith('\u001b[H')).toBe(true);
    expect(output).toContain('\r\n');
    expect(output).not.toContain('X');
    expect(output.split('\u001b[0m')).toHaveLength(3);
  });

  it('draws supplied project punctuation unchanged', () => {
    const canvas = makeCanvas(16, 2);
    canvas.drawText(0, 0, '안내 · 항목', 16);
    expect(
      canvas.cells[0]
        .map((cell) => cell.char)
        .join('')
        .trimEnd(),
    ).toBe('안내 · 항목');
  });

  it('parses fragmented keys and paste, ignores unknown CSI, and times a bare escape', () => {
    const events: Parameters<
      ConstructorParameters<typeof TerminalParser>[0]
    >[0][] = [];
    const parser = new TerminalParser((event) => events.push(event));
    parser.feed('\u001b[');
    parser.feed('A\u001b[Z\u001b[<0;12;7M\u001b[<64;4;5M\u001b[15~');
    parser.feed('\u001b[200~한\n');
    parser.feed('글\u001b[20');
    parser.feed('1~');
    parser.feed('x\u001b');
    expect(parser.hasBareEscape()).toBe(true);
    parser.escapeTimeout();

    expect(events).toContainEqual({ type: 'key', key: 'up' });
    expect(events).toContainEqual({ type: 'key', key: 'shift-tab' });
    expect(events).toContainEqual({ type: 'key', key: 'f5' });
    expect(events).toContainEqual({ type: 'paste', text: '한글' });
    expect(events).toContainEqual({ type: 'key', key: 'esc' });
    expect(events).toContainEqual({ type: 'text', text: 'x' });
    expect(events).toHaveLength(6);
  });

  it('encodes key, text, and paste tokens to terminal bytes', () => {
    expect(tokenBytes('ctrl-c')).toEqual(Buffer.from([3]));
    expect(tokenBytes('text:한').toString()).toBe('한');
    expect(tokenBytes('paste:a\nb').toString()).toBe(
      '\u001b[200~a\nb\u001b[201~',
    );
    expect(() => tokenBytes('unknown')).toThrow('알 수 없는 키 토큰');
  });

  it('delays bare escape dispatch by 100 ms and restores the terminal once on repeated stop', async () => {
    jest.useFakeTimers();
    const stdin = new FakeStdin();
    const stdout = new FakeStdout();
    const events: unknown[] = [];
    const listenerCounts = [
      process.listenerCount('SIGINT'),
      process.listenerCount('SIGTERM'),
      process.listenerCount('exit'),
      process.listenerCount('uncaughtExceptionMonitor'),
    ];
    const session = startTerminal({
      stdin,
      stdout,
      render: () => ({ screen: 'screen' }),
      onEvent: (event) => events.push(event),
    });
    expect(stdout.writes[0]).toBe('\u001b[?1049h\u001b[?25l\u001b[?2004h');
    stdin.send(Buffer.from('\u001b'));

    expect(events).toHaveLength(0);
    jest.advanceTimersByTime(ESCAPE_DELAY_MS - 1);
    expect(events).toHaveLength(0);
    jest.advanceTimersByTime(1);
    expect(events).toContainEqual({ type: 'key', key: 'esc' });
    expect(stdout.writes[0]).toContain('\u001b[?25l');
    expect(stdout.writes[0]).not.toContain('\u001b[?25h');

    session.stop();
    session.stop();
    await session.done;
    expect(stdin.rawModes).toEqual([true, false]);
    expect(stdin.pauseCount).toBe(1);
    expect(
      stdout.writes.filter((chunk) => chunk.includes('\u001b[?1049l')),
    ).toHaveLength(1);
    expect(stdout.writes[stdout.writes.length - 1]).toBe('\u001b[?2004l\u001b[0m\u001b[?25h\u001b[?1049l');
    expect(stdin.listenerCount('data')).toBe(0);
    expect(stdout.listenerCount('resize')).toBe(0);
    expect([
      process.listenerCount('SIGINT'),
      process.listenerCount('SIGTERM'),
      process.listenerCount('exit'),
      process.listenerCount('uncaughtExceptionMonitor'),
    ]).toEqual(listenerCounts);
    jest.useRealTimers();
  });

  it('positions and shows a requested cursor, then hides it when a frame has none', async () => {
    const stdin = new FakeStdin();
    const stdout = new FakeStdout();
    let frame: { screen: string; cursor?: { x: number; y: number } } = {
      screen: 'with cursor',
      cursor: { x: 3, y: 2 },
    };
    const session = startTerminal({
      stdin,
      stdout,
      render: () => frame,
      onEvent: () => undefined,
    });

    expect(stdout.writes[1]).toBe('with cursor');
    expect(stdout.writes[2]).toBe('\u001b[3;4H\u001b[?25h');
    frame = { screen: 'without cursor' };
    session.redraw();
    expect(stdout.writes.slice(-2)).toEqual(['without cursor', '\u001b[?25l']);
    frame = { screen: 'with moved cursor', cursor: { x: 4, y: 1 } };
    session.redraw();
    expect(stdout.writes.slice(-2)).toEqual(['with moved cursor', '\u001b[2;5H\u001b[?25h']);
    frame = { screen: 'without cursor' };
    stdin.send('x');
    expect(stdout.writes.slice(-2)).toEqual(['without cursor', '\u001b[?25l']);

    session.stop();
    await session.done;
    expect(stdout.writes[stdout.writes.length - 1]).toContain('\u001b[?25h');
  });

  it('calls onAbort once for an AbortSignal and detaches its terminal listeners', async () => {
    const stdin = new FakeStdin();
    const stdout = new FakeStdout();
    const controller = new AbortController();
    const onAbort = jest.fn();
    const session = startTerminal({
      stdin,
      stdout,
      signal: controller.signal,
      render: () => ({ screen: 'screen' }),
      onEvent: () => undefined,
      onAbort,
    });

    controller.abort();
    session.stop();
    await session.done;
    expect(onAbort).toHaveBeenCalledTimes(1);
    expect(onAbort).toHaveBeenCalledWith('signal');
    expect(stdin.listenerCount('data')).toBe(0);
    expect(stdin.listenerCount('end')).toBe(0);
  });

  it('does not touch terminal streams when started with an already aborted signal', async () => {
    const stdin = new FakeStdin();
    const stdout = new FakeStdout();
    const controller = new AbortController();
    controller.abort();
    const onAbort = jest.fn();
    const listenerCounts = [
      process.listenerCount('SIGINT'),
      process.listenerCount('SIGTERM'),
      process.listenerCount('exit'),
      process.listenerCount('uncaughtExceptionMonitor'),
    ];
    const session = startTerminal({
      stdin,
      stdout,
      signal: controller.signal,
      render: () => ({ screen: 'screen' }),
      onEvent: () => undefined,
      onAbort,
    });

    await session.done;
    session.stop();
    expect(onAbort).toHaveBeenCalledTimes(1);
    expect(onAbort).toHaveBeenCalledWith('signal');
    expect(stdout.writes).toEqual([]);
    expect(stdin.rawModes).toEqual([]);
    expect(stdin.pauseCount).toBe(0);
    expect([
      process.listenerCount('SIGINT'),
      process.listenerCount('SIGTERM'),
      process.listenerCount('exit'),
      process.listenerCount('uncaughtExceptionMonitor'),
    ]).toEqual(listenerCounts);
  });

  it('dispatches UTF-8 input split across stream chunks and resizes with output dimensions', async () => {
    const stdin = new FakeStdin();
    const stdout = new FakeStdout();
    const text: string[] = [];
    const resized: number[][] = [];
    const onAbort = jest.fn();
    const session = startTerminal({
      stdin,
      stdout,
      render: () => ({ screen: 'screen' }),
      onEvent: (event) => {
        if (event.type === 'text') text.push(event.text);
      },
      onResize: (cols, rows) => resized.push([cols, rows]),
      onAbort,
    });
    const korean = Buffer.from('한');
    stdin.send(korean.subarray(0, 1));
    stdin.send(korean.subarray(1));
    stdout.columns = 100;
    stdout.rows = 30;
    stdout.emit('resize');

    expect(text.join('')).toBe('한');
    expect(resized).toEqual([[100, 30]]);
    stdin.endInput();
    await session.done;
    expect(stdin.rawModes).toEqual([true, false]);
    expect(onAbort).toHaveBeenCalledWith('input-end');
  });
});
