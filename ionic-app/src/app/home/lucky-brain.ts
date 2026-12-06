/**
 * Cérebro do LUCKY: entende frases em português (faladas ou digitadas) e as
 * transforma em intenções com parâmetros. Roda 100% local, sem internet.
 */

export type VisionKindKey = 'pessoa' | 'carro' | 'bicicleta' | 'moto' | 'caminhao' | 'onibus' | 'animal';

export type Intent =
  | { type: 'greeting' }
  | { type: 'thanks' }
  | { type: 'help' }
  | { type: 'time' }
  | { type: 'date' }
  | { type: 'climate'; focus: 'temperature' | 'humidity' | 'both' }
  | { type: 'rain' }
  | { type: 'distance' }
  | { type: 'summary' }
  | { type: 'led' }
  | { type: 'door'; action: 'open' | 'close' | 'toggle' | 'status' }
  | { type: 'sound'; sound: number }
  | { type: 'volume'; level: number }
  | { type: 'cameraCount'; kind: VisionKindKey | 'all'; camera?: number; period: 'hoje' | 'ontem' }
  | { type: 'cameraNow'; camera?: number }
  | { type: 'cameraStatus' }
  | { type: 'openCameras'; camera?: number }
  /** Controle remoto: navegar nas câmeras/telas e volume em passos. */
  | { type: 'remote'; command: 'nextCamera' | 'prevCamera' | 'closeCamera' | 'nextPage' | 'prevPage' | 'back' | 'close' | 'volumeUp' | 'volumeDown' | 'screen'; screen?: string }
  /** "editar dispositivo 2" / "detalhes do dispositivo Relé" (número do card ou nome). */
  | { type: 'editDevice'; ref: string }
  /** "nova cena", "novo dispositivo", "novo comando": abre o formulário vazio. */
  | { type: 'newEditor'; kind: 'scene' | 'device' | 'command' }
  | { type: 'alerts'; on: boolean }
  | { type: 'alertHistory' }
  | { type: 'detection'; on: boolean }
  | { type: 'identity' }
  | { type: 'goodbye' }
  | { type: 'lightOff' }
  | { type: 'lightStatus' }
  | { type: 'systemHealth' }
  | { type: 'rainHistory' }
  | { type: 'temperatureTrend' }
  | { type: 'routine'; routine: 'good_night' | 'leaving_home' | 'arrival_home' }
  | { type: 'confirm'; yes: boolean }
  /** "Aprenda que a senha do wifi é X" → pergunta "a senha do wifi", resposta "a senha do wifi é X". */
  | { type: 'teach'; question: string; answer: string }
  /** Preferência de comportamento: "me chame de Luiz", "não fale a temperatura no boa noite", "responda curto"… */
  | { type: 'preference'; key: 'nickname' | 'greetTemp' | 'short' | 'quietNight'; value: string | boolean }
  | { type: 'forget'; question: string }
  /** Pergunta para a internet/conhecimento: cotação, previsão, Wikipédia ou algo aprendido. */
  | { type: 'ask'; text: string }
  /** Distância/rota entre duas cidades, com mapa no chat. */
  | { type: 'route'; from: string; to: string }
  /** Cena criada na tela Automação. */
  | { type: 'scene'; id: string }
  /** "Cria uma cena chamada X que faz A, B e C" (por voz). */
  | { type: 'createScene'; name: string; steps: string }
  /** "edita a cena X para …" (troca as ações) / "adiciona na cena X …" (acrescenta). rest = "X para …" */
  | { type: 'editScene'; mode: 'replace' | 'add'; rest: string }
  | { type: 'renameScene'; from: string; to: string }
  | { type: 'deleteScene'; name: string }
  /** "aprenda o comando testar chip leitor" / "quero te ensinar a …" */
  | { type: 'learnCommand'; phrase: string }
  /** Frase curta que depende do contexto: "e agora?", "e na câmera 3?", "e ontem?". */
  | { type: 'followUp'; camera?: number; period?: 'hoje' | 'ontem'; kind?: VisionKindKey }
  | { type: 'unknown'; text: string };

/** Palavras de ativação: como o reconhecimento do Chrome costuma escrever "LUCKY". */
// "Aurora" é a transcrição mais comum de "Áuron" no Chrome em português.
// "Lucky" falado "Lúqui" (som de Luke): o Chrome escreve de vários jeitos.
// Inclui como o servidor (Whisper) escreve o "Lucky" falado com sotaque: "no key", "low key",
// "Nuque", "Noque", "Loki" (visto nos registros de transcrição).
export const WAKE_WORD = /(?<![a-zà-ú])(lucky|luke|luk|luc|luck|lucki|luki|luky|lukey|lu+qu[ií]+|lúqu[ií]+|luqúi|luque|lúque|look|luckie|lu+k[iy]+|(?:no|low|lo|lou)[\s-]?key|n[uo]qu[eiy]|n[uo]k[eiy])(?![a-zà-ú])/i;

/**
 * Uma palavra soa como "Lucky"/"Lúqui"? Aceita os jeitos que a transcrição escreve:
 * Lucky, Luqui, Lúqui, Luki, Lukki, Luke, Luck, Lucke, Loki, Lóqui, Lack, Laki, Look, Lucchi…
 * (não pega palavras comuns como "luca", "louca", "lugar", "loja").
 */
export function isWakeWord(word: string): boolean {
  const w = word.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');
  if (!w || w.length > 8) return false;
  if (/^(look|luke|luc)$/.test(w)) return true;
  // "Nuque", "Noque", "Nuqui" (o L do "Lucky" ouvido como N)
  if (/^n(u|o)(qu|k)(e|i|y)$/.test(w)) return true;
  return /^l(u|o|a|ou|oo|uu)(c|k|ck|kk|cc|q|qu|ch|cch|kh)(i|y|e|ie|ey|ee|ii)?s?$/.test(w);
}

/** O texto é só o chamado ("LUCKY", "Aurora"…), sem pedido. */
export function isOnlyWakeWord(text: string): boolean {
  return normalize(text).replace(/^(ei|hey|ola|oi)\s+/, '').split(' ').length === 1 && WAKE_WORD.test(text.trim());
}

/** Parece uma pergunta de conhecimento (vale a pena pesquisar) — e não um trecho solto de conversa. */
export function looksLikeQuestion(text: string): boolean {
  const t = normalize(text);
  return /\?\s*$/.test(text.trim())
    || /^(quem|o que|qual|quais|quando|onde|como|quanto|quantos|quantas|por que|porque|pesquise|procure|busque|me fale|fale sobre|me diga|explique|defina|significado)\b/.test(t);
}

const NUMBER_WORDS: Record<string, number> = {
  um: 1, uma: 1, primeiro: 1, primeira: 1, dois: 2, duas: 2, segunda: 2, segundo: 2, tres: 3, terceira: 3, terceiro: 3,
  quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, onze: 11, doze: 12,
};

/** Os 10 sons do firmware, com apelidos que a pessoa pode falar. */
export const SOUND_ALIASES: Array<{ id: number; words: string[] }> = [
  { id: 0, words: ['bipe duplo', 'bip duplo'] },
  { id: 1, words: ['sirene'] },
  { id: 2, words: ['alarme rapido', 'alarme'] },
  { id: 3, words: ['campainha', 'dim dom', 'ding dong'] },
  { id: 4, words: ['subida'] },
  { id: 5, words: ['descida'] },
  { id: 6, words: ['alerta grave', 'grave'] },
  { id: 7, words: ['passaro', 'passarinho'] },
  { id: 8, words: ['viatura', 'policia'] },
  { id: 9, words: ['bipe longo', 'bip longo'] },
];

const KIND_WORDS: Array<{ kind: VisionKindKey; words: string[] }> = [
  { kind: 'pessoa', words: ['pessoa', 'pessoas', 'gente', 'alguem', 'humano'] },
  { kind: 'carro', words: ['carro', 'carros', 'veiculo', 'veiculos', 'automovel'] },
  { kind: 'moto', words: ['moto', 'motos', 'motocicleta'] },
  { kind: 'bicicleta', words: ['bicicleta', 'bicicletas', 'bike', 'bikes'] },
  { kind: 'caminhao', words: ['caminhao', 'caminhoes'] },
  { kind: 'onibus', words: ['onibus'] },
  { kind: 'animal', words: ['animal', 'animais', 'cachorro', 'cachorros', 'gato', 'gatos', 'bicho', 'bichos'] },
];

/**
 * "fechar", "fecha a tela", "fechar essa janela aí", "sai daqui", "fecha isso por favor"…
 * (texto já normalizado, sem acento).
 */
export function isCloseCommand(text: string): boolean {
  return /^(fecha|fechar|feche|fecho|sai|sair|saia|minimiza|minimizar)(\s+(a|o|as|os|essa|esse|esta|este|isso|isto|tela|telas|janela|aba|modal|pagina|camera|detalhes|editor|formulario|aqui|daqui|ai|agora|por favor|pra mim|lucky|da|de|do))*$/.test(text);
}

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    // o nome no começo da frase: "Luqui", "Luuqui", "Luquí", "Lukki"… vira sempre "lucky"
    .replace(/^((?:ei|hey|oi|ola) )?(?:luu+|lu)(?:qu|kk|ck|k|c)(?:i+|y|ie|ey)(?= |$)/, '$1lucky');
}

function has(text: string, ...words: string[]): boolean {
  return words.some((word) => new RegExp(`(^|\\s)${word}(\\s|$)`).test(text));
}

function numberAfter(text: string, ...anchors: string[]): number | undefined {
  for (const anchor of anchors) {
    const match = text.match(new RegExp(`${anchor}\\s+(?:numero\\s+|n\\s+)?(\\d{1,3}|[a-z]+)`));
    if (!match) continue;
    const value = /^\d+$/.test(match[1]) ? Number(match[1]) : NUMBER_WORDS[match[1]];
    if (value) return value;
  }
  return undefined;
}

function wantsOff(text: string): boolean {
  return has(text, 'desligar', 'desliga', 'desative', 'desativar', 'desativa', 'pare', 'parar', 'para de', 'silenciar', 'silencia', 'tirar', 'cancelar');
}

function wantsOn(text: string): boolean {
  return has(text, 'ligar', 'liga', 'ative', 'ativar', 'ativa', 'acionar', 'aciona', 'habilitar', 'habilita');
}

/** Preferências de comportamento ditas por você. */
export function detectPreference(raw: string): Intent | null {
  const t = normalize(raw)
    .replace(/^(ei |hey |ola |oi )?(lucky|luke|luk|luc|luck|lucki|luki|luky|lukey|luqui|luque|look|kyro|kiro|kairo|cairo|lucky|aurom|aurao|aaron|aurora|auro)\s*/, '')
    .replace(/^(por favor\s+)?(aprenda|aprende|lembre|lembra|lembre se|saiba|anote|daqui pra frente|a partir de agora|de agora em diante)\s+(a |de |que |isso |disso )?/, '')
    .trim();
  const original = raw.trim().replace(/^(ei |hey )?\S+[,!.\s]+(?=me chame|pode me chamar|meu nome|eu me chamo)/i, '').trim();
  const nick = original.match(/(?:me chame de|me chama de|pode me chamar de|meu nome [ée]|eu me chamo)\s+([\p{L}][\p{L} '-]{0,38})\.?$/iu);
  if (nick) return { type: 'preference', key: 'nickname', value: nick[1].trim().replace(/\s+/g, ' ').replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase()) };
  if (/temperatura/.test(t) && /(bom dia|boa tarde|boa noite|cumpriment|ola|oi\b|quando eu (falar|der|disser))/.test(t)) {
    if (/\b(nao|sem|pare de|para de|nunca)\b/.test(t)) return { type: 'preference', key: 'greetTemp', value: false };
    if (/\b(fale|fala|diga|diz|mostre|mostra|inclua|com)\b/.test(t)) return { type: 'preference', key: 'greetTemp', value: true };
  }
  if (/(respostas? (mais )?curtas?|responda (mais )?curto|responde (mais )?curto|fale menos|fala menos|seja (mais )?breve|seja (mais )?objetivo|menos texto)/.test(t)) return { type: 'preference', key: 'short', value: true };
  if (/(respostas? (completas?|longas?|detalhadas?)|pode falar mais|fale mais|explique mais|responda completo)/.test(t)) return { type: 'preference', key: 'short', value: false };
  if (/((fique|fica|ficar) (em )?silencio|nao fale|nao fala|modo silencioso|sem voz) (a |de |durante a )?noite/.test(t)) return { type: 'preference', key: 'quietNight', value: true };
  if (/(pode falar|volte a falar|volta a falar|fale normal) (a |de |durante a )?noite/.test(t)) return { type: 'preference', key: 'quietNight', value: false };
  return null;
}

export function interpret(raw: string): Intent {
  // Remove o "chamado" do assistente no começo ("Lucky, ...", "Ei Lucky ...").
  const text = normalize(raw).replace(/^(ei |hey |ola |oi )?(lucky|luke|luk|luc|luck|lucki|luki|luky|lukey|luqui|luque|look|kyro|kiro|kairo|cairo|quiro|kayro|kaíro|kyros|kiros|lucky|aurom|aurao|aaron|aurora|auro)\s*/, '').trim();
  if (!text) return { type: 'greeting' };

  // Respostas a uma pergunta de confirmação ("sim", "pode", "não"…).
  if (/^(sim|s|claro|confirmo|confirma|confirmado|pode|pode sim|ok|okay|isso|positivo|manda|vai|faz|pode fazer|com certeza|abre|abrir|abra)( (salvar|salva|excluir|exclui|pode|vou ensinar|por favor|confirmo|faz|faca|abrir|abre|abra|a camera))?$/.test(text)) return { type: 'confirm', yes: true };
  if (/^(nao|n|negativo|cancela|cancelar|deixa|deixa pra la|esquece|melhor nao|para|agora nao|hoje nao|nao obrigado|nao precisa|nao quero|nao nao|nao nao nao|nem|nada)( (obrigado|obrigada|precisa|quero|agora|nao))*$/.test(text)) return { type: 'confirm', yes: false };

  // Preferências ditas de forma natural (também "aprenda a…", "lembre de…")
  {
    const pref = detectPreference(raw);
    if (pref) return pref;
  }

  // Aprender e esquecer (usa o texto original para guardar acentos e maiúsculas)
  const original = raw.trim().replace(/^(ei |hey )?(lu+qu[ií]+|lúqu[ií]+|luqúi|lu+kk?[iy]|lucky|luke|luk|luc|luck|lucki|luki|luky|lukey|luqui|luque|look|kyro|kiro|kairo|cairo|quiro|kayro|kaíro|kyros|kiros|lucky|aurom|áuron|aurora|auro)[,!.\s]*/i, '').trim();
  const whenAsked = original.match(/^quando (?:eu )?(?:te )?perguntar(?: sobre)?\s+(.+?),?\s+(?:responda|diga|fale)(?: que)?\s+(.+)$/i);
  if (whenAsked) return { type: 'teach', question: whenAsked[1].replace(/\?$/, ''), answer: whenAsked[2] };
  const teach = original.match(/^(?:aprenda|aprende|lembre|lembra|memorize|memoriza|guarde|guarda|anote|anota|saiba)(?: (?:que|isso|disso))?[:,]?\s+(.+)$/i);
  if (teach && !/^(?:um |o |a )?(?:novo )?comando(\s|$)/i.test(teach[1])) {
    const fact = teach[1].replace(/\.$/, '');
    const split = fact.match(/^(.+?)\s+(?:é|e|são|sao|fica|ficam|passa|passam|chama|chamam|tem)\s+(.+)$/i);
    return { type: 'teach', question: split ? split[1] : fact, answer: fact.charAt(0).toUpperCase() + fact.slice(1) + '.' };
  }
  // Informação sobre você dita naturalmente: "meu aniversário é 10 de maio", "minha esposa se chama Ana"
  const aboutMe = original.match(/^(meu|minha|meus|minhas)\s+(.{2,60}?)\s+(é|e|são|sao|fica|ficam|se chama|se chamam|vale|custa)\s+(.+?)\.?$/i);
  if (aboutMe && !/^(cidade|nome)$/i.test(aboutMe[2].trim())) {
    return { type: 'teach', question: `${aboutMe[1]} ${aboutMe[2]}`.toLowerCase(), answer: `${aboutMe[1].charAt(0).toUpperCase() + aboutMe[1].slice(1)} ${aboutMe[2]} ${aboutMe[3]} ${aboutMe[4]}.` };
  }
  const likes = original.match(/^eu (gosto|adoro|amo|prefiro|não gosto|nao gosto|odeio) (de |do |da |dos |das )?(.+?)\.?$/i);
  if (likes) {
    const negative = /n[ãa]o gosto|odeio/i.test(likes[1]);
    return { type: 'teach', question: negative ? `do que eu não gosto ${likes[3]}` : `do que eu gosto ${likes[3]}`, answer: `Você ${negative ? 'não gosta' : likes[1].toLowerCase().replace('gosto', 'gosta').replace('adoro', 'adora').replace('amo', 'ama').replace('prefiro', 'prefere')} de ${likes[3]}.` };
  }
  const city = original.match(/^(?:minha cidade|eu moro em|moro em)\s+(?:é|e|em)?\s*(.+?)\.?$/i);
  if (city) return { type: 'teach', question: 'minha cidade', answer: city[1] };
  const forget = original.match(/^(?:esqueça|esqueca|esquece|esquecer|apague|apaga)(?: o que (?:você|voce) (?:sabe|aprendeu) sobre| sobre)?\s+(.+)$/i);
  if (forget && !has(text, 'luz', 'led', 'lampada')) return { type: 'forget', question: forget[1] };

  // Ensinar um comando novo (pergunta a tela e o botão)
  const learnCmd = original.match(/^(?:aprenda|aprende|aprender|ensinar|ensina|vou te ensinar|quero te ensinar|quero ensinar|te ensinar)\s+(?:um\s+|o\s+|a\s+)?(?:novo\s+)?comando\s*[:,]?\s*["“]?(.*?)["”]?\.?$/i)
    ?? original.match(/^(?:vou te ensinar|quero te ensinar|quero ensinar|te ensinar)\s+(?:a\s+)?["“]?(.+?)["”]?\.?$/i);
  if (learnCmd) return { type: 'learnCommand', phrase: learnCmd[1].trim() };

  // Abrir formulários: "nova cena", "novo dispositivo", "editar dispositivo 2"
  if (/^(nova cena|cria cena|criar cena|crie cena|criar nova cena|cria nova cena|cria uma cena|criar uma cena|crie uma cena|cria uma nova cena|criar uma nova cena|adiciona uma cena|adicionar uma cena|adicionar cena|adiciona cena)$/.test(text) && text.includes('cena')) return { type: 'newEditor', kind: 'scene' };
  if (/^(novo dispositivo|adiciona(r)? (um )?(novo )?dispositivo|cadastra(r)? (um )?(novo )?dispositivo|cria(r)? (um )?(novo )?dispositivo)$/.test(text)) return { type: 'newEditor', kind: 'device' };
  if (/^(novo comando|novo comando de voz|cria(r)? (um )?(novo )?comando( de voz)?|adiciona(r)? (um )?(novo )?comando( de voz)?)$/.test(text)) return { type: 'newEditor', kind: 'command' };
  const editDevice = /^(?:edita|edite|editar|altera|altere|alterar|abre|abra|abrir|mostra|mostre|ver|detalhes)\s+(?:d[oa]\s+|o\s+|a\s+)?(?:dispositivo|aparelho|placa)\s+(.+)$/.exec(text);
  if (editDevice) return { type: 'editDevice', ref: editDevice[1].trim() };

  // Editar, renomear e excluir cenas por voz
  const rename = original.match(/^(?:renomeia|renomeie|renomear|troca o nome d[ae]|troque o nome d[ae]|muda o nome d[ae]|mude o nome d[ae])\s+(?:a\s+)?cena\s+["“]?(.+?)["”]?\s+(?:para|pra)\s+["“]?(.+?)["”]?\.?$/i);
  if (rename) return { type: 'renameScene', from: rename[1].trim(), to: rename[2].trim() };
  const remove = original.match(/^(?:exclui|excluir|exclua|apaga|apague|apagar|remove|remova|remover|deleta|delete|deletar|tira|tire)\s+(?:a\s+)?cena\s+["“]?(.+?)["”]?\.?$/i);
  if (remove) return { type: 'deleteScene', name: remove[1].trim() };
  const addTo = original.match(/^(?:adiciona|adicione|adicionar|acrescenta|acrescente|coloca|coloque|inclui|inclua|bota|bote)\s+(?:na|à|a|para a|pra)\s+cena\s+(.+)$/i);
  if (addTo) return { type: 'editScene', mode: 'add', rest: addTo[1].trim() };
  const edit = original.match(/^(?:edita|edite|editar|altera|altere|alterar|muda|mude|mudar|modifica|modifique|atualiza|atualize|troca|troque)\s+(?:a\s+)?cena\s+(.+)$/i);
  if (edit) return { type: 'editScene', mode: 'replace', rest: edit[1].trim() };

  // Criar cena por voz: "cria uma cena chamada Jantar que acende a luz e toca a campainha"
  const createScene = original.match(/^(?:cria|crie|criar|faça|faca|fazer|monte|montar|adicione|adiciona|nova|grave|grava)\s+(?:uma\s+|a\s+)?(?:nova\s+)?cena\s+(?:chamada\s+|com o nome\s+|de nome\s+|com nome\s+)?["“]?(.+?)["”]?(?:\s*[,:]\s*|\s+)(?:que|para|pra|com|onde)\s+(.+)$/i)
    ?? original.match(/^(?:cria|crie|criar|faça|faca|monte|adicione|nova|grave)\s+(?:uma\s+|a\s+)?(?:nova\s+)?cena\s+(?:chamada\s+|com o nome\s+)?["“]?(.+?)["”]?\.?$/i);
  if (createScene) return { type: 'createScene', name: createScene[1].trim(), steps: (createScene[2] ?? '').trim() };

  // Rota entre cidades: "distância entre BH e SP", "quantos km de Curitiba até Floripa"
  const clean = original.replace(/[?!.]+$/, '');
  const between = clean.match(/dist[aâ]ncia\s+entre\s+(.+?)\s+e\s+(.+)$/i);
  const fromTo = clean.match(/(?:dist[aâ]ncia|quantos?\s+(?:km|quil[oô]metros)|quanto\s+tempo(?:\s+de\s+viagem)?|como\s+(?:chego|chegar|ir)|rota|caminho)\s+(?:daqui\s+)?(?:de|do|da)\s+(.+?)\s+(?:até|ate|para|pra|a|ao|à)\s+(.+)$/i);
  const route = between ?? fromTo;
  if (route) return { type: 'route', from: route[1].trim(), to: route[2].trim() };

  // Internet: cotações, previsão do tempo e pesquisas explícitas
  if (has(text, 'cotacao', 'dolar', 'euro', 'bitcoin', 'libra')) return { type: 'ask', text: raw };
  if (has(text, 'previsao') || (has(text, 'amanha') && has(text, 'chover', 'chuva', 'tempo', 'clima', 'frio', 'calor', 'temperatura'))) return { type: 'ask', text: raw };
  if (/^(pesquise|pesquisa|procure|procura|busque|busca|me fale sobre|fale sobre|me diga sobre)\b/.test(text)) return { type: 'ask', text: raw };
  if (/^(quem foi|quem e|quem sao|o que e|o que sao|o que significa|onde fica|quando foi|qual e a capital|qual a capital)\b/.test(text)
    && !has(text, 'voce', 'lucky', 'temperatura', 'umidade', 'porta', 'luz')) return { type: 'ask', text: raw };

  // Rotinas
  if (has(text, 'modo dormir', 'rotina noturna', 'vou dormir', 'hora de dormir') || (text.startsWith('boa noite') && has(text, 'preparar', 'prepara', 'casa'))) return { type: 'routine', routine: 'good_night' };
  if (has(text, 'estou saindo', 'to saindo', 'vou sair', 'sair de casa', 'rotina de saida', 'modo saida')) return { type: 'routine', routine: 'leaving_home' };
  if (has(text, 'cheguei', 'modo chegada', 'rotina de chegada', 'boas vindas')) return { type: 'routine', routine: 'arrival_home' };

  if (/^(oi|ola|bom dia|boa tarde|boa noite|e ai|opa|salve|tudo bem)\b/.test(text) && text.split(' ').length <= 6
    && !/\b(temperatura|umidade|chuva|clima|tempo|camera|porta|luz)\b/.test(text)) return { type: 'greeting' };
  if (has(text, 'obrigado', 'obrigada', 'valeu', 'agradeco')) return { type: 'thanks' };
  if (/^(tchau|ate mais|ate logo|falou|fui|pode ficar em espera|ate amanha)\b/.test(text)) return { type: 'goodbye' };
  if (has(text, 'quem e voce', 'quem voce e', 'o que e o lucky', 'sua funcao', 'seu nome', 'quem e o lucky')) return { type: 'identity' };
  if (has(text, 'ajuda', 'ajudar', 'comandos', 'o que voce faz', 'o que voce sabe', 'ensine') || text.includes('o que voce')) return { type: 'help' };

  // Câmeras e detecção
  const camera = numberAfter(text, 'camera', 'cam', 'canal');
  const kind = KIND_WORDS.find((entry) => entry.words.some((word) => has(text, word)))?.kind;
  const period: 'hoje' | 'ontem' = has(text, 'ontem') ? 'ontem' : 'hoje';
  // Frases curtas de continuação: "e agora?", "e ontem?", "e na câmera 3?", "e carros?"
  if (/^e\b/.test(text) && text.split(' ').length <= 5 && !has(text, 'umidade', 'temperatura', 'chuva', 'distancia', 'porta', 'luz')) {
    return { type: 'followUp', camera, period: has(text, 'ontem') ? 'ontem' : has(text, 'hoje') ? 'hoje' : undefined, kind };
  }
  if (has(text, 'alerta', 'alertas', 'notificacao', 'notificacoes', 'aviso', 'avisos') && has(text, 'ultimos', 'ultimo', 'quais', 'teve', 'mostre', 'mostra', 'historico', 'houve')) return { type: 'alertHistory' };
  if (has(text, 'alerta', 'alertas', 'alarme das cameras', 'aviso', 'avisos', 'notificacao', 'notificacoes') && (wantsOn(text) || wantsOff(text) || has(text, 'silencie', 'silenciar')) && !has(text, 'toca', 'tocar', 'toque')) {
    return { type: 'alerts', on: !(wantsOff(text) || has(text, 'silencie', 'silenciar')) };
  }
  if (has(text, 'deteccao', 'detectar', 'identificacao', 'identificar') && (wantsOn(text) || wantsOff(text))) {
    return { type: 'detection', on: !wantsOff(text) };
  }
  if (has(text, 'camera', 'cameras') && has(text, 'online', 'funcionando', 'funcionam', 'ligadas', 'verifique', 'verificar', 'status', 'conectadas')) return { type: 'cameraStatus' };
  // Controle remoto
  if (/^(proxima|seguinte|avanca|avancar|passa)( a)? (camera|cam)\b/.test(text) || text === 'proxima') return { type: 'remote', command: 'nextCamera' };
  if (/^(camera anterior|volta (a )?camera|voltar (a )?camera)/.test(text)) return { type: 'remote', command: 'prevCamera' };
  if (has(text, 'camera') && has(text, 'fecha', 'fechar', 'feche', 'sair', 'sai', 'minimiza', 'minimizar')) return { type: 'remote', command: 'closeCamera' };
  if (has(text, 'pagina', 'tela') && has(text, 'proxima', 'seguinte')) return { type: 'remote', command: 'nextPage' };
  if (has(text, 'pagina') && has(text, 'anterior')) return { type: 'remote', command: 'prevPage' };
  // "Voltar" vai para a tela anterior; "fechar" fecha a janela aberta ou a tela atual (volta ao Início).
  if (/^(volta|voltar|volte|tela anterior|retorna|retornar|volta a tela|voltar a tela|voltar tela|volta pra tela anterior)$/.test(text)) return { type: 'remote', command: 'back' };
  if (isCloseCommand(text)) return { type: 'remote', command: 'close' };
  if (has(text, 'volume') && !/\d/.test(text) && has(text, 'aumenta', 'aumentar', 'aumente', 'sobe', 'subir', 'mais alto')) return { type: 'remote', command: 'volumeUp' };
  if (has(text, 'volume') && !/\d/.test(text) && has(text, 'abaixa', 'abaixar', 'abaixe', 'diminui', 'diminuir', 'diminua', 'mais baixo')) return { type: 'remote', command: 'volumeDown' };
  const screenMatch = /^(?:vai|va|ir|abre|abra|abrir|mostra|mostre|leva|leve)(?: para| pra| ao| a)?(?: a| o)?(?: tela| pagina| aba| menu)?(?: de| do| da| das| dos)? (inicio|tela inicial|conversa|lucky ia|luke ia|luck ia|lucky i a|ia|i a|e a|inteligencia artificial|kyro ia|kiro ia|lucky ia|sensores|dispositivos|automacao|automacoes|configuracoes|cameras|painel|aprendizado|aprendizagem|sobre)\b/.exec(text);
  if (screenMatch) {
    // "Lucky IA" agora é a tela de Inteligência Artificial; a conversa é o "Início".
    const map: Record<string, string> = { inicio: 'inicio', 'tela inicial': 'inicio', conversa: 'inicio', 'lucky ia': 'aprendizado', 'luke ia': 'aprendizado', 'luck ia': 'aprendizado', 'lucky i a': 'aprendizado', ia: 'aprendizado', 'i a': 'aprendizado', 'e a': 'aprendizado', 'inteligencia artificial': 'aprendizado', 'kyro ia': 'inicio', 'kiro ia': 'inicio', sensores: 'painel', painel: 'painel', dispositivos: 'system', automacao: 'automacao', automacoes: 'automacao', aprendizado: 'aprendizado', aprendizagem: 'aprendizado', configuracoes: 'sensor', cameras: 'cameras', sobre: 'sobre' };
    return { type: 'remote', command: 'screen', screen: map[screenMatch[1]] };
  }
  if (has(text, 'camera', 'cameras', 'cam') && has(text, 'abrir', 'abra', 'abre', 'mostrar', 'mostre', 'mostra', 'ver', 'quero ver', 'exibir', 'expandir', 'expande', 'expanda', 'amplia', 'ampliar', 'amplie', 'aumenta', 'aumentar')) return { type: 'openCameras', camera };
  if (has(text, 'quantos', 'quantas', 'quanto', 'contagem', 'contou', 'passaram', 'passou', 'total', 'detectadas', 'detectados')) {
    if (kind || has(text, 'camera', 'cameras', 'passaram', 'passou', 'contagem')) return { type: 'cameraCount', kind: kind ?? 'all', camera, period };
  }
  if ((has(text, 'tem', 'algum', 'alguem', 'movimento', 'agora', 'vendo', 've', 'acontecendo', 'mexendo') && (has(text, 'camera', 'cameras', 'cam') || has(text, 'alguem', 'movimento'))) || has(text, 'quem esta')) {
    return { type: 'cameraNow', camera };
  }

  // Sons, volume, LED, porta
  const volume = numberAfter(text, 'volume', 'volume para', 'volume em', 'nivel');
  if (has(text, 'volume')) return { type: 'volume', level: Math.min(5, Math.max(1, volume ?? (has(text, 'aumenta', 'aumentar', 'mais alto') ? 5 : has(text, 'abaixa', 'abaixar', 'diminui', 'diminuir', 'baixo') ? 1 : 3))) };
  const soundNumber = numberAfter(text, 'som', 'toque');
  const alias = SOUND_ALIASES.find((entry) => entry.words.some((word) => text.includes(word)));
  if (has(text, 'som', 'toque', 'toca', 'tocar', 'apita', 'apitar', 'bipe', 'bip', 'buzzer') || (alias && has(text, 'toca', 'tocar', 'toque'))) {
    if (soundNumber && soundNumber >= 1 && soundNumber <= 10) return { type: 'sound', sound: soundNumber - 1 };
    return { type: 'sound', sound: alias?.id ?? 0 };
  }
  if (alias && !has(text, 'alerta', 'alertas')) return { type: 'sound', sound: alias.id };
  if (has(text, 'luz', 'luzes', 'led', 'lampada', 'iluminacao')) {
    if (has(text, 'apagar', 'apague', 'apaga', 'desligar', 'desligue', 'desliga')) return { type: 'lightOff' };
    if (has(text, 'esta', 'estado', 'ligada', 'acesa', 'verifique', 'verificar') && !has(text, 'ligue', 'ligar', 'acenda', 'acender', 'acende')) return { type: 'lightStatus' };
    return { type: 'led' };
  }
  if (has(text, 'escuro') && has(text, 'acenda', 'acende', 'liga', 'ligue')) return { type: 'led' };
  if (has(text, 'arduino', 'esp32', 'conexao', 'sistema', 'ponte') && has(text, 'online', 'conectado', 'conectada', 'conexao', 'funcionando', 'esta')) return { type: 'systemHealth' };
  if (has(text, 'porta', 'trava', 'fechadura', 'portao')) {
    if (has(text, 'abrir', 'abre', 'abra', 'destravar', 'destrava', 'destrave', 'liberar', 'libera')) return { type: 'door', action: 'open' };
    if (has(text, 'fechar', 'fecha', 'feche', 'travar', 'trava', 'trave', 'trancar', 'tranca')) {
      if (!has(text, 'esta', 'como', 'aberta', 'fechada')) return { type: 'door', action: 'close' };
    }
    if (has(text, 'esta', 'como', 'estado', 'aberta', 'fechada', 'status')) return { type: 'door', action: 'status' };
    return { type: 'door', action: 'toggle' };
  }

  // Sensores
  if (has(text, 'resumo', 'sensores', 'status', 'situacao', 'atualize') || text.includes('como esta a casa') || text.includes('como estao') || text.includes('como esta tudo') || text.includes('tudo normal')) return { type: 'summary' };
  if (has(text, 'choveu', 'ultima chuva') || (has(text, 'chuva') && has(text, 'mais cedo', 'quando', 'ultima', 'ultimo'))) return { type: 'rainHistory' };
  if (has(text, 'chuva', 'chovendo', 'chover', 'molhado', 'garoa')) return { type: 'rain' };
  if (has(text, 'temperatura', 'quente', 'calor', 'frio') && has(text, 'subiu', 'caiu', 'baixou', 'aumentou', 'diminuiu', 'antes', 'mudou', 'variou')) return { type: 'temperatureTrend' };
  if (has(text, 'distancia', 'ultrassonico', 'ultrassom', 'perto', 'longe', 'proximidade')) return { type: 'distance' };
  if (has(text, 'umidade', 'umido', 'seco')) return { type: 'climate', focus: 'humidity' };
  if (has(text, 'temperatura', 'graus', 'calor', 'frio', 'quente', 'clima', 'tempo')) {
    return { type: 'climate', focus: has(text, 'clima', 'tempo') ? 'both' : 'temperature' };
  }

  if (has(text, 'hora', 'horas', 'horario')) return { type: 'time' };
  if (has(text, 'data', 'dia') && !has(text, 'passaram')) return { type: 'date' };

  // Não é comando da casa: tenta o conhecimento (aprendido ou na internet).
  return { type: 'unknown', text: raw };
}
