# Painel do Codex Desktop no Windows

Com Node.js instalado e disponível no PowerShell, execute na raiz deste repositório para instalar ou atualizar a skill pessoal:

```powershell
$destino = Join-Path $env:USERPROFILE '.agents/skills/context-dashboard'
New-Item -ItemType Directory -Force -Path $destino | Out-Null
Copy-Item -Path './codex/context-dashboard/*' -Destination $destino -Force
```

Para abrir um painel lateral por conversa em todos os projetos, acrescente a instrução abaixo ao seu `~/.codex/AGENTS.md` pessoal:

> No primeiro turno de cada conversa principal local do Codex Desktop neste Windows, inclusive conversas sem projeto, execute no host Windows `& "$env:USERPROFILE/.agents/skills/context-dashboard/open-panel.ps1"`. Use a aprovação normal do ambiente para o servidor local. Passe a URL impressa a `open_in_codex` com alvo browser e posição right. Abra uma única vez por conversa e respeite pedidos para fechar ou ocultar. Subagentes não abrem painéis. Use a visualização no corpo da resposta somente a pedido.

O painel consulta os registros locais da conversa a cada dois segundos enquanto está visível. A árvore mostra os subagentes de tarefa e o último estado registrado de cada um.
