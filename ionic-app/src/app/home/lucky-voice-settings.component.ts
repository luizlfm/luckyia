import { HttpClient } from '@angular/common/http';
import { ChangeDetectorRef, Component, EventEmitter, Input, OnDestroy, OnInit, Output, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { withToken } from './auth.service';
import { CLOUD } from './bridge-config';
import { isVoiceCached, speakUrl } from './lucky-voice';

type NumericKey = 'pitch' | 'speed' | 'volume' | 'robot' | 'metal' | 'crush' | 'echo' | 'radio' | 'bass' | 'treble';

export interface VoiceSettings {
  voice: string;
  preset?: string;
  chime: boolean;
  /** Como a voz pronuncia "LUCKY". */
  nameSay?: string;
  pitch: number;
  speed: number;
  volume: number;
  robot: number;
  metal: number;
  crush: number;
  echo: number;
  radio: number;
  bass: number;
  treble: number;
}

interface Catalog {
  available: boolean;
  voices: Array<{ id: string; label: string; description: string }>;
  presets: Array<VoiceSettings & { id: string; label: string }>;
  ranges: Record<NumericKey, [number, number, number]>;
  settings: VoiceSettings;
}

interface Slider {
  key: NumericKey;
  label: string;
  hint: string;
  step: number;
  format: (value: number) => string;
}

const percent = (value: number) => `${Math.round(value)}%`;
const signedDb = (value: number) => `${value > 0 ? '+' : ''}${value} dB`;

/** Painel completo da voz do LUCKY: voz base, predefinições, tom, velocidade e distorções. */
@Component({
  selector: 'app-lucky-voice-settings',
  templateUrl: 'lucky-voice-settings.component.html',
  styleUrls: ['lucky-voice-settings.component.scss'],
  standalone: false,
})
export class LuckyVoiceSettingsComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly changeDetector = inject(ChangeDetectorRef);

  @Input({ required: true }) bridgeUrl!: string;
  @Input() browserVoice = false;
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly saved = new EventEmitter<{ label: string; chime: boolean; browser: boolean }>();

  catalog: Catalog | null = null;
  draft: VoiceSettings | null = null;
  useBrowser = false;
  previewText = 'Olá! Eu sou o LUCKY, seu assistente inteligente. Como posso ajudar?';
  previewing = false;
  saving = false;
  error = '';
  private audio?: HTMLAudioElement;
  /** Baixando a voz pela 1ª vez neste aparelho (0–100). */
  downloading: number | null = null;
  private words: Record<string, string> = {};
  private previewTimer?: ReturnType<typeof setTimeout>;

  readonly groups: Array<{ title: string; icon: string; sliders: Slider[] }> = [
    {
      title: 'Básico', icon: 'options-outline', sliders: [
        { key: 'pitch', label: 'Tom', hint: 'Mais grave ← → mais agudo', step: 1, format: (v) => `${v > 0 ? '+' : ''}${v} semitons` },
        { key: 'speed', label: 'Velocidade', hint: 'Mais lenta ← → mais rápida', step: 0.05, format: (v) => `${v.toFixed(2).replace('.', ',')}×` },
        { key: 'volume', label: 'Volume', hint: 'Altura da voz', step: 5, format: percent },
      ],
    },
    {
      title: 'Robô', icon: 'hardware-chip-outline', sliders: [
        { key: 'robot', label: 'Robotização', hint: 'Voz sintetizada, de tom fixo', step: 5, format: percent },
        { key: 'metal', label: 'Metálico', hint: 'Brilho de lata, efeito “flanger”', step: 5, format: percent },
        { key: 'crush', label: 'Digital (8 bits)', hint: 'Som de computador/videogame antigo', step: 5, format: percent },
      ],
    },
    {
      title: 'Ambiente', icon: 'radio-outline', sliders: [
        { key: 'echo', label: 'Eco', hint: 'Reverberação, sala grande', step: 5, format: percent },
        { key: 'radio', label: 'Rádio', hint: 'Som de walkie-talkie / telefone', step: 5, format: percent },
      ],
    },
    {
      title: 'Equalização', icon: 'pulse-outline', sliders: [
        { key: 'bass', label: 'Graves', hint: 'Corpo da voz', step: 1, format: signedDb },
        { key: 'treble', label: 'Agudos', hint: 'Brilho e nitidez', step: 1, format: signedDb },
      ],
    },
  ];

  get presetLabel(): string {
    if (this.useBrowser) return 'Voz do navegador';
    return this.catalog?.presets.find((preset) => preset.id === this.draft?.preset)?.label ?? 'Personalizada';
  }

  ngOnInit(): void {
    this.useBrowser = this.browserVoice;
    void this.load();
  }

  ngOnDestroy(): void {
    clearTimeout(this.previewTimer);
    this.audio?.pause();
  }

  private async load(): Promise<void> {
    try {
      this.catalog = await firstValueFrom(this.http.get<Catalog>(`${this.bridgeUrl}/tts/voices`));
      this.draft = { ...this.catalog.settings };
      if (!this.catalog.available) this.error = 'A voz do LUCKY não está instalada na ponte (pasta bridge/tts).';
      if (CLOUD) {
        firstValueFrom(this.http.get<{ custom: Record<string, string>; defaults: Record<string, string> }>(`${this.bridgeUrl}/tts/pronunciations`))
          .then((data) => { this.words = { ...data.defaults, ...data.custom }; }).catch(() => undefined);
      }
    } catch {
      this.error = 'A ponte de vídeo não respondeu. A voz do LUCKY é gerada nela.';
    }
    this.changeDetector.detectChanges();
  }

  range(key: NumericKey): [number, number, number] {
    return this.catalog?.ranges[key] ?? [0, 100, 0];
  }

  value(key: NumericKey): number {
    return this.draft?.[key] ?? this.range(key)[2];
  }

  /** Porcentagem do trilho preenchida (para o visual do controle deslizante). */
  fill(key: NumericKey): number {
    const [min, max] = this.range(key);
    return ((this.value(key) - min) / (max - min)) * 100;
  }

  applyPreset(id: string): void {
    const preset = this.catalog?.presets.find((item) => item.id === id);
    if (!preset || !this.draft) return;
    const { label, ...settings } = preset;
    this.draft = { ...this.draft, ...settings, preset: id, chime: this.draft.chime };
    this.useBrowser = false;
    void this.preview();
  }

  setVoice(id: string): void {
    if (!this.draft) return;
    this.draft = { ...this.draft, voice: id, preset: 'custom' };
    this.useBrowser = false;
    this.schedulePreview(150);
  }

  onSlide(key: NumericKey, event: Event): void {
    if (!this.draft) return;
    this.draft = { ...this.draft, [key]: Number((event.target as HTMLInputElement).value), preset: 'custom' };
  }

  /** Ao soltar o controle, toca uma prévia automática. */
  onSlideEnd(): void {
    this.schedulePreview(250);
  }

  readonly nameOptions = ['Lúqui', 'Lúki', 'Lâqui', 'Lucky', 'Luque'];

  setNameSay(value: string): void {
    if (!this.draft) return;
    this.draft = { ...this.draft, nameSay: value };
    this.previewText = 'Olá! Eu sou o LUCKY.';
    this.schedulePreview(300);
  }

  resetKey(key: NumericKey): void {
    if (!this.draft) return;
    this.draft = { ...this.draft, [key]: this.range(key)[2], preset: 'custom' };
    this.schedulePreview(150);
  }

  private schedulePreview(delay: number): void {
    clearTimeout(this.previewTimer);
    this.previewTimer = setTimeout(() => void this.preview(), delay);
  }

  async preview(): Promise<void> {
    if (!this.draft || !this.previewText.trim()) return;
    this.audio?.pause();
    if (this.useBrowser) {
      if (!('speechSynthesis' in window)) return;
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(this.previewText);
      utterance.lang = 'pt-BR';
      window.speechSynthesis.speak(utterance);
      return;
    }
    this.previewing = true;
    this.error = '';
    this.changeDetector.detectChanges();
    let src: string;
    if (CLOUD) {
      try {
        if (!(await isVoiceCached(this.draft.voice))) this.downloading = 0;
        src = await speakUrl(this.previewText.slice(0, 300), this.draft, this.words, (loaded, total) => {
          this.downloading = total ? Math.round((loaded / total) * 100) : null;
          this.changeDetector.detectChanges();
        });
      } catch {
        this.previewing = false;
        this.error = 'Não consegui gerar a voz neste aparelho. Confira a internet e tente de novo.';
        this.changeDetector.detectChanges();
        return;
      } finally {
        this.downloading = null;
      }
    } else {
      const params = new URLSearchParams({ text: this.previewText.slice(0, 300), fx: JSON.stringify(this.draft) });
      src = withToken(`${this.bridgeUrl}/tts?${params}`);
    }
    const audio = new Audio(src);
    this.audio = audio;
    audio.onended = audio.onpause = () => { this.previewing = false; this.changeDetector.detectChanges(); };
    audio.onerror = () => { this.previewing = false; this.error = CLOUD ? 'Não consegui tocar a prévia.' : 'Não consegui gerar a prévia na ponte.'; this.changeDetector.detectChanges(); };
    try {
      await audio.play();
    } catch {
      this.previewing = false;
      this.changeDetector.detectChanges();
    }
  }

  async save(): Promise<void> {
    if (!this.draft) return;
    this.saving = true;
    try {
      const settings = await firstValueFrom(this.http.post<VoiceSettings>(`${this.bridgeUrl}/tts/settings`, this.draft));
      this.saved.emit({ label: this.presetLabel, chime: settings.chime, browser: this.useBrowser });
    } catch {
      this.error = 'Não consegui salvar na ponte.';
    } finally {
      this.saving = false;
      this.changeDetector.detectChanges();
    }
  }
}
