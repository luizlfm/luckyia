// Conhecimento do LUCKY: o que ele aprende com você + consultas a fontes públicas e
// gratuitas (sem chave): cotações (AwesomeAPI), previsão do tempo (Open-Meteo) e
// Wikipédia em português. Tudo passa pela ponte (o navegador não precisa de CORS).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const UA = 'LUCKY-assistente-local/1.0';

function normalize(text) {
  return String(text).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

const STOP = new Set(['o', 'a', 'os', 'as', 'de', 'da', 'do', 'das', 'dos', 'e', 'que', 'qual', 'quais', 'eh', 'e', 'é', 'um', 'uma', 'me', 'minha', 'meu', 'para', 'pra', 'por', 'em', 'no', 'na', 'nos', 'nas', 'se', 'como', 'quem', 'quando', 'onde', 'lucky', 'voce', 'sabe', 'diga', 'fale', 'sobre', 'esta', 'sao', 'foi', 'tem', 'ha']);

function keywords(text) {
  return normalize(text).split(' ').filter((word) => word.length > 1 && !STOP.has(word));
}

/** Semelhança entre perguntas: sobreposição de palavras-chave (0–1). */
function similarity(a, b) {
  const x = new Set(keywords(a));
  const y = new Set(keywords(b));
  if (!x.size || !y.size) return 0;
  let common = 0;
  for (const word of x) if (y.has(word)) common++;
  return common / Math.max(x.size, y.size);
}

async function getJson(url) {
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

export function createKnowledge({ dataDir }) {
  const file = path.join(dataDir, 'aprendizado.json');
  /** @type {{ facts: Array<{ question: string, answer: string, at: number }>, city?: string }} */
  let memory = { facts: [] };
  try {
    if (existsSync(file)) memory = { facts: [], ...JSON.parse(readFileSync(file, 'utf8')) };
  } catch { /* arquivo corrompido: começa vazio */ }

  function save() {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, JSON.stringify(memory, null, 2));
  }

  function recall(question) {
    let best = null;
    for (const fact of memory.facts) {
      const score = similarity(question, fact.question);
      if (!best || score > best.score) best = { fact, score };
    }
    return best && best.score >= 0.5 ? best.fact : null;
  }

  // ---------- Fontes públicas ----------

  async function currency(text) {
    const n = normalize(text);
    const pairs = [];
    if (/\bdolar\b/.test(n)) pairs.push(['USD-BRL', 'dólar']);
    if (/\beuro\b/.test(n)) pairs.push(['EUR-BRL', 'euro']);
    if (/\b(bitcoin|btc)\b/.test(n)) pairs.push(['BTC-BRL', 'bitcoin']);
    if (/\b(libra)\b/.test(n)) pairs.push(['GBP-BRL', 'libra']);
    if (!pairs.length) return null;
    const data = await getJson(`https://economia.awesomeapi.com.br/json/last/${pairs.map(([code]) => code).join(',')}`);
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
    const geo = await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=pt&countryCode=BR`);
    const place = geo.results?.[0];
    if (!place) return { text: `Não encontrei a cidade “${city}”.` };
    const forecast = await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=2`);
    const tomorrow = /\bamanha\b/.test(n) ? 1 : 0;
    const daily = forecast.daily;
    const label = tomorrow ? 'Amanhã' : 'Hoje';
    const condition = WEATHER_CODES[daily.weather_code[tomorrow]] ?? 'tempo variável';
    return {
      text: `${label} em ${place.name}: ${condition}, mínima de ${Math.round(daily.temperature_2m_min[tomorrow])} °C e máxima de ${Math.round(daily.temperature_2m_max[tomorrow])} °C, com ${daily.precipitation_probability_max[tomorrow]}% de chance de chuva.`,
      source: 'Open-Meteo',
    };
  }

  async function wikipedia(text) {
    const n = normalize(text);
    // Tira o "jeito de perguntar" e fica com o assunto.
    const subject = n
      .replace(/^(lucky )?(me )?(diga|fale|explique|pesquise|procure|busque|pesquisa|procura|busca)( sobre| o que e| quem e| quem foi)?\s*/, '')
      .replace(/^(o que (e|sao|significa)|quem (e|foi|sao|eram)|qual (e|foi) (o|a)|onde fica|quando foi|o que foi|me explica)\s+/, '')
      .replace(/^(o|a|os|as|um|uma)\s+/, '')
      .replace(/\b(na internet|no google|na wikipedia)\b/g, '')
      .trim();
    if (subject.split(' ').length > 8 || subject.length < 3) return null;
    const search = await getJson(`https://pt.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(subject)}&srlimit=1&format=json&origin=*`);
    const title = search.query?.search?.[0]?.title;
    if (!title) return null;
    const summary = await getJson(`https://pt.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`);
    if (!summary.extract || summary.type === 'disambiguation') return null;
    // Resposta curta (1 frase); o restante vai como detalhe, só na tela.
    const sentences = summary.extract.split(/(?<=[.!?])\s+(?=[A-ZÀ-Ú])/);
    let answer = sentences[0];
    if (answer.length > 220) answer = `${answer.slice(0, 217).replace(/\s+\S*$/, '')}…`;
    const details = sentences.slice(1, 3).join(' ');
    return { text: answer, details: details || undefined, source: `Wikipédia — ${summary.title}`, url: summary.content_urls?.desktop?.page };
  }

  const CITY_ALIASES = {
    bh: 'Belo Horizonte', sp: 'São Paulo', sampa: 'São Paulo', rj: 'Rio de Janeiro', rio: 'Rio de Janeiro',
    floripa: 'Florianópolis', poa: 'Porto Alegre', bsb: 'Brasília', df: 'Brasília', cwb: 'Curitiba',
    ssa: 'Salvador', rec: 'Recife', bel: 'Belém', sjc: 'São José dos Campos', bauru: 'Bauru',
  };

  async function geocode(name) {
    const alias = CITY_ALIASES[normalize(name).replace(/^(a|o)\s+/, '')];
    const query = encodeURIComponent((alias ?? name).trim());
    // Brasil e mundo; vence a cidade mais populosa (Lisboa = Portugal, não a homônima pequena).
    // Cidades brasileiras ganham peso para o caso de nomes iguais de porte parecido.
    const [brazil, world] = await Promise.all([
      getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${query}&count=5&language=pt&countryCode=BR`).catch(() => ({})),
      getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${query}&count=5&language=pt`).catch(() => ({})),
    ]);
    const candidates = [...(brazil.results ?? []), ...(world.results ?? [])];
    if (!candidates.length) return null;
    const weight = (place) => (place.population || 0) * (place.country_code === 'BR' ? 3 : 1);
    const place = candidates.sort((a, b) => weight(b) - weight(a))[0];
    return { name: place.name, region: place.admin1 || place.country || '', country: place.country || '', lat: place.latitude, lon: place.longitude };
  }

  /** Distância entre duas cidades: linha reta + rota de carro (OSRM/OpenStreetMap) com o trajeto para o mapa. */
  async function route(fromName, toName) {
    const [from, to] = await Promise.all([geocode(fromName), geocode(toName)]);
    if (!from || !to) return { text: `Não encontrei ${!from ? `“${fromName}”` : `“${toName}”`}. Confira o nome da cidade.` };
    const rad = (value) => (value * Math.PI) / 180;
    const straightKm = 6371 * 2 * Math.asin(Math.sqrt(Math.sin(rad(to.lat - from.lat) / 2) ** 2
      + Math.cos(rad(from.lat)) * Math.cos(rad(to.lat)) * Math.sin(rad(to.lon - from.lon) / 2) ** 2));
    let road = null;
    try {
      const data = await getJson(`https://router.project-osrm.org/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}?overview=simplified&geometries=geojson`);
      const best = data.routes?.[0];
      // Sem caminho por terra (ex.: outro continente) o roteador devolve um trecho sem sentido,
      // menor que a linha reta — nesse caso fica só a distância em linha reta.
      if (best && best.distance / 1000 >= straightKm * 0.95) {
        road = { km: best.distance / 1000, minutes: best.duration / 60, path: best.geometry.coordinates.map(([lon, lat]) => [lat, lon]) };
      }
    } catch { /* sem rota de carro: mostra só a linha reta */ }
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
      map: {
        from: { ...from },
        to: { ...to },
        path: road?.path ?? [[from.lat, from.lon], [to.lat, to.lon]],
        roadKm: road ? Math.round(road.km) : null,
        straightKm: Math.round(straightKm),
        minutes: road ? Math.round(road.minutes) : null,
      },
    };
  }

  return {
    route,
    /** Aprende um fato: "aprenda que X é Y" → pergunta "X", resposta "X é Y". */
    learn(question, answer) {
      const q = String(question).trim().slice(0, 200);
      const a = String(answer).trim().slice(0, 500);
      if (!q || !a) throw new Error('Fato vazio');
      const cityMatch = normalize(q) === 'minha cidade' ? a.replace(/^(minha cidade )?(e|é)\s+/i, '').trim() : '';
      if (cityMatch) memory.city = cityMatch;
      memory.facts = memory.facts.filter((fact) => similarity(fact.question, q) < 0.8);
      memory.facts.push({ question: q, answer: a, at: Date.now() });
      save();
      return { learned: true, total: memory.facts.length, city: memory.city };
    },
    forget(question) {
      const before = memory.facts.length;
      memory.facts = memory.facts.filter((fact) => similarity(fact.question, question) < 0.5);
      save();
      return { forgotten: before - memory.facts.length };
    },
    list() {
      return { facts: memory.facts, city: memory.city, prefs: memory.prefs ?? {} };
    },
    /** Temperatura prevista hora a hora para hoje, na cidade que você ensinou (Open-Meteo). */
    async hourly() {
      const city = memory.city;
      if (!city) return { city: '', points: [] };
      const geo = await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=pt&countryCode=BR`);
      const place = geo.results?.[0];
      if (!place) return { city, points: [] };
      const data = await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&hourly=temperature_2m&timezone=auto&forecast_days=1`);
      const points = (data.hourly?.time ?? []).map((time, i) => ({ hour: Number(String(time).slice(11, 13)), temp: data.hourly.temperature_2m[i] }));
      return { city: place.name, points };
    },
    /** Preferências de comportamento ditas por você (apelido, sem temperatura no cumprimento, respostas curtas…). */
    setPref(key, value) {
      const allowed = ['nickname', 'greetTemp', 'short', 'quietNight'];
      if (!allowed.includes(key)) throw new Error('Preferência desconhecida');
      memory.prefs = { ...(memory.prefs ?? {}) };
      if (value === null || value === undefined || value === '') delete memory.prefs[key];
      else memory.prefs[key] = key === 'nickname' ? String(value).trim().slice(0, 40) : value === true;
      save();
      return { prefs: memory.prefs };
    },
    /** Exclui UM fato (pelo momento em que foi aprendido). */
    remove(at) {
      const before = memory.facts.length;
      memory.facts = memory.facts.filter((fact) => fact.at !== Number(at));
      save();
      return { removed: before - memory.facts.length };
    },
    /** Edita UM fato (pergunta e resposta). */
    update(at, question, answer) {
      const q = String(question ?? '').trim().slice(0, 200);
      const a = String(answer ?? '').trim().slice(0, 500);
      if (!q || !a) throw new Error('Pergunta e resposta não podem ficar vazias');
      const fact = memory.facts.find((item) => item.at === Number(at));
      if (!fact) throw new Error('Fato não encontrado');
      fact.question = q;
      fact.answer = a;
      save();
      return { updated: true };
    },
    /** Responde: primeiro o que aprendeu, depois cotação, previsão e Wikipédia. */
    async ask(question, allowWeb = true) {
      const fact = recall(question);
      if (fact) return { text: fact.answer, source: 'aprendido' };
      if (!allowWeb) return null;
      for (const source of [currency, weather, wikipedia]) {
        try {
          const answer = await source(question);
          if (answer) return answer;
        } catch { /* fonte fora do ar: tenta a próxima */ }
      }
      return null;
    },
  };
}
