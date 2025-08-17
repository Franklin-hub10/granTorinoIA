export type Provider = 'openai' | 'gcp';
export type VisionMode = 'none' | 'classify' | 'detect';
export type AudioMode  = 'transcribe' | 'direct';

export interface ChatSettings {
  provider: Provider;
  visionMode: VisionMode;
  voiceReply: boolean;
  audioMode: AudioMode;
}

export interface ChatPayload {
  message?: string;
  imageBase64?: string | null;
  audioBase64?: string | null;
  settings: ChatSettings;
  sessionId?: string;
}

export interface DetectedObject {
  label: string;
  score?: number;
  box?: { x: number; y: number; w: number; h: number }; // 0..1 relativo
}

export interface StreamDelta {
  delta?: string;
  done?: boolean;
  ttsAudio?: string;         // base64 (audio/wav)
  error?: string;
  objects?: DetectedObject[]; // para visión "detect"
}
