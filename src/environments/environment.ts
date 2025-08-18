// src/environments/environment.ts
export const environment = {
  production: false,
  PROVIDER: 'openai' as const,

  BACKEND_OPENAI_URL: 'http://localhost:8080/chat-stream',

  // raíz del servicio en Cloud Run
  BACKEND_GCP_URL: 'http://127.0.0.1:5000',

  // endpoints ya listos

  BACKEND_GCP_PREDICT: 'http://127.0.0.1:5000/predict',

  // ⬇️ Cloud Run para detección de objetos
  BACKEND_GCP_DETECT_URL: 'https://img-clasificacion-rest-919573498890.us-central1.run.app'
};
