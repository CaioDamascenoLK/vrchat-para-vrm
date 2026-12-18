# Como sai uma versão nova

1. Aumente a `version` no `package.json` (ex.: 1.1.0 → 1.2.0)
2. (Opcional) escreva as novidades em `docs/novidades/v1.2.0.md`
3. Mande pro GitHub (push na `main`)

O GitHub Actions monta o zip pra Windows e cria a release `v1.2.0` sozinho.
Se não tiver o arquivo de novidades, ele usa a lista de commits.
