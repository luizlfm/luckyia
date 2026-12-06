// Conhecimento + IA do LUCKY na nuvem.
// - Aprendizado (fatos, cidade, preferências) guardado no banco.
// - Fontes públicas grátis: cotações (AwesomeAPI), tempo (Open-Meteo), Wikipédia, rotas (OSRM).
// - IA: Workers AI da Cloudflare (substitui o Ollama do PC).
import { getJson, putJson } from './store.mjs';

const UA = 'LUCKY-assistente/1.0';
export const DEFAULT_MODEL = '@cf/meta/llama-3.1-8b-instruct-fast';
export const MODELS = ['@cf/meta/llama-3.1-8b-instruct-fast', '@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/mistralai/mistral-small-3.1-24b-instruct'];

function normalize(text) {
  return String(text).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}
const STOP = new Set(['o', 'a', 'os', 'as', 'de', 'da', 'do', 'das', 'dos', 'e', 'que', 'qual', 'quais', 'eh', 'um', 'uma', 'me', 'minha', 'meu', 'para', 'pra', 'por', 'em', 'no', 'na', 'nos', 'nas', 'se', 'como', 'quem', 'quando', 'onde', 'lucky', 'lucky', 'voce', 'sabe', 'diga', 'fale', 'sobre', 'esta', 'sao', 'foi', 'tem', 'ha']);
const keywords = (text) => normalize(text).split(' ').filter((word) => word.length > 1 && !STOP.has(word));
function similarity(a, b) {
  const x = new Set(keywords(a));
  const y = new Set(keywords(b));
  if (!x.size || !y.size) return 0;
  let common = 0;
  for (const word of x) if (y.has(word)) common++;
  return common / Math.max(x.size, y.size);
}

async function getJsonUrl(url) {
  const response = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(4500) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

const WEATHER_CODES = {
  0: 'céu limpo', 1: 'poucas nuvens', 2: 'parcialmente nublado', 3: 'nublado', 45: 'neblina', 48: 'neblina',
  51: 'garoa fraca', 53: 'garoa', 55: 'garoa forte', 61: 'chuva fraca', 63: 'chuva', 65: 'chuva forte',
  66: 'chuva congelante', 67: 'chuva congelante', 71: 'neve fraca', 73: 'neve', 75: 'neve forte', 80: 'pancadas de chuva fracas',
  81: 'pancadas de chuva', 82: 'pancadas de chuva fortes', 95: 'trovoadas', 96: 'trovoadas com granizo', 99: 'trovoadas com granizo',
};

const CITY_ALIASES = {
  bh: 'Belo Horizonte', sp: 'São Paulo', sampa: 'São Paulo', rj: 'Rio de Janeiro', rio: 'Rio de Janeiro',
  floripa: 'Florianópolis', poa: 'Porto Alegre', bsb: 'Brasília', df: 'Brasília', cwb: 'Curitiba',
  ssa: 'Salvador', rec: 'Recife', bel: 'Belém', sjc: 'São José dos Campos', bauru: 'Bauru',
};

export function createKnowledge(env) {
  let memory = null;
  const load = async () => (memory ??= { facts: [], ...(await getJson(env, 'knowledge', {})) });
  const save = () => putJson(env, 'knowledge', memory);

  function recall(question) {
    let best = null;
    for (const fact of memory.facts) {
      const score = similarity(question, fact.question);
      if (!best || score > best.score) best = { fact, score };
    }
    return best && best.score >= 0.5 ? best.fact : null;
  }

  async function currency(text) {
    const n = normalize(text);
    const pairs = [];
    if (/\bdolar\b/.test(n)) pairs.push(['USD-BRL', 'dólar']);
    if (/\beuro\b/.test(n)) pairs.push(['EUR-BRL', 'euro']);
    if (/\b(bitcoin|btc)\b/.test(n)) pairs.push(['BTC-BRL', 'bitcoin']);
    if (/\blibra\b/.test(n)) pairs.push(['GBP-BRL', 'libra']);
    if (!pairs.length) return null;
    const data = await getJsonUrl(`https://economia.awesomeapi.com.br/json/last/${pairs.map(([code]) => code).join(',')}`);
    const parts = pairs.map(([code, name]) => {
      const quote = data[code.replace('-', '')];
      const value = Number(quote.bid).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: name === 'bitcoin' ? 0 : 2 });
      const change = Number(quote.pctChange);
      return `${name}: ${value} (${change >= 0 ? 'alta' : 'queda'} de ${Math.abs(change).toFixed(2).replace('.', ',')}% hoje)`;
    });
    return { text: `${parts.join('; ').replace(/^./, (letter) => letter.toUpperCase())}.`, source: 'AwesomeAPI' };
  }

  async function weather(text) {
    const n = normalize(text);
    if (!/\b(previsao|vai chover|chover amanha|tempo amanha|clima amanha|temperatura amanha|vai fazer frio|vai fazer calor|tempo em|clima em|previsao do tempo)\b/.test(n)) return null;
    const cityMatch = text.match(/\b(?:em|para|de)\s+([A-ZÀ-Úa-zà-ú][\wÀ-ú' -]{2,40})\??$/);
    const city = cityMatch?.[1]?.trim() || memory.city;
    if (!city) return { text: 'Para a previsão, me diga a cidade — por exemplo “previsão do tempo em Curitiba” — ou me ensine: “minha cidade é Curitiba”.' };
    const geo = await getJsonUrl(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=pt&countryCode=BR`);
    const place = geo.results?.[0];
    if (!place) return { text: `Não encontrei a cidade “${city}”.` };
    const forecast = await getJsonUrl(`https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=2`);
    const tomorrow = /\bamanha\b/.test(n) ? 1 : 0;
    const daily = forecast.daily;
    const condition = WEATHER_CODES[daily.weather_code[tomorrow]] ?? 'tempo variável';
    return {
      text: `${tomorrow ? 'Amanhã' : 'Hoje'} em ${place.name}: ${condition}, mínima de ${Math.round(daily.temperature_2m_min[tomorrow])} °C e máxima de ${Math.round(daily.temperature_2m_max[tomorrow])} °C, com ${daily.precipitation_probability_max[tomorrow]}% de chance de chuva.`,
      source: 'Open-Meteo',
    };
  }

  async function wikipedia(text) {
    const subject = normalize(text)
      .replace(/^((lucky|lucky) )?(me )?(diga|fale|explique|pesquise|procure|busque|pesquisa|procura|busca)( sobre| o que e| quem e| quem foi)?\s*/, '')
      .replace(/^(o que (e|sao|significa)|quem (e|foi|sao|eram)|qual (e|foi) (o|a)|onde fica|quando foi|o que foi|me explica)\s+/, '')
      .replace(/^(o|a|os|as|um|uma)\s+/, '')
      .replace(/\b(na internet|no google|na wikipedia)\b/g, '')
      .trim();
    if (subject.split(' ').length > 8 || subject.length < 3) return null;
    const search = await getJsonUrl(`https://pt.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(subject)}&srlimit=1&format=json&origin=*`);
    const title = search.query?.search?.[0]?.title;
    if (!title) return null;
    const summary = await getJsonUrl(`https://pt.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`);
    if (!summary.extract || summary.type === 'disambiguation') return null;
    const sentences = summary.extract.split(/(?<=[.!?])\s+(?=[A-ZÀ-Ú])/);
    let answer = sentences[0];
    if (answer.length > 220) answer = `${answer.slice(0, 217).replace(/\s+\S*$/, '')}…`;
    const details = sentences.slice(1, 3).join(' ');
    return { text: answer, details: details || undefined, source: `Wikipédia — ${summary.title}`, url: summary.content_urls?.desktop?.page };
  }

  async function geocode(name) {
    const alias = CITY_ALIASES[normalize(name).replace(/^(a|o)\s+/, '')];
    const query = encodeURIComponent((alias ?? name).trim());
    const [brazil, world] = await Promise.all([
      getJsonUrl(`https://geocoding-api.open-meteo.com/v1/search?name=${query}&count=5&language=pt&countryCode=BR`).catch(() => ({})),
      getJsonUrl(`https://geocoding-api.open-meteo.com/v1/search?name=${query}&count=5&language=pt`).catch(() => ({})),
    ]);
    const candidates = [...(brazil.results ?? []), ...(world.results ?? [])];
    if (!candidates.length) return null;
    const weight = (place) => (place.population || 0) * (place.country_code === 'BR' ? 3 : 1);
    const place = candidates.sort((a, b) => weight(b) - weight(a))[0];
    return { name: place.name, region: place.admin1 || place.country || '', country: place.country || '', lat: place.latitude, lon: place.longitude };
  }

  return {
    load,
    async route(fromName, toName) {
      const [from, to] = await Promise.all([geocode(fromName), geocode(toName)]);
      if (!from || !to) return { text: `Não encontrei ${!from ? `“${fromName}”` : `“${toName}”`}. Confira o nome da cidade.` };
      const rad = (value) => (value * Math.PI) / 180;
      const straightKm = 6371 * 2 * Math.asin(Math.sqrt(Math.sin(rad(to.lat - from.lat) / 2) ** 2
        + Math.cos(rad(from.lat)) * Math.cos(rad(to.lat)) * Math.sin(rad(to.lon - from.lon) / 2) ** 2));
      let road = null;
      try {
        const data = await getJsonUrl(`https://router.project-osrm.org/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}?overview=simplified&geometries=geojson`);
        const best = data.routes?.[0];
        if (best && best.distance / 1000 >= straightKm * 0.95) {
          road = { km: best.distance / 1000, minutes: best.duration / 60, path: best.geometry.coordinates.map(([lon, lat]) => [lat, lon]) };
        }
      } catch { /* só linha reta */ }
      const fmtKm = (km) => `${Math.round(km).toLocaleString('pt-BR')} km`;
      const fmtTime = (minutes) => {
        const hours = Math.floor(minutes / 60);
        const rest = Math.round(minutes % 60);
        return hours ? `${hours} h${rest ? ` ${rest} min` : ''}` : `${rest} min`;
      };
      const text = road
        ? `De ${from.name} até ${to.name} são ${fmtKm(road.km)} de carro, cerca de ${fmtTime(road.minutes)} de viagem. Em linha reta, ${fmtKm(straightKm)}.`
        : `De ${from.name} até ${to.name} são ${fmtKm(straightKm)} em linha reta${straightKm > 1500 ? ' — não há caminho de carro, só de avião ou navio' : ''}.`;
      return {
        text,
        source: road ? 'OpenStreetMap · OSRM' : 'Open-Meteo',
        map: { from, to, path: road?.path ?? [[from.lat, from.lon], [to.lat, to.lon]], roadKm: road ? Math.round(road.km) : null, km: road ? Math.round(road.km * 10) / 10 : null, straightKm: Math.round(straightKm), minutes: road ? Math.round(road.minutes) : null },
      };
    },
    async learn(question, answer) {
      await load();
      const q = String(question).trim().slice(0, 200);
      const a = String(answer).trim().slice(0, 500);
      if (!q || !a) throw new Error('Fato vazio');
      const cityMatch = normalize(q) === 'minha cidade' ? a.replace(/^(minha cidade )?(e|é)\s+/i, '').trim() : '';
      if (cityMatch) memory.city = cityMatch;
      memory.facts = memory.facts.filter((fact) => similarity(fact.question, q) < 0.8);
      memory.facts.push({ question: q, answer: a, at: Date.now() });
      if (memory.facts.length > 500) memory.facts = memory.facts.slice(-500);
      await save();
      return { learned: true, total: memory.facts.length, city: memory.city };
    },
    async forget(question) {
      await load();
      const before = memory.facts.length;
      memory.facts = memory.facts.filter((fact) => similarity(fact.question, question) < 0.5);
      await save();
      return { forgotten: before - memory.facts.length };
    },
    async list() {
      await load();
      return { facts: memory.facts, city: memory.city, prefs: memory.prefs ?? {} };
    },
    async hourly() {
      await load();
      const city = memory.city;
      if (!city) return { city: '', points: [] };
      const geo = await getJsonUrl(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=pt&countryCode=BR`);
      const place = geo.results?.[0];
      if (!place) return { city, points: [] };
      const data = await getJsonUrl(`https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&hourly=temperature_2m&timezone=auto&forecast_days=1`);
      const points = (data.hourly?.time ?? []).map((time, i) => ({ hour: Number(String(time).slice(11, 13)), temp: data.hourly.temperature_2m[i] }));
      return { city: place.name, points };
    },
    async setPref(key, value) {
      await load();
      const allowed = ['nickname', 'greetTemp', 'short', 'quietNight'];
      if (!allowed.includes(key)) throw new Error('Preferência desconhecida');
      memory.prefs = { ...(memory.prefs ?? {}) };
      if (value === null || value === undefined || value === '') delete memory.prefs[key];
      else memory.prefs[key] = key === 'nickname' ? String(value).trim().slice(0, 40) : value === true;
      await save();
      return { prefs: memory.prefs };
    },
    async remove(at) {
      await load();
      const before = memory.facts.length;
      memory.facts = memory.facts.filter((fact) => fact.at !== Number(at));
      await save();
      return { removed: before - memory.facts.length };
    },
    async update(at, question, answer) {
      await load();
      const q = String(question ?? '').trim().slice(0, 200);
      const a = String(answer ?? '').trim().slice(0, 500);
      if (!q || !a) throw new Error('Pergunta e resposta não podem ficar vazias');
      const fact = memory.facts.find((item) => item.at === Number(at));
      if (!fact) throw new Error('Fato não encontrado');
      fact.question = q;
      fact.answer = a;
      await save();
      return { updated: true };
    },
    async ask(question, allowWeb = true) {
      await load();
      const fact = recall(question);
      if (fact) return { text: fact.answer, source: 'aprendido' };
      if (!allowWeb) return null;
      for (const source of [currency, weather, wikipedia]) {
        try {
          const answer = await source(question);
          if (answer) return answer;
        } catch { /* fonte fora do ar */ }
      }
      return null;
    },
  };
}

// ---------- IA (Workers AI) ----------
function parseJson(text) {
  if (text && typeof text === 'object') return text;
  const raw = String(text ?? '');
  try { return JSON.parse(raw); } catch { /* tenta achar o JSON no meio do texto */ }
  const match = raw.match(/\{[\s\S]*\}/);
  if (match) { try { return JSON.parse(match[0]); } catch { /* */ } }
  return null;
}

export function createLlm(env, knowledge) {
  const getConfig = async () => ({ model: DEFAULT_MODEL, enabled: true, ...(await getJson(env, 'llm.config', {})) });

  async function run(model, messages, maxTokens) {
    const result = await env.AI.run(model, { messages, max_tokens: maxTokens, temperature: 0.4 });
    return result?.response ?? '';
  }

  async function systemPrompt() {
    const known = await knowledge.list();
    const facts = known.facts.slice(-40).map((fact) => `- ${fact.question}: ${fact.answer}`).join('\n') || '- (nada ainda)';
    const nick = known.prefs?.nickname ? `O usuário se chama ${known.prefs.nickname}.` : '';
    const city = known.city ? `Cidade do usuário: ${known.city}.` : '';
    const now = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: '2-digit', month: 'long', hour: '2-digit', minute: '2-digit' });
    return `Você é o LUCKY, assistente de voz de uma casa inteligente no Brasil. Fale sempre em português do Brasil, de forma natural, simpática e CURTA (no máximo 2 frases, pois a resposta é falada).
Agora: ${now}. ${nick} ${city}
O que você já sabe sobre o usuário e a casa:
${facts}

Regras:
1. Se o usuário pedir para FAZER algo (ligar, desligar, abrir, fechar, acender, trancar, tocar, pausar, passar ou mudar música, mudar algo de um aparelho ou tela), responda tipo "acao" e resposta curta dizendo que não entendi o pedido e sugerindo repetir de outro jeito. NUNCA diga que vai fazer, que fez ou que está fazendo uma ação: você não executa nada, só conversa.
2. Caso contrário, tipo "conversa": responda à pergunta ou converse. Use o que você já sabe. Se não souber um fato da casa, diga que não sabe e peça para ele ensinar. Não invente dados pessoais.
3. Em "aprender", coloque SOMENTE fatos duradouros que o usuário acabou de contar sobre ele, gostos, a família, a casa ou rotinas (ex.: {"pergunta":"horário que o filho chega","resposta":"O filho chega às 18h."}). Se não houver fato novo, use lista vazia. Nunca guarde senhas, documentos ou dados de cartão.
Responda APENAS com um JSON no formato {"tipo":"conversa"|"acao","resposta":"...","aprender":[{"pergunta":"...","resposta":"..."}]}.`;
  }

  return {
    async status() {
      const config = await getConfig();
      return { online: true, enabled: config.enabled, model: config.model, ready: true, models: MODELS, cloud: true };
    },

    async settings(input) {
      const config = await getConfig();
      if (typeof input.enabled === 'boolean') config.enabled = input.enabled;
      if (typeof input.model === 'string' && MODELS.includes(input.model)) config.model = input.model;
      await putJson(env, 'llm.config', config);
      return { enabled: config.enabled, model: config.model };
    },

    async ask(text) {
      const config = await getConfig();
      if (!config.enabled) return { text: null, reason: 'desligada' };
      const question = String(text || '').trim().slice(0, 400);
      if (!question) return { text: null };
      const history = await getJson(env, 'llm.history', []);
      const raw = await run(config.model, [{ role: 'system', content: await systemPrompt() }, ...history, { role: 'user', content: question }], 260);
      const parsed = parseJson(raw) ?? { tipo: 'conversa', resposta: String(raw).slice(0, 400), aprender: [] };
      const reply = String(parsed.resposta ?? '').trim().slice(0, 600);
      const learned = [];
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
        try { await knowledge.learn(q, a); learned.push(q); } catch { /* */ }
      }
      await putJson(env, 'llm.history', [...history, { role: 'user', content: question }, { role: 'assistant', content: reply }].slice(-12));
      return { text: reply || null, tipo: parsed.tipo === 'acao' ? 'acao' : 'conversa', learned, model: config.model };
    },

    async suggest({ scenes = [], devices = [] } = {}) {
      const config = await getConfig();
      if (!config.enabled) return { suggestions: [], reason: 'desligada' };
      const known = await knowledge.list();
      const facts = known.facts.slice(-30).map((fact) => `- ${fact.answer}`).join('\n') || '- (nada ainda)';
      const prompt = `Você é o LUCKY, assistente de uma casa inteligente. Sugira de 3 a 5 automações ou rotinas ÚTEIS e NOVAS para esta casa, em português do Brasil.
Aparelhos: ${devices.slice(0, 40).join(', ') || '(desconhecidos)'}
Cenas que já existem (não repita): ${scenes.slice(0, 40).join(', ') || '(nenhuma)'}
O que sei do morador:
${facts}
Cada sugestão: titulo curto (até 6 palavras), motivo (1 frase), e comando (frase que o morador pode dizer para criar, começando com "crie uma cena").
Responda APENAS com JSON: {"sugestoes":[{"titulo":"...","motivo":"...","comando":"..."}]}`;
      const parsed = parseJson(await run(config.model, [{ role: 'user', content: prompt }], 600)) ?? {};
      const suggestions = (Array.isArray(parsed.sugestoes) ? parsed.sugestoes : []).slice(0, 5).map((item) => ({
        title: String(item.titulo ?? '').slice(0, 60), reason: String(item.motivo ?? '').slice(0, 200), command: String(item.comando ?? '').slice(0, 200),
      })).filter((item) => item.title);
      return { suggestions, model: config.model, at: Date.now() };
    },
  };
}
