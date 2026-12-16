const { createEnvTool, valueFromJoi } = require('envpanel')
const schema = require('./env.schema.cjs')

// 스키마에서 값 형식과 기본값을 가져옵니다. valueFromJoi는 필수 여부를 읽지 않으므로 따로 읽습니다.
function fromSchema(key) {
  const description = schema.extract(key).describe()
  return { ...valueFromJoi(description), required: description.flags?.presence === 'required' }
}

const tool = createEnvTool({
  environment: { key: 'NODE_ENV', values: ['development', 'production'] },
  // ConfigModule의 envFilePath와 같은 순서입니다. 같은 키는 앞 파일이 우선하고, setup은 첫 파일에만 씁니다.
  defaultFiles: (env) => [`.env.${env}.local`, `.env.${env}`],
  fields: {
    NODE_ENV: { group: '서버' },
    PORT: { group: '서버', ...fromSchema('PORT') },
    LOG_LEVEL: { group: '서버', ...fromSchema('LOG_LEVEL') },
    CACHE_TTL: { group: '서버', unit: 's', ...fromSchema('CACHE_TTL') },
    DATABASE_URL: { group: '데이터베이스', secret: true, ...fromSchema('DATABASE_URL') },
  },
})

module.exports = tool

if (require.main === module) {
  const [command = 'setup', ...args] = process.argv.slice(2)
  void tool.cli(command, args)
}
