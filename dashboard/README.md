# Landing page e dashboard

HTML, CSS e JavaScript sem framework.

| Arquivo | Conteúdo |
|---|---|
| `index.html` | Landing page do projeto |
| `dashboard.html` | Painel ao vivo: estado, sensores, motores e histórico |
| `assets/config.js` | Endereço da API e id do robô |
| `assets/dashboard.js` | Consulta `GET /robots/{id}/latest` a cada 1 s e `GET /sessions` a cada 10 s |
| `assets/style.css` | Estilo das duas páginas |

Para testar, rode a API (veja `backend/`), confira `API_URL` em `assets/config.js` e abra `index.html` no navegador.

## Publicação

O site é publicado no **GitHub Pages** direto da branch `main`. Para ativar, uma vez só: **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)` → Save**.

Endereço: `https://amquaresma.github.io/robo-desviador-de-obstaculos-doors-pi/dashboard/`

O arquivo `.nojekyll` na raiz faz o GitHub servir os arquivos como estão, sem processar.

O site é estático; os dados vêm da API. Se a API estiver desligada, o painel mostra **OFFLINE**.

## Histórico de sessões

| Coluna | Origem |
|---|---|
| Duração (s) | Tempo entre o início da sessão e a última leitura recebida |
| Manobras de ré | Quantas vezes o robô entrou em um estado de ré (`RE_FRENTE`, `RE_BUSCA`, `DESTRAVA_RE`, `ESCAPE_RE`) |
