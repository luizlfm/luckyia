# LUCKY — Automação Inteligente

Assistente de casa inteligente com voz: app Ionic/Angular, pontes Node/PowerShell no PC, Arduino, câmeras (DVR Intelbras), Smart Life/Tuya e IA local.

## Pastas

| Pasta | O que é |
|---|---|
| `ionic-app/` | App principal (Ionic + Angular). Telas: Início, Câmeras, Dispositivos, Automação, LUCKY IA, Configurações. |
| `bridge/` | Pontes que rodam no PC: `lucky-bridge.ps1` (Arduino via USB, porta 8765) e `lucky-camera-bridge.mjs` (câmeras, voz, Smart Life, rede, IA — porta 8766). |
| `arduino/` | Programas do Arduino (central e testes de módulos). |
| `audio-usb/` | Utilitário de áudio do PC. |
| `docs/` | Diagramas de ligação (HC-SR04, LCD 16×2 I²C). |
| `app/` | Protótipo Android nativo antigo (não usado). |

## Como rodar

1. Arduino: grave `arduino/lucky_central` e ligue o USB.
2. Ponte do Arduino: `powershell -File bridge/lucky-bridge.ps1`
3. Ponte das câmeras/voz/IA: `cd bridge && npm install && node lucky-camera-bridge.mjs`
4. App: `cd ionic-app && npm install && npx ng serve --host 0.0.0.0 --port 8100` e abra http://localhost:8100

## O que não está no repositório (baixar à parte)

- **Voz (Piper)**: `bridge/tts/piper/` e `bridge/tts/voices/` (binários grandes).
- **Modelo de visão**: `bridge/models/yolox_tiny.onnx`.
- **IA local**: instale o [Ollama](https://ollama.com) e rode `ollama pull qwen2.5:3b`.
- **FFmpeg**: `winget install Gyan.FFmpeg.Essentials`.

## Dados e senhas

Configurações, senhas do DVR e chaves do Smart Life ficam em `%APPDATA%\LUCKY` no PC (chaves protegidas pelo Windows/DPAPI) e **nunca** vão para o repositório.

## Diagramas

- [Ligação do HC-SR04](./docs/ligacao-hc-sr04.svg) — desconecte o USB antes de instalar os fios.
- [LCD 16×2 com adaptador I²C](./docs/ligacao-lcd-16x2.svg).
