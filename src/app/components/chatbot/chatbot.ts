import { Component, OnDestroy, ViewChild, ElementRef, Input, ViewEncapsulation } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ChatService } from '../../services/chat.service';
import { ChatPayload, ChatSettings, VisionMode, Provider, StreamDelta } from '../../models/chat';
import { AudioRecorder } from '../../utils/audio-recorder';

type MsgType = 'user' | 'bot';
type DetObj = { label: string; box?: { x: number; y: number; w: number; h: number } };

type Msg = {
  text: string;
  type: MsgType;
  image?: string | null;
  timestamp: Date;
  objects?: DetObj[];
};

@Component({
  selector: 'app-chatbot',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './chatbot.html',
  styleUrls: ['./chatbot.css'],
  encapsulation: ViewEncapsulation.None
})
export class ChatbotComponent implements OnDestroy {
  @Input() provider: Provider = 'openai';

  // Controles
  visionMode: VisionMode = 'none';          // 'none' | 'classify' | 'detect'
  voiceReply = false;                       // TTS
  audioMode: 'transcribe' | 'direct' = 'transcribe';

  messages: Msg[] = [
    {
      text: '¡Hola! Soy tu asistente de Grand Torino 🍝. Pregunta por menú, horarios, reservas o ubicación.',
      type: 'bot',
      timestamp: new Date()
    }
  ];

  userMessage = '';
  selectedImage?: string | null;
  typing = false;

  // Audio
  recorder = new AudioRecorder();
  recording = false;
  audioPlayer?: HTMLAudioElement;

  now = new Date();
  private clockId = setInterval(() => (this.now = new Date()), 1000);
  private sessionId = `gt_${Date.now()}`;

  @ViewChild('messagesBox') messagesBoxRef!: ElementRef<HTMLDivElement>;
  @ViewChild('composerInput') composerInputRef!: ElementRef<HTMLTextAreaElement>;

  private keepPinned = true;

  constructor(private chat: ChatService) {}
  ngOnDestroy(): void { clearInterval(this.clockId); }

  /** Aviso visible cuando el widget cambia de proveedor */
  announceProviderChange(human: string) {
    this.messages.push({
      text: `🔄 Proveedor activo: ${human}.`,
      type: 'bot',
      timestamp: new Date()
    });
    this.scrollToBottomSoon();
  }

  // --- UI helpers ---
  autoGrow(el: HTMLTextAreaElement) {
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 160) + 'px';
    this.scrollToBottomSoon();
  }
  onKeyDown(ev: KeyboardEvent) {
    if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); this.sendMessage(); }
  }
  onMessagesScroll(ev: Event) {
    const el = ev.target as HTMLDivElement;
    this.keepPinned = (el.scrollHeight - el.scrollTop - el.clientHeight) < 48;
  }
  onImageLoad() { this.scrollToBottomSoon(); }
  private scrollToBottomSoon() {
    setTimeout(() => {
      const box = this.messagesBoxRef?.nativeElement;
      if (box && this.keepPinned) box.scrollTop = box.scrollHeight;
    }, 0);
  }
  private scrollToBottom() { this.scrollToBottomSoon(); }

  // --- Audio record controls ---
  async toggleRecord() {
    try {
      if (!this.recording) {
        await this.recorder.start();
        this.recording = true;
      } else {
        const base64 = await this.recorder.stop();
        this.recording = false;
        await this.sendMessage(undefined, base64); // manda audio
      }
    } catch {
      this.recording = false;
      this.pushBot(`⚠️ No se pudo usar el micrófono.`);
    }
  }

  // --- Envío con streaming + visión ---
  async sendMessage(textArg?: string, audioBase64?: string) {
    const text = (textArg ?? this.userMessage ?? '').trim();
    const hasImage = !!this.selectedImage;
    const hasAudio = !!audioBase64;

    if (!text && !hasImage && !hasAudio) return;

    // 1) Mensaje del usuario
    const uMsg: Msg = {
      text: text || (hasAudio ? '[audio]' : ''),
      type: 'user',
      image: this.selectedImage || null,
      timestamp: new Date()
    };
    this.messages.push(uMsg);

    // Reset inputs
    this.userMessage = '';
    const input = document.getElementById('img-input') as HTMLInputElement | null;
    if (input) input.value = '';
    const imgToSend = this.selectedImage || null;
    this.selectedImage = null;

    // 2) placeholder bot
    const botMsg: Msg = { text: '', type: 'bot', timestamp: new Date() };
    this.messages.push(botMsg);
    this.typing = true;
    this.scrollToBottom();

    const settings: ChatSettings = {
      provider: this.provider,
      visionMode: this.visionMode,
      voiceReply: this.voiceReply,
      audioMode: this.audioMode
    };

    const payload: ChatPayload = {
      message: text || undefined,
      imageBase64: imgToSend,
      audioBase64: audioBase64 || null,
      settings,
      sessionId: this.sessionId
    };

    try {
      // --- VISIÓN (OpenAI o LOCAL Flask) ---
      if (imgToSend) {
        // 1) OpenAI + classify
        if (this.provider === 'openai' && this.visionMode === 'classify') {
          const label = await this.chat.classifyImageOpenAIFromDataUrl(imgToSend);
          botMsg.text = `🔎 Etiqueta detectada: ${label}`;
          this.typing = false;
          this.scrollToBottom();
          return; // no hacemos streaming de texto
        }

        // 2) LOCAL (Flask) + classify
        if (this.provider !== 'openai' && this.visionMode === 'classify') {
          const label = await this.chat.classifyImageGCP(imgToSend); // apunta a Flask /predict
          botMsg.text = `🔎 Etiqueta detectada: ${label}`;
          this.typing = false;
          this.scrollToBottom();
          return;
        }

        // 3) Detect
        if (this.visionMode === 'detect') {
          if (this.provider === 'openai') {
            // OpenAI: resumen + imagen con recuadros (si tu backend Node lo genera)
            const res = await this.chat.detectObjectsOpenAIFromDataUrl(imgToSend);
            botMsg.text    = res.summary ?? (res.detections?.length ? `🔎 Objetos: ${res.detections.map(o => o.label).join(', ')}` : 'No se detectaron objetos.');
            botMsg.image   = res.image ?? null;
            botMsg.objects = res.detections ?? [];
            this.typing = false;
            this.scrollToBottom();
            return;
          } else {
            // LOCAL Flask (STREAM): pintamos cajas en vivo desde /detect_stream
            const SHOW_DELTAS = false; // cambia a true si quieres ver las líneas "- label @ x% y% w% h%"
            botMsg.image   = imgToSend;  // misma imagen del usuario
            botMsg.objects = [];         // empezamos sin cajas

            for await (const raw of this.chat.detectObjectsLocalStreamFromDataUrl(imgToSend)) {
              const evt: any = raw;

              // delta puede venir plano (por nuestro readSSE) o anidado en data
              const delta = evt.delta ?? evt?.data?.delta;
              if (delta && SHOW_DELTAS) botMsg.text += delta;

              // objects puede venir plano o anidado en data
              const objs = (evt.objects ?? evt?.data?.objects) as DetObj[] | undefined;
              if (Array.isArray(objs) && objs.length) {
                botMsg.objects = [ ...(botMsg.objects ?? []), ...objs ];
              }

              // done (opcional)
              if (evt.done === true || evt?.data?.done === true) {
                break;
              }

              this.scrollToBottom();
            }

            this.typing = false;
            this.scrollToBottom();
            return;
          }
        }
      }

      // --- TEXTO (streaming con OpenAI) ---
      for await (const evt of this.chat.streamChat(payload)) {
        this.consumeDelta(evt, botMsg);
      }
    } catch (e: any) {
      botMsg.text = `⚠️ ${e?.message || 'Error de red'}`;
    } finally {
      this.typing = false;
      this.scrollToBottom();
      const ta = this.composerInputRef?.nativeElement;
      if (ta) this.autoGrow(ta);
    }
  }

  private consumeDelta(evt: StreamDelta, botMsg: Msg) {
    if (evt.error) {
      botMsg.text = `⚠️ ${evt.error}`;
      return;
    }
    if ((evt as any).delta) {
      botMsg.text += (evt as any).delta;
      this.scrollToBottomSoon();
    }
    if ((evt as any).objects) {
      botMsg.objects = (evt as any).objects as DetObj[];
    }
    if ((evt as any).ttsAudio) {
      this.playAudio((evt as any).ttsAudio);
    }
  }

  private playAudio(b64wav: string) {
    try {
      const src = `data:audio/wav;base64,${b64wav}`;
      this.audioPlayer?.pause();
      this.audioPlayer = new Audio(src);
      this.audioPlayer.play().catch(() => {});
    } catch {}
  }

  onFileSelected(ev: Event) {
    const file = (ev.target as HTMLInputElement)?.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = e => (this.selectedImage = (e.target?.result as string));
    reader.readAsDataURL(file);
  }
  removeSelectedImage() {
    this.selectedImage = null;
    const input = document.getElementById('img-input') as HTMLInputElement | null;
    if (input) input.value = '';
  }

  private pushBot(text: string) {
    this.messages.push({ text, type: 'bot', timestamp: new Date() });
  }
}
