// Contas do LUCKY: guardadas só no PC (users.json no dataDir), senha com scrypt + sal.
// Sessões ficam em memória (reiniciar a ponte desloga todo mundo).
import { randomBytes, scryptSync, timingSafeEqual, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export const ROLES = ['admin', 'morador'];
const SESSION_MS = 12 * 60 * 60 * 1000; // o app pede login de novo ao abrir; isso é só o limite máximo
const MAX_FAILS = 5;
const LOCK_MS = 5 * 60 * 1000;

const normLogin = (value) => String(value || '').trim().toLowerCase();

function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  const hash = scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}

function checkPassword(password, user) {
  const { hash } = hashPassword(password, user.salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(user.hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

function validPassword(password) {
  const text = String(password || '');
  if (text.length < 6) return 'A senha precisa ter pelo menos 6 caracteres.';
  return null;
}

export function createAuth({ dataDir }) {
  const file = path.join(dataDir, 'users.json');
  const sessions = new Map(); // token -> { userId, exp }
  const fails = new Map(); // login -> { count, until }
  let users = [];

  const load = () => {
    try { users = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).users ?? [] : []; } catch { users = []; }
  };
  const save = () => {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, JSON.stringify({ users }, null, 2));
  };
  const publicUser = (u) => ({ id: u.id, login: u.login, name: u.name, role: u.role, createdAt: u.createdAt });
  load();

  function upsert({ id, login, name, role, password }) {
    const cleanLogin = normLogin(login);
    if (!cleanLogin) throw new Error('Informe o login (e-mail ou nome de usuário).');
    if (!ROLES.includes(role)) throw new Error('Perfil inválido.');
    const clash = users.find((u) => u.login === cleanLogin && u.id !== id);
    if (clash) throw new Error('Já existe uma conta com esse login.');
    let user = id ? users.find((u) => u.id === id) : null;
    if (id && !user) throw new Error('Conta não encontrada.');
    if (!user) {
      const problem = validPassword(password);
      if (problem) throw new Error(problem);
      user = { id: randomUUID(), createdAt: new Date().toISOString() };
      users.push(user);
    } else if (user.role === 'admin' && role !== 'admin' && users.filter((u) => u.role === 'admin').length === 1) {
      throw new Error('Precisa existir pelo menos um administrador.');
    }
    user.login = cleanLogin;
    user.name = String(name || '').trim() || cleanLogin.split('@')[0];
    user.role = role;
    if (password) {
      const problem = validPassword(password);
      if (problem) throw new Error(problem);
      Object.assign(user, hashPassword(password));
      // senha trocada: derruba sessões antigas dessa conta
      for (const [token, s] of sessions) if (s.userId === user.id) sessions.delete(token);
    }
    save();
    return publicUser(user);
  }

  return {
    hasUsers: () => users.length > 0,

    /** Token do cabeçalho Authorization → usuário (ou null). */
    userFrom(request, url) {
      const header = String(request.headers.authorization || '');
      // vídeo/áudio/WebSocket não mandam cabeçalho: aceitam ?t=token
      const token = header.startsWith('Bearer ') ? header.slice(7) : (url?.searchParams.get('t') || '');
      const session = token && sessions.get(token);
      if (!session) return null;
      if (session.exp < Date.now()) { sessions.delete(token); return null; }
      const user = users.find((u) => u.id === session.userId);
      return user ? publicUser(user) : null;
    },

    login(login, password) {
      const key = normLogin(login);
      const fail = fails.get(key);
      if (fail && fail.until > Date.now()) {
        const min = Math.ceil((fail.until - Date.now()) / 60000);
        return { ok: false, error: `Muitas tentativas. Tente de novo em ${min} min.` };
      }
      const user = users.find((u) => u.login === key);
      if (!user || !checkPassword(password, user)) {
        const count = (fail?.count ?? 0) + 1;
        fails.set(key, { count, until: count >= MAX_FAILS ? Date.now() + LOCK_MS : 0 });
        return { ok: false, error: 'Login ou senha incorretos.' };
      }
      fails.delete(key);
      const token = randomBytes(32).toString('hex');
      sessions.set(token, { userId: user.id, exp: Date.now() + SESSION_MS });
      return { ok: true, token, user: publicUser(user) };
    },

    logout(request) {
      const header = String(request.headers.authorization || '');
      if (header.startsWith('Bearer ')) sessions.delete(header.slice(7));
      return { ok: true };
    },

    list: () => users.map(publicUser),
    upsert,

    remove(id, currentId) {
      const user = users.find((u) => u.id === id);
      if (!user) throw new Error('Conta não encontrada.');
      if (id === currentId) throw new Error('Você não pode apagar a própria conta.');
      if (user.role === 'admin' && users.filter((u) => u.role === 'admin').length === 1) throw new Error('Precisa existir pelo menos um administrador.');
      users = users.filter((u) => u.id !== id);
      for (const [token, s] of sessions) if (s.userId === id) sessions.delete(token);
      save();
      return { ok: true };
    },

    changePassword(userId, current, next) {
      const user = users.find((u) => u.id === userId);
      if (!user || !checkPassword(current, user)) throw new Error('Senha atual incorreta.');
      return upsert({ id: user.id, login: user.login, name: user.name, role: user.role, password: next });
    },
  };
}

// Uso único no PC para criar/atualizar o admin sem passar a senha por arquivo do projeto:
//   LUCKY_LOGIN=... LUCKY_PASSWORD=... node bridge/lucky-auth.mjs --admin
if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1])) && process.argv.includes('--admin')) {
  const dataDir = path.join(process.env.APPDATA || path.join(process.env.HOME || '.', '.config'), 'LUCKY');
  const auth = createAuth({ dataDir });
  const login = process.env.LUCKY_LOGIN;
  const existing = auth.list().find((u) => u.login === normLogin(login));
  const user = auth.upsert({ id: existing?.id, login, name: process.env.LUCKY_NAME || 'Administrador', role: 'admin', password: process.env.LUCKY_PASSWORD });
  console.log(`Admin pronto: ${user.login} (${user.role})`);
}
