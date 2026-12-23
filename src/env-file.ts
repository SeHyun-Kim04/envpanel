import * as dotenv from 'dotenv';
import type { EnvKeyGroup, EnvLocale } from './types';
import { messagesFor } from './messages';

export type EnvLineKind = 'blank' | 'comment' | 'active' | 'commented' | 'other';

export const SECTION_DIVIDER = '# ' + '='.repeat(58);

export function sectionTitle(group: EnvKeyGroup): string {
	return group.sectionComment ?? group.name;
}

export function sectionHeaderLines(title: string): string[] {
	const lines = title.split(/\r\n|\r|\n/).map((line) => {
		const body = line.replace(/^\s*#\s*/, '').trimEnd();
		const safeBody = /^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(body) ? `> ${body}` : body;
		return safeBody ? `# ${safeBody}` : '#';
	});
	return [SECTION_DIVIDER, ...lines, SECTION_DIVIDER];
}

export interface EnvLine {
	raw: string;
	kind: EnvLineKind;
	key?: string;
	line: number;
}

export class EnvFile {
	private constructor(private text: string, readonly lines: EnvLine[], readonly locale: EnvLocale) {}

	static parse(text: string, locale: EnvLocale = 'ko'): EnvFile {
		const lines: EnvLine[] = [];
		const chunks = splitLines(text);
		for (let index = 0; index < chunks.length; index++) {
			const classified = classifyLine(chunks[index], index + 1);
			const extra = classified.kind === 'active' || classified.kind === 'commented'
				? quotedValueExtraLines(chunks, index, classified.kind)
				: 0;
			if (extra > 0) {
				lines.push({ ...classified, raw: chunks.slice(index, index + extra + 1).join('') });
				index += extra;
			} else lines.push(classified);
		}
		return new EnvFile(text, lines, locale);
	}

	toString(): string {
		return this.text;
	}

	/** 명시적으로 정리할 때만 사용한다. 기존 주석과 폐기된 키는 원본 백업에 남긴다. */
	groupedText(groups: EnvKeyGroup[], retired: Set<string>): string {
		const values = dotenv.parse(this.text);
		const rows = new Map<string, string>();
		for (const line of this.lines) {
			if (line.kind === 'other') throw new Error(messagesFor(this.locale).files.unreadableLine(line.line));
			if (line.kind === 'active' && line.key) {
				if (rows.has(line.key)) throw new Error(messagesFor(this.locale).files.duplicateLineKey(line.key));
				rows.set(line.key, stripLineEnding(line.raw));
			}
		}
		for (const key of retired) {
			rows.delete(key);
			delete values[key];
		}
		const eol = this.preferredLineEnding();
		const blocks: string[] = [];
		for (const group of groups) {
			const keys = group.keys.filter((key) => rows.has(key));
			if (!keys.length) continue;
			blocks.push([...sectionHeaderLines(sectionTitle(group)), ...keys.map((key) => rows.get(key))].join(eol));
			for (const key of keys) rows.delete(key);
		}
		if (rows.size) blocks.push([...sectionHeaderLines(messagesFor(this.locale).files.unregisteredKeys()), ...rows.values()].join(eol));
		const text = blocks.join(eol + eol) + eol;
		const next = dotenv.parse(text);
		if (Object.keys(values).length !== Object.keys(next).length || Object.keys(values).some((key) => values[key] !== next[key])) {
			throw new Error(messagesFor(this.locale).files.valuesChangedDuringCleanup());
		}
		return text;
	}

	activeValues(): Map<string, string> {
		const parsed = dotenv.parse(this.text);
		const active = this.activeKeys();
		const values = new Map<string, string>();
		for (const key of active) if (Object.prototype.hasOwnProperty.call(parsed, key)) values.set(key, parsed[key]);
		return values;
	}

	activeKeys(): Set<string> {
		return new Set(this.lines.filter((line) => line.kind === 'active' && line.key).map((line) => line.key as string));
	}

	commentedKeys(): Set<string> {
		return new Set(this.lines.filter((line) => line.kind === 'commented' && line.key).map((line) => line.key as string));
	}

	allKeys(): Set<string> {
		return new Set([...this.activeKeys(), ...this.commentedKeys()]);
	}

	hasKey(key: string, kind?: 'active' | 'commented'): boolean {
		return this.lines.some((line) => line.key === key && (kind ? line.kind === kind : line.kind === 'active' || line.kind === 'commented'));
	}

	setValue(key: string, value: string): void {
		const formatted = formatValue(value, this.locale);
		const active = this.lineRanges().reverse().find(({ line }) => line.kind === 'active' && line.key === key);
		if (active) {
			const content = stripLineEnding(active.line.raw);
			const prefix = content.match(/^(\s*(?:export\s+)?)[A-Za-z_][A-Za-z0-9_]*\s*=/)?.[1] ?? '';
			this.replaceRange(active.start, active.end, `${prefix}${key}=${formatted}${lineEnding(active.line.raw)}`);
			return;
		}
		const commented = this.lineRanges().find(({ line }) => line.kind === 'commented' && line.key === key);
		if (commented) {
			const content = stripLineEnding(commented.line.raw);
			const match = content.match(/^(\s*)#\s*(export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=/);
			const prefix = `${match?.[1] ?? ''}${match?.[2] ?? ''}`;
			this.replaceRange(commented.start, commented.end, `${prefix}${key}=${formatted}${lineEnding(commented.line.raw)}`);
			return;
		}

		const separator = groupPrefix(key);
		const ranges = this.lineRanges();
		const groupLine = [...ranges].reverse().find(({ line }) =>
			(line.kind === 'active' || line.kind === 'commented') && line.key?.startsWith(separator),
		);
		const eol = this.preferredLineEnding();
		const inserted = `${key}=${formatted}${eol}`;
		if (groupLine) {
			const needsEol = !hasLineEnding(groupLine.line.raw);
			this.replaceRange(groupLine.end, groupLine.end, `${needsEol ? eol : ''}${inserted}`);
			return;
		}
		const gap = this.text.length === 0 ? '' : endsWithBlankLine(this.text) ? '' : `${hasLineEnding(this.text) ? '' : eol}${eol}`;
		this.replaceRange(this.text.length, this.text.length, `${gap}${inserted}`);
	}

	rename(oldKey: string, newKey: string): boolean {
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(newKey)) throw new Error(messagesFor(this.locale).files.invalidKey());
		const active = this.lineRanges().find(({ line }) => line.kind === 'active' && line.key === oldKey);
		if (!active) return false;
		const content = stripLineEnding(active.line.raw);
		const replaced = content.replace(/^(\s*(?:export\s+)?)[A-Za-z_][A-Za-z0-9_]*(?=\s*=)/, (_whole, prefix: string) => `${prefix}${newKey}`);
		this.replaceRange(active.start, active.end, `${replaced}${lineEnding(active.line.raw)}`);
		return true;
	}

	commentOut(
		keys: Iterable<string>,
		date: string,
		reason = messagesFor(this.locale).files.commentReasonUnused(),
		redactValues = false,
	): string[] {
		const requested = new Set(keys);
		const selected = this.lineRanges().filter(({ line }) => line.kind === 'active' && line.key && requested.has(line.key));
		if (!selected.length) return [];
		const moved = selected.map(({ line }) => line.raw);
		let nextText = this.text;
		for (const entry of [...selected].reverse()) nextText = `${nextText.slice(0, entry.start)}${nextText.slice(entry.end)}`;
		this.text = nextText;
		this.refreshLines();

		const eol = this.preferredLineEnding();
		const header = `# --- setup-env: ${reason} (${date}) ---`;
		const movedLines = moved.map((raw, index) => {
			const key = selected[index]?.line.key;
			const valueRedacted = redactValues && key
				? raw.replace(new RegExp(`^(\\s*(?:export\\s+)?${escapeRegExp(key)}\\s*=).*$`), '$1')
				: raw;
			return prefixEveryLine(valueRedacted, '# ');
		}).join('');
		const ranges = this.lineRanges();
		const existingHeader = ranges.find(({ line }) => stripLineEnding(line.raw) === header);
		if (existingHeader) {
			let insertion = existingHeader.end;
			for (const range of ranges) {
				if (range.start < existingHeader.end) continue;
				const content = stripLineEnding(range.line.raw);
				if (range.start === existingHeader.start) continue;
				if (!content.trim() || (content.startsWith('# --- setup-env:') && content !== header)) break;
				insertion = range.end;
			}
			const separator = insertion > existingHeader.end && !hasLineEnding(this.text.slice(0, insertion)) ? eol : '';
			this.replaceRange(insertion, insertion, `${separator}${movedLines}`);
		} else {
			const gap = this.text.length === 0 ? '' : endsWithBlankLine(this.text) ? '' : `${hasLineEnding(this.text) ? '' : eol}${eol}`;
			this.replaceRange(this.text.length, this.text.length, `${gap}${header}${eol}${movedLines}`);
		}
		return selected.map(({ line }) => line.key as string);
	}

	appendBlock(block: string): void {
		if (!block) return;
		const separator = this.text.length === 0 ? '' : this.text.endsWith('\n') || this.text.endsWith('\r') ? '' : '\n';
		const blankLine = this.text.length > 0 && !/(?:\r?\n){2}$/.test(this.text) ? '\n' : '';
		this.text = `${this.text}${separator}${blankLine}${block}`;
		if (!this.text.endsWith('\n') && !this.text.endsWith('\r')) this.text += '\n';
		const reparsed = EnvFile.parse(this.text, this.locale);
		this.lines.splice(0, this.lines.length, ...reparsed.lines);
	}

	private lineRanges(): { line: EnvLine; start: number; end: number }[] {
		let offset = 0;
		return this.lines.map((line) => {
			const start = offset;
			offset += line.raw.length;
			return { line, start, end: offset };
		});
	}

	private replaceRange(start: number, end: number, value: string): void {
		this.text = `${this.text.slice(0, start)}${value}${this.text.slice(end)}`;
		this.refreshLines();
	}

	private refreshLines(): void {
		const reparsed = EnvFile.parse(this.text, this.locale);
		this.lines.splice(0, this.lines.length, ...reparsed.lines);
	}

	private preferredLineEnding(): string {
		return this.lines.map((line) => line.raw.match(/\r\n|\n|\r/)?.[0]).find(Boolean) ?? '\n';
	}
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function parseEnvFile(text: string, locale: EnvLocale = 'ko'): EnvFile {
	return EnvFile.parse(text, locale);
}

// 개행을 \n 두 글자로 적은 한 줄 PEM. 머리글에 공백이 있어도 따옴표 없이 같은 값으로 읽힌다.
const ONE_LINE_PEM = /^-----BEGIN [A-Z ]+-----(?:\\n[A-Za-z0-9+/=]+)+\\n-----END [A-Z ]+-----(?:\\n)?$/;

// dotenv, docker compose env_file, docker run --env-file이 따옴표 없이 똑같이 읽는 값인지 판정한다.
// docker run --env-file은 따옴표도 값으로 읽으므로 되도록 따옴표 없이 쓴다.
// 역슬래시로 끝나는 값은 공백이 있어도 감싸지 않는다. 닫는 따옴표가 이스케이프로 읽힌다.
function canWriteBare(value: string): boolean {
	if (/[#$`\r\n]/.test(value) || /^["']/.test(value)) return false;
	return !/\s/.test(value) || value.endsWith('\\') || ONE_LINE_PEM.test(value);
}

export function formatValue(value: string, locale: EnvLocale = 'ko'): string {
	const candidates: string[] = [];
	if (canWriteBare(value)) candidates.push(value);
	if (!value.includes("'") && !/[\r\n]/.test(value)) candidates.push(`'${value}'`);
	// compose는 큰따옴표 안의 $와 역슬래시를 해석한다.
	if (!/[$"\\\r\n]/.test(value)) candidates.push(`"${value}"`);
	if (/[\r\n]/.test(value) && !value.includes('"') && !value.includes('\\n')) {
		const escaped = value.replace(/\r\n/g, '\\r\\n').replace(/\r/g, '\\r').replace(/\n/g, '\\n');
		candidates.push(`"${escaped}"`);
	}
	if (!value.includes('`')) candidates.push(`\`${value}\``);
	for (const candidate of candidates) {
		if (dotenv.parse(`K=${candidate}`).K === value) return candidate;
	}
	throw new Error(messagesFor(locale).files.unsupportedValueFormat());
}

function stripLineEnding(value: string): string {
	return value.replace(/(?:\r\n|\n|\r)$/, '');
}

function lineEnding(value: string): string {
	return value.match(/(?:\r\n|\n|\r)$/)?.[0] ?? '';
}

function hasLineEnding(value: string): boolean {
	return /(?:\r\n|\n|\r)$/.test(value);
}

function endsWithBlankLine(value: string): boolean {
	return /(?:\r\n|\n|\r){2}$/.test(value);
}

function groupPrefix(key: string): string {
	const separator = key.indexOf('_');
	return separator < 0 ? key : key.slice(0, separator + 1);
}

function prefixEveryLine(value: string, prefix: string): string {
	let result = '';
	let start = 0;
	for (let index = 0; index < value.length; index++) {
		if (value[index] !== '\r' && value[index] !== '\n') continue;
		if (value[index] === '\r' && value[index + 1] === '\n') index++;
		result += `${prefix}${value.slice(start, index + 1)}`;
		start = index + 1;
	}
	if (start < value.length) result += `${prefix}${value.slice(start)}`;
	return result;
}

function splitLines(text: string): string[] {
	if (!text) return [];
	const lines: string[] = [];
	let start = 0;
	for (let index = 0; index < text.length; index++) {
		if (text[index] !== '\n' && text[index] !== '\r') continue;
		if (text[index] === '\r' && text[index + 1] === '\n') index++;
		lines.push(text.slice(start, index + 1));
		start = index + 1;
	}
	if (start < text.length) lines.push(text.slice(start));
	return lines;
}

function classifyLine(raw: string, line: number): EnvLine {
	const content = raw.replace(/(?:\r?\n|\r)$/, '');
	if (!content.trim()) return { raw, kind: 'blank', line };
	const commented = content.match(/^#\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
	if (commented) return { raw, kind: 'commented', key: commented[1], line };
	const active = content.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
	if (active) return { raw, kind: 'active', key: active[1], line };
	if (/^\s*#/.test(content)) return { raw, kind: 'comment', line };
	return { raw, kind: 'other', line };
}

function openingQuoteIndex(raw: string, kind: EnvLineKind): number {
	const content = stripLineEnding(raw);
	const match = kind === 'commented'
		? content.match(/^#\s*[A-Za-z_][A-Za-z0-9_]*\s*=\s*/)
		: content.match(/^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*/);
	if (!match) return -1;
	return ['"', "'", '`'].includes(content[match[0].length]) ? match[0].length : -1;
}

function closingQuoteCandidates(chunks: string[], index: number, open: number): { line: number; position: number }[] {
	const quote = chunks[index][open];
	const candidates: { line: number; position: number }[] = [];
	let previous = '';
	for (let line = index; line < chunks.length; line++) {
		const text = chunks[line];
		for (let position = line === index ? open + 1 : 0; position < text.length; position++) {
			const character = text[position];
			if (character === quote) {
				candidates.push({ line, position });
				if (previous !== '\\') return candidates;
			}
			previous = character;
		}
	}
	return candidates;
}

// dotenv가 따옴표 값의 끝을 찾는 방식에 맞춰 논리 줄의 범위를 정한다.
// 이스케이프한 따옴표도 후보로 두고 뒤에서 고르는 것은, 뒤따르는 줄의 따옴표가 실제 끝일 수 있기 때문이다.
function quotedValueExtraLines(chunks: string[], index: number, kind: EnvLineKind): number {
	const open = openingQuoteIndex(chunks[index], kind);
	if (open < 0) return 0;
	const candidates = closingQuoteCandidates(chunks, index, open);
	for (let last = candidates.length - 1; last >= 0; last--) {
		const { line, position } = candidates[last];
		if (/^\s*(?:#.*)?$/.test(stripLineEnding(chunks[line]).slice(position + 1))) return line - index;
	}
	return 0;
}
