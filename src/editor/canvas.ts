import { fit, visibleWidth } from './text';

export type Style = number[];
export type Cell = { char: string; style: Style; continuation?: boolean };
export type Rect = { x: number; y: number; w: number; h: number };
export type DrawAlignment = 'left' | 'right' | 'center';

export interface Canvas {
  readonly cols: number;
  readonly rows: number;
  readonly cells: Cell[][];
  setCell(
    x: number,
    y: number,
    char: string,
    style: Style,
    continuationStyle?: Style,
  ): void;
  drawText(
    x: number,
    y: number,
    value: string,
    width: number,
    style?: Style,
    align?: DrawAlignment,
  ): void;
  fill(x: number, y: number, width: number, style: Style): void;
}

const QUIET_BASE_STYLE: Style = [49, 39];
const BOX = { h: '─', v: '│', tl: '┌', tr: '┐', bl: '└', br: '┘' } as const;
const ANSI = '\u001b[';

export function makeCanvas(
  cols: number,
  rows: number,
  baseStyle: Style = QUIET_BASE_STYLE,
): Canvas {
  const width = Math.max(0, Math.floor(cols));
  const height = Math.max(0, Math.floor(rows));
  const cells: Cell[][] = Array.from({ length: height }, () =>
    Array.from({ length: width }, () => ({ char: ' ', style: [...baseStyle] })),
  );
  const setCell = (
    x: number,
    y: number,
    char: string,
    style: Style,
    continuationStyle = style,
  ): void => {
    if (y < 0 || y >= height || x < 0 || x >= width) return;
    const row = cells[y];
    const blank = (cellStyle: Style): Cell => ({
      char: ' ',
      style: [...cellStyle],
    });
    const assign = (column: number, cell: Cell): void => {
      if (column >= 0 && column < width) row[column] = cell;
    };
    const clearPair = (column: number): void => {
      if (column < 0 || column >= width) return;
      const cell = row[column];
      if (cell.continuation) {
        if (
          column > 0 &&
          !row[column - 1].continuation &&
          visibleWidth(row[column - 1].char) === 2
        )
          assign(column - 1, blank(style));
        assign(column, blank(style));
      } else if (visibleWidth(cell.char) === 2) {
        assign(column, blank(style));
        assign(column + 1, blank(style));
      } else assign(column, blank(style));
    };

    clearPair(x);
    const characterWidth = visibleWidth(char);
    if (characterWidth === 2) {
      const reachesLastWrittenColumn = y === height - 1 && x + 1 >= width - 1;
      if (x + 1 >= width || reachesLastWrittenColumn) {
        assign(x, blank(style));
        if (x + 1 < width) assign(x + 1, blank(style));
        return;
      }
      clearPair(x + 1);
      assign(x, { char, style: [...style] });
      assign(x + 1, {
        char: '',
        style: [...continuationStyle],
        continuation: true,
      });
      return;
    }
    if (y === height - 1 && x === width - 1) return;
    assign(x, { char, style: [...style] });
  };

  const fill = (
    x: number,
    y: number,
    fillWidth: number,
    style: Style,
  ): void => {
    if (y < 0 || y >= height) return;
    for (
      let column = Math.max(0, x);
      column < Math.min(width, x + fillWidth);
      column++
    )
      setCell(column, y, ' ', style);
  };

  const drawText = (
    x: number,
    y: number,
    raw: string,
    textWidth: number,
    style: Style = baseStyle,
    align: DrawAlignment = 'left',
  ): void => {
    if (y < 0 || y >= height || textWidth <= 0) return;
    const safe = [
      ...raw.replaceAll('\r', ' ').replaceAll('\n', ' ').replaceAll('\t', ' '),
    ]
      .filter((character) => {
        const code = character.codePointAt(0) ?? 0;
        return !(code < 0x20 || (code >= 0x7f && code <= 0x9f));
      })
      .join('');
    const value = fit(safe, textWidth);
    const used = visibleWidth(value);
    const offset =
      align === 'right'
        ? Math.max(0, textWidth - used)
        : align === 'center'
          ? Math.max(0, Math.floor((textWidth - used) / 2))
          : 0;
    fill(x, y, textWidth, style);
    let column = x + offset;
    for (const character of value) {
      const characterWidth = visibleWidth(character);
      if (column < 0) {
        column += characterWidth;
        continue;
      }
      if (
        column + characterWidth > x + textWidth ||
        column + characterWidth > width
      )
        break;
      setCell(column, y, character, style);
      column += characterWidth;
    }
  };

  return { cols: width, rows: height, cells, setCell, drawText, fill };
}

export function borderLine(
  canvas: Canvas,
  x: number,
  y: number,
  width: number,
  left: string,
  middle: string,
  right: string,
  style: Style,
  title = '',
  titleStyle: Style = style,
): void {
  if (width < 2) return;
  canvas.drawText(
    x,
    y,
    `${left}${middle.repeat(Math.max(0, width - 2))}${right}`,
    width,
    style,
  );
  if (title) {
    const titleText = fit(` ${title} `, Math.max(0, width - 4));
    canvas.drawText(x + 2, y, titleText, visibleWidth(titleText), titleStyle);
  }
}

export function drawFrame(
  canvas: Canvas,
  rect: Rect,
  title: string,
  focused: boolean,
  normalStyle: Style = [49, 2],
): void {
  const titleStyle = focused ? [49, 1, 39] : normalStyle;
  borderLine(
    canvas,
    rect.x,
    rect.y,
    rect.w,
    BOX.tl,
    BOX.h,
    BOX.tr,
    normalStyle,
    title,
    titleStyle,
  );
  for (let y = rect.y + 1; y < rect.y + rect.h - 1; y++) {
    canvas.drawText(rect.x, y, BOX.v, 1, normalStyle);
    canvas.drawText(rect.x + rect.w - 1, y, BOX.v, 1, normalStyle);
  }
  borderLine(
    canvas,
    rect.x,
    rect.y + rect.h - 1,
    rect.w,
    BOX.bl,
    BOX.h,
    BOX.br,
    normalStyle,
  );
}

export function serializeCanvas(
  canvas: Pick<Canvas, 'cells' | 'cols' | 'rows'>,
): string {
  const lines = canvas.cells.map((row, rowIndex) => {
    const limit =
      rowIndex === canvas.rows - 1 ? Math.max(0, canvas.cols - 1) : canvas.cols;
    let output = '';
    let currentStyle = '';
    for (let column = 0; column < limit; column++) {
      const cell = row[column];
      const style = cell.style.join(';');
      if (style !== currentStyle) {
        output += `${ANSI}0;${style}m`;
        currentStyle = style;
      }
      if (!cell.continuation) output += cell.char;
    }
    output += `${ANSI}0m`;
    return output;
  });
  return `${ANSI}H${lines.join('\r\n')}`;
}
