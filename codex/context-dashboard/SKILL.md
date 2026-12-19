---
name: context-dashboard
description: Mostra ou atualiza o painel de contexto, tokens e limites da conversa atual na aba Codex.
---

Execute `node "<diretório desta skill>/dashboard.mjs"` no ambiente da conversa. O programa confere o identificador da sessão e grava uma leitura pontual. Se falhar, informe o erro. Nunca tente adivinhar a conversa pela pasta de trabalho ou pela hora.

Use o caminho absoluto devolvido em uma referência visualize{"path":"CAMINHO"} na resposta final. Para atualizar, execute o programa novamente e apresente a nova leitura.
