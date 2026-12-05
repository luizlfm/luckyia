/**
 * Banco de respostas do LUCKY (assets/auron/auron_banco_de_respostas.json).
 * Escolhe uma variação de resposta e preenche os {campos} com dados reais.
 * Regra da base: nunca inventar valores — se algum {campo} ficar sem dado, a
 * resposta é descartada (retorna null) e o LUCKY usa uma frase própria e honesta.
 */

export interface KbIntent {
  id: string;
  response?: string[];
  success_response?: string[];
  confirmation_response?: string[];
  follow_up?: string[];
}

export interface KnowledgeBaseFile {
  name: string;
  version: string;
  response_templates: Record<string, string[]>;
  intents: KbIntent[];
  error_codes: Array<{ code: string; response: string }>;
}

export type KbVars = Record<string, string | number | null | undefined>;

export const KB_URL = 'assets/auron/auron_banco_de_respostas.json';

export class AuronKnowledgeBase {
  private readonly intents = new Map<string, KbIntent>();

  constructor(private readonly kb: KnowledgeBaseFile | null) {
    for (const intent of kb?.intents ?? []) this.intents.set(intent.id, intent);
  }

  get loaded(): boolean {
    return !!this.kb;
  }

  get version(): string {
    return this.kb ? `${this.kb.name} ${this.kb.version}` : '';
  }

  /** Resposta de uma intenção ("response", "success_response" ou "confirmation_response"). */
  intent(id: string, vars: KbVars = {}, key: 'response' | 'success_response' | 'confirmation_response' = 'response'): string | null {
    return this.fill(this.intents.get(id)?.[key], vars);
  }

  /** Modelo genérico (greeting, acknowledgement, success, failure, unknown, clarification). */
  template(name: string, vars: KbVars = {}): string | null {
    return this.fill(this.kb?.response_templates[name], vars);
  }

  error(code: string): string | null {
    return this.kb?.error_codes.find((entry) => entry.code === code)?.response ?? null;
  }

  /** Tenta as variações em ordem aleatória até achar uma com todos os dados presentes. */
  private fill(options: string[] | undefined, vars: KbVars): string | null {
    if (!options?.length) return null;
    const shuffled = [...options].sort(() => Math.random() - 0.5);
    for (const option of shuffled) {
      let missing = false;
      const text = option.replace(/\{(\w+)\}/g, (_, key: string) => {
        const value = vars[key];
        if (value === null || value === undefined) {
          missing = true;
          return '';
        }
        return String(value);
      });
      if (!missing) return tidy(text);
    }
    return null;
  }
}

/** Limpa espaços duplos e pontuação que sobra quando um {contexto} vem vazio. */
function tidy(text: string): string {
  return text
    .replace(/\s+([.,;!?])/g, '$1')
    .replace(/\.\s*\./g, '.')
    .replace(/\s{2,}/g, ' ')
    .replace(/(^|[.!?]\s+)([a-zà-ú])/g, (_, before: string, letter: string) => before + letter.toUpperCase())
    .trim();
}
