import { HttpErrorResponse, HttpHandlerFn, HttpInterceptorFn, HttpRequest } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { BehaviorSubject, catchError, throwError } from 'rxjs';
import { cameraBridge, luckyBase } from './bridge-config';

export type Role = 'admin' | 'morador';
export interface LuckyUser { id: string; login: string; name: string; role: Role; createdAt?: string }

const TOKEN_KEY = 'lucky.session';
export const CAMERA_BRIDGE_PORT = 8766;

/** Token da sessão. Fica no sessionStorage: fechou o app/aba, pede login de novo ("sempre ao abrir"). */
export function sessionToken(): string {
  try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
}

/** Para vídeo, áudio e WebSocket (que não mandam cabeçalho): acrescenta ?t=token. */
export function withToken(url: string): string {
  const token = sessionToken();
  if (!token) return url;
  return `${url}${url.includes('?') ? '&' : '?'}t=${encodeURIComponent(token)}`;
}

/** Servidor do LUCKY ou celular das câmeras (o celular confere o mesmo login na nuvem). */
const isLuckyBridge = (url: string) => url.startsWith(luckyBase()) || (!!cameraBridge() && url.startsWith(cameraBridge()));

@Injectable({ providedIn: 'root' })
export class AuthService {
  readonly user$ = new BehaviorSubject<LuckyUser | null>(null);
  /** true enquanto confere a sessão guardada (evita piscar a tela de login). */
  checking = true;
  /** Nuvem sem nenhuma conta ainda: a tela de entrada cria o administrador (com o código de instalação). */
  needsSetup = false;

  get user(): LuckyUser | null { return this.user$.value; }
  get isAdmin(): boolean { return this.user?.role === 'admin'; }
  get base(): string { return luckyBase(); }

  private async call<T>(path: string, body?: unknown): Promise<T> {
    const token = sessionToken();
    const response = await fetch(`${this.base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({ ok: false, error: 'Resposta inválida da ponte.' }));
    if (!response.ok || data.ok === false) throw Object.assign(new Error(data.error || 'Não foi possível concluir.'), { status: response.status, setup: data.setup === true });
    return data as T;
  }

  /** Ao abrir: se ainda há sessão válida nesta aba, entra direto. */
  async restore(): Promise<void> {
    this.checking = true;
    try {
      // Sempre pergunta: sem sessão, a resposta diz se ainda falta criar o administrador.
      const data = await this.call<{ user: LuckyUser }>('/auth/me');
      this.needsSetup = false;
      this.user$.next(data.user);
    } catch (error) {
      this.needsSetup = (error as { setup?: boolean }).setup === true;
      this.clear();
    } finally {
      this.checking = false;
    }
  }

  async login(login: string, password: string): Promise<LuckyUser> {
    const data = await this.call<{ token: string; user: LuckyUser }>('/auth/login', { login, password });
    try { sessionStorage.setItem(TOKEN_KEY, data.token); } catch { /* sem armazenamento */ }
    this.user$.next(data.user);
    return data.user;
  }

  /** Primeiro acesso: cria o administrador e já entra. */
  async setup(code: string, login: string, name: string, password: string): Promise<LuckyUser> {
    const data = await this.call<{ token: string; user: LuckyUser }>('/auth/setup', { code, login, name, password });
    try { sessionStorage.setItem(TOKEN_KEY, data.token); } catch { /* sem armazenamento */ }
    this.needsSetup = false;
    this.user$.next(data.user);
    return data.user;
  }

  async logout(): Promise<void> {
    try { await this.call('/auth/logout', {}); } catch { /* já estava fora */ }
    this.clear();
  }

  /** Sessão expirou/ponte reiniciou: volta para a tela de login. */
  clear(): void {
    try { sessionStorage.removeItem(TOKEN_KEY); } catch { /* sem armazenamento */ }
    if (this.user$.value) this.user$.next(null);
  }

  // ---------- Contas (admin) ----------
  users(): Promise<{ users: LuckyUser[] }> { return this.call('/auth/users'); }
  saveUser(user: Partial<LuckyUser> & { password?: string }): Promise<{ user: LuckyUser }> { return this.call('/auth/users', user); }
  removeUser(id: string): Promise<unknown> { return this.call('/auth/users/remove', { id }); }
  changePassword(current: string, next: string): Promise<unknown> { return this.call('/auth/password', { current, next }); }
}

/** Manda o token em toda chamada HTTP para a ponte do LUCKY; 401 → volta ao login. */
export const authInterceptor: HttpInterceptorFn = (request: HttpRequest<unknown>, next: HttpHandlerFn) => {
  if (!isLuckyBridge(request.url)) return next(request);
  const auth = inject(AuthService);
  const token = sessionToken();
  const authed = token ? request.clone({ setHeaders: { Authorization: `Bearer ${token}` } }) : request;
  return next(authed).pipe(
    catchError((error: unknown) => {
      if (error instanceof HttpErrorResponse && error.status === 401) auth.clear();
      return throwError(() => error);
    }),
  );
};
