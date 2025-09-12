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

  // 🔒 Proveedor fijo: siempre OpenAI
  provider: 'openai' = 'openai';

  @ViewChild(ChatbotComponent) chatbot?: ChatbotComponent;

  toggle() {
    this.opened.update(v => !v);
    if (typeof document !== 'undefined') {
      document.body.style.overflow = this.opened() ? 'hidden' : '';
    }
  }

  toggleExpand() {
    this.expanded.update(v => !v);
  }
}
