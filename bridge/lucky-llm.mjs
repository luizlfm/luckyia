// IA local (Ollama) para o LUCKY: conversa livre + aprende fatos sozinho.
// Roda 100% no PC (http://127.0.0.1:11434). Nada sai da casa.
// Modelo configurável em %APPDATA%\LUCKY\llm.json  { "model": "qwen2.5:3b" }
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const OLLAMA = 'http://127.0.0.1:11434';
const DEFAULT_MODEL = 'qwen2.5:3b';

const SCHEMA = {
  type: 'object',
  properties: {
    tipo: { type: 'string', enum: ['conversa', 'acao'] },
    resposta: { type: 'string' },
    aprender: {
      type: 'array',
      items: { type: 'object', properties: { pergunta: { type: 'string' }, resposta: { type: 'string' } }, required: ['pergunta', 'resposta'] },
    },
  },
  required: ['tipo', 'resposta', 'aprender'],
};

export function createLlm({ dataDir, knowledge }) {
  const file = path.join(dataDir, 'llm.json');
  let config = { model: DEFAULT_MODEL, enabled: true };
  try { if (existsSync(file)) config = { ...config, ...JSON.parse(readFileSync(file, 'utf8')) }; } catch { /* usa padrão */ }
  const save = () => writeFileSync(file, JSON.stringify(config, null, 2));

  /** Últimas trocas da conversa (guardadas em disco: ele lembra depois de reiniciar). */
  const historyFile = path.join(dataDir, 'llm-conversa.json');
  let history = [];
  try { if (existsSync(historyFile)) history = JSON.parse(readFileSync(historyFile, 'utf8')).slice(-12); } catch { history = []; }

  async function call(pathname, body, timeoutMs) {
    const response = await fetch(`${OLLAMA}${pathname}`, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`Ollama ${response.status}`);
    return response.json();
  }

  function systemPrompt() {
    const known = knowledge.list();
    const facts = known.facts.slice(-40).map((fact) => `- ${fact.question}: ${fact.answer}`).join('\n') || '- (nada ainda)';
    const nick = known.prefs?.nickname ? `O usuário se chama ${known.prefs.nickname}.` : '';
    const city = known.city ? `Cidade do usuário: ${known.city}.` : '';
    const now = new Date().toLocaleString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long', hour: '2-digit', minute: '2-digit' });
    return `Você é o LUCKY, assistente de voz de uma casa inteligente no Brasil. Fale sempre em português do Brasil, de forma natural, simpática e CURTA (no máximo 2 frases, pois a resposta é falada).
Agora: ${now}. ${nick} ${city}
O que você já sabe sobre o usuário e a casa:
${facts}

Regras:
1. Se o usuário pedir para FAZER algo na casa (ligar, desligar, abrir, fechar, acender, trancar, tocar, mudar algo de um aparelho ou tela) que você não sabe executar, responda tipo "acao" e resposta curta dizendo que ainda não sabe fazer isso.
2. Caso contrário, tipo "conversa": responda à pergunta ou converse. Use o que você já sabe. Se não souber um fato da casa, diga que não sabe e peça para ele ensinar. Não invente dados pessoais.
3. Em "aprender", coloque SOMENTE fatos duradouros que o usuário acabou de contar (mesmo dentro de uma pergunta) sobre ele, gostos, a família, a casa ou rotinas (ex.: {"pergunta":"horário que o filho chega","resposta":"O filho chega às 18h."}). Se não houver fato novo, use lista vazia. Nunca guarde senhas, documentos ou dados de cartão.
Responda apenas com o JSON pedido.`;
  }

  return {
    async status() {
      try {
        const tags = await call('/api/tags', null, 2500);
        const models = (tags.models ?? []).map((model) => model.name);
        const ready = models.some((name) => name === config.model || name.startsWith(`${config.model}:`) || name.split(':')[0] === config.model);
        return { online: true, enabled: config.enabled, model: config.model, ready, models };
      } catch {
        return { online: false, enabled: config.enabled, model: config.model, ready: false, models: [] };
      }
    },

    settings(input) {
      if (typeof input.enabled === 'boolean') config.enabled = input.enabled;
      if (typeof input.model === 'string' && /^[\w.:\-/]{2,60}$/.test(input.model)) config.model = input.model;
      save();
      return { enabled: config.enabled, model: config.model };
    },

    /** Responde e, se ouvir um fato novo, guarda no Aprendizado. */
    async ask(text) {
      if (!config.enabled) return { text: null, reason: 'desligada' };
      const question = String(text || '').trim().slice(0, 400);
      if (!question) return { text: null };
      const messages = [{ role: 'system', content: systemPrompt() }, ...history, { role: 'user', content: question }];
      const result = await call('/api/chat', {
        model: config.model,
        messages,
        stream: false,
        format: SCHEMA,
        keep_alive: '60m',
        options: { num_thread: 6, temperature: 0.4, num_ctx: 3072, num_predict: 220 },
      }, 60000);
      let parsed;
      try { parsed = JSON.parse(result.message?.content ?? '{}'); } catch { parsed = { tipo: 'conversa', resposta: String(result.message?.content ?? '').slice(0, 400), aprender: [] }; }
      const reply = String(parsed.resposta ?? '').trim().slice(0, 600);
      const learned = [];
      // Regra fixa (o modelo pequeno às vezes esquece): "eu gosto de…", "não gosto de…", "eu tenho…", "meu/minha X é/são Y".
      const items = Array.isArray(parsed.aprender) ? parsed.aprender.slice(0, 3) : [];
      const clean = question.replace(/[?!.]+$/, '');
      for (const match of clean.matchAll(/\b(eu (?:gosto|adoro|amo|prefiro|odeio) (?:de |do |da |dos |das )?[^,.;?!]{3,60}|(?:eu )?n[aã]o gosto (?:de |do |da )?[^,.;?!]{3,60}|eu (?:tenho|sou|trabalho|moro|acordo|durmo) [^,.;?!]{3,60})/gi)) {
        const sentence = match[1].trim();
        items.push({ pergunta: sentence.replace(/^eu /i, 'o que eu ').slice(0, 60), resposta: `Você me disse: ${sentence.replace(/^eu /i, '')}.` });
      }
      for (const match of clean.matchAll(/\b(meu|minha|meus|minhas) ([a-zà-ú ]{3,30}?) (?:é|e|são|sao|se chama|chama) ([^,.;?!]{2,60})/gi)) {
        items.push({ pergunta: `${match[1]} ${match[2]}`.toLowerCase(), resposta: `${match[1][0].toUpperCase()}${match[1].slice(1)} ${match[2]} é ${match[3].trim()}.`.replace(/^Meu/, 'Seu').replace(/^Minha/, 'Sua').replace(/^Meus/, 'Seus').replace(/^Minhas/, 'Suas') });
      }
      for (const item of items.slice(0, 4)) {
        const q = String(item?.pergunta ?? '').trim();
        const a = String(item?.resposta ?? '').trim();
        if (q.length < 3 || a.length < 3) continue;
        if (/senha|password|cart[aã]o|cpf|rg\b|token/i.test(`${q} ${a}`)) continue;
        try { knowledge.learn(q, a); learned.push(q); } catch { /* ignora fato inválido */ }
      }
      history = [...history, { role: 'user', content: question }, { role: 'assistant', content: reply }].slice(-12);
      try { writeFileSync(historyFile, JSON.stringify(history, null, 2)); } catch { /* */ }
      return { text: reply || null, tipo: parsed.tipo === 'acao' ? 'acao' : 'conversa', learned, model: config.model };
    },

    /** Sugestões de automações/rotinas com base no que ele sabe, nas cenas e nos aparelhos. */
    async suggest({ scenes = [], devices = [] } = {}) {
      if (!config.enabled) return { suggestions: [], reason: 'desligada' };
      const known = knowledge.list();
      const facts = known.facts.slice(-30).map((fact) => `- ${fact.answer}`).join('\n') || '- (nada ainda)';
      const prompt = `Você é o LUCKY, assistente de uma casa inteligente. Sugira de 3 a 5 automações ou rotinas ÚTEIS e NOVAS para esta casa, em português do Brasil.
Aparelhos: ${devices.slice(0, 40).join(', ') || '(desconhecidos)'}
Cenas que já existem (não repita): ${scenes.slice(0, 40).join(', ') || '(nenhuma)'}
O que sei do morador:
${facts}
Cada sugestão: titulo curto (até 6 palavras), motivo (1 frase), e comando (frase que o morador pode dizer para criar, começando com "crie uma cena").`;
      const result = await call('/api/chat', {
        model: config.model,
        messages: [{ role: 'user', content: prompt }],
        stream: false,
        keep_alive: '60m',
        format: {
          type: 'object',
          properties: { sugestoes: { type: 'array', items: { type: 'object', properties: { titulo: { type: 'string' }, motivo: { type: 'string' }, comando: { type: 'string' } }, required: ['titulo', 'motivo', 'comando'] } } },
          required: ['sugestoes'],
        },
        options: { num_thread: 6, temperature: 0.7, num_ctx: 3072, num_predict: 500 },
      }, 90000);
      let parsed = {};
      try { parsed = JSON.parse(result.message?.content ?? '{}'); } catch { /* vazio */ }
      const suggestions = (Array.isArray(parsed.sugestoes) ? parsed.sugestoes : []).slice(0, 5).map((item) => ({
        title: String(item.titulo ?? '').slice(0, 60), reason: String(item.motivo ?? '').slice(0, 200), command: String(item.comando ?? '').slice(0, 200),
      })).filter((item) => item.title);
      return { suggestions, model: config.model, at: Date.now() };
    },

    /** Pré-carrega o modelo na memória para a primeira resposta não demorar. */
    async warm() {
      try { await call('/api/generate', { model: config.model, prompt: '', keep_alive: '60m' }, 120000); } catch { /* Ollama ausente */ }
    },
  };
}
