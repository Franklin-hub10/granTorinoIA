export type Provider = 'openai' | 'gcp' | 'cloud';

export type VisionMode = 'none' | 'classify' | 'detect';

export interface ChatSettings {
  provider: Provider;
  visionMode: VisionMode;
  voiceReply: boolean;
  audioMode: 'transcribe' | 'direct';
}

export interface ChatPayload {
  message?: string;
  imageBase64?: string | null;
  audioBase64?: string | null;
  settings: ChatSettings;
  sessionId: string;
}

export type StreamDelta = {
  delta?: string;
  objects?: Array<{ label: string; box?: { x: number; y: number; w: number; h: number } }>;
  ttsAudio?: string;
  error?: string;
  done?: boolean;
};
