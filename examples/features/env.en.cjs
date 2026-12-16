const { createEnvTool } = require('envpanel')

const tool = createEnvTool({
  locale: 'en',
  fields: {
    MAIL_ENABLED: { group: 'Mail', toggle: 'Email delivery', default: 'false' },
    // Required only when MAIL_ENABLED=true.
    SMTP_HOST: { group: 'Mail', required: { when: 'MAIL_ENABLED' } },
    SMTP_PORT: { group: 'Mail', default: '587', value: { type: 'number', integer: true, min: 1, max: 65535 } },
    SMTP_USER: { group: 'Mail', required: { when: 'MAIL_ENABLED' } },
    // PASSWORD in the key name marks it as secret.
    SMTP_PASSWORD: { group: 'Mail', required: { when: 'MAIL_ENABLED' }, source: 'Create an app password in your mail provider.' },
    MAIL_FROM_NAME: { group: 'Mail', description: 'Sender name shown to recipients' },
    S3_BUCKET: { group: 'File storage', description: 'Bucket for uploaded files' },
    S3_REGION: { group: 'File storage', default: 'ap-northeast-2' },
    S3_ACCESS_KEY_ID: { group: 'File storage' },
    S3_SECRET_ACCESS_KEY: { group: 'File storage' },
  },
  // Warn when email delivery is enabled and the sender name is empty. This is not a failure.
  recommendations: [{ when: 'MAIL_ENABLED', keys: ['MAIL_FROM_NAME'], purpose: 'sender name' }],
  // This feature is enabled by values instead of a switch. Once any key is set, empty keys are reported.
  features: [{ name: 'File storage', keys: ['S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] }],
  validate(values) {
    if (values.S3_BUCKET && !/^[a-z0-9.-]{3,63}$/.test(values.S3_BUCKET)) {
      return [{ key: 'S3_BUCKET', type: 'format', message: 'Use 3–63 lowercase letters, numbers, dots, or hyphens' }]
    }
    return []
  },
  warnings(values) {
    return values.SMTP_PORT === '25' ? ['Cloud providers often block SMTP port 25.'] : []
  },
})

module.exports = tool

if (require.main === module) {
  const [command = 'setup', ...args] = process.argv.slice(2)
  void tool.cli(command, args)
}
