import { Component, EventEmitter, Output } from '@angular/core';

/** Tela Sobre: o que é o LUCKY, o que ele faz, como falar com ele e privacidade. */
@Component({
  selector: 'app-auron-about',
  templateUrl: 'auron-about.component.html',
  styleUrls: ['auron-about.component.scss'],
  standalone: false,
})
export class AuronAboutComponent {
  @Output() readonly navigate = new EventEmitter<string>();

  readonly version = '1.0.0';
  readonly year = new Date().getFullYear();

  readonly features = [
    { icon: 'mic-outline', title: 'Assistente de voz', text: 'Diga “Lucky” e peça. Ele responde falando, entende a intenção e aprende com você.', tab: 'inicio' },
    { icon: 'sparkles-outline', title: 'Inteligência artificial', text: 'IA no próprio PC: conversa, guarda fatos, lembra das conversas e sugere rotinas.', tab: 'aprendizado' },
    { icon: 'videocam-outline', title: 'Câmeras inteligentes', text: 'DVR ao vivo, detecção de pessoas, carros e animais, e alertas de movimento.', tab: 'cameras' },
    { icon: 'home-outline', title: 'Casa conectada', text: 'Interruptores, tomadas e cenas do Smart Life, placas Wi-Fi e o Arduino.', tab: 'system' },
    { icon: 'color-wand-outline', title: 'Automações', text: 'Cenas com várias ações, comandos de voz e grupos por cômodo.', tab: 'automacao' },
    { icon: 'settings-outline', title: 'Sistema', text: 'Rede, aparelhos conectados, serviços e pronúncia das palavras.', tab: 'sensor' },
  ];

  readonly examples = [
    'Lucky, ligar luz da escada',
    'Lucky, qual a temperatura?',
    'Lucky, o que aconteceu hoje?',
    'Lucky, apague tudo',
    'Lucky, abrir câmera 2',
    'Lucky, modo noturno',
    'Lucky, aprenda que o lixo passa terça',
    'Lucky, fale Tuya como Túia',
  ];
}
