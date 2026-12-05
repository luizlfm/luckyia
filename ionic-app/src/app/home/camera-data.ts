export interface CameraRecord {
  id: string;
  name: string;
  location: string;
  /** Número global da câmera na ponte: vaga do local × 100 + canal do DVR. */
  channel: number;
  /** Vaga do local (casa) a que a câmera pertence. */
  site: number;
  /** Canal no DVR do local (1..32). */
  local: number;
  status: 'online' | 'offline';
}

/** Local (casa) cadastrado na ponte, cada um com seu DVR. */
export interface SiteInfo {
  slot: number;
  name: string;
  host: string;
  rtspPort: number;
  username: string;
  channelCount: number;
  defaultQuality: 'sd' | 'hd';
  firstChannel: number;
}

export const SITE_STRIDE = 100;
export const MAX_CHANNELS_PER_SITE = 32;

/** Nome padrão; o usuário renomeia cada câmera pela tela. */
export function defaultCamera(channel: number): CameraRecord {
  const local = channel % SITE_STRIDE;
  const number = String(local).padStart(2, '0');
  return {
    id: `CAM ${number}`,
    name: `Câmera ${number}`,
    location: '',
    channel,
    site: Math.floor(channel / SITE_STRIDE),
    local,
    status: 'offline',
  };
}
