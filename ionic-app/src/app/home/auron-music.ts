import { normalize, SOUND_ALIASES } from './auron-brain';

/** Pedidos de música (Spotify) por voz ou texto. */
export type MusicIntent =
  | { kind: 'play'; query: string; type?: 'track' | 'artist' | 'playlist' | 'album' }
  | { kind: 'control'; action: 'play' | 'pause' | 'next' | 'previous' }
  | { kind: 'volume'; value?: number; delta?: number }
  | { kind: 'now' }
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
  const musical = /\b(spotify|musica|musicas|playlist|playlists|cancao|faixa|album|artista|banda)\b/.test(text);
  const isArduinoSound = ARDUINO_SOUND.test(text) || SOUND_ALIASES.some((entry) => entry.words.some((word) => text.includes(word)));

  if (/^(abre|abrir|abra|mostra|mostrar|ir para|vai para)( o| os| a)? (spotify|aplicativos|apps|player|musicas?)$/.test(text)) return { kind: 'screen' };
  if (/\b(que|qual) (musica|cancao|faixa) (e essa|esta tocando|ta tocando|tocando)\b|\bo que (esta|ta) tocando\b/.test(text)) return { kind: 'now' };

  // 1) "toca …" (vem antes dos controles: "toca música para dormir" não é "parar")
  const play = new RegExp(`^${PLAY_VERBS}\\s+(.+)$`).exec(text);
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
  // Aceita qualquer jeito de falar: "muda a música", "troca de música", "passar para a próxima", "pula essa"…
  const nextWord = /\b(proxima|outra musica|outra faixa|pula essa|pular essa|passa essa)\b/.test(text);
  const changeVerb = /\b(muda|mudar|mude|troca|trocar|troque|passa|passar|passe|pula|pular|pule|avanca|avancar|skip)\b/.test(text);
  if (musical || connected || nextWord) {
    if (/\banterior\b/.test(text) || /\b(volta|voltar|volte|retorna)\b.*\b(musica|faixa)\b/.test(text) && !/\b(volta|voltar) a tocar\b/.test(text)) return { kind: 'control', action: 'previous' };
    if (nextWord || (changeVerb && (musical || /^(muda|mudar|mude|troca|trocar|troque|passa|passar|passe|pula|pular|pule|avanca|avancar|skip)$/.test(text)))) return { kind: 'control', action: 'next' };
    if (/^(pausa|pause|pausar)\b/.test(text) || (musical && /\b(pausa|pause|pausar|para|parar|pare|desliga|desligar)\b/.test(text))) return { kind: 'control', action: 'pause' };
    if (/\b(continua|continuar|continue|despausa|despausar|retoma|retomar|volta a tocar|voltar a tocar)\b/.test(text) && (musical || /^(continua|continuar|continue|despausa|despausar|retoma|retomar|volta a tocar|voltar a tocar)$/.test(text))) return { kind: 'control', action: 'play' };
  }

  // 3) volume da música (o do Arduino é de 1 a 5, sem dizer "música")
  if (musical && /\b(volume|aumenta|aumentar|abaixa|abaixar|diminui|diminuir|mais alto|mais baixo)\b/.test(text)) {
    const number = /\b(\d{1,3})\b/.exec(text);
    if (number) return { kind: 'volume', value: Math.min(100, Number(number[1])) };
    return { kind: 'volume', delta: /\b(aumenta|aumentar|mais alto)\b/.test(text) ? 15 : -15 };
  }
  return null;
}
