# Radar de concursos — dados públicos

Lista de concursos usada pelo app **Lumen Plan**.

- **Fontes:** Instituto AOCP e Cebraspe (listas públicas de concursos dos sites das bancas); Diários Oficiais estaduais (ES, AP, AM, GO, MT, SE e AL); Diário Oficial da União (Imprensa Nacional, in.gov.br, Seção 3) — editais e autorizações; PNCP (pncp.gov.br) — contratos de bancas para realizar concurso público (concursos previstos).
- **Diários Oficiais estaduais:** São Paulo (busca pública do DOE-SP) e AP, AM, ES, GO, MT (busca pública de cada diário).
- **Somente concursos públicos** (federais, estaduais e municipais). Processos seletivos, vestibulares, residências e serviços acessórios ficam de fora.
- **Atualização:** automática, 2 vezes ao dia, pelo GitHub Actions (`.github/workflows/coletar.yml`).
- **Arquivo:** `concursos.json`.

- **Leitura dos editais:** o coletor abre o edital de cada concurso para completar vagas, cargos e data da prova (`coletor/editais.mjs`). Primeiro por regras; se elas não acharem, e houver o segredo opcional `GEMINI_API_KEY` no repositório, a IA gratuita do Google lê o PDF. Cada edital é lido uma vez (`editais-lidos.json`).

Os dados são um resumo automático. Sempre confira o edital oficial no link de cada item.
