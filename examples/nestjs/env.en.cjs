const { createEnvTool, valueFromJoi } = require('envpanel')
const schema = require('./env.schema.cjs')

// Read value formats and defaults from the schema. valueFromJoi does not read required flags, so read them separately.
function fromSchema(key) {
  const description = schema.extract(key).describe()
  return { ...valueFromJoi(description), required: description.flags?.presence === 'required' }
}

const tool = createEnvTool({
  locale: 'en',
  environment: { key: 'NODE_ENV', values: ['development', 'production'] },
  // Use the same order as ConfigModule's envFilePath. The first file wins for duplicate keys, and setup writes only to it.
  defaultFiles: (env) => [`.env.${env}.local`, `.env.${env}`],
  fields: {
    NODE_ENV: { group: 'Server' },
    PORT: { group: 'Server', ...fromSchema('PORT') },
    LOG_LEVEL: { group: 'Server', ...fromSchema('LOG_LEVEL') },
    CACHE_TTL: { group: 'Server', unit: 's', ...fromSchema('CACHE_TTL') },
    DATABASE_URL: { group: 'Database', secret: true, ...fromSchema('DATABASE_URL') },
  },
})

module.exports = tool

if (require.main === module) {
  const [command = 'setup', ...args] = process.argv.slice(2)
  void tool.cli(command, args)
}
