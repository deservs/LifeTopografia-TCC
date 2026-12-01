import { app } from './app.js'
import { env } from './config/env.js'

app.listen({
  port: env.PORT,
  host: '0.0.0.0',
}).catch((err: unknown) => {
  app.log.error({ err }, 'Não foi possível iniciar o servidor')
  process.exitCode = 1
})
