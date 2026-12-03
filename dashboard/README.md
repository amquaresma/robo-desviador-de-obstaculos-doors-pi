# Site e painel

HTML, CSS e JavaScript sem framework e sem build: os arquivos são servidos como estão.

| Arquivo | Conteúdo |
|---|---|
| `index.html` | Página inicial do projeto |
| `dashboard.html` | Painel do robô |
| `assets/config.js` | Endereço da API, robô, vídeo do pitch, caderno e repositório |
| `assets/sim.js` | Simulador: pista, sensores, motores e a lógica de decisão do firmware traduzida para JavaScript |
| `assets/landing.js` | Simulação da abertura e player do vídeo |
| `assets/dashboard.js` | Painel: fontes de dados, gráficos, histórico e reprodução |
| `assets/tema.js` | Tema claro e escuro (guarda a escolha no navegador) |
| `assets/base.css`, `landing.css`, `painel.css` | Estilos |
| `assets/fonts/` | Fonte Archivo (licença OFL) |
| `assets/img/` | Fotos do robô e da pista |
| `assets/doc/` | Caderno de projeto em PDF |

## Página inicial

Abre com o robô andando na pista dentro do navegador. A simulação usa os mesmos limites, tempos e regras da `decidir()` do firmware; o que é simulado é o mundo (eco dos sensores e movimento das rodas). Clicar na pista põe ou tira obstáculos.

## Painel

Três fontes de dados alimentam os mesmos cartões:

| Fonte | De onde vem |
|---|---|
| Ao vivo | API, a cada 1 s, pegando todas as leituras novas (`/robots/{id}/telemetry`) |
| Demonstração | Simulador no navegador, sem API e sem robô (`dashboard.html?demo=1`) |
| Reprodução | Uma sessão gravada, com tocar/pausar, velocidade (0,5× a 4×) e barra de tempo |

Cartões: decisão atual e há quanto tempo, vista de cima com os três feixes, PWM de cada motor, distâncias e PWM no último minuto (passe o mouse para ver os valores), sequência colorida de decisões, tempo em cada tipo de decisão, resumo (leituras por segundo, manobras de ré, menor distância à frente, lado mais desviado), registro de trocas de decisão e histórico de sessões com reprodução e download em CSV.

O endereço da API pode ser trocado sem editar arquivos: botão **Conexão** no painel, ou `dashboard.html?api=https://...`. Fica salvo só naquele navegador.

## Testar no computador

```bash
cd dashboard
python -m http.server 5500
```

Abra http://localhost:5500. Para o painel ao vivo, a API precisa estar rodando (veja `backend/`).

## Publicação

O site é publicado no **GitHub Pages** direto da branch `main`. Para ativar, uma vez só: **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)` → Save**.

Endereço: `https://amquaresma.github.io/robo-desviador-de-obstaculos-doors-pi/dashboard/`

O arquivo `.nojekyll` na raiz faz o GitHub servir os arquivos como estão. O site é estático; os dados ao vivo vêm da API. Com a API desligada, o painel mostra o aviso e oferece o modo demonstração.
