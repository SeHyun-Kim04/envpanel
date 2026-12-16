import { startTerminal } from './terminal';
import type { TerminalInput, TerminalOutput } from './terminal';
import { EditorModel } from './model';
import { renderEditor } from './view';

export type EditorTerminal = { stdin?: TerminalInput; stdout?: TerminalOutput; signal?: AbortSignal };
export type EditorRunOptions = EditorTerminal & {
  save: (contents: string, originalText?: string) => string | undefined;
};
export type EditorRunResult = { aborted: boolean };

export async function runEditor(model: EditorModel, options: EditorRunOptions): Promise<EditorRunResult> {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  let stopSession = (): void => undefined;
  let aborted = false;
  let messageTimer: NodeJS.Timeout | undefined;

  let redrawTerminal = (): void => undefined;
  const redraw = (): void => {
    if (!model.closed) redrawTerminal();
  };

  const afterDispatch = (): void => {
    const effect = model.consumeEffect();
    if (effect) {
      try {
        const backup = options.save(effect.contents, effect.originalText);
        model.saved(effect.contents, backup);
      } catch (error) {
        model.saveFailed(error instanceof Error ? error.message : String(error));
      }
    }
    if (model.message) {
      if (messageTimer) clearTimeout(messageTimer);
      const version = model.messageVersion;
      messageTimer = setTimeout(() => {
        messageTimer = undefined;
        model.expireMessage(version);
        redraw();
      }, 3_000);
    }
    if (model.closed) stopSession();
  };

  const session = startTerminal({
    locale: model.project.locale,
    stdin,
    stdout,
    signal: options.signal,
    render: () => renderEditor(model),
    onEvent: (event) => {
      model.dispatch(event);
      afterDispatch();
    },
    onResize: (cols, rows) => model.resize(cols, rows),
    onAbort: () => {
      aborted = true;
      model.abort();
    },
  });
  redrawTerminal = () => session.redraw();
  stopSession = () => session.stop();

  try {
    await session.done;
  } finally {
    if (messageTimer) clearTimeout(messageTimer);
  }
  return { aborted: aborted || model.aborted };
}
