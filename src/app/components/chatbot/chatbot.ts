import { Component, ViewChild, ElementRef, ViewEncapsulation } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { ChatService } from '../../services/chat.service';

type Msg = { text: string; type: 'user' | 'bot'; timestamp: Date };

declare global { interface Window { webkitSpeechRecognition?: any; SpeechRecognition?: any; } }

@Component({
  selector: 'app-chatbot',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './chatbot.html',
  styleUrl: './chatbot.css',
  encapsulation: ViewEncapsulation.None
})
export class ChatbotComponent {
  messages: Msg[] = [];
  userMessage = '';
  typing = false;

  voiceReply = false;   // leer respuesta por voz
  recording  = false;   // dictado en curso

  private speechRec?: any;
  private synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;

  // Recupera thread para mantener contexto
  threadId: string | null = typeof window !== 'undefined'
    ? localStorage.getItem('gt_thread_id')
    : null;

  @ViewChild('messagesBox') messagesBox?: ElementRef<HTMLDivElement>;

  constructor(private chat: ChatService, private sanitizer: DomSanitizer) {}

  private scrollToBottom() {
    queueMicrotask(() => {
      const el = this.messagesBox?.nativeElement;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }

  onKeyDown(ev: KeyboardEvent) {
    if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); this.sendMessage(); }
  }

  private getSpeechRecognitionCtor(): any {
    if (typeof window === 'undefined') return null;
    return window.SpeechRecognition || window.webkitSpeechRecognition || null;
  }

  async toggleDictation() {
    const SR = this.getSpeechRecognitionCtor();
    if (!SR) { alert('Dictado no disponible en este navegador.'); return; }

    if (!this.recording) {
      this.speechRec = new SR();
      this.speechRec.lang = 'es-ES';           // ó 'es-EC'
      this.speechRec.continuous = false;
      this.speechRec.interimResults = false;

      this.speechRec.onresult = (e: any) => {
        const text = Array.from(e.results).map((r: any) => r[0].transcript).join(' ');
        this.userMessage = (this.userMessage ? this.userMessage + ' ' : '') + text;
      };
      this.speechRec.onend = () => (this.recording = false);
      this.speechRec.onerror = () => (this.recording = false);

      this.speechRec.start();
      this.recording = true;
    } else {
      try { this.speechRec?.stop(); } catch {}
      this.recording = false;
    }
  }

  private chooseSpanishFemaleVoice(): SpeechSynthesisVoice | null {
    try {
      const voices = this.synth?.getVoices() || [];
      const es = voices.filter(v => /es-|Español|Spanish/i.test(v.lang));
      const female = es.find(v => /female|mujer|fémina/i.test(v.name));
      return female || es[0] || null;
    } catch { return null; }
  }

  private speak(text: string) {
    if (!this.voiceReply || !this.synth) return;
    try {
      this.synth.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'es-ES';
      const v = this.chooseSpanishFemaleVoice();
      if (v) u.voice = v;
      this.synth.speak(u);
    } catch {}
  }

  // ---- Render: URLs → <a>, imágenes Markdown/dataURL/links → <img> ----
  private urlToLink(html: string): string {
    return html.replace(
      /(https?:\/\/[^\s)<]+)(?![^<]*>)/g,
      `<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>`
    );
  }

  private injectImages(text: string): string {
    // Markdown ![alt](url)
    text = text.replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g,
      (_m, alt, url) => `<img class="gt-img" alt="${alt || 'Imagen'}" src="${url}">`);

    // data:image/*
    text = text.replace(/(data:image\/[a-zA-Z]+;base64,[A-Za-z0-9+/=]+)/g,
      (_m, url) => `<img class="gt-img" alt="Imagen" src="${url}">`);

    // URLs directas a imagen
    text = text.replace(
      /(https?:\/\/[^\s)]+\.(?:png|jpg|jpeg|gif|webp))(?![^<]*>)/gi,
      (_m, url) => `<img class="gt-img" alt="Imagen" src="${url}">`
    );

    return text;
  }

  renderMessage(m: Msg): SafeHtml {
    const txt = (m.text || '').trim();
    const withImgs  = this.injectImages(txt);
    const withLinks = this.urlToLink(withImgs);
    return this.sanitizer.bypassSecurityTrustHtml(`<p>${withLinks}</p>`);
  }

  async sendMessage() {
    const text = (this.userMessage || '').trim();
    if (!text) return;

    // usuario
    this.messages.push({ text, type: 'user', timestamp: new Date() });
    this.userMessage = '';
    this.typing = true;
    this.scrollToBottom();

    // “respuesta” en construcción
    const botMsg: Msg = { text: '', type: 'bot', timestamp: new Date() };
    this.messages.push(botMsg);
    this.scrollToBottom();

    try {
      for await (const ev of this.chat.streamChat({ message: text, thread_id: this.threadId })) {

        // Primer chunk: { system:'init', thread_id } (si el server creó hilo nuevo)
        if ((ev as any).system === 'init' && (ev as any).thread_id) {
          this.threadId = (ev as any).thread_id as string;
          localStorage.setItem('gt_thread_id', this.threadId || '');
          continue;
        }

        if ('delta' in ev && ev.delta) {
          botMsg.text += ev.delta;
        } else if ('done' in ev && ev.done) {
          this.speak(botMsg.text);
        }

        this.scrollToBottom();
      }
    } catch (e: any) {
      botMsg.text = `⚠️ Error: ${e?.message ?? 'Fallo de red'}`;
    } finally {
      this.typing = false;
      this.scrollToBottom();
    }
  }
}
