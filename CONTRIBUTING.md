# Contribuindo com monitor-precos-jogos

Obrigado por ajudar! Pull requests pequenos e focados são os mais fáceis de revisar.

## Primeiros passos
1. Faça um fork e crie uma branch: `git checkout -b minha-mudanca`.
2. Faça a mudança e adicione ou atualize os testes.
3. Rode as verificações: `python -m pytest` e, em `worker/`, `npm test` e `npx tsc --noEmit`.
4. Atualize o `CHANGELOG.md` (em **Unreleased**) e o README se o comportamento mudou.
5. Abra um pull request com o modelo e descreva o quê e por quê.

## Relatando bugs e ideias
Use os formulários de issue e inclua a menor reprodução possível. Para falhas de segurança, **não abra uma issue
pública**; siga o [SECURITY.md](SECURITY.md).

## Estilo
Siga as convenções que já existem no código. Mensagens de commit curtas, no imperativo ("Corrige falha com arquivo vazio").

## Conduta
Seja gentil e construtivo. Assédio e ataques pessoais não são tolerados; mantenedores podem remover comentários ou contribuições que passem do limite.
