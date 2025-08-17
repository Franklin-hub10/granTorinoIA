import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ChatbotComponent } from './chatbot';

describe('ChatbotComponent', () => {
  let component: ChatbotComponent;
  let fixture: ComponentFixture<ChatbotComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ChatbotComponent]
    }).compileComponents();

    fixture = TestBed.createComponent(ChatbotComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('pushes user message with timestamp', () => {
    component.userMessage = 'hola';
    component.sendMessage();
    const last = component.messages[component.messages.length - 1];
    expect(last.type).toBe('user');
    expect(last.text).toBe('hola');
    expect(last.timestamp instanceof Date).toBeTrue();
  });
});
