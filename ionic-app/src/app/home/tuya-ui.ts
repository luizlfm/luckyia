/**
 * Mostra os aparelhos do Smart Life como no app: tipo, ícone e os controles certos
 * (teclas do interruptor, brilho da lâmpada, cortina, consumo da tomada, sensores…),
 * a partir da categoria Tuya e dos estados ("status") que a conta devolve.
 */

export interface TuyaStatusItem { code: string; value: unknown }

export interface TuyaView {
  type: string;
  icon: string;
  /** Teclas/saídas liga-desliga (interruptor de 1 a 6 teclas, régua, tomada dupla…). */
  switches: Array<{ code: string; label: string; on: boolean; timer?: string }>;
  /** Brilho (lâmpada/fita): código, faixa e valor atual. */
  brightness?: { code: string; min: number; max: number; value: number };
  /** Cortina/persiana: abrir/parar/fechar e posição. */
  curtain?: { code: string; position?: number };
  /** Leituras: consumo, temperatura, umidade, porta, movimento, bateria… */
  readings: Array<{ label: string; value: string; tone?: 'ok' | 'warn' }>;
}

const CATEGORIES: Record<string, { type: string; icon: string }> = {
  cz: { type: 'Tomada', icon: 'flash-outline' },
  pc: { type: 'Régua / filtro de linha', icon: 'flash-outline' },
  kg: { type: 'Interruptor', icon: 'toggle-outline' },
  tdq: { type: 'Interruptor / disjuntor', icon: 'toggle-outline' },
  tgkg: { type: 'Interruptor dimmer', icon: 'sunny-outline' },
  tgq: { type: 'Dimmer', icon: 'sunny-outline' },
  dj: { type: 'Lâmpada', icon: 'bulb-outline' },
  xdd: { type: 'Luz de teto', icon: 'bulb-outline' },
  fwd: { type: 'Luz ambiente', icon: 'bulb-outline' },
  dd: { type: 'Fita de LED', icon: 'color-wand-outline' },
  dc: { type: 'Cordão de luz', icon: 'sparkles-outline' },
  gyd: { type: 'Luz com sensor', icon: 'bulb-outline' },
  cl: { type: 'Cortina', icon: 'reorder-four-outline' },
  clkg: { type: 'Interruptor de cortina', icon: 'reorder-four-outline' },
  ckmkzq: { type: 'Portão', icon: 'car-outline' },
  fs: { type: 'Ventilador', icon: 'sync-outline' },
  kt: { type: 'Ar-condicionado', icon: 'snow-outline' },
  wk: { type: 'Termostato', icon: 'thermometer-outline' },
  qn: { type: 'Aquecedor', icon: 'flame-outline' },
  jsq: { type: 'Umidificador', icon: 'water-outline' },
  cs: { type: 'Desumidificador', icon: 'water-outline' },
  kj: { type: 'Purificador de ar', icon: 'leaf-outline' },
  mcs: { type: 'Sensor de porta/janela', icon: 'log-in-outline' },
  pir: { type: 'Sensor de movimento', icon: 'walk-outline' },
  hps: { type: 'Sensor de presença', icon: 'person-outline' },
  wsdcg: { type: 'Sensor de temperatura e umidade', icon: 'thermometer-outline' },
  ywbj: { type: 'Detector de fumaça', icon: 'flame-outline' },
  rqbj: { type: 'Detector de gás', icon: 'warning-outline' },
  sj: { type: 'Sensor de vazamento', icon: 'water-outline' },
  sos: { type: 'Botão de pânico', icon: 'alert-circle-outline' },
  wxkg: { type: 'Botão sem fio', icon: 'radio-button-on-outline' },
  sp: { type: 'Câmera', icon: 'videocam-outline' },
  ms: { type: 'Fechadura', icon: 'lock-closed-outline' },
  mal: { type: 'Alarme', icon: 'shield-outline' },
  sgbj: { type: 'Sirene', icon: 'megaphone-outline' },
  wnykq: { type: 'Controle infravermelho', icon: 'radio-outline' },
  hjkq: { type: 'Controle infravermelho', icon: 'radio-outline' },
  wg2: { type: 'Gateway', icon: 'git-network-outline' },
  wfcon: { type: 'Gateway', icon: 'git-network-outline' },
  sd: { type: 'Robô aspirador', icon: 'disc-outline' },
  cwwsq: { type: 'Alimentador de pet', icon: 'paw-outline' },
  bh: { type: 'Chaleira', icon: 'cafe-outline' },
  rs: { type: 'Aquecedor de água', icon: 'flame-outline' },
  znrb: { type: 'Bomba de calor', icon: 'thermometer-outline' },
};

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

export function describeTuya(category: string, status: TuyaStatusItem[] = [], fallbackOn: boolean | null = null, names: Record<string, string> = {}): TuyaView {
  const info = CATEGORIES[category] ?? { type: 'Aparelho Smart Life', icon: 'cube-outline' };
  const get = (code: string) => status.find((item) => item.code === code)?.value;
  const view: TuyaView = { type: info.type, icon: info.icon, switches: [], readings: [] };

  // Teclas / saídas: switch_1..switch_8, switch, switch_led (luz), switch_usb1…
  const switchCodes = status.filter((item) => typeof item.value === 'boolean' && /^(switch(_\d+)?|switch_led(_\d+)?|switch_usb\d*|light)$/.test(item.code)).map((item) => item.code);
  const numbered = switchCodes.filter((code) => /^switch_\d+$/.test(code)).sort((a, b) => Number(a.split('_')[1]) - Number(b.split('_')[1]));
  const others = switchCodes.filter((code) => !/^switch_\d+$/.test(code));
  const multi = numbered.length > 1;
  for (const code of [...numbered, ...others]) {
    const n = code.match(/^switch_(\d+)$/)?.[1];
    const label = code.startsWith('switch_usb') ? `USB ${code.replace('switch_usb', '') || ''}`.trim()
      : code.startsWith('switch_led') ? 'Luz'
        : n ? (multi ? `Tecla ${n}` : 'Ligar') : 'Ligar';
    const timer = n && status.some((item) => item.code === `countdown_${n}`) ? `countdown_${n}` : !n && status.some((item) => item.code === 'countdown') ? 'countdown' : undefined;
    view.switches.push({ code, label: names[code] || label, on: get(code) === true, timer });
  }
  if (!view.switches.length && fallbackOn !== null) view.switches.push({ code: '', label: 'Ligar', on: fallbackOn });
  if (multi && /^(kg|tdq|cz|pc)$/.test(category)) view.type = `${info.type} ${numbered.length} ${category === 'kg' || category === 'tdq' ? 'teclas' : 'saídas'}`;

  // Brilho
  const brightCode = ['bright_value_v2', 'bright_value', 'bright_value_1'].find((code) => num(get(code)) !== null);
  if (brightCode) {
    const v2 = brightCode === 'bright_value_v2';
    view.brightness = { code: brightCode, min: v2 ? 10 : 25, max: v2 ? 1000 : 255, value: num(get(brightCode)) ?? 0 };
  }

  // Cortina
  if (/^(cl|clkg|ckmkzq)$/.test(category) || get('control') !== undefined) {
    const position = num(get('percent_state')) ?? num(get('percent_control')) ?? undefined;
    view.curtain = { code: status.some((item) => item.code === 'control') ? 'control' : 'control_1', position };
  }

  // Leituras
  const power = num(get('cur_power'));
  if (power !== null) view.readings.push({ label: 'Consumo', value: `${(power / 10).toFixed(1).replace('.', ',')} W` });
  const voltage = num(get('cur_voltage'));
  if (voltage !== null) view.readings.push({ label: 'Tensão', value: `${Math.round(voltage / 10)} V` });
  const temp = num(get('va_temperature')) ?? num(get('temp_current'));
  if (temp !== null) view.readings.push({ label: 'Temperatura', value: `${(temp > 100 ? temp / 10 : temp).toFixed(1).replace('.', ',')} °C` });
  const hum = num(get('va_humidity')) ?? num(get('humidity_value'));
  if (hum !== null) view.readings.push({ label: 'Umidade', value: `${hum > 100 ? Math.round(hum / 10) : hum}%` });
  const door = get('doorcontact_state');
  if (typeof door === 'boolean') view.readings.push({ label: 'Porta', value: door ? 'aberta' : 'fechada', tone: door ? 'warn' : 'ok' });
  const pir = get('pir') ?? get('presence_state');
  if (pir !== undefined) view.readings.push({ label: 'Movimento', value: pir === 'pir' || pir === 'presence' || pir === true ? 'detectado' : 'nenhum', tone: pir === 'pir' || pir === 'presence' ? 'warn' : undefined });
  const smoke = get('smoke_sensor_status') ?? get('gas_sensor_status') ?? get('watersensor_state');
  if (typeof smoke === 'string') view.readings.push({ label: 'Alarme', value: smoke === 'alarm' ? 'ALARME' : 'normal', tone: smoke === 'alarm' ? 'warn' : 'ok' });
  const battery = num(get('battery_percentage')) ?? num(get('va_battery'));
  if (battery !== null) view.readings.push({ label: 'Bateria', value: `${battery}%`, tone: battery < 20 ? 'warn' : undefined });
  const fanSpeed = get('fan_speed_percent') ?? get('fan_speed');
  if (fanSpeed !== undefined) view.readings.push({ label: 'Velocidade', value: String(fanSpeed) });
  const setTemp = num(get('temp_set'));
  if (setTemp !== null) view.readings.push({ label: 'Ajuste', value: `${setTemp > 100 ? setTemp / 10 : setTemp} °C` });
  return view;
}
