const Joi = require('joi')

module.exports = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'production').default('development'),
  PORT: Joi.number().port().default(3000),
  LOG_LEVEL: Joi.string().valid('debug', 'info', 'warn').default('info'),
  CACHE_TTL: Joi.number().integer().positive().default(60),
  DATABASE_URL: Joi.string().uri().required(),
})
