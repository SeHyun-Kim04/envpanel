import { drawFrame, makeCanvas, serializeCanvas, type Canvas, type Style } from './canvas';
import { fit, visibleWidth, wrap } from './text';
import { unitLabel } from '../values';
import type { EditorModel } from './model';
import type { TerminalFrame } from './terminal';
import type { EditorGroupStatusCode, EditorStatusCode } from '../messages/types';

const BASE: Style = [49, 39];
const ROW: Style = [49, 39];
const SELECTED: Style = [100, 97];
export function renderEditor(model: EditorModel): TerminalFrame {
  const canvas = makeCanvas(model.cols, model.rows, BASE);
  let cursor: { x: number; y: number } | undefined;
  if (model.cols < 80 || model.rows < 24) {
    const text = model.project.messages.editor.smallWindow(model.cols, model.rows);
    canvas.drawText(0, Math.max(0, Math.floor(model.rows / 2)), text, model.cols, BASE, 'center');
    return { screen: serializeCanvas(canvas) };
  }

  const footerY = model.rows - 1;
  const helpHeight = model.rows >= 28 ? 6 : 5;
  const helpY = footerY - helpHeight;
  const mainY = 1;
  const mainHeight = helpY - mainY;
  const sidebarWidth = model.cols >= 100 ? 24 : 18;
  const fieldWidth = model.cols - sidebarWidth;
  const summary = makeSummary(model);
  const fileState = [
    ...(model.project.env ? [model.project.env] : []),
    model.fileExists ? model.project.messages.editor.existingFile() : model.project.messages.editor.newFile(),
    ...(model.readOnlyFiles.length ? [model.project.messages.editor.readOnly(model.readOnlyFiles.length)] : []),
  ];
  const title = `${model.project.config.title ?? model.project.messages.editor.defaultTitle()}  ${model.displayFile} (${fileState.join(', ')})`;
  const summaryWidth = visibleWidth(summary.text);
  const titleWidth = Math.max(0, model.cols - summaryWidth - 2);
  const fittedTitle = fit(title, titleWidth);
  canvas.drawText(0, 0, fittedTitle, titleWidth, [49, 1, 39]);
  let summaryX = Math.max(0, model.cols - 1 - summaryWidth);
  for (const part of summary.parts) {
    canvas.drawText(summaryX, 0, part.text, visibleWidth(part.text), part.style);
    summaryX += visibleWidth(part.text);
  }

  const left = { x: 0, y: mainY, w: sidebarWidth, h: mainHeight };
  const right = { x: sidebarWidth, y: mainY, w: fieldWidth, h: mainHeight };
  drawFrame(canvas, left, model.project.messages.editor.groupsPane(), model.focus === 'groups', model.focus === 'groups' ? [49, 39] : [49, 2]);
  drawFrame(canvas, right, groupTitle(model.group), model.focus === 'fields', model.focus === 'fields' ? [49, 39] : [49, 2]);

  const visibleRows = Math.max(0, mainHeight - 2);
  const groupStart = Math.max(0, Math.min(model.selectedGroup, model.groups.length - visibleRows));
  for (let offset = 0; offset < visibleRows; offset++) {
    const index = groupStart + offset;
    const group = model.groups[index];
    if (!group) continue;
    const y = mainY + 1 + offset;
    const current = index === model.selectedGroup;
    const selected = current && model.focus === 'groups';
    const rowStyle = selected ? SELECTED : current ? [49, 1, 39] : ROW;
    if (selected) canvas.fill(1, y, sidebarWidth - 2, SELECTED);
    const statusCode = model.groupStatusCode(group);
    const status = model.project.messages.editor.groupStatus(statusCode);
    const statusStyle = selected ? SELECTED : semanticStyle(statusCode);
    const nameWidth = Math.max(1, sidebarWidth - 4 - visibleWidth(status));
    canvas.drawText(2, y, group.name, nameWidth, rowStyle);
    if (status) canvas.drawText(sidebarWidth - 1 - visibleWidth(status), y, status, visibleWidth(status), statusStyle);
  }

  const innerWidth = fieldWidth - 2;
  const keys = model.group.keys;
  const longestKey = keys.reduce((width, key) => Math.max(width, visibleWidth(key)), 1);
  const keyWidth = Math.min(longestKey, 26);
  const valueWidth = Math.max(12, innerWidth - keyWidth - 21);
  const statusWidth = 12;
  const fieldStart = Math.max(0, Math.min(model.selectedField, keys.length - visibleRows));
  for (let offset = 0; offset < visibleRows; offset++) {
    const index = fieldStart + offset;
    const key = keys[index];
    if (!key) continue;
    const y = mainY + 1 + offset;
    const current = index === model.selectedField;
    const selected = current && model.focus === 'fields';
    const rowStyle = selected ? SELECTED : ROW;
    const keyStyle = selected ? SELECTED : current ? [49, 1, 39] : ROW;
    const rowX = sidebarWidth + 1;
    if (selected) canvas.fill(rowX, y, innerWidth, SELECTED);
    const required = model.project.required(key, model.effectiveValues);
    canvas.drawText(sidebarWidth + 2, y, required ? '*' : ' ', 1, selected ? SELECTED : required ? [49, 91] : rowStyle);
    canvas.drawText(sidebarWidth + 4, y, key, keyWidth, keyStyle);
    const valueX = sidebarWidth + 1 + 3 + keyWidth + 2;
    const valueStyle: Style = [49, 39];
    const type = model.project.valueOf(key);
    const switches = type.type === 'boolean' || (type.type === 'choice' && type.options.length === 2 && type.options.includes('on') && type.options.includes('off'));
    const raw = model.valueDisplay(key);
    const suffix = model.valueSuffix(key, model.values[key] ?? model.project.suggestion(key) ?? '');
    if (model.editing?.key === key) {
      canvas.fill(valueX, y, valueWidth, valueStyle);
      const source = model.project.secret(key) ? model.editing.buffer.map(() => '*') : model.editing.buffer;
      const start = visibleStart(source, model.editing.cursor, valueWidth);
    const shown = visibleSlice(source, start, model.editing.cursor, valueWidth);
      canvas.drawText(valueX, y, shown.text, valueWidth, valueStyle);
      cursor = { x: valueX + Math.min(valueWidth - 1, shown.cursor), y };
    } else {
      const preview = !model.values[key]?.trim() && !!raw;
      const displayedStyle = selected ? SELECTED : model.fieldIssue(key) ? [49, 91] : preview ? [49, 2] : ROW;
      let content = raw;
      if (raw && !switches && key !== model.environmentKey && type.type !== 'choice') {
        if (type.type === 'duration' && suffix) content += ` (${suffix})`;
        else if (type.type === 'number' && model.project.unitOf(key)) content += ` ${unitLabel(model.project.unitOf(key)!, model.project.locale)}${suffix ? ` (${suffix})` : ''}`;
      }
      canvas.drawText(valueX, y, content, valueWidth, displayedStyle);
    }
    const statusCode = model.statusCode(key);
    const status = model.project.messages.editor.status(statusCode);
    const statusX = sidebarWidth + 1 + innerWidth - statusWidth - 1;
    canvas.drawText(statusX, y, status, statusWidth, selected ? SELECTED : semanticStyle(statusCode), 'right');
  }
  if (keys.length > visibleRows && visibleRows > 0) {
    canvas.drawText(model.cols - 8, mainY + mainHeight - 1, `${model.selectedField + 1}/${keys.length}`, 7, [49, 2], 'right');
  }

  drawHelp(model, canvas, helpY, footerY);
  drawFooter(model, canvas, footerY);
  if (model.modal) drawModal(model, canvas);
  return { screen: serializeCanvas(canvas), ...(cursor ? { cursor } : {}) };
}

function makeSummary(model: EditorModel): { text: string; parts: { text: string; style: Style }[] } {
  const required = model.requiredKeys.length;
  const missing = model.missingKeys.length;
  const errors = model.issues.length;
  const changes = model.changedKeys.length;
  const parts = [
    { text: '*', style: [49, 91] },
    { text: ' ', style: [49, 39] },
    { text: model.project.messages.editor.requiredSummary(required - missing, required), style: missing ? [49, 33] : [49, 32] },
    { text: '   ', style: [49, 39] },
    { text: model.project.messages.editor.errorsSummary(errors), style: errors ? [49, 91] : [49, 2] },
    ...(changes ? [{ text: '   ', style: [49, 39] }, { text: model.project.messages.editor.changedSummary(changes), style: [49, 36] }] : []),
  ];
  return { text: parts.map((part) => part.text).join(''), parts };
}

function groupTitle(group: { name: string; sectionComment?: string }): string {
  const source = (group.sectionComment ?? `[${group.name}]`).replace(/^#\s*/, '').trim();
  const match = source.match(/^\[([^\]]+)\]\s*(.*)$/);
  return match ? `${match[1]}${match[2] ? ` (${match[2]})` : ''}` : source;
}

function semanticStyle(status: EditorStatusCode | EditorGroupStatusCode): Style {
  if (typeof status === 'string') {
    if (status === 'invalid') return [49, 91];
    if (status === 'needed' || status === 'empty' || status === 'suggested') return [49, 33];
    if (status === 'set' || status === 'protected') return [49, 32];
    if (status === 'changed' || status === 'generated') return [49, 36];
    return [49, 2];
  }
  if (status.kind === 'error') return [49, 91];
  if (status.kind === 'partial' || status.kind === 'left') return [49, 33];
  if (status.kind === 'on' || status.kind === 'done') return [49, 32];
  return [49, 2];
}

function drawHelp(model: EditorModel, canvas: Canvas, helpY: number, footerY: number): void {
  const rows = model.rows >= 28 ? 5 : 4;
  const key = model.editing?.key ?? model.fieldKey;
  const issue = model.editing ? model.issueForEdit() : key ? model.fieldIssue(key) : undefined;
  const lines: { text: string; style: Style; parts?: { text: string; style: Style }[] }[] = [];
  if (key) {
    const requirement = model.requirement(key);
    const requirementCode = model.requirementCode(key);
    const statusCode = model.statusCode(key);
    const status = model.project.messages.editor.status(statusCode);
    const displayStatus = !(requirementCode.startsWith('optional') && statusCode === 'optional');
    const parts = [
      { text: key, style: [49, 1, 39] },
      { text: '  ', style: [49, 2] },
      { text: requirement, style: model.project.required(key, model.effectiveValues) ? [49, 91] : [49, 2] },
      ...(displayStatus ? [{ text: ', ', style: [49, 2] }, { text: status, style: semanticStyle(statusCode) }] : []),
    ];
    lines.push({ text: parts.map((part) => part.text).join(''), style: ROW, parts });
    if (issue) lines.push(...wrap(issue.message ?? issue.type, model.cols - 2).map((text) => ({ text, style: [49, 91] })));
    const value = model.project.valueOf(key);
    const rule = model.project.rule(key);
    if (rule && (value.type === 'number' || value.type === 'duration')) lines.push(...wrap(rule, model.cols - 2).map((text) => ({ text, style: ROW })));
    for (const help of model.project.help(key)) lines.push(...wrap(help, model.cols - 2).map((text) => ({ text, style: ROW })));
  }
  if (lines.length > rows && rows > 0) {
    lines.length = rows;
    lines[rows - 1] = { text: ellipsize(lines[rows - 1].text, model.cols - 2), style: lines[rows - 1].style };
  }
  for (let index = 0; index < rows; index++) {
    const line = lines[index];
    const y = helpY + index;
    if (line?.parts) {
      let x = 1;
      let remaining = model.cols - 2;
      const width = visibleWidth(line.text);
      const truncated = width > remaining;
      if (truncated) remaining -= 3;
      for (const part of line.parts) {
        const fragment = takeWidth(part.text, remaining);
        const used = visibleWidth(fragment);
        if (fragment) canvas.drawText(x, y, fragment, used, part.style);
        x += used;
        remaining -= used;
        if (used < visibleWidth(part.text)) break;
      }
      if (truncated) canvas.drawText(x, y, '...', 3, [49, 2]);
    } else if (line) canvas.drawText(1, y, line.text, model.cols - 2, line.style);
    else canvas.drawText(1, y, '', model.cols - 2, ROW);
  }
  // The row immediately above the footer stays blank.
  canvas.fill(0, footerY - 1, model.cols, BASE);
}

function drawFooter(model: EditorModel, canvas: Canvas, y: number): void {
  if (model.message) {
    canvas.drawText(1, y, model.message, model.cols - 2, BASE);
    return;
  }
  const entries: { id: string; label: string; priority: number; run: () => void }[] = [
    { id: 'enter', label: `Enter ${model.project.messages.editor.hotkey('Enter')}`, priority: 3, run: () => model.dispatch({ type: 'key', key: 'enter' }) },
    { id: 'space', label: `Space ${model.project.messages.editor.hotkey('Space')}`, priority: 0, run: () => model.dispatch({ type: 'key', key: 'space' }) },
    { id: 'ctrl-g', label: `Ctrl+G ${model.project.messages.editor.hotkey('Ctrl+G')}`, priority: 1, run: () => model.dispatch({ type: 'key', key: 'ctrl-g' }) },
    { id: 'ctrl-n', label: `Ctrl+N ${model.project.messages.editor.hotkey('Ctrl+N')}`, priority: 4, run: () => model.dispatch({ type: 'key', key: 'ctrl-n' }) },
    { id: 'ctrl-s', label: `Ctrl+S ${model.project.messages.editor.hotkey('Ctrl+S')}`, priority: 5, run: () => model.dispatch({ type: 'key', key: 'ctrl-s' }) },
    { id: 'f1', label: `F1 ${model.project.messages.editor.hotkey('F1')}`, priority: 2, run: () => model.dispatch({ type: 'key', key: 'f1' }) },
    { id: 'esc', label: `Esc ${model.project.messages.editor.hotkey('Esc')}`, priority: 6, run: () => model.dispatch({ type: 'key', key: 'esc' }) },
  ];
  const shown = new Set(entries.map((entry) => entry.id));
  const used = () => entries.filter((entry) => shown.has(entry.id)).reduce((width, entry, index) => width + visibleWidth(entry.label) + (index ? 2 : 0), 0);
  for (const entry of [...entries].sort((left, right) => left.priority - right.priority)) {
    if (used() <= model.cols - 2) break;
    shown.delete(entry.id);
  }
  let x = 1;
  const visible = entries.filter((entry) => shown.has(entry.id));
  for (let index = 0; index < visible.length; index++) {
    const entry = visible[index];
    const keyEnd = entry.label.indexOf(' ');
    const key = entry.label.slice(0, keyEnd);
    const width = visibleWidth(entry.label);
    const keyWidth = visibleWidth(key);
    canvas.drawText(x, y, key, keyWidth, [49, 1, 39]);
    canvas.drawText(x + keyWidth + 1, y, entry.label.slice(keyEnd + 1), width - keyWidth - 1, [49, 2]);
    x += width + (index < visible.length - 1 ? 2 : 0);
  }
}

function drawModal(model: EditorModel, canvas: Canvas): void {
  const modal = model.modal;
  if (!modal) return;
  const buttonLabels = modal.buttons.map((button) => `[ ${button.label} ]`);
  const buttonWidth = buttonLabels.reduce((width, label) => width + visibleWidth(label) + 2, 0);
  const contentWidth = Math.min(model.cols - 8, Math.max(30, buttonWidth - 2, ...modal.lines.map(visibleWidth)));
  const width = Math.min(model.cols - 4, contentWidth + 4);
  const optionLines = modal.kind === 'env' || modal.kind === 'choice' ? modal.options?.length ?? 0 : 0;
  const visibleLines = modal.lines.flatMap((line) => wrap(line, width - 4));
  const contentLines = visibleLines.length + optionLines;
  const height = Math.min(model.rows - 2, Math.max(7, contentLines + 4));
  const x = Math.max(1, Math.floor((model.cols - width) / 2));
  const y = Math.max(1, Math.floor((model.rows - height) / 2));
  drawFrame(canvas, { x, y, w: width, h: height }, modal.title, true, BASE);
  for (let row = y + 1; row < y + height - 1; row++) canvas.fill(x + 1, row, width - 2, BASE);
  for (let index = 0; index < visibleLines.length && index < height - 4; index++) {
    canvas.drawText(x + 2, y + 1 + index, visibleLines[index], width - 4, BASE);
  }
  if (optionLines) {
    for (let index = 0; index < optionLines && index + visibleLines.length < height - 3; index++) {
      const selected = index === modal.selectedOption;
      const style = selected ? SELECTED : BASE;
      const line = `${selected ? '>' : ' '} ${modal.options![index]}`;
      canvas.drawText(x + 2, y + 1 + visibleLines.length + index, line, width - 4, style);
    }
  }
  const labelsWidth = buttonLabels.reduce((sum, label) => sum + visibleWidth(label) + 2, 0);
  let buttonX = x + Math.max(2, Math.floor((width - labelsWidth) / 2));
  const buttonY = y + height - 2;
  modal.buttons.forEach((button, index) => {
    const label = buttonLabels[index];
    const itemWidth = visibleWidth(label);
    canvas.drawText(buttonX, buttonY, label, itemWidth, index === modal.selected ? SELECTED : BASE);
    buttonX += itemWidth + 2;
  });
}

function visibleStart(source: string[], cursor: number, width: number): number {
  let start = 0;
  while (start < cursor && visibleWidth(source.slice(start, cursor).join('')) >= width) start++;
  return start;
}

function visibleSlice(source: string[], start: number, cursor: number, width: number): { text: string; cursor: number } {
  const output: string[] = [];
  let used = 0;
  for (let index = start; index < source.length; index++) {
    const charWidth = visibleWidth(source[index]);
    if (used + charWidth > width) break;
    output.push(source[index]);
    used += charWidth;
  }
  return { text: output.join(''), cursor: Math.min(width - 1, visibleWidth(source.slice(start, cursor).join(''))) };
}

function takeWidth(value: string, width: number): string {
  let result = '';
  let used = 0;
  for (const char of value) {
    const charWidth = visibleWidth(char);
    if (used + charWidth > width) break;
    result += char;
    used += charWidth;
  }
  return result;
}

function ellipsize(value: string, width: number): string {
  if (visibleWidth(value) <= width) return value;
  return `${takeWidth(value, Math.max(0, width - 3)).replace(/\.+$/, '')}...`;
}
