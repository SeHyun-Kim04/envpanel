const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const COLUMNS = 100;
const ROWS = 24;
const CELL_WIDTH = 8.4;
const ROW_HEIGHT = 18;
const MARGIN = 16;
const DEFAULT_FOREGROUND = '#c9d1d9';
let tokenBytes;
const COLORS = new Map([
  [39, 'default'],
  [97, '#f0f6fc'],
  [91, '#ff7b72'],
  [33, '#d29922'],
  [32, '#3fb950'],
  [36, '#56d4dd'],
]);
const BOX_GLYPHS = new Set(['─', '│', '┌', '┐', '└', '┘']);
const unknownCodes = new Set();

class FakeStdin extends EventEmitter {
  isTTY = true;
  isRaw = false;

  setRawMode(mode) {
    this.isRaw = mode;
    return this;
  }

  pause() {
    return this;
  }

  resume() {
    return this;
  }

  send(...tokens) {
    this.emit('data', Buffer.concat(tokens.map(tokenBytes)));
  }
}

class FakeStdout extends EventEmitter {
  isTTY = true;
  columns = COLUMNS;
  rows = ROWS;
  writes = [];

  write(chunk) {
    this.writes.push(chunk);
    return true;
  }
}

function makeConfig(randomSecret) {
  return {
    title: '주문 API 설정',
    environment: { key: 'APP_ENV', values: ['local', 'staging', 'production'] },
    fields: {
      APP_ENV: { group: '서버' },
      PORT: { group: '서버', default: '3000', value: { type: 'number', integer: true, min: 1, max: 65535 } },
      LOG_LEVEL: { group: '서버', value: { type: 'choice', options: ['debug', 'info', 'warn'] }, default: (env) => (env === 'local' ? 'debug' : 'info') },
      CORS_ORIGINS: { group: '서버', required: { env: ['staging', 'production'] }, description: '쉼표로 구분한 허용 출처' },
      REQUEST_TIMEOUT: { group: '서버', default: '30s', value: { type: 'duration' } },
      RATE_LIMIT: { group: '서버', default: '100', value: { type: 'number', integer: true, min: 1 }, description: '분당 요청 수' },
      TRUST_PROXY: { group: '서버', default: 'false', value: { type: 'boolean' } },
      DATABASE_URL: { group: '데이터베이스', required: true, secret: true, source: 'postgres://사용자:비밀번호@호스트:5432/DB이름 형식으로 입력하세요.' },
      DB_POOL_SIZE: { group: '데이터베이스', default: '10', value: { type: 'number', integer: true, min: 1, max: 100 } },
      SESSION_SECRET: { group: '보안', required: true, generate: randomSecret, description: '로그인 세션 서명 키' },
      DATA_ENCRYPTION_KEY: { group: '보안', required: true, protect: true, generate: randomSecret, description: '저장된 개인정보를 암호화하는 키' },
      MAIL_ENABLED: { group: '메일', toggle: '메일 발송', default: 'false' },
      SMTP_HOST: { group: '메일', required: { when: 'MAIL_ENABLED' } },
      SMTP_PASSWORD: { group: '메일', required: { when: 'MAIL_ENABLED' }, source: '메일 서비스에서 앱 비밀번호를 발급하세요.' },
      MAIL_FROM_NAME: { group: '메일', description: '받는 사람에게 보일 발신자 이름' },
      S3_BUCKET: { group: '파일 저장' },
      S3_ACCESS_KEY_ID: { group: '파일 저장' },
      S3_SECRET_ACCESS_KEY: { group: '파일 저장' },
    },
    features: [{ name: '파일 저장', keys: ['S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] }],
    recommendations: [{ when: 'MAIL_ENABLED', keys: ['MAIL_FROM_NAME'], purpose: '발신자 이름 표시' }],
  };
}

function makeEnglishConfig(randomSecret) {
  return {
    locale: 'en',
    title: 'Order API settings',
    environment: { key: 'APP_ENV', values: ['local', 'staging', 'production'] },
    fields: {
      APP_ENV: { group: 'Server', description: 'Environment' },
      PORT: { group: 'Server', default: '3000', value: { type: 'number', integer: true, min: 1, max: 65535 } },
      LOG_LEVEL: { group: 'Server', value: { type: 'choice', options: ['debug', 'info', 'warn'] }, default: (env) => (env === 'local' ? 'debug' : 'info') },
      CORS_ORIGINS: { group: 'Server', required: { env: ['staging', 'production'] }, description: 'Comma-separated allowed origins' },
      REQUEST_TIMEOUT: { group: 'Server', default: '30s', value: { type: 'duration' } },
      RATE_LIMIT: { group: 'Server', default: '100', value: { type: 'number', integer: true, min: 1 }, description: 'Requests per minute' },
      TRUST_PROXY: { group: 'Server', default: 'false', value: { type: 'boolean' } },
      DATABASE_URL: { group: 'Database', required: true, secret: true, source: 'Use the form postgres://user:password@host:5432/dbname.' },
      DB_POOL_SIZE: { group: 'Database', default: '10', value: { type: 'number', integer: true, min: 1, max: 100 } },
      SESSION_SECRET: { group: 'Security', required: true, generate: randomSecret, description: 'Key that signs login sessions' },
      DATA_ENCRYPTION_KEY: { group: 'Security', required: true, protect: true, generate: randomSecret, description: 'Key that encrypts stored personal data' },
      MAIL_ENABLED: { group: 'Mail', toggle: 'Email delivery', default: 'false' },
      SMTP_HOST: { group: 'Mail', required: { when: 'MAIL_ENABLED' } },
      SMTP_PASSWORD: { group: 'Mail', required: { when: 'MAIL_ENABLED' }, source: 'Create an app password in your mail provider.' },
      MAIL_FROM_NAME: { group: 'Mail', description: 'Sender name shown to recipients' },
      S3_BUCKET: { group: 'File storage' },
      S3_ACCESS_KEY_ID: { group: 'File storage' },
      S3_SECRET_ACCESS_KEY: { group: 'File storage' },
    },
    features: [{ name: 'File storage', keys: ['S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] }],
    recommendations: [{ when: 'MAIL_ENABLED', keys: ['MAIL_FROM_NAME'], purpose: 'sender name' }],
  };
}

const envContents = [
  'APP_ENV=production',
  'PORT=3000',
  'LOG_LEVEL=verbose',
  'DATABASE_URL=postgres://app:app@db:5432/orders',
  'SESSION_SECRET=existing-session-secret',
  'DATA_ENCRYPTION_KEY=existing-encryption-key',
  'MAIL_ENABLED=true',
  'SMTP_HOST=smtp.example.com',
  'S3_BUCKET=order-files',
  '',
].join('\n');

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function cloneStyle(style) {
  return { foreground: style.foreground, dim: style.dim, bold: style.bold, background: style.background };
}

function resetStyle() {
  return { foreground: 'default', dim: false, bold: false, background: false };
}

function styleKey(style) {
  return `${style.foreground}|${style.dim ? 1 : 0}|${style.bold ? 1 : 0}|${style.background ? 1 : 0}`;
}

function parseSgr(parameters, style) {
  const codes = parameters === '' ? [0] : parameters.split(';').map((value) => Number(value || 0));
  for (const code of codes) {
    if (code === 0) {
      Object.assign(style, resetStyle());
    } else if (code === 1) {
      style.bold = true;
    } else if (code === 2) {
      style.dim = true;
    } else if (code === 39) {
      style.foreground = 'default';
    } else if (code === 49) {
      style.background = false;
    } else if (code === 100) {
      style.background = true;
    } else if (COLORS.has(code)) {
      style.foreground = COLORS.get(code);
    } else {
      unknownCodes.add(code);
    }
  }
}

function parseRow(line, visibleWidth) {
  const cells = [];
  const style = resetStyle();
  let column = 0;
  for (let index = 0; index < line.length;) {
    if (line[index] === '\u001b' && line[index + 1] === '[') {
      let end = index + 2;
      while (end < line.length) {
        const code = line.charCodeAt(end);
        if (code >= 0x40 && code <= 0x7e) break;
        end++;
      }
      if (end === line.length) break;
      if (line[end] === 'm') parseSgr(line.slice(index + 2, end), style);
      index = end + 1;
      continue;
    }

    const character = String.fromCodePoint(line.codePointAt(index));
    index += character.length;
    const width = visibleWidth(character);
    cells.push({ character, column, width, style: cloneStyle(style) });
    column += width;
  }
  return cells;
}

function escapeXml(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function fmt(value) {
  return Number(value.toFixed(2)).toString();
}

function styleColor(style) {
  if (style.dim && style.foreground === 'default') return '#8b949e';
  return style.foreground === 'default' ? DEFAULT_FOREGROUND : style.foreground;
}

function makeSvg(screen, title, visibleWidth) {
  const rows = screen.split('\r\n').map((line) => parseRow(line, visibleWidth));
  const styles = new Map();
  for (const row of rows) {
    for (const cell of row) {
      const key = styleKey(cell.style);
      if (!styles.has(key)) styles.set(key, { id: styles.size, style: cell.style });
    }
  }

  const css = [...styles.values()].map(({ id, style }) => {
    const color = styleColor(style);
    const weight = style.bold ? 'font-weight:700;' : '';
    const fillOpacity = style.dim && style.foreground !== 'default' ? 'fill-opacity:0.7;' : '';
    const strokeOpacity = style.dim && style.foreground !== 'default' ? 'stroke-opacity:0.7;' : '';
    return `text.s${id}{fill:${color};${weight}${fillOpacity}}line.s${id},path.s${id}{stroke:${color};fill:none;${strokeOpacity}}`;
  });
  css.unshift("text{font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace;font-size:14px;text-anchor:middle}");
  css.push('text.w{font-size:16px}');
  const backgroundRects = [];
  const foregroundShapes = [];

  rows.forEach((row, rowIndex) => {
    for (let index = 0; index < row.length;) {
      if (!row[index].style.background) {
        index++;
        continue;
      }
      const start = row[index].column;
      let endColumn = start + row[index].width;
      index++;
      while (index < row.length && row[index].style.background && row[index].column === endColumn) {
        endColumn += row[index].width;
        index++;
      }
      backgroundRects.push(`<rect x="${fmt(MARGIN + start * CELL_WIDTH)}" y="${fmt(MARGIN + rowIndex * ROW_HEIGHT)}" width="${fmt((endColumn - start) * CELL_WIDTH)}" height="${ROW_HEIGHT}" fill="#30363d"/>`);
    }

    let textRun = [];
    let textStyle = '';
    let textWide;
    const flushText = () => {
      if (!textRun.length) return;
      const xs = textRun.map(({ column, width }) => fmt(MARGIN + (column + width / 2) * CELL_WIDTH)).join(' ');
      const text = textRun.map(({ character }) => escapeXml(character)).join('');
      const styleId = styles.get(textStyle).id;
      const y = fmt(MARGIN + rowIndex * ROW_HEIGHT + 13.5);
      const wideClass = textWide ? ' w' : '';
      foregroundShapes.push(`<text class="s${styleId}${wideClass}" x="${xs}" y="${y}">${text}</text>`);
      textRun = [];
      textStyle = '';
      textWide = undefined;
    };

    for (let index = 0; index < row.length; index++) {
      const cell = row[index];
      const key = styleKey(cell.style);
      if (cell.character === ' ') continue;
      if (BOX_GLYPHS.has(cell.character)) {
        flushText();
        const styleId = styles.get(key).id;
        const left = MARGIN + cell.column * CELL_WIDTH;
        const right = left + CELL_WIDTH;
        const centerX = left + CELL_WIDTH / 2;
        const top = MARGIN + rowIndex * ROW_HEIGHT;
        const bottom = top + ROW_HEIGHT;
        const centerY = top + ROW_HEIGHT / 2;
        if (cell.character === '─') {
          let next = index + 1;
          let endColumn = cell.column + cell.width;
          while (next < row.length && row[next].character === '─' && styleKey(row[next].style) === key && row[next].column === endColumn) {
            endColumn += row[next].width;
            next++;
          }
          foregroundShapes.push(`<line class="s${styleId}" x1="${fmt(left)}" y1="${fmt(centerY)}" x2="${fmt(MARGIN + endColumn * CELL_WIDTH)}" y2="${fmt(centerY)}" stroke-width="1" shape-rendering="crispEdges"/>`);
          index = next - 1;
        } else if (cell.character === '│') {
          foregroundShapes.push(`<line class="s${styleId}" x1="${fmt(centerX)}" y1="${fmt(top)}" x2="${fmt(centerX)}" y2="${fmt(bottom)}" stroke-width="1" shape-rendering="crispEdges"/>`);
        } else {
          const horizontal = cell.character === '┌' || cell.character === '└' ? right : left;
          const vertical = cell.character === '┌' || cell.character === '┐' ? bottom : top;
          foregroundShapes.push(`<path class="s${styleId}" d="M ${fmt(horizontal)} ${fmt(centerY)} H ${fmt(centerX)} V ${fmt(vertical)}" stroke-width="1" shape-rendering="crispEdges"/>`);
        }
        continue;
      }
      const wide = cell.width === 2;
      if (textRun.length && (textStyle !== key || textWide !== wide)) flushText();
      if (!textRun.length) {
        textStyle = key;
        textWide = wide;
      }
      textRun.push(cell);
    }
    flushText();
  });

  const width = MARGIN * 2 + COLUMNS * CELL_WIDTH;
  const height = MARGIN * 2 + ROWS * ROW_HEIGHT;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="title" width="${fmt(width)}" height="${fmt(height)}" viewBox="0 0 ${fmt(width)} ${fmt(height)}">`,
    `<title id="title">${escapeXml(title)}</title>`,
    `<style>${css.join('')}</style>`,
    `<rect x="0" y="0" width="${fmt(width)}" height="${fmt(height)}" rx="8" fill="#161b22" stroke="#30363d" stroke-width="1"/>`,
    ...backgroundRects,
    ...foregroundShapes,
    '</svg>',
    '',
  ].join('\n');
}

async function capture(tool, visibleWidth, title, tokens) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'envpanel-screenshot-'));
  const stdin = new FakeStdin();
  const stdout = new FakeStdout();
  const controller = new AbortController();
  try {
    fs.writeFileSync(path.join(rootDir, '.env'), envContents);
    const setupDone = tool.setup({
      rootDir,
      mode: 'editor',
      terminal: { stdin, stdout, signal: controller.signal },
      output: () => {},
    }).catch(() => undefined);
    if (tokens.length) stdin.send(...tokens);
    await delay(300);

    const frame = [...stdout.writes].reverse().find((chunk) => chunk.includes('\u001b[H'));
    if (!frame) throw new Error('편집기 화면을 캡처하지 못했습니다.');
    const cursorHome = frame.lastIndexOf('\u001b[H');
    const screen = frame.slice(cursorHome + '\u001b[H'.length);
    const parsedRows = screen.split('\r\n').map((line) => parseRow(line, visibleWidth));
    const plain = parsedRows.map((row) => row.map((cell) => cell.character).join('')).join('\n');
    const svg = makeSvg(screen, title, visibleWidth);

    controller.abort();
    await setupDone;
    return { svg, plain, rows: parsedRows };
  } finally {
    controller.abort();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
}

async function main() {
  const projectRoot = path.resolve(__dirname, '..');
  if (!fs.existsSync(path.join(projectRoot, 'dist'))) {
    console.error('pnpm build를 먼저 실행하세요.');
    process.exitCode = 1;
    return;
  }

  const { createEnvTool, randomSecret } = require('../dist');
  ({ tokenBytes } = require('../dist/editor/terminal.js'));
  const { visibleWidth } = require('../dist/editor/text.js');
  const tool = createEnvTool(makeConfig(randomSecret));
  const englishTool = createEnvTool(makeEnglishConfig(randomSecret));

  const editor = await capture(tool, visibleWidth, 'envpanel setup 편집기', []);
  const save = await capture(tool, visibleWidth, 'envpanel setup 저장 확인', [
    'enter', 'down', 'enter', 'down', 'enter', 'text:https://shop.example.com', 'enter', 'ctrl-s',
  ]);
  const englishEditor = await capture(englishTool, visibleWidth, 'envpanel setup editor', []);
  const englishSave = await capture(englishTool, visibleWidth, 'envpanel setup save confirmation', [
    'enter', 'down', 'enter', 'down', 'enter', 'text:https://shop.example.com', 'enter', 'ctrl-s',
  ]);
  const expected = [
    ['editor', editor.plain, ['debug, info, warn 중 하나를 입력하세요.']],
    ['save', save.plain, ['LOG_LEVEL 변경', 'CORS_ORIGINS 추가', '필수 6개 중 5개 입력', '빈 키: SMTP_PASSWORD', '[ 빈칸으로 이동 ]  [ 그래도 저장 ]  [ 취소 ]']],
    ['English editor', englishEditor.plain, ['Enter one of debug, info, warn.']],
    ['English save', englishSave.plain, ['LOG_LEVEL changed', 'CORS_ORIGINS added', '5 of 6 required keys set', 'Empty keys: SMTP_PASSWORD', '[ Go to empty ]  [ Save anyway ]  [ Cancel ]']],
  ];
  for (const [name, screen, phrases] of expected) {
    const compact = screen.replaceAll(/\s+/g, ' ');
    const missing = phrases.filter((phrase) => !compact.includes(phrase.replaceAll(/\s+/g, ' ')));
    if (missing.length) throw new Error(`${name} 화면 내용이 예상과 다릅니다: ${missing.join(', ')}`);
  }

  const imagesDir = path.join(projectRoot, 'docs', 'images');
  fs.mkdirSync(imagesDir, { recursive: true });
  fs.writeFileSync(path.join(imagesDir, 'editor.svg'), editor.svg);
  fs.writeFileSync(path.join(imagesDir, 'save.svg'), save.svg);
  fs.writeFileSync(path.join(imagesDir, 'editor.en.svg'), englishEditor.svg);
  fs.writeFileSync(path.join(imagesDir, 'save.en.svg'), englishSave.svg);
  const unknown = [...unknownCodes].sort((left, right) => left - right);
  console.log(`모르는 SGR 코드: ${unknown.length ? unknown.join(', ') : '없음'}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
