// Variables mínimas para levantar AppModule en los tests e2e (CI no tiene
// .env). Las que ya existan en el entorno se respetan.
const defaults: Record<string, string> = {
  NODE_ENV: 'test',
  JWT_SECRET: 'e2e-secret',
  RESEND_API_KEY: 're_test_dummy',
  MAIL_FROM: 'AgendaYa <test@example.com>',
  FRONTEND_URL: 'http://localhost:3001',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/test',
  WHATSAPP_VERIFY_TOKEN: 'e2e-verify',
  WHATSAPP_APP_SECRET: 'e2e-app-secret',
};
for (const [key, value] of Object.entries(defaults)) {
  process.env[key] ??= value;
}
// Los tests nunca deben enviar WhatsApp reales.
delete process.env.WHATSAPP_TOKEN;
delete process.env.WHATSAPP_PHONE_NUMBER_ID;
