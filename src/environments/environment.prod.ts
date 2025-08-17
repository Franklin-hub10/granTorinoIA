export const environment = {
  production: true,
  PROVIDER: 'openai' as 'openai' | 'gcp',
  BACKEND_OPENAI_URL: 'https://<cloud-run-openai>/chat-stream',
  BACKEND_GCP_URL:    'https://<cloud-run-gcp>/chat-stream',
};
