# Convenção de labels

Use as mesmas labels em issues e pull requests para facilitar a triagem.
Crie-as com `python github_meta.py labels --apply` (por padrão só mostra o plano).

**Tipo** (escolha um): `bug`, `enhancement`, `documentation`, `dependencies`, `question`.

**Área** (as que se aplicarem): `area:docs`, `area:testing`, `area:ci`, `area:data`, `area:src`, `area:worker`

**Status e triagem**: `good first issue` para tarefas pequenas e bem definidas, `help wanted` quando contribuições
externas são bem-vindas, `breaking-change` para mudanças que quebram usuários, `duplicate`, `invalid` e `wontfix`
só ao fechar uma issue, sempre com motivo ou link.

Evite criar novas grafias para um tipo ou área que já existe.
