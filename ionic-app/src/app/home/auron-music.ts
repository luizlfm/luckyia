import { normalize, SOUND_ALIASES } from './auron-brain';

/** Pedidos de música (Spotify) por voz ou texto. */
export type MusicIntent =
  | { kind: 'play'; query: string; type?: 'track' | 'artist' | 'playlist' | 'album' }
  | { kind: 'control'; action: 'play' | 'pause' | 'next' | 'previous' }
  | { kind: 'volume'; value?: number; delta?: number }
  | { kind: 'now' }
  | { kind: 'youtube'; query: string }
  | { kind: 'radio'; query: string }
  | { kind: 'screen' };

const PLAY_VERBS = '(?:toca|toque|tocar|coloca|coloque|colocar|bota|bote|botar|poe|ponha|play|reproduz|reproduza|quero ouvir|quero escutar|escutar|ouvir)';
// sons do Arduino: "toca a campainha", "toca o som 3", "toca a sirene"
const ARDUINO_SOUND = /\b(som|sons|bipe|bip|buzzer|apito|campainha|sirene|alarme)\b/;

/**
 * Lê o pedido. `connected` = Spotify conectado: só então "toca X" sem dizer "música" vira música
 * (senão continua sendo som do Arduino).
 */
export function parseMusic(raw: string, connected: boolean): MusicIntent | null {
  const text = normalize(raw).replace(/^(ei |hey |ola |oi )?(lucky|luke|luk|luc|luck|lucki|luki|luky)\s*/, '').trim();
  if (!text) return null;
  const musical = /\b(spotify|musica|musicas|playlist|playlists|cancao|faixa|album|artista|banda|video|videos|youtube|radio)\b/.test(text);
  const isArduinoSound = ARDUINO_SOUND.test(text) || SOUND_ALIASES.some((entry) => entry.words.some((word) => text.includes(word)));

  if (/^(abre|abrir|abra|mostra|mostrar|ir para|vai para)( o| os| a)? (spotify|aplicativos|apps|player|musicas?)$/.test(text)) return { kind: 'screen' };
  if (/\b(que|qual) (musica|cancao|faixa) (e essa|esta tocando|ta tocando|tocando)\b|\bo que (esta|ta) tocando\b/.test(text)) return { kind: 'now' };

  // 1) "toca …" (vem antes dos controles: "toca música para dormir" não é "parar")
  const play = new RegExp(`^${PLAY_VERBS}\\s+(.+)$`).exec(text);
  // "toca no YouTube X" / "coloca o vídeo X" → YouTube; "toca a rádio X" → Rádios
  if (play) {
    const target = play[1];
    const yt = /\b(no|na|pelo|pela|do|da) youtube\b|^(o |um )?(video|clipe) (de |do |da )?/.exec(target);
    if (yt) {
      const query = target.replace(/\b(no|na|pelo|pela|do|da) youtube\b/g, '').replace(/^(o |um )?(video|clipe) (de |do |da )?/, '').trim();
      if (query) return { kind: 'youtube', query };
    }
    const radio = /^(a |uma )?radio (?:da |do |de )?(.+)$/.exec(target);
    if (radio?.[2]) return { kind: 'radio', query: radio[2].trim() };
  }
  if (play && (musical || (connected && !isArduinoSound))) {
    let query = play[1]
      .replace(/\b(no|na|pelo|pela) spotify\b/g, '')
      .replace(/^(uma |um |a |o |as |os )/, '')
      .trim();
    if (/^(proxima|a proxima)( musica| faixa)?$/.test(query)) return { kind: 'control', action: 'next' };
    if (/^(musica|musicas|alguma musica|uma musica|spotify|algo)$/.test(query) || !query) return { kind: 'control', action: 'play' };
    let type: 'track' | 'artist' | 'playlist' | 'album' | undefined;
    const typed = /^(?:(?:a |o |minha |meu )?(musica|cancao|playlist|album|artista|banda)\s+(?:de |do |da |dos |das )?)(.+)$/.exec(query);
    // "música para dormir", "música pra treinar": é um estilo, busca a frase inteira
    if (typed && /^(para|pra|pro|com|que|boa|bem|calma|animada|alegre|triste|relaxante)\b/.test(typed[2])) {
      return { kind: 'play', query };
    }
    if (typed) {
      type = typed[1] === 'playlist' ? 'playlist' : typed[1] === 'album' ? 'album' : typed[1] === 'artista' || typed[1] === 'banda' ? 'artist' : 'track';
      query = typed[2].trim();
    }
    return { kind: 'play', query, type };
  }

  // 2) controles. "para"/"volta" sozinhos são de outros comandos (cancelar, voltar de tela): só com "música".
  // 2) volume vem ANTES dos controles: "aumenta o volume PARA 70" não é "parar"
  const volumeWord = /\b(volume|aumenta|aumentar|aumente|abaixa|abaixar|abaixe|diminui|diminuir|diminua|mais alto|mais baixo)\b/.test(text);
  if (volumeWord && (musical || connected) && (musical || !/\b(tv|televisao|caixa|arduino|buzzer|som|bipe|campainha|alarme)\b/.test(text))) {
    const number = /\b(\d{1,3})\s*(%|por cento)?/.exec(text);
    if (number) return { kind: 'volume', value: Math.min(100, Number(number[1])) };
    if (/\b(maximo|todo|tudo)\b/.test(text)) return { kind: 'volume', value: 100 };
    return { kind: 'volume', delta: /\b(aumenta|aumentar|aumente|mais alto)\b/.test(text) ? 20 : -20 };
  }

  // Aceita qualquer jeito de falar: "muda a música", "troca de música", "passar para a próxima", "pula essa"…
  const nextWord = /\b(proxima|proximo video|outro video|outra musica|outra faixa|pula essa|pular essa|passa essa)\b/.test(text);
  const changeVerb = /\b(muda|mudar|mude|troca|trocar|troque|passa|passar|passe|pula|pular|pule|avanca|avancar|skip)\b/.test(text);
  if (musical || connected || nextWord) {
    if (/\banterior\b/.test(text) || /\b(volta|voltar|volte|retorna)\b.*\b(musica|faixa|video)\b/.test(text) && !/\b(volta|voltar) a tocar\b/.test(text)) return { kind: 'control', action: 'previous' };
    if (nextWord || (changeVerb && (musical || /^(muda|mudar|mude|troca|trocar|troque|passa|passar|passe|pula|pular|pule|avanca|avancar|skip)$/.test(text)))) return { kind: 'control', action: 'next' };
    // "para" só no começo ("para a música"), nunca no meio da frase ("… para 70")
    if (/^(pausa|pause|pausar)\b/.test(text) || (musical && (/\b(pausa|pause|pausar)\b/.test(text) || /^(para|parar|pare|desliga|desligar|desliga o|para o)\b/.test(text)))) return { kind: 'control', action: 'pause' };
    if (/\b(continua|continuar|continue|despausa|despausar|retoma|retomar|volta a tocar|voltar a tocar)\b/.test(text) && (musical || /^(continua|continuar|continue|despausa|despausar|retoma|retomar|volta a tocar|voltar a tocar)$/.test(text))) return { kind: 'control', action: 'play' };
  }

  return null;
}
