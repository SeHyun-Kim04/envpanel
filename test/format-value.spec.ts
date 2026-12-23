import * as dotenv from 'dotenv';
import { EnvFile, formatValue } from '../src/env-file';

const oneLinePemWithEnding = '-----BEGIN PRIVATE KEY-----\\nMIIExample123/+=\\n-----END PRIVATE KEY-----\\n';
const oneLinePemWithoutEnding = '-----BEGIN PRIVATE KEY-----\\nMIIExample123/+=\\n-----END PRIVATE KEY-----';
const multilinePem = '-----BEGIN PRIVATE KEY-----\nMIIExample123/+=\n-----END PRIVATE KEY-----\n';

const bareValues: [string, string][] = [
	['빈 값', ''],
	['URL', 'https://x.io/cb?a=1&b=2'],
	['괄호가 든 값', 'p@ss!(x)'],
	['JSON 값', '{"a":"b"}'],
	['끝에 개행 표기가 있는 한 줄 PEM', oneLinePemWithEnding],
	['끝에 개행 표기가 없는 한 줄 PEM', oneLinePemWithoutEnding],
	['작은따옴표가 든 값', "pa'ss"],
	['큰따옴표가 든 값', 'pa"ss'],
	['끝에 작은따옴표가 있는 값', "pass'"],
	['역슬래시와 t 두 글자', 'a\\tb'],
	['역슬래시로 끝나는 값', 'a\\'],
	['등호가 든 값', 'a=b=='],
	['한글 값', '한글값'],
	['특수 문자가 든 역슬래시 종료 값', `?&!*()[]{}~^;|<>,'"\\`],
	['공백과 역슬래시로 끝나는 경로', 'C:\\Program Files\\'],
	['작은따옴표와 공백, 역슬래시로 끝나는 값', "pa'ss word\\"],
];

const singleQuotedValues: [string, string][] = [
	['공백이 든 값', 'hello world'],
	['샵이 든 값', 'abc#def'],
	['달러가 든 값', 'pa$$word'],
	['변수 표기가 든 값', 'x${HOME}y'],
	['가운데 백틱이 든 값', 'a`b'],
	['큰따옴표로 시작하는 값', '"leading'],
	['앞뒤 공백이 있는 값', ' leading and trailing '],
	['실제 탭이 든 값', 'a\tb'],
	['PEM처럼 보이는 일반 문장', '-----BEGIN PRIVATE KEY----- not a key'],
];

const doubleQuotedValues: [string, string, string][] = [
	['작은따옴표와 공백', "pa'ss word", '"pa\'ss word"'],
	['작은따옴표와 샵', "pa'ss#1", '"pa\'ss#1"'],
	['작은따옴표로 시작하는 값', "'leading", '"\'leading"'],
];

const backtickValues: [string, string][] = [
	['달러가 든 작은따옴표 값', "pa'ss $HOME"],
	['큰따옴표가 든 작은따옴표 값', 'pa\'ss "x"'],
	['역슬래시가 든 작은따옴표 값', 'pa\'ss a\\b'],
];

function expectRoundTrip(value: string, formatted: string): void {
	expect(formatValue(value)).toBe(formatted);
	expect(dotenv.parse(`K=${formatted}`).K).toBe(value);
}

describe('값 표기', () => {
	it.each(bareValues)('따옴표 없이 %s를 쓴다', (_label, value) => {
		expectRoundTrip(value, value);
	});

	it.each(singleQuotedValues)('작은따옴표로 %s를 감싼다', (_label, value) => {
		expectRoundTrip(value, `'${value}'`);
	});

	it.each(doubleQuotedValues)('큰따옴표로 %s를 감싼다', (_label, value, formatted) => {
		expectRoundTrip(value, formatted);
	});

	it.each(backtickValues)('백틱으로 %s를 감싼다', (_label, value) => {
		expectRoundTrip(value, `\`${value}\``);
	});

	it('실제 개행이 든 PEM을 큰따옴표 안의 개행 표기로 바꾼다', () => {
		expectRoundTrip(
			multilinePem,
			'"-----BEGIN PRIVATE KEY-----\\nMIIExample123/+=\\n-----END PRIVATE KEY-----\\n"',
		);
	});

	it('역슬래시로 끝나는 값을 바꿔도 뒤 키를 유지한다', () => {
		const file = EnvFile.parse("K=\nB=1\nC='x y'\n");

		file.setValue('K', 'C:\\Program Files\\');

		expect(file.activeKeys()).toEqual(new Set(['K', 'B', 'C']));
		expect(dotenv.parse(file.toString())).toEqual({ K: 'C:\\Program Files\\', B: '1', C: 'x y' });

		file.setValue('K', 'plain');

		expect(file.activeKeys()).toEqual(new Set(['K', 'B', 'C']));
		expect(dotenv.parse(file.toString())).toEqual({ K: 'plain', B: '1', C: 'x y' });
		expect(file.activeValues()).toEqual(new Map([['K', 'plain'], ['B', '1'], ['C', 'x y']]));
	});

	it('모든 표기 후보를 EnvFile에 저장해도 원래 값이 유지된다', () => {
		const values = [
			...bareValues.map(([, value]) => value),
			...singleQuotedValues.map(([, value]) => value),
			...doubleQuotedValues.map(([, value]) => value),
			...backtickValues.map(([, value]) => value),
			multilinePem,
		];
		const expected = new Map(values.map((value, index) => [`VALUE_${index}`, value]));
		const file = EnvFile.parse('');

		for (const [key, value] of expected) file.setValue(key, value);

		expect(dotenv.parse(file.toString())).toEqual(Object.fromEntries(expected));
		expect(file.activeValues()).toEqual(expected);
	});
});
