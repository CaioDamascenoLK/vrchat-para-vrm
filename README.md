# VRChat para VRM 

Converte avatares do **VRChat** (`.unitypackage`) em **VRM**, pra usar como VTuber no VSeeFace, Warudo ou no VNyan, sem precisar abrir a Unity.

## O que ele faz

- Abre o `.unitypackage` direto (até pacotes de vários GB, extraindo em disco)
- Lê prefabs e cenas do Unity, inclusive avatares que são *Prefab Instance* de um FBX
- **Escolher peças** igual no VRChat: liga e desliga roupa, cabelo e acessório
- Texturas certas por material (PSD também), cor, matiz e "colorir" por material
- Mover, girar e mudar o tamanho das peças
- **Corpo encolhido pras roupas:** as shape keys que afinam o corpo por baixo de uma roupa ("Shorts On", "Boots On"...) ficam ligadas só quando a peça está aparecendo, então tirar a roupa não deixa o corpo achatado
- **Expressões:** puxa das animações do avatar (alegre, triste, brava...), visemas e piscada
- **Perfect Sync:** exporta as 52 formas ARKit (ou Unified Expressions do VRCFaceTracking) quando o avatar tem
- **PhysBones → Spring Bones** (cabelo, roupa, orelha, cauda balançando)
- Reabre `.vrm` / `.glb` pra editar de novo

## Como rodar

```bash
npm install
npm start
```

Ou baixe a versão pronta pra Windows na aba **Releases**. Pra lançar uma versão nova é só aumentar a `version` no `package.json`: o GitHub Actions monta e publica sozinho (veja `docs/novidades/LEIA.md`).

## Extra: `tools/vestir.py`

Script que veste peças de roupa de um VRM em outro (reposiciona pelos ossos e ajusta no corpo novo). Foi usado pra colocar o capuz e as asas da Lenora na Niyla.

```bash
pip install numpy scipy pillow matplotlib
python tools/vestir.py corpo.vrm roupas.vrm saida.vrm Hood,Material roxo
```

## Feito com

- [three.js](https://threejs.org) (MIT, com o FBXLoader adaptado) e [three-vrm](https://github.com/pixiv/three-vrm) (MIT)
- [js-yaml](https://github.com/nodeca/js-yaml) (MIT)
- [Electron](https://www.electronjs.org)

> Os avatares são dos seus criadores: use só os que você comprou/tem direito, e respeite a licença de cada um.

## Licença

MIT © Caio Damasceno de Carvalho
