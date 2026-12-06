import { parseMusic } from './lucky-music';

/** Frases reais que o LUCKY já entendeu errado: cada uma tem que ir para o lugar certo. */
describe('parseMusic', () => {
  const cases: Array<[string, object]> = [
    ['Tocar YouTube.', { kind: 'control', action: 'play', source: 'youtube' }],
    ['coloca um vídeo', { kind: 'control', action: 'play', source: 'youtube' }],
    ['continua o vídeo', { kind: 'control', action: 'play', source: 'youtube' }],
    ['volta o vídeo', { kind: 'control', action: 'previous', source: 'youtube' }],
    ['para o vídeo', { kind: 'control', action: 'pause', source: 'youtube' }],
    ['quero ver vídeo de receita de bolo', { kind: 'youtube', query: 'receita de bolo' }],
    ['pesquisa no youtube gol do flamengo', { kind: 'youtube', query: 'gol do flamengo' }],
    ['toca no youtube Henrique e Juliano', { kind: 'youtube', query: 'henrique e juliano' }],
    ['toca rádio', { kind: 'control', action: 'play', source: 'radio' }],
    ['liga o rádio', { kind: 'control', action: 'play', source: 'radio' }],
    ['desliga o rádio', { kind: 'control', action: 'pause', source: 'radio' }],
    ['toca a rádio itatiaia', { kind: 'radio', query: 'itatiaia' }],
    ['toca spotify', { kind: 'control', action: 'play', source: 'spotify' }],
    ['toca Henrique e Juliano', { kind: 'play', query: 'henrique e juliano' }],
    ['parar', { kind: 'control', action: 'pause' }],
    ['esconde o player', { kind: 'dock', show: false }],
    ['mostra o player', { kind: 'dock', show: true }],
    ['em que cidade estou', { kind: 'where' }],
    ['volta para o início', { kind: 'screen', screen: 'inicio' }],
    ['abre o youtube', { kind: 'screen', screen: 'apps', tab: 'youtube' }],
    ['Lucky, abrir mapas', { kind: 'screen', screen: 'apps', tab: 'mapas' }],
    ['rota para o shopping', { kind: 'route', to: 'shopping', mode: 'd' }],
    ['Lucky, quais as principais notícias?', { kind: 'news', topic: 'destaques' }],
    ['me fala as notícias de esporte', { kind: 'news', topic: 'esportes' }],
    ['abre as notícias', { kind: 'screen', screen: 'apps', tab: 'noticias' }],
    ['abre o clima', { kind: 'screen', screen: 'apps', tab: 'clima' }],
  ];
  for (const [phrase, expected] of cases) {
    it(phrase, () => expect(parseMusic(phrase, true)).toEqual(expected));
  }

  it('"para" sozinho continua sendo cancelar (não é música)', () => expect(parseMusic('para', true)).toBeNull());
});
