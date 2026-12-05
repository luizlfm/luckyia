import { normalize, SOUND_ALIASES } from './auron-brain';
import { findScreen } from './auron-scenes';

/** Pedidos de música (Spotify) por voz ou texto. */
export type MusicIntent =
  | { kind: 'play'; query: string; type?: 'track' | 'artist' | 'playlist' | 'album' }
  | { kind: 'control'; action: 'play' | 'pause' | 'next' | 'previous' }
  | { kind: 'volume'; value?: number; delta?: number }
  | { kind: 'now' }
  | { kind: 'youtube'; query: string }
  | { kind: 'radio'; query: string }
  | { kind: 'screen'; screen: string; tab?: 'spotify' | 'youtube' | 'mapas' | 'radios' };

const OPEN_VERBS = '(?:abre|abrir|abra|abri|mostra|mostrar|mostre|exibe|exibir|exiba|entra|entrar|entre|acessa|acessar|acesse|vai|va|ir|vamos|leva|leve|me leva|me leve|quero ver|quero|volta|voltar|volte)';
const APP_TABS: Array<[RegExp, 'spotify' | 'youtube' | 'mapas' | 'radios']> = [
  [/^(youtube|you tube|iutubi|yutube|videos?)$/, 'youtube'],
  [/^(spotify|spotifai|musicas?|player)$/, 'spotify'],
  [/^(mapas?|gps|navegacao|navegador de mapa|google maps|waze|rotas?)$/, 'mapas'],
  [/^(radios?)$/, 'radios'],
];

/** "abre a tela do YouTube", "vai para o Spotify", "mostra o mapa", "abre a tela de câmeras"… */
function parseScreen(text: string): MusicIntent | null {
  const m = new RegExp(`^(?:por favor )?${OPEN_VERBS}(?: para\\b| pra\\b| pro\\b| ao\\b| na\\b| no\\b| em\\b)?(?: as\\b| os\\b| a\\b| o\\b)?\\s*(?:(tela|aba|pagina|menu|janela|app|aplicativo|area)s?\\b)?(?: das\\b| dos\\b| de\\b| do\\b| da\\b)?(?: as\\b| os\\b| a\\b| o\\b)?\\s*(.+?)(?: por favor| pra mim| para mim| ai| agora)?$`).exec(text);
  if (!m) return null;
  const word = m[1];
  const target = m[2].trim();
  if (word && /^(inicial|principal|de inicio|inicio)$/.test(target)) return { kind: 'screen', screen: 'inicio' };
  if (/^(aplicativos|apps|aplicativo)$/.test(target)) return { kind: 'screen', screen: 'apps' };
  for (const [re, tab] of APP_TABS) if (re.test(target)) return { kind: 'screen', screen: 'apps', tab };
  // outras telas: só com "tela/aba/página…" no pedido ("abre a porta" é o aparelho, não a tela da trava)
  if (!word) return null;
  const screen = findScreen(target);
  return screen ? { kind: 'screen', screen } : null;
}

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

  const screen = parseScreen(text);
  if (screen) return screen;
  if (/\b(que|qual) (musica|cancao|faixa) (e essa|esta tocando|ta tocando|tocando)\b|\bo que (esta|ta) tocando\b/.test(text)) return { kind: 'now' };

  // 1) volume vem ANTES de tudo: "coloque o volume em 30" não é "toca …", "aumenta PARA 70" não é "parar"
  const volume = parseVolume(text, musical, connected);
  if (volume) return volume;

  // 2) "toca …" (vem antes dos controles: "toca música para dormir" não é "parar")
  const play = new RegExp(`^${PLAY_VERBS}\\s+(?:(?:pra|para) (?:tocar|ouvir) )?(.+)$`).exec(text);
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
      .replace(/\b(no|na|pelo|pela|do|da|o) spotify\b/g, '')
      .replace(/\bspotify$/, '')
      .replace(/^(uma |um |a |o |as |os )/, '')
      .trim();
    if (/^(proxima|a proxima)( musica| faixa)?$/.test(query)) return { kind: 'control', action: 'next' };
    if (/^(de novo|novamente|outra vez)$/.test(query)) return { kind: 'control', action: 'previous' };
    if (/^(musica|musicas|alguma musica|uma musica|alguma coisa|qualquer (musica|coisa)|spotify|algo|ai|la)$/.test(query) || !query) return { kind: 'control', action: 'play' };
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

  // 3) controles. "para"/"volta" sozinhos são de outros comandos (cancelar, voltar de tela): só com "música".
  if ((musical || connected) && /^(repete|repetir|repita|toca de novo|tocar de novo|de novo)\b/.test(text)) return { kind: 'control', action: 'previous' };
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

const NUMBER_WORDS: Record<string, number> = {
  dez: 10, quinze: 15, vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50, sessenta: 60, setenta: 70, oitenta: 80, noventa: 90, cem: 100,
};
const UNIT_WORDS: Record<string, number> = { um: 1, dois: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9 };

/** "volume em 30", "coloca o volume no máximo", "aumenta um pouco", "abaixa o som da música", "silencia"… */
function parseVolume(text: string, musical: boolean, connected: boolean): MusicIntent | null {
  const hasVolume = /\bvolume\b/.test(text);
  const up = /\b(aumenta|aumentar|aumente|sobe|subir|suba|mais alto|mais forte)\b/.test(text);
  const down = /\b(abaixa|abaixar|abaixe|baixa|baixar|baixe|diminui|diminuir|diminua|mais baixo|mais baixinho|baixinho|muito alto|alto demais)\b/.test(text);
  const mute = /^(silencia|silenciar|silencie|muta|mutar|mute|tira o som|sem som)\b/.test(text);
  // "som" sozinho também é volume quando fala de música ("abaixa o som da música")
  const soundOfMusic = /\bsom\b/.test(text) && musical;
  const otherDevice = /\b(tv|televisao|caixa|arduino|buzzer|bipe|campainha|alarme|ar condicionado|ventilador)\b/.test(text);
  if (otherDevice && !musical) return null;
  if (!(hasVolume || soundOfMusic || ((up || down) && (musical || connected)) || (mute && (musical || connected)))) return null;
  if (!hasVolume && !soundOfMusic && !musical && !connected) return null;
  if (mute) return { kind: 'volume', value: 0 };

  const digits = /\b(\d{1,3})\s*(%|por cento)?/.exec(text);
  let value: number | undefined = digits ? Number(digits[1]) : undefined;
  if (value === undefined) {
    const words = /\b(dez|quinze|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem)(?: e (um|dois|tres|quatro|cinco|seis|sete|oito|nove))?\b/.exec(text);
    if (words) value = NUMBER_WORDS[words[1]] + (words[2] ? UNIT_WORDS[words[2]] : 0);
  }
  if (value !== undefined) {
    // "aumenta 10" / "abaixa 20" (sem "para/em/no") = mudar tanto assim
    const toLevel = /\b(para|pra|em|no|na|ate|a|pro)\s+(\d|dez|quinze|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem)/.test(text);
    if ((up || down) && !toLevel) {
      return { kind: 'volume', delta: up ? Math.min(100, value) : -Math.min(100, value) };
    }
    return { kind: 'volume', value: Math.max(0, Math.min(100, value)) };
  }
  if (/\b(maximo|todo|tudo|no talo)\b/.test(text)) return { kind: 'volume', value: 100 };
  if (/\bminimo\b/.test(text)) return { kind: 'volume', value: 10 };
  if (/\b(metade|meio)\b/.test(text)) return { kind: 'volume', value: 50 };
  const amount = /\b(pouco|pouquinho|tiquinho)\b/.test(text) ? 10 : /\b(bastante|muito|bem mais)\b/.test(text) ? 30 : 20;
  if (up) return { kind: 'volume', delta: amount };
  if (down) return { kind: 'volume', delta: -amount };
  // só "volume" sem dizer quanto: não adivinha
  return null;
}
