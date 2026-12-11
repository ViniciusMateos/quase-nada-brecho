# Quase Nada Brechó — Backend

API de gestão do brechó: cataloga peças (com foto), organiza em **drops** e agenda
o cronograma. Fonte de verdade = SQLite (`data/brecho.db`); imagens em `data/uploads`
(servidas em `/uploads`).

## Rodar local

```bash
python -m venv .venv && source .venv/Scripts/activate   # Windows (Git Bash)
pip install -r requirements.txt
export BRECHO_API_TOKEN=dev-token          # opcional no dev
uvicorn app:app --reload --port 8020
```

Health: `GET http://localhost:8020/health`

## Auth

Header `Authorization: Bearer <BRECHO_API_TOKEN>` em tudo (menos `/health` e `/uploads`).

## Endpoints

| Método | Rota | O que faz |
|--------|------|-----------|
| GET | `/brecho/dashboard` | KPIs (faturamento, lucro, ROI, estoque) + por drop / categoria |
| GET | `/brecho/pecas` | lista todas as peças |
| POST | `/brecho/pecas` | cria peça |
| PUT | `/brecho/pecas/{id}` | edita peça |
| DELETE | `/brecho/pecas/{id}` | remove peça |
| POST | `/brecho/pecas/{id}/imagem` | upload da foto (multipart `file`) |
| GET | `/drops` | lista drops (com contagem de peças) |
| GET | `/drops/{id}` | drop + suas peças |
| POST | `/drops` | cria drop |
| PUT | `/drops/{id}` | edita drop (nome, data, status, ordem) |
| DELETE | `/drops/{id}` | remove drop (peças ficam sem drop) |
| PUT | `/drops/{id}/pecas` | define exatamente as peças do drop |
| POST | `/drops/gerar` | **gera drops automaticamente** e distribui as peças |
| GET | `/drops/{id}/fotos` | fotos do drop (pasta + carrossel de cada peça) |
| POST | `/drops/{id}/fotos` | sobe uma foto pra pasta do drop (multipart `file`) |
| POST | `/drops/{id}/fotos/lote` | várias de uma vez: `{acao: atribuir\|excluir, ids, peca_id}` |
| PUT | `/drops/fotos/{id}` | põe a foto numa peça (`{peca_id}`; `null` = volta pra pasta) |
| PUT | `/drops/pecas/{peca_id}/fotos-ordem` | reordena o carrossel (`{ids}` = lista completa) |
| GET | `/drops/fotos/{id}/previa` | prévia 900px com `exposicao`, `contraste`, `saturacao`, `temperatura` |
| POST | `/drops/fotos/{id}/editar` | aplica os ajustes (sempre a partir do original; tudo 0 = original) |
| POST | `/drops/fotos/{id}/mover` | anda uma posição no carrossel (`{direcao: -1\|1}`) |
| DELETE | `/drops/fotos/{id}` | apaga a foto (e os arquivos) |
| GET | `/brecho/api-externa` | painel da API do Muse (credenciais, acessos, IPs bloqueados) |
| POST | `/brecho/api-externa/credenciais` | gera credencial (`{nome, substituir}`; o secret aparece 1x) |
| POST | `/brecho/api-externa/credenciais/{id}/revogar` | revoga (derruba os tokens na hora) |
| WS | `/runs/{id}/logs?token=…&desde=N` | log ao vivo; com `desde` abre com `[inicio] K` e manda só o que falta |

## API do Muse (`/v1`, só leitura)

OAuth 2.0 client credentials: `POST /v1/oauth/token` → JWT de 30 min (escopos `read:drops
read:pieces read:finance read:history`). Rotas: `/drops`, `/drops/{id}`, `/drops/{id}/pieces`,
`/drops/{id}/photos`, `/pieces`, `/pieces/{id}` (aceita `p490`/`#p490`), `/pieces/{id}/history`,
`/dashboard`, `/sales`, `/scraper-runs`, `/export` e `/photos/<arq>` (URL assinada, 1 h). JSON em
ASCII, 60 req/min, 10 falhas em 5 min bloqueiam o IP por 15 min, CORS negado, HTTP puro = 403.

### `POST /drops/gerar`

```jsonc
{
  "qtd_drops": 6,            // OU "por_drop": 10
  "data_inicio": "2026-07-08",
  "intervalo_dias": 7,       // semanal
  "peca_ids": null,          // null = todas as peças sem drop
  "prefixo_nome": "Drop",
  "status": "agendado"
}
```

Embaralha as peças e reparte o mais uniforme possível (65 em 6 → `[11,11,11,11,11,10]`),
criando os drops já com as datas do cronograma.

## Variáveis de ambiente

- `BRECHO_API_TOKEN` — token da API
- `BRECHO_DATA_DIR` — onde ficam o banco e as imagens (default: `./data`)
- `BRECHO_API_JWT_SECRET` — chave de assinatura dos tokens da API do Muse (sem ela, o backend
  gera e guarda uma em `data/.api_jwt_secret`, modo 0600)
