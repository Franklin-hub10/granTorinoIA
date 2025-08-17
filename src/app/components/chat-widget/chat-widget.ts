import { Component, signal, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ChatbotComponent } from '../chatbot/chatbot';

@Component({
  selector: 'app-chat-widget',
  standalone: true,
  imports: [CommonModule, ChatbotComponent],
  templateUrl: './chat-widget.html',
  styleUrl: './chat-widget.css'
})
export class ChatWidget {
  opened = signal(false);
  expanded = signal(false);

  provider: 'openai' | 'gcp' = (typeof window !== 'undefined'
    ? (localStorage.getItem('gt_provider') as any) || 'openai'
    : 'openai');

  @ViewChild(ChatbotComponent) chatbot!: ChatbotComponent;

  toggle() {
    this.opened.update(v => !v);
    if (typeof document !== 'undefined') {
      document.body.style.overflow = this.opened() ? 'hidden' : '';
    }
  }
  toggleExpand() { this.expanded.update(v => !v); }

  setProvider(p: 'openai' | 'gcp') {
    if (p === this.provider) return;

    const txt = p === 'openai'
      ? '¿Cambiar a OpenAI? El chat se responderá con OpenAI.'
      : '¿Cambiar a GCP? Se usará tu API de GCP para visión (clasificación/detección).';

    if (!confirm(txt)) return;

    this.provider = p;
    if (typeof window !== 'undefined') {
      localStorage.setItem('gt_provider', p);
    }

    // Mensaje dentro del chat para que se “sienta” el cambio
    const human = p === 'openai' ? 'OpenAI' : 'GCP';
    // Puede que el ViewChild aún no exista si el panel recién se abre: protégelo
    queueMicrotask(() => this.chatbot?.announceProviderChange(human));
  }
}
