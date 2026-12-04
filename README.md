# context-dashboard

Painel de contexto para o Claude Code (mod). No app desktop, mostra em barras SVG com gradiente verde → âmbar → vermelho:

- **Contexto principal:** tokens usados, a zona (Aquecendo, Bom, Ponto ideal 360K–420K, No limite até 450K, Zona ruim) e quanto falta para o ponto ideal.
- **O que ocupa:** barra empilhada com Sistema, Ferramentas, MCP, Memória, Skills e Mensagens.
- **Limites:** uso de 5h e 7d e o custo estimado da sessão.
- **Ranking de consumo:** todos os agentes da sessão por tokens, do mais caro ao mais barato.
- **Subagentes:** o lote atual em árvore (subagente que abre outro aparece embaixo dele), com tarefa, modelo, esforço, tokens, % da janela e a marca de 400K. Cabeçalho "1 rodando · 2 concluídos"; quem termina fica na tela marcado ✓ concluído, ✗ falhou ou ■ parado, com a duração, até o próximo lote começar. Workflows aparecem como grupos.
- **Recentes:** lista recolhível (clique, ou tecla `r`) com os últimos 20 agentes concluídos, por lote, com o começo do relatório final. Só da sessão atual.

No terminal, aparece o mesmo painel em barras coloridas. Os limites das zonas ficam no topo de `hooks/zones.ts`.

**Configuração opcional:** `keepSeconds` (Manter concluídos, em segundos). Com 60, cada agente concluído fica 60 s na seção ao vivo, com contagem regressiva, e depois vai para Recentes. Padrão 0: espera o próximo lote.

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
