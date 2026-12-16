const { createEnvTool } = require('envpanel')

const tool = createEnvTool({
  environment: { key: 'APP_ENV', values: ['local', 'staging', 'production'] },
  fields: {
    APP_ENV: { group: '서버', description: '실행 환경' },
    PORT: { group: '서버', default: '3000', value: { type: 'number', integer: true, min: 1, max: 65535 } },
    // 기본값이 환경마다 다릅니다.
    LOG_LEVEL: {
      group: '서버',
      value: { type: 'choice', options: ['debug', 'info', 'warn'] },
      default: (env) => (env === 'local' ? 'debug' : 'info'),
    },
    // staging과 production에서만 필수입니다.
    CORS_ORIGINS: { group: '서버', required: { env: ['staging', 'production'] }, description: '쉼표로 구분한 허용 출처' },
    // 비밀번호가 들어가므로 이름과 관계없이 가립니다.
    DATABASE_URL: {
      group: '데이터베이스',
      required: true,
      secret: true,
      source: 'postgres://사용자:비밀번호@호스트:5432/DB이름 형식으로 입력하세요.',
    },
    SENTRY_DSN: { group: '모니터링', docsUrl: 'https://docs.sentry.io/' },
  },
  // production에서 비어 있으면 경고만 합니다.
  recommendations: [{ env: 'production', keys: ['SENTRY_DSN'], purpose: '운영 오류 수집' }],
})

module.exports = tool

if (require.main === module) {
  const [command = 'setup', ...args] = process.argv.slice(2)
  void tool.cli(command, args)
}
