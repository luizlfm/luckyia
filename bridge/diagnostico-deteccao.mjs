// Diagnóstico: captura 1 quadro de cada canal e lista tudo que o modelo detecta
// (sem filtro de movimento). Uso: node bridge/diagnostico-deteccao.mjs [canais...]
import './lucky-data-dir.mjs';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ort from 'onnxruntime-node';
import { decode, toTensorData, MODEL_PATH, INPUT, FRAME_W, FRAME_H } from './lucky-vision.mjs';

// Câmeras pelo número global (vaga do local × 100 + canal), ex.: 3 ou 103.
const configFile = path.join(process.env.APPDATA, 'LUCKY', 'camera-connection.json');
const raw = JSON.parse(readFileSync(configFile, 'utf8'));
const sites = Array.isArray(raw.sites) ? raw.sites : [{ ...raw, slot: 0, rtspPort: 554 }];
const decrypt = (cipher) => spawnSync('powershell.exe', ['-NoProfile', '-Command', '$c=[Console]::In.ReadToEnd().Trim();$p=ConvertTo-SecureString $c;[System.Net.NetworkCredential]::new("",$p).Password'], { input: cipher, encoding: 'utf8' }).stdout.trim();
const ffmpeg = process.env.LUCKY_FFMPEG;
const requested = process.argv.slice(2).map(Number).filter(Boolean);
const all = sites.flatMap((site) => Array.from({ length: site.channelCount }, (_, i) => site.slot * 100 + i + 1));
const session = await ort.InferenceSession.create(MODEL_PATH);

for (const channel of requested.length ? requested : all) {
  const site = sites.find((item) => item.slot === Math.floor(channel / 100));
  if (!site) { console.log(`câmera ${channel}: local não cadastrado`); continue; }
  const url = new URL(`rtsp://${site.host}:${site.rtspPort || 554}/cam/realmonitor`);
  url.username = site.username;
  url.password = decrypt(site.password);
  url.searchParams.set('channel', String(channel % 100));
  url.searchParams.set('subtype', '1');
  const grab = spawnSync(ffmpeg, ['-v', 'error', '-rtsp_transport', 'tcp', '-i', url.toString(), '-frames:v', '1', '-vf', `scale=${FRAME_W}:${FRAME_H},setsar=1`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 10e6, timeout: 15000 });
  if (!grab.stdout?.length) { console.log(`canal ${channel}: sem imagem`); continue; }
  const result = await session.run({ images: new ort.Tensor('float32', toTensorData(grab.stdout), [1, 3, INPUT, INPUT]) });
  const found = decode(result.output.data);
  console.log(`canal ${channel}:`, found.length ? found.map((d) => `${d.kind} ${(d.score * 100).toFixed(0)}%`).join(', ') : 'nada');
}

process.exit(0);
