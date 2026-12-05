// Contas do LUCKY na nuvem. Senha com PBKDF2-SHA256 + sal; sessões no banco (12 h).
import { getJson, putJson, hex, randomHex } from './store.mjs';

export const ROLES = ['admin', 'morador'];
const SESSION_MS = 12 * 60 * 60 * 1000;
const MAX_FAILS = 5;
const LOCK_MS = 5 * 60 * 1000;
const ITERATIONS = 20000; // limite de CPU do plano grátis do Worker

const normLogin = (value) => String(value || '').trim().toLowerCase();
const publicUser = (u) => ({ id: u.id, login: u.login, name: u.name, role: u.role, createdAt: u.createdAt });

async function hashPassword(password, salt = randomHex(16), iterations = ITERATIONS) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations }, key, 256);
  return { salt, hash: hex(bits), iterations };
}

async function checkPassword(password, user) {
  const { hash } = await hashPassword(password, user.salt, user.iterations || ITERATIONS);
  if (hash.length !== String(user.hash).length) return false;
  let diff = 0;
  for (let i = 0; i < hash.length; i++) diff |= hash.charCodeAt(i) ^ user.hash.charCodeAt(i);
  return diff === 0;
}

function validPassword(password) {
  return String(password || '').length < 6 ? 'A senha precisa ter pelo menos 6 caracteres.' : null;
}

export function tokenFrom(request, url) {
  const header = request.headers.get('authorization') || '';
  return header.startsWith('Bearer ') ? header.slice(7) : (url.searchParams.get('t') || '');
}

export function createAuth(env) {
  const users = () => getJson(env, 'users', []);
  const saveUsers = (list) => putJson(env, 'users', list);
  const dropSessions = (userId) => env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run();

  async function upsert({ id, login, name, role, password }) {
    const list = await users();
    const cleanLogin = normLogin(login);
    if (!cleanLogin) throw new Error('Informe o login (e-mail ou nome de usuário).');
    if (!ROLES.includes(role)) throw new Error('Perfil inválido.');
    if (list.some((u) => u.login === cleanLogin && u.id !== id)) throw new Error('Já existe uma conta com esse login.');
    let user = id ? list.find((u) => u.id === id) : null;
    if (id && !user) throw new Error('Conta não encontrada.');
    if (!user) {
      const problem = validPassword(password);
      if (problem) throw new Error(problem);
      user = { id: crypto.randomUUID(), createdAt: new Date().toISOString() };
      list.push(user);
    } else if (user.role === 'admin' && role !== 'admin' && list.filter((u) => u.role === 'admin').length === 1) {
      throw new Error('Precisa existir pelo menos um administrador.');
    }
    user.login = cleanLogin;
    user.name = String(name || '').trim() || cleanLogin.split('@')[0];
    user.role = role;
    if (password) {
      const problem = validPassword(password);
      if (problem) throw new Error(problem);
      Object.assign(user, await hashPassword(password));
      await dropSessions(user.id);
    }
    await saveUsers(list);
    return publicUser(user);
  }

  return {
    async needsSetup() {
      return (await users()).length === 0;
    },

    /** Primeiro acesso: cria o administrador (só enquanto não existe nenhuma conta e com o código de instalação). */
    async setup({ code, login, name, password }) {
      if (!(await this.needsSetup())) throw new Error('O LUCKY já tem administrador.');
      const expected = String(env.SETUP_CODE || '').trim().toUpperCase();
      if (!expected || String(code || '').trim().toUpperCase() !== expected) throw new Error('Código de instalação incorreto.');
      await upsert({ login, name: name || 'Administrador', role: 'admin', password });
      return this.login(login, password);
    },

    async userFrom(request, url) {
      const token = tokenFrom(request, url);
      if (!token || token.length !== 64) return null;
      const session = await env.DB.prepare('SELECT user_id, exp FROM sessions WHERE token = ?').bind(token).first();
      if (!session) return null;
      if (session.exp < Date.now()) {
        await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
        return null;
      }
      const user = (await users()).find((u) => u.id === session.user_id);
      return user ? publicUser(user) : null;
    },

    async login(login, password) {
      const key = normLogin(login);
      const failKey = `fail:${key}`;
      const fail = await getJson(env, failKey, null);
      if (fail && fail.until > Date.now()) {
        return { ok: false, error: `Muitas tentativas. Tente de novo em ${Math.ceil((fail.until - Date.now()) / 60000)} min.` };
      }
      const user = (await users()).find((u) => u.login === key);
      if (!user || !(await checkPassword(password, user))) {
        const count = (fail?.count ?? 0) + 1;
        await putJson(env, failKey, { count: count >= MAX_FAILS ? 0 : count, until: count >= MAX_FAILS ? Date.now() + LOCK_MS : 0 });
        return { ok: false, error: 'Login ou senha incorretos.' };
      }
      if (fail) await env.DB.prepare('DELETE FROM kv WHERE k = ?').bind(failKey).run();
      const token = randomHex(32);
      await env.DB.prepare('INSERT INTO sessions (token, user_id, exp) VALUES (?, ?, ?)').bind(token, user.id, Date.now() + SESSION_MS).run();
      // limpa sessões vencidas de vez em quando
      await env.DB.prepare('DELETE FROM sessions WHERE exp < ?').bind(Date.now()).run();
      return { ok: true, token, user: publicUser(user) };
    },

    async logout(request, url) {
      const token = tokenFrom(request, url);
      if (token) await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
      return { ok: true };
    },

    async list() {
      return (await users()).map(publicUser);
    },

    upsert,

    async remove(id, currentId) {
      const list = await users();
      const user = list.find((u) => u.id === id);
      if (!user) throw new Error('Conta não encontrada.');
      if (id === currentId) throw new Error('Você não pode apagar a própria conta.');
      if (user.role === 'admin' && list.filter((u) => u.role === 'admin').length === 1) throw new Error('Precisa existir pelo menos um administrador.');
      await saveUsers(list.filter((u) => u.id !== id));
      await dropSessions(id);
      return { ok: true };
    },

    async changePassword(userId, current, next) {
      const user = (await users()).find((u) => u.id === userId);
      if (!user || !(await checkPassword(current, user))) throw new Error('Senha atual incorreta.');
      return upsert({ id: user.id, login: user.login, name: user.name, role: user.role, password: next });
    },
  };
}
