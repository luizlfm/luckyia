/**
 * Player ao vivo de baixa latência para a ponte de câmeras do LUCKY.
 *
 * A ponte envia MP4 fragmentado (1 fragmento por quadro) numa resposta HTTP contínua;
 * aqui cada pedaço é anexado a um SourceBuffer (Media Source Extensions) assim que
 * chega, e o vídeo é mantido colado no último quadro recebido (~0,3 s).
 */
export class LivePlayer {
  /** Chave do stream na ponte ("canal-qualidade"), para o relógio de sincronia. */
  key = '';
  onError?: (message: string) => void;

  private socket?: WebSocket;
  private mediaSource?: MediaSource;
  private buffer?: SourceBuffer;
  private queue: Uint8Array[] = [];
  private stopped = false;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private stallTimer?: ReturnType<typeof setInterval>;
  private lastProgressAt = 0;

  /** Atraso alvo atrás do último quadro recebido (s) e limite antes de pular para o ao vivo. */
  private static readonly TARGET_LAG = 0.3;
  private static readonly MAX_LAG = 1.2;
  private static readonly KEEP_SECONDS = 6;

  constructor(private readonly video: HTMLVideoElement, private readonly url: string) {}

  static supported(): boolean {
    return typeof window !== 'undefined' && 'MediaSource' in window && 'WebSocket' in window;
  }

  start(): void {
    this.connect();
    // Se a imagem congelar (rede/DVR), reconecta.
    this.stallTimer = setInterval(() => {
      if (this.lastProgressAt && Date.now() - this.lastProgressAt > 6000) this.restart('Sem imagem do DVR');
    }, 2000);
  }

  destroy(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.stallTimer);
    this.closeSocket();
    this.teardownMedia();
  }

  private closeSocket(): void {
    const socket = this.socket;
    this.socket = undefined;
    if (!socket) return;
    socket.onmessage = socket.onclose = socket.onerror = null;
    try { socket.close(); } catch { /* já fechado */ }
  }

  private restart(reason: string): void {
    if (this.stopped) return;
    this.onError?.(reason);
    this.closeSocket();
    this.teardownMedia();
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.connect(), 2000);
  }

  private teardownMedia(): void {
    this.queue = [];
    this.buffer = undefined;
    if (this.mediaSource?.readyState === 'open') {
      try { this.mediaSource.endOfStream(); } catch { /* já encerrado */ }
    }
    this.mediaSource = undefined;
    this.video.removeAttribute('src');
    this.video.load();
    this.lastProgressAt = 0;
  }

  /**
   * WebSocket (ws://…/live/{canal}/{sd|hd}): 1ª mensagem = JSON {codec, key};
   * depois, binário = inicialização do MP4 + um fragmento por quadro.
   * WebSocket não entra no limite de 6 conexões HTTP por endereço do navegador.
   */
  private connect(): void {
    if (this.stopped) return;
    const socket = new WebSocket(this.url);
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    this.lastProgressAt = Date.now();

    socket.onmessage = (event) => {
      if (typeof event.data === 'string') {
        try {
          const meta = JSON.parse(event.data) as { type: string; codec: string; key: string };
          if (meta.type === 'start') void this.openMedia(meta.codec, meta.key, socket);
        } catch { /* mensagem desconhecida */ }
        return;
      }
      // Pedaços que chegam antes do MediaSource abrir ficam na fila.
      this.queue.push(new Uint8Array(event.data as ArrayBuffer));
      this.flush();
    };
    socket.onclose = (event) => {
      if (this.socket !== socket || this.stopped) return;
      this.restart(event.reason || 'Conexão de vídeo encerrada');
    };
    socket.onerror = () => undefined; // o onclose cuida da reconexão
  }

  private async openMedia(codec: string, key: string, socket: WebSocket): Promise<void> {
    this.key = key;
    const mime = `video/mp4; codecs="${codec || 'avc1.64001F'}"`;
    if (!MediaSource.isTypeSupported(mime)) {
      this.restart('Formato de vídeo não suportado neste navegador');
      return;
    }
    const mediaSource = new MediaSource();
    this.mediaSource = mediaSource;
    const objectUrl = URL.createObjectURL(mediaSource);
    this.video.src = objectUrl;
    await new Promise<void>((resolve) => mediaSource.addEventListener('sourceopen', () => resolve(), { once: true }));
    URL.revokeObjectURL(objectUrl);
    if (this.socket !== socket || this.stopped) return;
    const buffer = mediaSource.addSourceBuffer(mime);
    buffer.mode = 'segments';
    buffer.addEventListener('updateend', () => this.onUpdateEnd());
    this.buffer = buffer;
    this.lastProgressAt = Date.now();
    this.flush();
  }

  private flush(): void {
    const buffer = this.buffer;
    if (!buffer || buffer.updating || !this.queue.length || this.mediaSource?.readyState !== 'open') return;
    const total = this.queue.reduce((sum, chunk) => sum + chunk.length, 0);
    const data = new Uint8Array(total);
    let offset = 0;
    for (const chunk of this.queue) {
      data.set(chunk, offset);
      offset += chunk.length;
    }
    this.queue = [];
    try {
      buffer.appendBuffer(data);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'QuotaExceededError') {
        this.queue.unshift(data);
        this.trim(true);
      } else {
        this.restart('Falha ao montar o vídeo');
      }
    }
  }

  private onUpdateEnd(): void {
    const buffer = this.buffer;
    if (!buffer) return;
    if (buffer.buffered.length) {
      this.lastProgressAt = Date.now();
      const end = buffer.buffered.end(buffer.buffered.length - 1);
      const start = buffer.buffered.start(buffer.buffered.length - 1);
      const lag = end - this.video.currentTime;
      // Mantém colado no ao vivo: pula se ficou muito atrás, acelera levemente se um pouco.
      if (lag > LivePlayer.MAX_LAG || this.video.currentTime < start) {
        this.video.currentTime = Math.max(start, end - LivePlayer.TARGET_LAG);
      }
      this.video.playbackRate = lag > LivePlayer.TARGET_LAG + 0.4 ? 1.15 : 1;
      if (this.video.paused) void this.video.play().catch(() => undefined);
    }
    if (!this.trim(false)) this.flush();
  }

  /** Descarta vídeo antigo do buffer para não acumular memória. */
  private trim(force: boolean): boolean {
    const buffer = this.buffer;
    if (!buffer || buffer.updating || !buffer.buffered.length) return false;
    const removeUntil = this.video.currentTime - (force ? 1 : LivePlayer.KEEP_SECONDS);
    if (buffer.buffered.start(0) < removeUntil - 1) {
      try {
        buffer.remove(0, removeUntil);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}
