import * as dotenv from 'dotenv';
import { EnvFile } from '../src/env-file';

function shape(file: EnvFile): string[] {
	return file.lines.map((line) => `${line.kind}:${line.key ?? ''}`);
}

function parsedMap(text: string): Map<string, string> {
	return new Map(Object.entries(dotenv.parse(text)));
}

describe('env 파일 줄 묶기', () => {
	it.each([["'"], ['"'], ['`']])('%s로 감싼 값이 역슬래시로 끝나면 그 줄에서 끝난다', (quote) => {
		const text = `A=${quote}pa$s\\${quote}\nB=${quote}keep it${quote}\nC=3\n`;
		const file = EnvFile.parse(text);

		expect(shape(file)).toEqual(['active:A', 'active:B', 'active:C']);
		expect(dotenv.parse(text)).toEqual({ A: 'pa$s\\', B: 'keep it', C: '3' });
		expect(file.activeValues()).toEqual(parsedMap(text));

		file.setValue('A', 'next');

		expect(dotenv.parse(file.toString())).toEqual({ A: 'next', B: 'keep it', C: '3' });
	});

	it('아래에 같은 따옴표가 없어도 파일 끝까지 묶지 않는다', () => {
		const text = "A='pa$s\\'\nB=2\nC=3\n";
		const file = EnvFile.parse(text);

		expect(shape(file)).toEqual(['active:A', 'active:B', 'active:C']);
		file.setValue('A', 'next');
		expect(file.toString()).toBe('A=next\nB=2\nC=3\n');
	});

	it('닫는 따옴표가 없는 값은 한 줄로 읽는다', () => {
		const text = "A='abc\nB=2\n";
		const file = EnvFile.parse(text);

		expect(shape(file)).toEqual(['active:A', 'active:B']);
		expect(file.activeValues()).toEqual(new Map([['A', "'abc"], ['B', '2']]));
		file.setValue('A', 'x');
		expect(file.toString()).toBe('A=x\nB=2\n');
	});

	it('여러 줄 값은 닫는 따옴표가 있는 줄까지 묶는다', () => {
		const text = 'A="line1\nline2"\nB=2\n';
		const file = EnvFile.parse(text);

		expect(shape(file)).toEqual(['active:A', 'active:B']);
		expect(file.lines[0].raw).toBe('A="line1\nline2"\n');
		expect(file.activeValues()).toEqual(new Map([['A', 'line1\nline2'], ['B', '2']]));
		file.setValue('A', 'x');
		expect(file.toString()).toBe('A=x\nB=2\n');
	});

	it('값 안의 이스케이프한 따옴표에서 끊지 않는다', () => {
		const text = 'A="say \\"hi\\" now"\nB=2\n';
		const file = EnvFile.parse(text);

		expect(shape(file)).toEqual(['active:A', 'active:B']);
		expect(file.lines[0].raw).toBe('A="say \\"hi\\" now"\n');
		expect(file.activeValues()).toEqual(parsedMap(text));
	});

	it('줄 끝에 이스케이프한 따옴표가 있어도 닫는 줄까지 묶는다', () => {
		const text = 'A="one \\"\ntwo"\nB=2\n';
		const file = EnvFile.parse(text);

		expect(shape(file)).toEqual(['active:A', 'active:B']);
		expect(file.lines[0].raw).toBe('A="one \\"\ntwo"\n');
		expect(dotenv.parse(text).A).toBe('one \\"\ntwo');
	});

	it('닫는 따옴표 뒤의 주석을 허용한다', () => {
		const single = EnvFile.parse("A='x' # note\nB=2\n");
		const multi = EnvFile.parse('A="l1\nl2" # note\nB=2\n');

		expect(shape(single)).toEqual(['active:A', 'active:B']);
		expect(shape(multi)).toEqual(['active:A', 'active:B']);
		expect(multi.lines[0].raw).toBe('A="l1\nl2" # note\n');
	});

	it('닫는 따옴표 뒤에 다른 글자가 있으면 묶지 않는다', () => {
		const text = 'A="x\ny" z\nB=2\n';
		const file = EnvFile.parse(text);

		expect(shape(file)).toEqual(['active:A', 'other:', 'active:B']);
		expect(dotenv.parse(text)).toEqual({ A: '"x', B: '2' });
	});

	it('주석 처리한 키도 같은 규칙으로 읽는다', () => {
		const file = EnvFile.parse("# OLD='pa$s\\'\nB='keep'\n");

		expect(shape(file)).toEqual(['commented:OLD', 'active:B']);
		file.setValue('OLD', 'v');
		expect(dotenv.parse(file.toString())).toEqual({ OLD: 'v', B: 'keep' });
	});

	it('주석 처리한 여러 줄 값은 한 줄로 묶는다', () => {
		const file = EnvFile.parse('A="l1\nl2"\nB=2\n');
		file.commentOut(['A'], '2026-01-01');
		const reparsed = EnvFile.parse(file.toString());

		expect(reparsed.commentedKeys()).toEqual(new Set(['A']));
		expect(reparsed.activeKeys()).toEqual(new Set(['B']));
		expect(reparsed.lines.find((line) => line.kind === 'commented')?.raw).toBe('# A="l1\n# l2"\n');
	});

	it('CRLF 파일에서도 그 줄에서 끝난다', () => {
		const file = EnvFile.parse("A='pa$s\\'\r\nB='keep'\r\n");

		expect(shape(file)).toEqual(['active:A', 'active:B']);
		file.setValue('A', 'n');
		expect(file.toString()).toBe("A=n\r\nB='keep'\r\n");
	});

	it('아래 줄 끝의 따옴표까지는 dotenv처럼 한 값으로 묶는다', () => {
		const text = "A='pa$s\\'\nB=x'\nC=3\n";
		const file = EnvFile.parse(text);

		expect(shape(file)).toEqual(['active:A', 'active:C']);
		expect(dotenv.parse(text)).toEqual({ A: "pa$s\\'\nB=x", C: '3' });
		expect(file.activeValues()).toEqual(parsedMap(text));
	});

	it('무작위 파일에서 dotenv와 키와 값이 일치한다', () => {
		let seed = 7;
		const random = (): number => {
			seed = (seed * 1103515245 + 12345) & 0x7fffffff;
			return seed / 0x7fffffff;
		};
		const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)];
		const alphabet = ['a', 'b', ' ', "'", "'", '"', '"', '`', '\\', '\\', '#', '$', '=', 'x'];
		const randomText = (max: number): string =>
			Array.from({ length: Math.floor(random() * (max + 1)) }, () => pick(alphabet)).join('');
		const endings = ['\n', '\n', '\n', '\r\n', '\r'];

		for (let run = 0; run < 20000; run++) {
			const count = 1 + Math.floor(random() * 6);
			let text = '';
			for (let index = 0; index < count; index++) {
				const roll = random();
				const ending = index === count - 1 && random() < 0.3 ? '' : pick(endings);
				if (roll < 0.7) text += `${random() < 0.1 ? 'export ' : ''}K${index}=${random() < 0.2 ? ' ' : ''}${randomText(8)}${ending}`;
				else if (roll < 0.85) text += `# note ${randomText(8).replace(/=/g, '')}${ending}`;
				else text += ending || '\n';
			}

			const expected = dotenv.parse(text);
			const active = EnvFile.parse(text).lines.filter((line) => line.kind === 'active');
			const keys = active.map((line) => line.key as string).sort();
			if (keys.join() !== Object.keys(expected).sort().join()) {
				throw new Error(`키가 다르다: ${JSON.stringify(text)}`);
			}
			for (const line of active) {
				const key = line.key as string;
				if (dotenv.parse(line.raw)[key] !== expected[key]) {
					throw new Error(`${key}의 줄 범위가 다르다: ${JSON.stringify(text)}`);
				}
			}
		}
	});
});
