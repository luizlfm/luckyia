/**
 * Preencher formulários por voz: com um modal aberto (cena, comando, dispositivo…),
 * o que você fala vai primeiro para ele ("nome Jantar", "ícone lua", "adiciona acender a luz").
 */
import { normalize } from './lucky-brain';

export interface VoiceForm {
  /** O formulário está aberto agora? */
  active(): boolean;
  /** Nome curto ("cena Jantar", "novo dispositivo"). */
  title(): string;
  /** Aplica a frase. Devolve a confirmação curta, ou null se a frase não for para o formulário. */
  apply(text: string): string | null | Promise<string | null>;
  /** Exemplos do que pode ser dito. */
  hints: string[];
}

/** Tira o chamado e verbos de "preencher": "LUCKY, coloca o nome Jantar" → "nome Jantar". */
export function stripFill(text: string): string {
  return text.trim()
    .replace(/^(ei |hey )?(lu+qu[ií]+|lúqu[ií]+|luqúi|lu+kk?[iy]|lucky|luke|luk|luc|luck|lucki|luki|luky|lukey|luqui|luque|look|kyro|kiro|kairo|cairo|quiro|kayro|kaíro|kyros|kiros|lucky|aurom|áuron|aurora|auro)[,!.\s]*/i, '')
    .replace(/^(por favor[,\s]+)/i, '')
    .replace(/^(coloca|coloque|colocar|põe|poe|ponha|bota|bote|muda|mude|mudar|troca|troque|trocar|define|defina|definir|preenche|preencha|preencher|escreve|escreva|escrever|altera|altere|alterar|seleciona|selecione|escolhe|escolha|marca|marque)\s+(?:o\s+|a\s+|os\s+|as\s+)?/i, '')
    .replace(/[.!]+$/, '')
    .trim();
}

/**
 * "nome Jantar", "o nome é Jantar", "nome da cena: Jantar", "nome para Jantar" → "Jantar".
 * names: alternativas em regex (com e sem acento), ex.: 'nome', 'ícone|icone'.
 */
export function fieldValue(text: string, ...names: string[]): string | null {
  const pattern = new RegExp(`^(?:o\\s+|a\\s+)?(?:campo\\s+)?(?:${names.join('|')})(?:\\s+d[aoe]s?\\s+\\S+)?\\s*(?:é|e|:|=|para|pra|como|seja|vai ser|fica)?\\s+(.+)$`, 'i');
  const match = pattern.exec(text.trim());
  const value = match?.[1].trim().replace(/^["“']|["”']$/g, '').trim();
  return value ? value : null;
}

export function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "um", "dois", "3", "última" → índice (base 0) numa lista de tamanho length. */
export function spokenIndex(word: string, length: number): number | null {
  const words: Record<string, number> = { um: 1, uma: 1, primeira: 1, primeiro: 1, dois: 2, duas: 2, segunda: 2, segundo: 2, tres: 3, terceira: 3, terceiro: 3, quatro: 4, quarta: 4, quarto: 4, cinco: 5, quinta: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10 };
  const w = normalize(word);
  if (/^(ultima|ultimo)$/.test(w)) return length ? length - 1 : null;
  const n = /^\d+$/.test(w) ? Number(w) : words[w];
  return n && n >= 1 && n <= length ? n - 1 : null;
}

/** Endereço ditado: "192 ponto 168 ponto 1 ponto 50" → "192.168.1.50"; "com 5" → "COM5". */
export function spokenAddress(text: string): string {
  const t = text.trim();
  const com = /^com\s*(\d{1,2})$/i.exec(t);
  if (com) return `COM${com[1]}`;
  return t.replace(/\s*(ponto|\.)\s*/gi, '.').replace(/\s*(dois pontos)\s*/gi, ':').replace(/\s+/g, '').toLowerCase();
}

/** Ícone pela palavra falada. */
const ICON_WORDS: Array<{ icon: string; words: string[] }> = [
  { icon: 'film-outline', words: ['filme', 'cinema', 'tv', 'televisao'] },
  { icon: 'moon-outline', words: ['lua', 'noite', 'dormir'] },
  { icon: 'sunny-outline', words: ['sol', 'dia', 'manha', 'bom dia'] },
  { icon: 'home-outline', words: ['casa', 'inicio', 'lar'] },
  { icon: 'car-outline', words: ['carro', 'garagem', 'veiculo'] },
  { icon: 'game-controller-outline', words: ['jogo', 'game', 'controle', 'videogame'] },
  { icon: 'cafe-outline', words: ['cafe', 'xicara'] },
  { icon: 'musical-notes-outline', words: ['musica', 'som', 'nota'] },
  { icon: 'shield-checkmark-outline', words: ['escudo', 'seguranca', 'protecao', 'alarme'] },
  { icon: 'sparkles-outline', words: ['estrela', 'brilho', 'magia', 'padrao'] },
  { icon: 'bed-outline', words: ['cama', 'quarto'] },
  { icon: 'restaurant-outline', words: ['comida', 'jantar', 'almoco', 'restaurante', 'talher', 'talheres', 'cozinha'] },
  { icon: 'barbell-outline', words: ['academia', 'peso', 'treino', 'exercicio'] },
  { icon: 'book-outline', words: ['livro', 'leitura', 'estudo', 'estudar'] },
  { icon: 'walk-outline', words: ['andar', 'caminhar', 'saida', 'sair', 'pessoa'] },
  { icon: 'flash-outline', words: ['raio', 'energia', 'luz', 'rapido'] },
];

export function iconFor(text: string): string | null {
  const said = normalize(text);
  return ICON_WORDS.find((entry) => entry.words.some((word) => said === word || said.includes(word)))?.icon ?? null;
}

export const ICON_HINT = 'filme, lua, sol, casa, carro, jogo, café, música, escudo, estrela, cama, comida, academia, livro, caminhar, raio';

/** Combina o que foi falado com itens de uma lista (componentes, cenas…). */
export function matchItems(text: string, catalog: string[]): { found: string[]; missing: string[] } {
  const parts = text.split(/\s*(?:,|;|\be\b)\s*/i).map((part) => part.trim()).filter(Boolean);
  const found: string[] = [];
  const missing: string[] = [];
  for (const part of parts) {
    const p = normalize(part).replace(/^(o|a|os|as|um|uma|sensor de|sensor|modulo|modulo de)\s+/, '');
    const hit = catalog.find((item) => normalize(item) === p)
      ?? catalog.find((item) => normalize(item).split(/[\s/()]+/).some((word) => word.length > 2 && (p === word || p.includes(word))) || normalize(item).includes(p));
    if (hit) { if (!found.includes(hit)) found.push(hit); } else missing.push(part);
  }
  return { found, missing };
}
