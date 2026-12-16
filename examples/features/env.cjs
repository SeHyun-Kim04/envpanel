const { createEnvTool } = require('envpanel')

const tool = createEnvTool({
  fields: {
    MAIL_ENABLED: { group: '메일', toggle: '메일 발송', default: 'false' },
    // MAIL_ENABLED=true일 때만 필수입니다.
    SMTP_HOST: { group: '메일', required: { when: 'MAIL_ENABLED' } },
    SMTP_PORT: { group: '메일', default: '587', value: { type: 'number', integer: true, min: 1, max: 65535 } },
    SMTP_USER: { group: '메일', required: { when: 'MAIL_ENABLED' } },
    // 이름에 PASSWORD가 있어 비밀값으로 다룹니다.
    SMTP_PASSWORD: { group: '메일', required: { when: 'MAIL_ENABLED' }, source: '메일 서비스에서 앱 비밀번호를 발급하세요.' },
    MAIL_FROM_NAME: { group: '메일', description: '받는 사람에게 보일 발신자 이름' },
    S3_BUCKET: { group: '파일 저장', description: '업로드 파일을 둘 버킷' },
    S3_REGION: { group: '파일 저장', default: 'ap-northeast-2' },
    S3_ACCESS_KEY_ID: { group: '파일 저장' },
    S3_SECRET_ACCESS_KEY: { group: '파일 저장' },
  },
  // 메일 발송을 켰는데 비어 있으면 경고합니다. 실패는 아닙니다.
  recommendations: [{ when: 'MAIL_ENABLED', keys: ['MAIL_FROM_NAME'], purpose: '발신자 이름 표시' }],
  // 스위치 없이 값으로 켜지는 기능입니다. 하나라도 채우면 빈 나머지를 알려 줍니다.
  features: [{ name: '파일 저장', keys: ['S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] }],
  validate(values) {
    if (values.S3_BUCKET && !/^[a-z0-9.-]{3,63}$/.test(values.S3_BUCKET)) {
      return [{ key: 'S3_BUCKET', type: 'format', message: '소문자, 숫자, 점, 하이픈으로 3~63자' }]
    }
    return []
  },
  warnings(values) {
    return values.SMTP_PORT === '25' ? ['SMTP 25번 포트는 클라우드에서 막혀 있는 경우가 많습니다.'] : []
  },
})

module.exports = tool

if (require.main === module) {
  const [command = 'setup', ...args] = process.argv.slice(2)
  void tool.cli(command, args)
}
