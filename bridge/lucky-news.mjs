// Notícias para a tela Aplicativos. Cada categoria junta portais brasileiros que mandam FOTO no
// próprio feed (g1, ge, CNN Brasil, BBC Brasil, Agência Brasil, Tecmundo, Olhar Digital) e completa com o
// Google Notícias (sem foto). Busca livre e "sua cidade" vêm do Google Notícias.
// O mesmo arquivo existe em cloud/src/news.mjs (servidor na nuvem) e bridge/lucky-news.mjs (ponte do PC).

const GOOGLE = 'https://news.google.com/rss';
const TAIL = 'hl=pt-BR&gl=BR&ceid=BR:pt-419';
export const NEWS_TOPICS = {
  destaques: '', brasil: 'NATION', mundo: 'WORLD', economia: 'BUSINESS', tecnologia: 'TECHNOLOGY',
  esportes: 'SPORTS', entretenimento: 'ENTERTAINMENT', ciencia: 'SCIENCE', saude: 'HEALTH',
};

const CNN = 'https://www.cnnbrasil.com.br/feed/';
/** Portais com foto, por categoria: [nome, feed, só endereços com este trecho (opcional)] */
const EST = (s) => `https://www.estadao.com.br/arc/outboundfeeds/feeds/rss/sections/${s}/`;
const CB = (s) => `https://www.correiobraziliense.com.br/${s}/rss.xml`;
const FEEDS = {
  destaques: [['g1', 'https://g1.globo.com/rss/g1/'], ['CNN Brasil', CNN], ['Metrópoles', 'https://www.metropoles.com/feed'], ['Estadão', EST('brasil')], ['BBC Brasil', 'https://feeds.bbci.co.uk/portuguese/rss.xml'], ['UOL', 'https://rss.uol.com.br/feed/entretenimento.xml'], ['ge', 'https://ge.globo.com/rss/ge/'], ['Tecmundo', 'https://rss.tecmundo.com.br/feed']],
  brasil: [['g1', 'https://g1.globo.com/rss/g1/brasil/'], ['Metrópoles', 'https://www.metropoles.com/feed'], ['Estadão', EST('brasil')], ['Estadão', EST('politica')], ['Correio Braziliense', CB('brasil')], ['CNN Brasil', CNN, '/(nacional|politica)/']],
  mundo: [['BBC Brasil', 'https://feeds.bbci.co.uk/portuguese/rss.xml'], ['CNN Brasil', CNN, '/internacional/'], ['Estadão', EST('internacional')], ['Correio Braziliense', CB('mundo')]],
  economia: [['g1', 'https://g1.globo.com/rss/g1/economia/'], ['CNN Brasil', CNN, '/economia/'], ['Estadão', EST('economia')], ['Correio Braziliense', CB('economia')]],
  tecnologia: [['Tecmundo', 'https://rss.tecmundo.com.br/feed'], ['Olhar Digital', 'https://olhardigital.com.br/feed/'], ['Canaltech', 'https://canaltech.com.br/rss/'], ['Tecnoblog', 'https://tecnoblog.net/feed/'], ['Estadão', EST('link')], ['Correio Braziliense', CB('tecnologia')]],
  esportes: [['ge', 'https://ge.globo.com/rss/ge/'], ['CNN Brasil', CNN, '/esportes/'], ['Estadão', EST('esportes')]],
  entretenimento: [['UOL', 'https://rss.uol.com.br/feed/entretenimento.xml'], ['Metrópoles', 'https://www.metropoles.com/entretenimento/feed'], ['Estadão', EST('cultura')], ['CNN Brasil', CNN, '/(pop|comportamento)/'], ['Correio Braziliense', CB('diversao-e-arte')]],
  ciencia: [['Superinteressante', 'https://super.abril.com.br/feed/'], ['g1', 'https://g1.globo.com/rss/g1/ciencia-e-saude/'], ['Olhar Digital', 'https://olhardigital.com.br/feed/'], ['Correio Braziliense', CB('ciencia-e-saude')]],
  saude: [['g1', 'https://g1.globo.com/rss/g1/ciencia-e-saude/'], ['Estadão', EST('saude')], ['Metrópoles', 'https://www.metropoles.com/saude/feed'], ['Correio Braziliense', CB('ciencia-e-saude')], ['CNN Brasil', CNN, '/saude/']],
};

const decode = (s) => String(s ?? '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
  .replace(/&amp;/g, '&')
  .trim();
const tag = (xml, name) => { const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(xml); return m ? decode(m[1]) : ''; };
const strip = (s) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const key = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim().slice(0, 48);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';

async function getText(url, ms = 8000) {
  const response = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/rss+xml,application/xml,text/xml,*/*' }, redirect: 'follow', signal: AbortSignal.timeout(ms) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  // acentos: lê no charset do feed (a UOL usa ISO-8859-1)
  const bytes = new Uint8Array(await response.arrayBuffer());
  const head = new TextDecoder('latin1').decode(bytes.slice(0, 300));
  const charset = (/charset=([\w-]+)/i.exec(response.headers.get('content-type') || '')?.[1] || /encoding="([\w-]+)"/i.exec(head)?.[1] || 'utf-8').toLowerCase();
  try { return new TextDecoder(charset).decode(bytes); } catch { return new TextDecoder('utf-8').decode(bytes); }
}

/** foto do item: media:content / media:thumbnail / enclosure / primeira <img> do texto */
function photoOf(item) {
  const raw = item + decode(tag(item, 'description')) + decode(tag(item, 'content:encoded'));
  const url = /<media:content[^>]*url="([^"]+)"[^>]*(?:medium="image"|type="image)/i.exec(item)?.[1]
    || /<media:content[^>]*url="([^"]+\.(?:jpe?g|png|webp)[^"]*)"/i.exec(item)?.[1]
    || /<media:thumbnail[^>]*url="([^"]+)"/i.exec(item)?.[1]
    || /<enclosure[^>]*url="([^"]+)"[^>]*type="image/i.exec(item)?.[1]
    || /<enclosure[^>]*type="image[^"]*"[^>]*url="([^"]+)"/i.exec(item)?.[1]
    || /<media:content[^>]*url="([^"]+)"/i.exec(item)?.[1]
    || /<img[^>]+src=["']([^"']+)["']/i.exec(raw)?.[1] || '';
  // miniaturas → versão grande (UOL 142x100, CNN ?w=200)
  const clean = decode(url).replace(/_v2_\d+x\d+(\.\w+)$/, '_v2_750x421$1').replace(/([?&])w=\d{2,3}\b/, '$1w=800');
  // logo do portal, .svg ou pixel de contagem não é foto
  if (/logo|\.svg(\?|$)|pixel|ebc\.png|spacer|blank\.gif/i.test(clean)) return '';
  return /^https?:\/\//.test(clean) ? clean.replace(/^http:\/\//, 'https://') : '';
}

/** Cada feed fica guardado 5 min e é dividido entre as categorias (a CNN serve Destaques, Brasil, Mundo…). */
const feedCache = new Map();
function cachedText(url, ms) {
  const hit = feedCache.get(url);
  if (hit && Date.now() - hit.at < 5 * 60000) return hit.job;
  const job = getText(url, ms);
  feedCache.set(url, { at: Date.now(), job });
  job.catch(() => feedCache.delete(url));
  if (feedCache.size > 80) feedCache.delete(feedCache.keys().next().value);
  return job;
}

/** Feed de um portal → notícias com foto (portal lento: no máximo 3,5 s). */
async function portal(source, url, only) {
  try {
    const xml = await cachedText(url, 3500);
    return [...xml.matchAll(/<item[\s>]([\s\S]*?)<\/item>/g)].slice(0, 40).map(([, item]) => ({
      title: strip(tag(item, 'title')),
      source,
      link: tag(item, 'link') || tag(item, 'guid'),
      at: when(tag(item, 'pubDate') || tag(item, 'dc:date')),
      image: photoOf(item),
      section: '',
      summary: strip(decode(tag(item, 'description'))).slice(0, 220),
      related: [],
    })).filter((n) => n.title && n.link && n.image && !/ao vivo - globoesporte/i.test(n.title) && (!only || new RegExp(only).test(n.link)));
  } catch { return []; }
}

/** Bing Notícias (busca, ex.: "Arcos MG") — só as que têm miniatura. */
async function bing(q) {
  try {
    const xml = await getText(`https://www.bing.com/news/search?q=${encodeURIComponent(q)}&format=rss&setlang=pt-BR&cc=BR&mkt=pt-BR`, 7000);
    return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, item]) => {
      const raw = tag(item, 'link');
      let link = raw;
      try { link = new URL(raw).searchParams.get('url') || raw; } catch { /* mantém */ }
      const image = tag(item, 'News:Image');
      return {
        title: strip(tag(item, 'title')), source: tag(item, 'News:Source') || 'Bing', link, at: when(tag(item, 'pubDate')),
        image: image ? `${image.replace(/^http:\/\//, 'https://')}&w=640&h=360&c=7` : '', summary: strip(tag(item, 'description')).slice(0, 220), related: [],
      };
    }).filter((n) => n.title && n.image);
  } catch { return []; }
}

/** Google Notícias (manchetes, categoria ou busca) — sem foto. */
async function google({ topic, q }) {
  const code = NEWS_TOPICS[topic] ?? '';
  const url = q ? `${GOOGLE}/search?q=${encodeURIComponent(q)}&${TAIL}` : code ? `${GOOGLE}/headlines/section/topic/${code}?${TAIL}` : `${GOOGLE}?${TAIL}`;
  const xml = await cachedText(url, 4000);
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 30).map(([, item]) => {
    const source = tag(item, 'source');
    let title = tag(item, 'title');
    if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -(source.length + 3));
    const related = [...decode(tag(item, 'description')).matchAll(/<a [^>]*>([\s\S]*?)<\/a>(?:&nbsp;|\s)*<font[^>]*>([\s\S]*?)<\/font>/g)]
      .slice(1, 4).map(([, t, s]) => ({ title: decode(t.replace(/<[^>]+>/g, '')), source: decode(s.replace(/<[^>]+>/g, '')) }));
    return { title, source, link: tag(item, 'link'), at: Date.parse(tag(item, 'pubDate')) || null, image: '', summary: '', related };
  }).filter((n) => n.title);
}

const PT_MONTHS = { jan: 'Jan', fev: 'Feb', mar: 'Mar', abr: 'Apr', mai: 'May', jun: 'Jun', jul: 'Jul', ago: 'Aug', set: 'Sep', out: 'Oct', nov: 'Nov', dez: 'Dec' };
function when(text) {
  const direct = Date.parse(text);
  if (!Number.isNaN(direct)) return direct;
  // "Sáb, 05 Dez 2026 17:00:00 -0300" → "05 Dec 2026 17:00:00 -0300"
  const fixed = String(text).replace(/^[^,]*,\s*/, '').replace(/\b(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)\w*/i, (m) => PT_MONTHS[m.slice(0, 3).toLowerCase()] ?? m);
  return Date.parse(fixed) || null;
}


// ---------- Editoria (aparece em cima do título): tirada do endereço da matéria ----------
const SECTIONS = {
  economia: 'Economia', negocios: 'Economia', financas: 'Economia', agro: 'Agro', agronegocios: 'Agro',
  politica: 'Política', eleicoes: 'Eleições', brasil: 'Brasil', nacional: 'Brasil', geral: 'Brasil', justica: 'Justiça',
  mundo: 'Mundo', internacional: 'Mundo', saude: 'Saúde', 'ciencia-e-saude': 'Ciência', ciencia: 'Ciência', educacao: 'Educação',
  tecnologia: 'Tecnologia', tec: 'Tecnologia', games: 'Games', carros: 'Carros', 'meio-ambiente': 'Meio ambiente', natureza: 'Meio ambiente',
  'pop-arte': 'Entretenimento', pop: 'Entretenimento', entretenimento: 'Entretenimento', comportamento: 'Comportamento', cultura: 'Cultura',
  esportes: 'Esportes', esporte: 'Esportes', futebol: 'Futebol', formula1: 'Fórmula 1', 'formula-1': 'Fórmula 1', motor: 'Automobilismo',
  volei: 'Vôlei', basquete: 'Basquete', tenis: 'Tênis', combate: 'Combate', 'futebol-internacional': 'Futebol internacional',
};
const UFS = { ac: 'Acre', al: 'Alagoas', ap: 'Amapá', am: 'Amazonas', ba: 'Bahia', ce: 'Ceará', df: 'Distrito Federal', es: 'Espírito Santo', go: 'Goiás', ma: 'Maranhão', mt: 'Mato Grosso', ms: 'Mato Grosso do Sul', mg: 'Minas Gerais', pa: 'Pará', pb: 'Paraíba', pr: 'Paraná', pe: 'Pernambuco', pi: 'Piauí', rj: 'Rio de Janeiro', rn: 'Rio Grande do Norte', rs: 'Rio Grande do Sul', ro: 'Rondônia', rr: 'Roraima', sc: 'Santa Catarina', sp: 'São Paulo', se: 'Sergipe', to: 'Tocantins' };
const BY_SOURCE = { 'BBC Brasil': 'Mundo', Tecmundo: 'Tecnologia', 'Olhar Digital': 'Tecnologia', UOL: 'Entretenimento', ge: 'Esportes' };

function sectionOf(link, source) {
  let parts = [];
  try { parts = new URL(link).pathname.split('/').filter(Boolean).map((p) => p.toLowerCase()); } catch { /* sem endereço */ }
  // editoria primeiro (ge: /sp/campinas/futebol → Futebol); o estado só quando não houver outra
  const found = parts.slice(0, 4).find((p) => SECTIONS[p]);
  if (found) return SECTIONS[found];
  // ge é sempre esporte (o estado no endereço não vira editoria)
  if (source === 'ge') return 'Esportes';
  const uf = parts.slice(0, 2).find((p) => UFS[p]);
  if (uf && parts.length > 2) return UFS[uf];
  return BY_SOURCE[source] || '';
}

/**
 * A notícia é mesmo da cidade? Cita a cidade E o estado (sigla ou nome), ou vem de um portal da
 * própria cidade ("Portal Arcos"). Evita "Arcos de Valdevez" (Portugal) e "arcos iluminados" de Canela.
 */
function fromPlace(n, city, uf) {
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const text = norm(`${n.title} ${n.summary || ''}`);
  const c = norm(city);
  const cityRe = new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b(?! de| do| da)`);
  if (norm(n.source).includes(c)) return true;
  if (!cityRe.test(text)) return false;
  const state = norm(UFS[uf.toLowerCase()] || '');
  return new RegExp(`\\b${uf.toLowerCase()}\\b`).test(text) || (!!state && text.includes(state)) || /\bmg-\d+|\bbr-\d+/.test(text);
}

/** editoria → segmento (aba): 'Basquete' → esportes, 'Minas Gerais' → brasil… ('' = não sabe) */
function segmentOf(section) {
  const s = String(section || '').toLowerCase();
  if (!s) return '';
  if (/futebol|basquete|v[oô]lei|t[eê]nis|f[oó]rmula|automobilismo|combate|esporte/.test(s)) return 'esportes';
  if (/economia|agro|carros/.test(s)) return 'economia';
  if (/tecnologia|games/.test(s)) return 'tecnologia';
  if (/mundo/.test(s)) return 'mundo';
  if (/entretenimento|cultura|comportamento/.test(s)) return 'entretenimento';
  if (/ci[eê]ncia|meio ambiente|educa/.test(s)) return 'ciencia';
  if (/sa[uú]de/.test(s)) return 'saude';
  return 'brasil';
}

/** Intercala as fontes (uma de cada portal por vez), cada uma da mais nova para a mais antiga. */
function mixSources(list) {
  const groups = new Map();
  for (const n of list) { if (!groups.has(n.source)) groups.set(n.source, []); groups.get(n.source).push(n); }
  const queues = [...groups.values()].map((g) => g.sort((a, b) => (b.at ?? 0) - (a.at ?? 0)));
  // quem tem a notícia mais nova começa
  queues.sort((a, b) => (b[0]?.at ?? 0) - (a[0]?.at ?? 0));
  const out = [];
  while (queues.some((q) => q.length)) for (const q of queues) if (q.length) out.push(q.shift());
  return out;
}

const cache = new Map();
const building = new Map();

/**
 * { topic } ou { q } → notícias: com foto primeiro (mais novas), depois as sem foto.
 * Rápido: o que já foi montado volta na hora (até 1 h) e é atualizado por trás quando passa de 3 min.
 */
export async function fetchNews({ topic = 'destaques', q = '', fresh = false } = {}) {
  const query = String(q).trim().slice(0, 80);
  const id = query ? `q:${query.toLowerCase()}` : `t:${topic}`;
  const hit = cache.get(id);
  const age = hit ? Date.now() - hit.at : Infinity;
  if (hit && !fresh && age < 3 * 60000) return hit.value;
  const job = building.get(id) ?? build(id, topic, query).finally(() => building.delete(id));
  building.set(id, job);
  if (hit && !fresh && age < 60 * 60000) { job.catch(() => undefined); return hit.value; }
  return job;
}

/** Deixa todas as categorias prontas (ao ligar e a cada 4 min): abrir a tela fica instantâneo. */
export function startNewsWarmer() {
  const warm = () => { for (const topic of Object.keys(FEEDS)) fetchNews({ topic, fresh: true }).catch(() => undefined); };
  warm();
  return setInterval(warm, 4 * 60000);
}

async function build(id, topic, query) {
  const feeds = query ? [] : FEEDS[topic] ?? [];
  // cidade + estado ("Arcos MG"): busca "Arcos" junto com o estado e só aceita o que for de lá
  const place = /^(.+?)\s+([A-Z]{2})$/.exec(query);
  const searchFor = place ? `"${place[1]}" ${place[2]}` : query;
  const [found, plain] = await Promise.all([
    // busca/cidade: o Bing Notícias manda miniatura em parte das matérias locais
    query ? bing(place ? `${place[1]} ${UFS[place[2].toLowerCase()] ?? place[2]}` : query) : Promise.all(feeds.map(([name, url, only]) => portal(name, url, only))).then((lists) => lists.flat()),
    google({ topic, q: searchFor }).catch(() => []),
  ]);
  const photos = place ? found.filter((n) => fromPlace(n, place[1], place[2])) : found;
  if (!photos.length && !plain.length) throw new Error('Notícias indisponíveis agora.');
  // sem repetir a mesma matéria: títulos parecidos (mesmo assunto em portais diferentes) contam como iguais
  const kept = [];
  const STOP = new Set(['para', 'apos', 'como', 'mais', 'sobre', 'pela', 'pelo', 'diz', 'com', 'que', 'dos', 'das', 'uma', 'seu', 'sua', 'nao', 'ser', 'tem', 'sao', 'brasil', 'governo', 'veja']);
  // raiz da palavra (5 letras: "feridos" = "feridas"); números contam ("23 feridos")
  const full = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  const roots = (title) => new Set(full(title).split(' ').filter((w) => (/^\d+$/.test(w) || w.length >= 4) && !STOP.has(w)).map((w) => w.slice(0, 5)));
  const unique = (n) => {
    const words = roots(n.title);
    const same = kept.some((k) => { let common = 0; for (const w of words) if (k.has(w)) common++; return common >= 3 || (common >= 2 && common >= Math.min(words.size, k.size) * 0.5); });
    if (same) return false;
    kept.push(words);
    return true;
  };
  // cada aba só com o seu segmento (o feed geral de alguns portais mistura Mundo, Esportes…)
  const label = { brasil: 'Brasil', mundo: 'Mundo', economia: 'Economia', tecnologia: 'Tecnologia', esportes: 'Esportes', entretenimento: 'Entretenimento', ciencia: 'Ciência', saude: 'Saúde' };
  const near = { ciencia: ['saude'], saude: ['ciencia'] };
  const fits = (n) => {
    if (query || topic === 'destaques' || !label[topic]) return n;
    const seg = segmentOf(n.section);
    // sem editoria no endereço: ganha a da aba aberta
    if (!seg) return { ...n, section: label[topic] };
    if (seg === topic) return n;
    // Ciência e Saúde vêm do mesmo feed: entra com a etiqueta da aba aberta
    if (near[topic]?.includes(seg)) return { ...n, section: label[topic] };
    return null;
  };
  const byDate = (a, b) => (b.at ?? 0) - (a.at ?? 0);
  const tagged = (list) => list.map((n) => fits({ ...n, section: sectionOf(n.link, n.source) })).filter(Boolean);
  // últimas 36 h, uma de cada portal por vez; se forem poucas (ex.: Saúde), até 7 dias
  const within = (h) => tagged(photos).filter((n) => !n.at || Date.now() - n.at < h * 3600000);
  const recent = within(36).length >= 24 ? within(36) : within(7 * 24);
  const withPhoto = mixSources(recent).filter(unique).slice(0, 30);
  const noPhoto = tagged(plain).sort(byDate).filter(unique).slice(0, 20);
  const value = { topic: query ? 'busca' : topic, q: query, items: [...withPhoto, ...noPhoto], at: Date.now() };
  cache.set(id, { at: Date.now(), value });
  if (cache.size > 40) cache.delete(cache.keys().next().value);
  return value;
}
