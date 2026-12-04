# context-dashboard

Painel de contexto para o Claude Code (mod). No app desktop, mostra em barras SVG com gradiente verde → âmbar → vermelho:

- **Contexto principal:** tokens usados, a zona (Aquecendo, Bom, Ponto ideal 360K–420K, No limite até 450K, Zona ruim) e quanto falta para o ponto ideal.
- **O que ocupa:** barra empilhada com Sistema, Ferramentas, MCP, Memória, Skills e Mensagens.
- **Subagentes:** o contexto de cada um.
- **Limites:** uso de 5h e 7d e o custo estimado da sessão.

No terminal, aparece uma versão curta em texto. Os limites das zonas ficam no topo de `hooks/zones.ts`.

## Instalar

No prompt de uma sessão do Claude Code no terminal:

```
/plugin install context-dashboard --marketplace Worgeen/context-dashboard
```

Responda `y` para adicionar o marketplace e escolha o escopo (user, com Enter).

Pelo shell:

```
claude plugin install context-dashboard --marketplace Worgeen/context-dashboard
```

No app desktop, onde `/plugin` não roda: clique no **+** ao lado da caixa de mensagem, depois **Plugins**, **Add marketplace** com `Worgeen/context-dashboard` e então **Add plugin**.

## Usar

O painel abre sozinho no início da sessão. Para abrir de novo depois de fechar: `/context-dashboard`.

A regra das zonas é uma regra prática da comunidade (a qualidade cai quando o contexto enche demais), não uma medida exata.
