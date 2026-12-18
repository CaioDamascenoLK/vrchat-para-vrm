// Empacota o app pro Windows usando a API do @electron/packager.
// Pela linha de comando (npx no Windows) o cmd.exe comia o "|" das regex de ignore
// e o pacote saía quebrado, por isso agora é por aqui.
// uso: node .github/pack.mjs "<Nome>" <pasta1,pasta2 pra ignorar> [icone.ico] [plataforma]
import { packager } from '@electron/packager';

const [name, ignoreList = '', icon, platform = 'win32'] = process.argv.slice(2);
const skip = ['.github', 'docs', 'out', ...ignoreList.split(',').filter(Boolean)];

const paths = await packager({
  dir: '.',
  name,
  platform,
  arch: 'x64',
  electronVersion: '33.4.11',
  out: 'out',
  overwrite: true,
  asar: false,
  prune: true,
  ...(icon ? { icon } : {}),
  ignore: (p) => {
    const top = p.replace(/\\/g, '/').split('/')[1];
    return skip.includes(top);
  },
});
console.log('pacote em:', paths.join(', '));
