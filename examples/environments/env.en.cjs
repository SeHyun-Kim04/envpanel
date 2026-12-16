const { createEnvTool } = require('envpanel')

const tool = createEnvTool({
  locale: 'en',
  environment: { key: 'APP_ENV', values: ['local', 'staging', 'production'] },
  fields: {
    APP_ENV: { group: 'Server', description: 'Environment' },
    PORT: { group: 'Server', default: '3000', value: { type: 'number', integer: true, min: 1, max: 65535 } },
    // Defaults differ by environment.
    LOG_LEVEL: {
      group: 'Server',
      value: { type: 'choice', options: ['debug', 'info', 'warn'] },
      default: (env) => (env === 'local' ? 'debug' : 'info'),
    },
    // Required only in staging and production.
    CORS_ORIGINS: { group: 'Server', required: { env: ['staging', 'production'] }, description: 'Comma-separated allowed origins' },
    // Mask the password regardless of the key name.
    DATABASE_URL: {
      group: 'Database',
      required: true,
      secret: true,
      source: 'Use the form postgres://user:password@host:5432/dbname.',
    },
    SENTRY_DSN: { group: 'Monitoring', docsUrl: 'https://docs.sentry.io/' },
  },
  // Warn when empty in production.
  recommendations: [{ env: 'production', keys: ['SENTRY_DSN'], purpose: 'production error reporting' }],
})

module.exports = tool

if (require.main === module) {
  const [command = 'setup', ...args] = process.argv.slice(2)
  void tool.cli(command, args)
}
