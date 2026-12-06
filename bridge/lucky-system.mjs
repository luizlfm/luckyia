// Informações do sistema para a tela Configurações: PC, rede/Wi-Fi, internet
// e os aparelhos (PC, celular, tablet) que estão usando o LUCKY agora.
import { execFile, spawn } from 'node:child_process';
import os from 'node:os';
import { connect as tcpConnect } from 'node:net';
import { fileURLToPath } from 'node:url';

function run(file, args, timeout = 6000) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, windowsHide: true, encoding: 'utf8' }, (error, stdout) => resolve(error ? '' : String(stdout)));
  });
}

/** Lê "Campo : valor" do netsh (em português ou inglês). */
function field(text, ...names) {
  for (const name of names) {
    const match = new RegExp(`^\\s*${name}\\s*:\\s*(.+)$`, 'im').exec(text);
    if (match) return match[1].trim();
  }
  return '';
}

export function deviceFromAgent(agent = '') {
  const ua = String(agent);
  const kind = /iPad|Tablet|SM-T|Tab\b/i.test(ua) ? 'tablet'
    : /Android|iPhone|Mobile/i.test(ua) ? 'celular'
      : /Windows|Macintosh|Linux|CrOS/i.test(ua) ? 'computador' : 'outro';
  const system = /Windows/i.test(ua) ? 'Windows' : /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iOS/i.test(ua) ? 'iPhone/iPad'
    : /Macintosh/i.test(ua) ? 'Mac' : /CrOS/i.test(ua) ? 'Chromebook' : /Linux/i.test(ua) ? 'Linux' : '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /SamsungBrowser/.test(ua) ? 'Samsung Internet'
    : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : /Capacitor|wv\)/.test(ua) ? 'App LUCKY' : '';
  const model = /Android [\d.]+; ([^;)]+)/.exec(ua)?.[1]?.replace(/ Build.*$/, '').trim() || '';
  return { kind, system, browser, model: model && model !== 'K' ? model : '' };
}

/** Tempos da CPU (total e ocioso) por núcleo, para calcular o uso entre duas leituras. */
function cpuTimes() {
  return os.cpus().map((c) => {
    const t = c.times;
    return { idle: t.idle, total: t.user + t.nice + t.sys + t.idle + t.irq };
  });
}

// Uma chamada ao PowerShell traz discos, programas que mais usam memória, bateria e bytes de rede.
// Janelas como na barra de tarefas: código C# compilado uma vez numa DLL temporária (versão no nome).
const JANELAS_CS = fileURLToPath(new URL('./lucky-janelas.cs', import.meta.url));
const ICON_PS1 = fileURLToPath(new URL('./lucky-icone.ps1', import.meta.url));
const PC_SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue'",
  '[Console]::OutputEncoding=[Text.Encoding]::UTF8',
  "$d=@(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { [pscustomobject]@{id=$_.DeviceID;name=$_.VolumeName;size=[double]$_.Size;free=[double]$_.FreeSpace} })",
  // todos os programas: memória e tempo de CPU acumulado (o uso de CPU sai da diferença entre leituras)
  "$p=@(Get-Process | Group-Object ProcessName | ForEach-Object { [pscustomobject]@{name=$_.Name;mem=[double](($_.Group | Measure-Object WorkingSet64 -Sum).Sum);cpu=[double](($_.Group | Measure-Object CPU -Sum).Sum);count=$_.Count} })",
  // janelas abertas agora (como na barra de tarefas): processo, título, memória e quando abriu
  "$dll=Join-Path $env:TEMP 'lucky-janelas-v1.dll'",
  `if (-not (Test-Path $dll)) { Add-Type -Path '${JANELAS_CS.replace(/'/g, "''")}' -OutputAssembly $dll -OutputType Library }`,
  'Add-Type -Path $dll',
  '$byId=@{}; Get-Process | ForEach-Object { $byId[$_.Id]=$_ }',
  "$w=@([LuckyJanelas]::Listar() | ForEach-Object { $i,$t=$_ -split \"`t\",2; $q=$byId[[int]$i]; if ($q) { [pscustomobject]@{name=$q.ProcessName;title=$t;mem=[double]$q.WorkingSet64;start=$(try { [double]([DateTimeOffset]$q.StartTime).ToUnixTimeMilliseconds() } catch { 0 })} } })",
  // uso da GPU: soma dos motores 3D (contador do Windows, sem administrador)
  "$g=[double]((Get-Counter '\\GPU Engine(*engtype_3D)\\Utilization Percentage' -ErrorAction SilentlyContinue).CounterSamples | Measure-Object CookedValue -Sum).Sum",
  "$b=Get-CimInstance Win32_Battery | Select-Object -First 1",
  "$n=@(Get-NetAdapterStatistics)",
  "[pscustomobject]@{disks=$d;procs=$p;windows=$w;gpu=$g;battery=if($b){[pscustomobject]@{pct=[int]$b.EstimatedChargeRemaining;status=[int]$b.BatteryStatus}}else{$null};rx=[double](($n | Measure-Object ReceivedBytes -Sum).Sum);tx=[double](($n | Measure-Object SentBytes -Sum).Sum)} | ConvertTo-Json -Depth 4 -Compress",
].join('; ');

/** Nome amigável de cada programa (o mesmo que o Gerenciador de Tarefas mostra). */
const APP_NAMES = {
  chrome: 'Google Chrome', msedge: 'Microsoft Edge', firefox: 'Firefox', Code: 'Visual Studio Code', claude: 'Claude', Discord: 'Discord',
  Spotify: 'Spotify', 'WhatsApp.Root': 'WhatsApp', WhatsApp: 'WhatsApp', explorer: 'Explorador de Arquivos', Taskmgr: 'Gerenciador de Tarefas',
  SnippingTool: 'Ferramenta de Captura', SystemSettings: 'Configurações', notepad: 'Bloco de Notas', Notepad: 'Bloco de Notas', CalculatorApp: 'Calculadora',
  Photos: 'Fotos', mspaint: 'Paint', WINWORD: 'Word', EXCEL: 'Excel', POWERPNT: 'PowerPoint', Teams: 'Microsoft Teams', 'ms-teams': 'Microsoft Teams', steam: 'Steam',
};
const BROWSER_SUFFIX = { chrome: /(^DevTools\b| - Google Chrome$)/, msedge: /(^DevTools\b| - (Microsoft.?Edge|Pessoal|Trabalho).*$|Microsoft.?Edge$)/ };

/**
 * Uma linha por app, como no Gerenciador de Tarefas: janelas do mesmo programa juntas (com a quantidade);
 * site instalado como app (ex.: Prime Video no Edge) aparece separado do navegador.
 * Memória = soma de todos os processos do programa. Abertos mais recentes primeiro.
 */
function groupWindows(windows, procs) {
  const memOf = new Map([].concat(procs ?? []).map((p) => [p.name, p.mem]));
  const apps = new Map();
  for (const w of [].concat(windows ?? [])) {
    if (!w?.title || /^(TextInputHost|ShellExperienceHost|StartMenuExperienceHost|LockApp)$/i.test(w.name) || w.title === 'Program Manager') continue;
    let name = APP_NAMES[w.name] || w.name;
    let mem = memOf.get(w.name) ?? w.mem;
    // app da Loja minimizado fica só com o ApplicationFrameHost: o título é o nome do app
    if (/^ApplicationFrameHost$/i.test(w.name)) { name = w.title; mem = w.mem; }
    // site instalado como app: janela do navegador sem o nome do navegador no título
    else if (BROWSER_SUFFIX[w.name] && !BROWSER_SUFFIX[w.name].test(w.title)) { name = w.title.split(/[:|–—]| - /)[0].trim() || name; mem = w.mem; }
    const app = apps.get(name);
    if (app) { app.count++; app.start = Math.max(app.start, w.start || 0); continue; }
    apps.set(name, { name, proc: w.name, title: w.title, mem, count: 1, start: w.start || 0 });
  }
  return [...apps.values()].sort((a, b) => b.start - a.start).slice(0, 20).map(({ start, ...app }) => app);
}

export function createSystem({ probes }) {
  /** Aparelhos que fizeram pedidos à ponte recentemente. */
  const clients = new Map();
  let cache = { at: 0, value: null };
  // Monitor PC: leituras anteriores (para uso da CPU e velocidade da rede)
  let lastCpu = cpuTimes();
  let extra = { at: 0, value: null, pending: null };
  let lastNet = null;
  let net = { rxBps: null, txBps: null };

  /** Discos, programas, bateria e rede (PowerShell é lento: no máximo a cada 4 s). */
  async function pcExtra() {
    if (extra.value && Date.now() - extra.at < 2500) return extra.value;
    if (extra.pending) return extra.pending;
    extra.pending = (async () => {
      let value = { disks: [], procs: [], battery: null, rx: null, tx: null };
      if (process.platform === 'win32') {
        try { value = { ...value, ...JSON.parse(await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', PC_SCRIPT], 8000) || '{}') }; } catch { /* mantém vazio */ }
      }
      if (Array.isArray(value.procs)) updateProcCpu(value.procs);
      // velocidade da rede = bytes desde a última leitura
      if (typeof value.rx === 'number' && typeof value.tx === 'number') {
        if (lastNet) {
          const seconds = (Date.now() - lastNet.at) / 1000;
          if (seconds > 0.5) net = { rxBps: Math.max(0, (value.rx - lastNet.rx) / seconds), txBps: Math.max(0, (value.tx - lastNet.tx) / seconds) };
        }
        lastNet = { at: Date.now(), rx: value.rx, tx: value.tx };
      }
      extra = { at: Date.now(), value, pending: null };
      return value;
    })();
    return extra.pending;
  }

  /** Dados fixos do PC (uma vez): nome do Windows, placa de vídeo, velocidade da CPU. Temperatura: se o Windows deixar. */
  let fixed = null;
  async function pcFixed() {
    if (fixed) return fixed;
    fixed = { os: '', gpu: '', gpus: [], board: '', ghz: null };
    if (process.platform !== 'win32') return fixed;
    const out = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      "$o=(Get-CimInstance Win32_OperatingSystem).Caption; $v=@(Get-CimInstance Win32_VideoController | ForEach-Object { [pscustomobject]@{name=$_.Name.Trim();mb=[int]($_.AdapterRAM/1MB)} }); $p=Get-CimInstance Win32_Processor | Select-Object -First 1; $bb=Get-CimInstance Win32_BaseBoard; [pscustomobject]@{os=$o;gpus=$v;mhz=[int]$p.MaxClockSpeed;board=($bb.Manufacturer + ' ' + $bb.Product).Trim()} | ConvertTo-Json -Depth 3 -Compress"], 8000);
    try {
      const r = JSON.parse(out || '{}');
      const gpus = [].concat(r.gpus ?? []).filter((x) => x && x.name).map((x) => ({ name: String(x.name).trim(), vramMb: Number(x.mb) || null }));
      fixed = { os: String(r.os || '').replace(/^Microsoft\s+/, '').trim(), gpu: gpus.map((x) => x.name).join(' + '), gpus, board: String(r.board || '').trim(), ghz: r.mhz ? Math.round(r.mhz / 100) / 10 : null };
    } catch { /* fica vazio */ }
    return fixed;
  }
  /** uso de CPU de cada programa = tempo de CPU gasto desde a leitura anterior */
  let lastProc = { at: 0, cpu: new Map() };
  let procCpu = [];
  function updateProcCpu(list) {
    const now = Date.now();
    const seconds = (now - lastProc.at) / 1000;
    const cores = os.cpus().length || 1;
    const next = new Map(list.map((p) => [p.name, p.cpu || 0]));
    if (lastProc.at && seconds > 1) {
      procCpu = list
        .map((p) => ({ name: p.name, count: p.count, mem: p.mem, pct: Math.max(0, ((p.cpu || 0) - (lastProc.cpu.get(p.name) ?? p.cpu ?? 0)) / seconds / cores * 100) }))
        .filter((p) => p.pct > 0.05 && !/^(idle|system idle process)$/i.test(p.name))
        .sort((a, b) => b.pct - a.pct)
        .slice(0, 8)
        .map((p) => ({ ...p, pct: Math.round(p.pct * 10) / 10 }));
    }
    lastProc = { at: now, cpu: next };
  }

  /** plano de energia ativo (Equilibrado / Alto desempenho / Economia) */
  let power = { at: 0, value: null };
  async function powerPlan(force = false) {
    if (process.platform !== 'win32') return null;
    if (!force && power.value && Date.now() - power.at < 15000) return power.value;
    const out = await run('powercfg', ['/getactivescheme'], 5000);
    const m = /([0-9a-f-]{36})\s*\(([^)]+)\)/i.exec(out);
    power = { at: Date.now(), value: m ? { guid: m[1].toLowerCase(), name: m[2].trim(), performance: /8c5e7fda|e9a42b02/i.test(m[1]) } : null };
    return power.value;
  }

  /** IP local e tipo de conexão (Wi-Fi ou cabo) */
  function localNet() {
    const all = Object.entries(os.networkInterfaces()).flatMap(([name, list]) => (list ?? []).map((i) => ({ name, ...i })));
    const v4 = all.filter((i) => i.family === 'IPv4' && !i.internal && !/^169\.254\./.test(i.address) && !/vmware|virtual|vethernet|hyper-v|loopback|tailscale|zerotier|vpn/i.test(i.name));
    const best = v4.find((i) => /^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))/.test(i.address)) ?? v4[0];
    return best ? { ip: best.address, type: /wi-?fi|wlan|wireless/i.test(best.name) ? 'wifi' : 'cabo', adapter: best.name } : { ip: '', type: '', adapter: '' };
  }

  /** ping: tempo para abrir conexão com 1.1.1.1:443 (rápido, sem programa externo), a cada 10 s */
  let ping = { at: 0, value: null };
  function pingMs() {
    if (Date.now() - ping.at < 10000) return Promise.resolve(ping.value);
    ping.at = Date.now();
    return new Promise((resolve) => {
      const t0 = performance.now();
      const sock = tcpConnect({ host: '1.1.1.1', port: 443 });
      const done = (v) => { sock.destroy(); ping.value = v; resolve(v); };
      sock.setTimeout(3000, () => done(null));
      sock.once('connect', () => done(Math.round(performance.now() - t0)));
      sock.once('error', () => done(null));
    });
  }

  /** ícones originais dos programas (nome → PNG) */
  const iconCache = new Map();

  let tempTry = { at: 0, value: null };
  /**
   * Temperaturas (CPU, GPU, placa-mãe, SSD). Fonte principal: LibreHardwareMonitor (ou o antigo
   * OpenHardwareMonitor) aberto no PC — ele publica os sensores no WMI. Sem ele: CPU pelo ACPI e
   * SSD pelo SMART do Windows (estes dois só com a ponte como administrador). A cada 10 s.
   */
  const TEMPS_SCRIPT = [
    "$ErrorActionPreference='SilentlyContinue'",
    "$s=@(); foreach ($ns in 'root/LibreHardwareMonitor','root/OpenHardwareMonitor') { $s += @(Get-CimInstance -Namespace $ns -ClassName Sensor | Where-Object { $_.SensorType -eq 'Temperature' } | ForEach-Object { [pscustomobject]@{id=[string]$_.Identifier;name=[string]$_.Name;v=[double]$_.Value} }) }",
    "$acpi=(Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature | Select-Object -First 1).CurrentTemperature",
    "$disk=@(Get-PhysicalDisk | ForEach-Object { ($_ | Get-StorageReliabilityCounter).Temperature } | Where-Object { $_ -gt 0 })",
    "[pscustomobject]@{sensors=$s;acpi=$acpi;disk=$disk} | ConvertTo-Json -Depth 4 -Compress",
  ].join('; ');
  let temps = { at: 0, value: { cpu: null, gpu: null, board: null, ssd: null, source: '' } };
  async function readTemps() {
    if (process.platform !== 'win32' || Date.now() - temps.at < 10000) return temps.value;
    temps.at = Date.now();
    let r = {};
    try { r = JSON.parse(await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', TEMPS_SCRIPT], 8000) || '{}'); } catch { r = {}; }
    const sensors = [].concat(r.sensors ?? []).filter((x) => x && x.v > 0 && x.v < 130);
    const pick = (idRe, nameRe) => {
      const list = sensors.filter((x) => idRe.test(x.id) && (!nameRe || nameRe.test(x.name)));
      return list.length ? Math.round(Math.max(...list.map((x) => x.v))) : null;
    };
    const cpu = pick(/cpu/i, /(tctl|tdie|package|core \(|cpu|ccd)/i) ?? pick(/cpu/i);
    const gpu = pick(/gpu/i, /(core|gpu|hot ?spot)/i) ?? pick(/gpu/i);
    const board = pick(/(lpc|mainboard|motherboard|superio)/i);
    const ssd = pick(/(nvme|hdd|ssd|storage|ata)/i) ?? ([].concat(r.disk ?? []).length ? Math.round(Math.max(...[].concat(r.disk))) : null);
    const acpi = Number(r.acpi) > 2000 ? Math.round(Number(r.acpi) / 10 - 273.15) : null;
    temps.value = { cpu: cpu ?? acpi, gpu, board, ssd, source: sensors.length ? 'sensores' : (acpi || ssd) ? 'windows' : '' };
    return temps.value;
  }
  async function cpuTemp() { return (await readTemps()).cpu; }

  const ownAddresses = () => Object.values(os.networkInterfaces()).flat().filter(Boolean).map((item) => item.address);

  return {
    /** Chamado a cada pedido: guarda quem está usando o LUCKY. */
    seen(request) {
      const raw = String(request.socket?.remoteAddress || '').replace(/^::ffff:/, '');
      const agent = String(request.headers['user-agent'] || '');
      if (!raw || !agent || /node|curl|powershell/i.test(agent)) return;
      const key = `${raw}|${agent}`;
      const previous = clients.get(key);
      clients.set(key, { ip: raw, agent, firstAt: previous?.firstAt ?? Date.now(), lastAt: Date.now() });
      if (clients.size > 60) clients.delete(clients.keys().next().value);
    },

    clients() {
      const own = new Set(['127.0.0.1', '::1', ...ownAddresses()]);
      return [...clients.values()]
        .filter((client) => Date.now() - client.lastAt < 5 * 60000)
        .sort((a, b) => b.lastAt - a.lastAt)
        .map((client) => ({
          ip: client.ip,
          thisPc: own.has(client.ip),
          ...deviceFromAgent(client.agent),
          lastAt: client.lastAt,
          firstAt: client.firstAt,
          active: Date.now() - client.lastAt < 30000,
        }));
    },

    /** Monitor PC (tela Aplicativos): uso ao vivo do computador da ponte. */
    async stats() {
      const now = cpuTimes();
      const perCore = now.map((c, i) => {
        const before = lastCpu[i] ?? c;
        const total = c.total - before.total;
        return total > 0 ? Math.round((1 - (c.idle - before.idle) / total) * 100) : 0;
      });
      lastCpu = now;
      const [more, info, temp, plan, ms] = await Promise.all([pcExtra(), pcFixed(), cpuTemp(), powerPlan(), pingMs()]);
      const total = os.totalmem();
      const free = os.freemem();
      const battery = more.battery && more.battery.pct >= 0 ? { pct: more.battery.pct, charging: [2, 6, 7, 8, 9].includes(more.battery.status) } : null;
      return {
        name: os.hostname(),
        system: info.os || `${os.type() === 'Windows_NT' ? 'Windows' : os.type()} ${os.release()}`,
        cpu: (os.cpus()[0]?.model?.trim() || '').replace(/\s+with\s+/i, ' • '),
        gpu: info.gpu,
        gpus: info.gpus,
        board: info.board,
        gpuPct: typeof more.gpu === 'number' ? Math.min(100, Math.round(more.gpu)) : null,
        pingMs: ms,
        ghz: info.ghz ?? (os.cpus()[0]?.speed ? Math.round(os.cpus()[0].speed / 100) / 10 : null),
        tempC: temp,
        temps: temps.value,
        cores: perCore.length,
        cpuPct: perCore.length ? Math.round(perCore.reduce((a, b) => a + b, 0) / perCore.length) : 0,
        perCore,
        memory: { total, used: total - free, pct: Math.round(((total - free) / total) * 100) },
        uptimeSec: Math.round(os.uptime()),
        disks: (more.disks ?? []).filter((d) => d.size > 0).map((d) => ({ id: d.id, name: d.name || '', size: d.size, used: d.size - d.free, pct: Math.round(((d.size - d.free) / d.size) * 100) })),
        procs: [...(more.procs ?? [])].sort((a, b) => b.mem - a.mem).slice(0, 8).map((p) => ({ name: p.name, mem: p.mem, count: p.count })),
        procsCpu: procCpu,
        // abertos mais recentes primeiro: programa que acabou de abrir aparece no topo da lista
        windows: groupWindows(more.windows, more.procs),
        lan: localNet(),
        power: plan,
        battery,
        net,
        at: Date.now(),
      };
    },

    /**
     * Ações rápidas do Monitor PC: ferramentas do próprio Windows, plano de energia, teste de internet,
     * temperaturas e limpeza da pasta temporária do usuário (%TEMP%, só arquivos com mais de 1 dia;
     * os que estão em uso ficam). Nada mais é apagado e nenhum programa é fechado.
     */
    async action(name) {
      if (process.platform !== 'win32') throw new Error('Disponível só no Windows.');
      const open = (file, args = []) => {
        // 'start' do Windows: programas que pedem administrador (Monitor de Recursos, Gerenciador de Tarefas...) mostram o aviso do Windows
        const child = spawn('cmd.exe', ['/d', '/c', 'start', '""', file, ...args], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true });
        child.on('error', () => undefined);
        child.unref();
      };
      if (name === 'taskmgr') { open('taskmgr.exe'); return { ok: true, message: 'Gerenciador de Tarefas aberto no PC.' }; }
      if (name === 'resmon') { open('resmon.exe'); return { ok: true, message: 'Monitor de Recursos aberto no PC.' }; }
      if (name === 'cleanmgr') { open('cleanmgr.exe'); return { ok: true, message: 'Limpeza de Disco aberta no PC.' }; }
      if (name === 'lock') { open('rundll32.exe', ['user32.dll,LockWorkStation']); return { ok: true, message: 'PC bloqueado.' }; }
      if (name === 'explorer') { open('explorer.exe'); return { ok: true, message: 'Explorador de Arquivos aberto no PC.' }; }
      if (name === 'settings') { open('explorer.exe', ['ms-settings:']); return { ok: true, message: 'Configurações do Windows abertas no PC.' }; }
      if (name === 'update') { open('explorer.exe', ['ms-settings:windowsupdate']); return { ok: true, message: 'Windows Update aberto no PC.' }; }
      if (name === 'snip') { open('explorer.exe', ['ms-screenclip:']); return { ok: true, message: 'Captura de tela aberta no PC.' }; }
      if (name === 'optimize') { open('SystemPropertiesPerformance.exe'); return { ok: true, message: 'Opções de desempenho do Windows abertas no PC.' }; }
      if (name === 'startup') { open('explorer.exe', ['ms-settings:startupapps']); return { ok: true, message: 'Programas que iniciam com o Windows abertos no PC.' }; }
      if (name === 'security') { open('explorer.exe', ['windowsdefender:']); return { ok: true, message: 'Segurança do Windows aberta no PC.' }; }
      if (name === 'temp') {
        const script = [
          "$ErrorActionPreference='SilentlyContinue'",
          '$limit=(Get-Date).AddDays(-1); $freed=0; $n=0',
          'Get-ChildItem -LiteralPath $env:TEMP -Recurse -Force -File | Where-Object { $_.LastWriteTime -lt $limit } | ForEach-Object { $len=$_.Length; Remove-Item -LiteralPath $_.FullName -Force; if (-not (Test-Path -LiteralPath $_.FullName)) { $freed+=$len; $n++ } }',
          'Get-ChildItem -LiteralPath $env:TEMP -Recurse -Force -Directory | Sort-Object { $_.FullName.Length } -Descending | Where-Object { -not (Get-ChildItem -LiteralPath $_.FullName -Force) } | Remove-Item -Force',
          "'{0}|{1}' -f $n,$freed",
        ].join('; ');
        const [n = '0', freed = '0'] = String(await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], 60000)).trim().split('|');
        const mb = Number(freed) / 1048576;
        return { ok: true, message: Number(n) ? `Temporários limpos: ${n} arquivos, ${mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : Math.round(mb) + ' MB'} liberados.` : 'Nada para limpar: a pasta temporária já está limpa.' };
      }
      if (name === 'speedtest') {
        ping.at = 0;
        const ms = await pingMs();
        let mbps = null;
        try {
          const t0 = performance.now();
          const r = await fetch('https://speed.cloudflare.com/__down?bytes=12000000', { signal: AbortSignal.timeout(15000) });
          const size = (await r.arrayBuffer()).byteLength;
          mbps = (size * 8) / ((performance.now() - t0) / 1000) / 1e6;
        } catch { /* sem internet ou lento demais */ }
        if (ms === null && mbps === null) return { ok: true, message: 'Sem internet no PC agora.' };
        return { ok: true, message: `Internet: ${mbps !== null ? Math.round(mbps) + ' Mbps de download' : 'download não medido'} · ping ${ms ?? '—'} ms.` };
      }
      if (name === 'temps') {
        temps.at = 0;
        const t = await readTemps();
        const parts = [t.cpu && `CPU ${t.cpu}°C`, t.gpu && `GPU ${t.gpu}°C`, t.board && `placa-mãe ${t.board}°C`, t.ssd && `SSD ${t.ssd}°C`].filter(Boolean);
        return { ok: true, message: parts.length ? `Temperaturas: ${parts.join(' · ')}.` : 'Este PC não mostra temperaturas sozinho. Abra o LibreHardwareMonitor no PC para o LUCKY ler os sensores.', temps: t };
      }
      if (name === 'dns') {
        const out = await run('ipconfig', ['/flushdns'], 8000);
        return { ok: true, message: /sucesso|success/i.test(out) ? 'Cache DNS limpo.' : 'Pedido de limpeza do DNS enviado.' };
      }
      if (name === 'performance') {
        const now = await powerPlan(true);
        const target = now?.performance ? '381b4222-f2bb-488c-9a5d-f7b5ae66b2fd' : '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c';
        // o "Equilibrado" deste PC pode ter outro GUID: usa o da lista
        const list = await run('powercfg', ['/list'], 5000);
        const balanced = /([0-9a-f-]{36})\s*\((Equilibrado|Balanced)\)/i.exec(list)?.[1];
        await run('powercfg', ['/setactive', now?.performance ? (balanced || target) : target], 5000);
        const after = await powerPlan(true);
        return { ok: true, message: after?.performance ? 'Modo Desempenho ligado (Alto desempenho).' : `Modo Desempenho desligado (${after?.name || 'Equilibrado'}).`, power: after };
      }
      throw new Error('Ação desconhecida.');
    },

    /**
     * Ícone original do programa (do .exe dele), em PNG. Guarda o resultado; nome só com letras,
     * números, ponto, hífen e espaço (vem da lista de programas abertos).
     */
    async appIcon(name) {
      const key = String(name || '').trim();
      if (!/^[\w.\- ]{1,60}$/.test(key) || process.platform !== 'win32') return null;
      if (iconCache.has(key)) return iconCache.get(key);
      // ícone do .exe, ou o logo do pacote para apps da Loja (WhatsApp, Prime Video...) — ver lucky-icone.ps1
      const out = String(await run('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ICON_PS1, '-Name', key], 8000)).trim();
      const png = out && /^[A-Za-z0-9+/=]+$/.test(out) ? Buffer.from(out, 'base64') : null;
      iconCache.set(key, png);
      if (iconCache.size > 200) iconCache.delete(iconCache.keys().next().value);
      return png;
    },

    async info(force = false) {
      if (!force && cache.value && Date.now() - cache.at < 15000) return cache.value;
      const windows = process.platform === 'win32';
      const [wlan, route] = windows ? await Promise.all([
        run('netsh', ['wlan', 'show', 'interfaces']),
        run('powershell', ['-NoProfile', '-Command', "$c = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway } | Select-Object -First 1; if ($c) { '{0}|{1}|{2}|{3}' -f $c.InterfaceAlias, $c.IPv4Address.IPAddress, $c.IPv4DefaultGateway.NextHop, $c.NetProfile.Name }"]),
      ]) : ['', ''];
      const [alias = '', ip = '', gateway = '', profile = ''] = route.trim().split('|');
      const wifiState = field(wlan, 'Estado', 'State');
      const wifiConnected = /conectado|connected/i.test(wifiState) && !/desconectado|disconnected/i.test(wifiState);
      const usingWifi = wifiConnected && (/wi-?fi|wireless|wlan/i.test(alias) || !alias);
      const signal = Number((field(wlan, 'Sinal', 'Signal').match(/\d+/) || [])[0]) || null;

      let internet = { online: false, ms: null };
      const started = Date.now();
      try {
        const response = await fetch('https://www.gstatic.com/generate_204', { signal: AbortSignal.timeout(3500) });
        internet = { online: response.status === 204 || response.ok, ms: Date.now() - started };
      } catch { /* sem internet */ }

      const services = await probes();
      const value = {
        pc: {
          name: os.hostname(),
          system: `${os.type() === 'Windows_NT' ? 'Windows' : os.type()} ${os.release()}`,
          cpu: os.cpus()[0]?.model?.trim() || '',
          cores: os.cpus().length,
          memoryGb: Math.round(os.totalmem() / 1073741824),
          freeGb: Math.round((os.freemem() / 1073741824) * 10) / 10,
          uptimeHours: Math.round(os.uptime() / 360) / 10,
        },
        network: {
          type: usingWifi ? 'wifi' : alias ? 'cabo' : 'desconhecido',
          adapter: alias,
          ip,
          gateway,
          name: usingWifi ? field(wlan, 'SSID') || profile : profile,
          signal: usingWifi ? signal : null,
          band: usingWifi ? field(wlan, 'Banda', 'Band') : '',
          channel: usingWifi ? field(wlan, 'Canal', 'Channel') : '',
          radio: usingWifi ? field(wlan, 'Tipo de rádio', 'Radio type') : '',
          speed: usingWifi ? field(wlan, 'Taxa de recebimento \\(Mbps\\)', 'Receive rate \\(Mbps\\)') : '',
          wifiAvailable: Boolean(wlan.trim()),
          wifiConnected,
          wifiName: wifiConnected ? field(wlan, 'SSID') : '',
        },
        internet,
        services,
        at: Date.now(),
      };
      cache = { at: Date.now(), value };
      return value;
    },
  };
}
