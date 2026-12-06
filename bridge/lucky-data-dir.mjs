// O sistema se chamava AURON: na primeira vez, a pasta de dados %APPDATA%\AURON (senhas do DVR, voz,
// Smart Life, usuários…) passa a se chamar %APPDATA%\LUCKY. Importar ANTES dos outros módulos da ponte.
import { existsSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const base = process.env.APPDATA || path.join(homedir(), 'AppData', 'Roaming');
const oldDir = path.join(base, 'AURON');
const newDir = path.join(base, 'LUCKY');
if (existsSync(oldDir) && !existsSync(newDir)) {
  try { renameSync(oldDir, newDir); console.log(`Dados do LUCKY movidos para ${newDir}`); }
  catch (error) { console.warn(`Não consegui renomear ${oldDir}: ${error.message}`); }
}
