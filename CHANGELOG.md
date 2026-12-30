# Changelog

## [1.15.1] — 2026-12-30

### Corrigido
- fix: **peça vendida sem drop sai da lista de adicionar ao drop** — uma peça do garimpo que vendeu antes de ir pra drop aparecia na lista como disponível. Vendidas saem da lista e da contagem; pra registrar no drop uma venda antiga, tem o "Mostrar as vendidas sem drop" no fim da lista.

### Notas
- Frontend por **OTA #93** (`runtimeVersion` segue `1.0.0`). Sem mudança no backend.

## [1.15.0] — 2026-12-29

### Adicionado
- feat: **tirar vários do rascunho de uma vez** — na seleção da tela de Peças, "Todas" marca tudo que o filtro mostra e a pílula "Tirar do rascunho (n)" completa as selecionadas; a que falhar aparece pelo #p sem segurar as outras. Completar agora exige só o nome: o preço pode vir depois (a postagem avisa "sem preço na legenda").
- feat: **borda laranja no drop agendado** — o card do drop agendado ganha borda e fundo laranja, como o rascunho tem o amarelo.
- feat: **checagem de 20 s lê a legenda** — a volta rápida lista todos os posts com a legenda: vendida ou preço novo atualiza a peça em uns 20 a 30 s, e o "já vendeu" pra quem pede peça vendida sai em segundos. A checagem completa (comentários da última semana, fotos e números) caiu de 10 pra 5 min.

### Corrigido
- fix: **peça recriada pela checagem volta com o #p da legenda** — peça apagada no app voltava pelo post com número novo e não aparecia na busca pelo #p.

### Documentação
- docs: README com tirar do rascunho em lote e checagem de 20 s.

### Notas
- Frontend por **OTA #92** (`runtimeVersion` segue `1.0.0`). Backend por `scp`.

## [1.14.0] — 2026-12-28

### Adicionado
- feat: **baixa automática no Instagram** — marcou a peça como vendida no app: depois de 1 min (dá pra desmarcar, cancelar ou fazer na hora), o robô do emulador da loja troca a legenda pro formato de vendido, posta o story de vendido e tira a peça do destaque de disponíveis. O editor mostra cada etapa e o resultado chega por push. Chave em Ajustes, nasce desligada.
- feat: **fila e direct de 20 em 20 s** — entre uma checagem de 10 min e outra, o servidor olha o contador de comentários de todos os posts e lê os das peças disponíveis que mudaram (todas, até a mais velha). O direct automático sai em segundos em vez de minutos, mesmo se a pessoa já estiver conversando, de registro de qual peça ela pediu. Para sozinha se a cota da Meta passar de 50%.

### Documentação
- docs: README com baixa automática e fila de 20 s.

### Notas
- Frontend por **OTA #89 a #91** (`runtimeVersion` segue `1.0.0`). Backend por `scp`.
- A baixa depende do robô nos Bots (`bots/baixa_venda`), que ainda não foi ligado; até lá a chave fica desligada.

## [1.13.0] — 2026-12-24

### Adicionado
- feat: **garimpo pelo Muse vira rascunho** — `POST /v1/garimpos` registra a compra num bazar e cria as peças como rascunho (custo, origem e data preenchidos); o print de cada peça (`POST /v1/pieces/{id}/photos`) vira capa provisória e nunca vai pro Instagram; a nota do Muse (`PATCH /v1/pieces/{id}/note`) fica na peça, fora da legenda. Rascunho só entra em drop e no dashboard depois de completado no app.
- feat: **API do Muse com chave única** — uma chave Bearer por função: leitura (lê tudo, não escreve) e garimpo (só escreve garimpo). Aparece uma vez na geração, no banco só o hash. O OAuth antigo vale até ser revogado.
- feat: **postar o drop no Instagram pela API oficial** — escolhe data e hora no drop e o servidor posta um carrossel por peça, com a legenda e as fotos do app na hora do post. Sobe as fotos 30 min antes, nunca duplica, para no limite diário e avisa o que ficou pendente. Aceita o token do login unificado da Meta; o token fica só no servidor (`configurar_instagram.py`).
- feat: **Instagram automático** — o servidor lê a conta da loja a cada 10 min (2 min depois de um drop) no lugar do emulador: vendidas, preço, nome, medidas e foto original das peças. Cada mudança chega por push e fica no novo **Histórico** do Hub, com o status da checagem.
- feat: **tela Fila** — quem pede a peça nos comentários ("fila", "quero", "ainda tem?", "minha"…) entra na fila dela, em ordem, com push; outro comentário vira push com o texto. Etiqueta da fila na lista de peças e no editor.
- feat: **mensagem automática** — 1 direct por pessoa por peça com o link do post (texto próprio pra peça vendida) e resposta "@pessoa mandei dm" no comentário; desliga sozinha se o Instagram recusar demais.
- feat: **números do Instagram no dashboard** — seguidores, curtidas por categoria, tempo até vender e posts mais curtidos.

### Modificado
- update: **raspagem pelo emulador virou reserva** — saiu do Hub e foi pra Ajustes → Manutenção; o botão trava e mostra o motivo quando o emulador está fora ou sem conta auxiliar.
- update: listas usam miniatura da foto (~13 KB) em vez da foto cheia.

### Documentação
- docs: README com postagem, garimpo e Instagram automático.

## [1.12.0] — 2026-12-11

### Adicionado
- feat: **fotos do drop** — dentro do drop, sobe o álbum inteiro de uma vez (miniaturas na hora, ordenado pela data da foto) pra uma pasta do drop; escolhe a peça, toca nas fotos na ordem do carrossel e anexa (elas voam pro lugar; a 1ª vira capa se a peça não tem foto). Carrossel reordena segurando e arrastando, editor leve (exposição, contraste, saturação, temperatura) sem estragar o original, seleção em lote (todas/nenhuma, excluir várias).
- feat: **API só leitura pro Muse** (`/brecho/v1`, OAuth 2.0 client credentials) — drops, peças com carrossel e legenda no padrão do brechó, histórico, dashboard, vendas, raspagens e `/export`. Revogar derruba os tokens na hora; rate limit, bloqueio de IP por tentativas, CORS negado, só HTTPS, JSON em ASCII (o cliente do Muse caía com acento cru). Painel em Configurações → Integrações → API do Muse.
- feat: **sem botão de salvar** — peça, drop (data/status) e credencial do Instagram salvam sozinhos enquanto você mexe, com indicador de salvando/salvo/tentando de novo.

### Corrigido
- fix: **log da raspagem não some e volta mais** — voltar pro app abria uma conexão nova sem fechar a velha e as duas se derrubavam a cada ~1,5 s, apagando e redesenhando o log. Agora a reconexão continua de onde parou.
- fix: **post repetido não desfaz a venda** — a #p488 tinha dois posts; o mais antigo chegava depois e desfazia a venda e o tamanho. Vale o post mais novo, e o log mostra `REPETIDA`.

### Documentação
- docs: README com API do Muse, fotos do drop e salvamento automático (e as rotas novas no README do backend)

### Notas
- Frontend por **OTA #67 a #79** (`runtimeVersion` segue `1.0.0`). Backend por `scp`.
- A leitura da legenda com aspas (`comente "fila"`), que fazia o drop novo virar divulgação, foi corrigida no módulo do device (`brecho-scraper-emulador` v1.0.1). A #p488 foi corrigida à mão no banco (vendida, tam 40).

## [1.11.0] — 2026-11-26

### Adicionado
- feat: **busca pelo código da peça** — `p438`, `#p438` ou `#p 438` trazem só a #p438 (exato: `p43` não traz mais a p430–p439); `438` sozinho traz a #p438 e o que tiver 438 no nome. Placeholder da busca vira "Buscar peça ou #p…" (OTA 66).

### Documentação
- docs: README com a busca pelo código #p

## [1.10.1] — 2026-10-31

### Corrigido
- fix: a raspagem procura o link do post também das peças **vendidas** dos drops dos últimos 30 dias — peça cadastrada na mão que vendia antes da raspagem pegar o link ficava sem post pra sempre (4 do drop 13), e o Like + Repost dos Bots precisa do link; as mais velhas ficam de fora pra não descer o feed inteiro

### Documentação
- docs: README com a busca do link das vendidas recentes

## [1.10.0] — 2026-10-26

### Adicionado
- feat: **raspagem pelo emulador com conta auxiliar** — a raspagem saiu do Playwright no servidor (a conta da loja tomou desafio por logar de IP de datacenter) e roda num emulador Android: o app pede, o backend enfileira um job no backend dos Bots, o agente do PC escolhe uma conta auxiliar apta (com fallback se uma falhar) e o device devolve os posts. A **conta da loja nunca é usada**. Duas partes: peças novas no topo do feed + conferência de cada peça à venda pelo link do post (vendido e preço — o Insta ganha nas disponíveis).
- feat: **histórico por peça** — no editor, a linha do tempo do que aconteceu com a peça (criada, nova do Insta, preço mudou, vendida, dividida, conferir venda), com as vendas antigas já registradas.
- feat: **dividir conjunto** — vendeu só uma parte? A parte vira uma peça nova vendida (mesmo drop, data e foto) e o conjunto fica com o preço/custo que sobrou, à venda e com o link. Dashboard, calendário e drops contam certo sozinhos.
- feat: **painel de prontidão** na tela Raspar Instagram — emulador online/offline, contas auxiliares (apta / descansando até HH:MM / bloqueada) e a próxima da vez, no lugar do cartão da sessão antiga do servidor.
- feat: **log da run organizado** — seções (Preparação, Peças novas, Conferindo, O que mudou, Resumo), linhas "rótulo ··· valor", status colorido no começo de cada peça e a linha ao vivo com o preço antigo → novo. A raspagem manda em **lotes de 10** (o app se atualiza durante a run e uma queda não perde o que já foi conferido) e o **parar é imediato**.
- feat: **print da foto limpo** (sem a bolha de repost, o contador "1/3" e a borda do card) e **recaptura de fotos** (modo `fotos`) — rodou 394/394: as vendidas antigas, que estavam sem foto porque usavam o link de imagem do Insta (expira), voltaram a ter foto salva no servidor.

### Corrigido
- fix: **drop fantasma** ("Drop 35" com 39 peças que não abria nem apagava) — a raspagem apagava a data e a foto da peça quando o post vinha sem elas. Não apaga mais, e as datas perdidas foram recuperadas pelo próprio código do post.
- fix: **post sem link** casa pela `#p` e marca a venda (antes era descartado); peça postada sem link é caçada no feed até o drop dela.
- fix: **peça travada** passa a guardar o link do post (antes era ignorada inteira) e, em vez de marcar vendida, avisa **CONFERIR** — conjunto pode vender só uma das peças.
- fix: **foto nova aparece no app** — a URL da foto leva `?v=<data do arquivo>`, então o cache do app não mostra mais a versão velha.

### Documentação
- docs: README descreve a raspagem pelo emulador, o histórico da peça, o dividir conjunto e a recaptura de fotos.

### Notas
- Frontend por **OTA #56 a #65** (`runtimeVersion` segue `1.0.0`). Backend por `scp`. A parte do device mora na stack `quase-nada-bots-device` (módulo `bots/brecho_scraper`, ainda sem repo próprio).

## [1.9.0] — 2026-10-21

### Adicionado
- feat: no **Calendário**, troca de mês **arrastando pro lado** (além das setas) — segue o dedo e completa a transição slide/fade; scroll vertical e toques nos dias seguem normais.

### Corrigido
- fix: **a raspagem roda headed num display virtual (Xvfb)** — o Chromium **headless** estrangulava o scroll infinito do IG (pegava o 1º lote e abortava "incompleta", só pegava na 2ª/3ª vez). Com janela, mesmo virtual, o feed desce **inteiro numa run só**. O stop agora mata a **árvore inteira** de processos (xvfb-run → python → chromium → Xvfb) pra não deixar órfão comendo CPU.
- fix: **o scraper só coleta post de verdade** (ignora as fotos-filho de carrossel). Elas têm `code` mas não `taken_at`; como cada peça é um carrossel de ~5 fotos, o contador de completude batia o total do perfil com ~1/5 dos posts reais e o scroll **parava cedo**, pulando posts antigos — e vendas neles. Voltou a descer o feed inteiro (90 → 385 peças).
- fix: **sem notificação de progresso na raspagem** — sem Live Activity, o backend mandava um push a cada ~15% ("... 14% descendo o feed") poluindo o lock screen. Removido; o progresso aparece só na Live Activity e na tela da Run (+ notificação de conclusão no fim).
- fix: **os logs da tela Run reconectam** quando o WebSocket cai (1006) no meio da run e **saem do "carregando" assim que conectam** (não travam mais nos ~70s de abrir o navegador).

### Notas
- Frontend por **OTA #54** (swipe do calendário) e **#55** (logs da Run); `runtimeVersion` segue `1.0.0`. Backend/worker por `scp`.

## [1.8.0] — 2026-10-02

### Adicionado
- feat: **filtro avançado de peças** — bottom sheet com filtros **combináveis**: estado do drop (sem drop / em algum drop / publicado / agendado / rascunho), **consignado** e **origem** (criada no app / raspada do Insta). Ganha badge de filtros ativos e botão "limpar filtros".

### Corrigido
- fix: **o botão de voltar do header travava no iOS 26** — bug do `react-native-screens` (disparado pela 1ª tela da stack usar `headerShown:false`) matava o back **nativo** depois de mexer/scrollar/abrir outra tela; só o gesto de arrastar da borda voltava. Trocado por um **botão em JS** que chama `goBack()` (que continua funcionando) — fix via OTA, sem rebuild. A barra flutuante do scraper passou a recolher por **timer** e ao **navegar**, em vez de capturar toque (o wrapper problemático do navigator foi removido).
- fix: **autofill do login do Instagram** só preenche na tela de login (quando há campo de senha), **uma vez por campo vazio**, e para se você digitar/tocar — antes reescrevia até o campo de "trocar e-mail".

### Documentação
- docs: README descreve o filtro avançado de peças.

### Notas
- Frontend por **OTA #53** (`runtimeVersion` segue `1.0.0`).

## [1.7.4] — 2026-09-09

### Corrigido
- fix: na tela de **adicionar peças a um drop**, peça **vendida sem drop** agora também aparece na lista. O filtro escondia as vendidas (`!p.vendida`), mas sem drop é sem drop — um drop pode conter peça já vendida (registro retroativo). Peça que já está em outro drop continua fora.

### Notas
- Frontend por **OTA #48** (`runtimeVersion` segue `1.0.0`).

## [1.7.3] — 2026-09-09

### Corrigido
- fix: **o scraper agora desce o feed inteiro** em vez de parar em 90%. O corte de 90% assumia que os últimos 10% eram reels/fixados; em perfis sem reels isso deixava posts reais de fora (parava em 348 de 385). Agora vai até o fim de verdade (re-arma o carregador enquanto não chega no total do perfil; só para ao pegar tudo ou quando o feed trava de vez). Confirmado 385/385. A trava de raspagem incompleta (< 50%) continua.

### Notas
- Mudança só no worker (deploy por `scp`); sem OTA. A run fica um pouco mais longa por descer o feed completo.

## [1.7.2] — 2026-09-08

### Corrigido
- fix: **editor da peça não briga mais com o teclado** — arrastar pra rolar mantém o teclado (só o toque de verdade fecha) e, ao focar qualquer campo, o editor sobe pra deixá-lo acima do teclado (o campo de legenda, o mais embaixo, rola até o fim). O rodapé Salvar/Excluir já ficava acima do teclado.
- fix: **adicionar peças a um drop não lista mais peça de outro drop** — o filtro só excluía as peças do próprio drop, então peça já em outro drop (mesmo agendado) aparecia e podia ser "roubada"; agora só lista peça sem drop nenhum.

### Adicionado
- feat: **contador do filtro na aba de Peças** — embaixo dos chips, mostra quantas peças o filtro/busca/categoria atual deixou na lista.
- feat: na tela de **adicionar peças ao drop**, mostra o total de **peças disponíveis (sem drop)**.

### Notas
- Frontend por **OTA #47** (`runtimeVersion` segue `1.0.0`).

## [1.7.1] — 2026-09-05

### Modificado
- perf: **conectar o Instagram ficou ~7x mais rápido** — a validação da sessão no reconectar passou a usar uma **requisição HTTP** (~3s, com algumas tentativas) em vez de abrir um navegador inteiro (~40s). Connect caiu de ~40-55s pra ~6s; o check HTTP e o navegador concordam no veredito.
- update: o **cartão de status da sessão** (tela Sincronizar) vai direto pra "verificando…" em vez de piscar um "conectado (não verificado)" antes de checar — fim do "tem sessão / não tem".

### Notas
- Worker por `scp`; frontend por **OTA #43** (`runtimeVersion` segue `1.0.0`).

## [1.7.0] — 2026-09-04

### Adicionado
- feat: **cartão de status da sessão do Instagram** na tela Sincronizar — mostra a **@conta** conectada e se a sessão está viva (verde "pode rodar" / vermelho "reconecte"), com checagem ao vivo no IG por **requisição HTTP** (~2s, sem abrir navegador) em vez do Chromium (~30s). O connect passa a guardar o **@usuário** (só o rótulo, nunca a senha) pra mostrar de qual conta é a sessão.
- feat: **"i" de ajuda nas métricas** do Dashboard e do Calendário — um ícone clicável do lado dos termos menos óbvios (margem, ROI, taxa de venda, CMV, ticket médio…) abre um pop-up curto explicando o termo (o que é, a fórmula, um exemplo); fecha no botão ou tocando fora.
- feat: **aviso de atualização OTA na tela de Ajustes** — ao abrir, checa se há OTA mais nova e mostra um card "Atualização disponível" com botão pra baixar e reabrir já atualizado; o rodapé ganha o estado da versão (verificando / atualizado / desatualizado / baixando).

### Modificado
- update: **splash escuro** (fundo #0F0F0F). Muda o nativo — só aparece num **build** novo, não vai por OTA.

### Documentação
- docs: README descreve o cartão de status da conta, o "i" das métricas e o aviso de OTA.

### Notas
- Frontend por **OTA #33** (`runtimeVersion` segue `1.0.0`); backend/worker por `scp`.

## [1.6.1] — 2026-08-28

### Corrigido
- fix: **reconectar o Instagram não falha mais à toa** — o IG invalida uma sessão recém-criada no 1º acesso de um IP diferente (o celular cria a sessão, o worker abre pelo proxy) e apaga o sessionid; antes isso virava "sem sessão" mesmo com os cookies perfeitos. Agora a validação **re-injeta + re-navega 3× com backoff** (15s, 30s) antes de desistir, e só reporta **sem sessão** (exit 3) quando a sessão realmente não valida — em vez de fingir que "conectou"

### Notas
- Mudança só no worker (deploy por `scp`); sem OTA e sem mudança nativa. `runtimeVersion` segue `1.0.0`.

## [1.6.0] — 2026-08-19

### Adicionado
- feat: **sessão inválida do Instagram vira "sem sessão"**, não erro — quando o feed não carrega, o worker identifica a causa real (login/checkpoint/conta indisponível) e a run é marcada como **sem sessão** em toda a stack (aviso, Live Activity e histórico de runs), com cor de alerta: é só reconectar
- feat: na **conta do Instagram**, o **usuário** ficou editável (renomear apaga a credencial antiga antes de salvar) e a **senha** ganhou olho de ver/ocultar
- feat: o **login do Instagram não conecta sozinho** — preenche e loga na WebView, mas só captura a sessão ao tocar em **Conectar**, pra resolver captcha/checkpoint/confirmar email antes e nunca capturar uma sessão inválida

### Documentação
- docs: README atualiza o fluxo de conectar Instagram e descreve o estado "sem sessão"

### Notas
- Frontend por **OTA #31** (`runtimeVersion` segue `1.0.0`); a parte do worker (sem sessão) vai por `scp`. Sem mudança nativa.

## [1.5.2] — 2026-08-18

### Corrigido
- fix: **scraper só coleta post da própria conta** do brechó — o IG serve posts de outras contas junto no scroll (sugestão/tag/reels relacionados) e eles viravam peça (ex.: um "Bazar" de outra loja); agora o coletor filtra pelo `user.username` da conta

### Notas
- Mudança só no worker (deploy por `scp`); sem OTA e sem mudança nativa. `runtimeVersion` segue `1.0.0`.

## [1.5.1] — 2026-08-16

### Adicionado
- feat: **seleção múltipla** na tela de Peças — segurar uma peça mostra "Selecionar" (ou o botão no topo), entra no modo de seleção (check + borda), e apaga **várias de uma vez** com confirmação

### Corrigido
- fix: **duplo-toque no botão de importar** (carrossel) não duplica mais a importação — trava síncrona por ref, além do botão já desabilitar no loading

### Notas
- Sem mudança nativa: entregue por OTA #29 (`runtimeVersion` segue `1.0.0`).

## [1.5.0] — 2026-08-13

### Adicionado
- feat: **Live Activity com anel de progresso** (roda que preenche + % no miolo) na cor do brechó — lock screen, ilha compacta, minimal e expandida; **precisa de build nativo** (não vai por OTA)

### Modificado
- update: no **calendário de vendas**, ao escolher um dia a tela desce suave até o começo da lista de peças (meses maiores não escondem mais as vendas embaixo da dobra)

### Corrigido
- fix: worker marca **"sem sessão" como erro** em vez de "finalizado" — sessão do Instagram expirada não vira mais sucesso mentiroso; o app pede pra reconectar
- fix: anel do LA não corta na ilha compacta, fecha limpo no 100% e a logo não serrilha (interpolation)

### Documentação
- docs: guia do Live Activity com anel pra replicar no app Bots (`docs/LIVE_ACTIVITY_ANEL.md`)

### Notas
- **Este release tem mudança nativa** (o Live Activity): exige **build** (feito no perfil `preview`); `runtimeVersion` segue `1.0.0`, então os OTAs continuam compatíveis. O resto (calendário, worker) foi por OTA #28 + `scp`.

## [1.4.0] — 2026-08-05

### Adicionado
- feat: **projeção de lucro líquido** nos cards de drop (além da projeção de faturamento, se tudo vender); as projeções somem quando o drop esgota

### Corrigido
- fix: **scraper não estabiliza cedo** — a completude passa a ser guiada pelo total de posts do perfil; se o carregamento infinito do IG não engatar (empaca nos primeiros), ele re-arma o carregador e insiste, e no limite aborta com erro (raspagem incompleta) em vez de reconciliar meia raspagem achando que é o feed inteiro

### Notas
- Sem mudança nativa: `runtimeVersion` segue em `1.0.0`; entregue por OTA (frontend, OTA #26) + `scp` (backend + worker)

## [1.3.0] — 2026-07-31

### Adicionado
- feat: **dashboard filtrável por período** — pills (Tudo, 30 dias, Este ano, Ano passado) + um **calendário de faixa** personalizado; as métricas de venda (faturamento, lucro, margem, ROI, ticket, por drop/categoria) passam a considerar só o que vendeu na janela (pela data da venda), com fade rápido na troca; o estoque segue como snapshot atual

### Modificado
- update: no calendário de vendas, ao desmarcar o dia o scroll volta pro topo animado em vez do salto seco

### Corrigido
- fix: filtro **"sem drop"** das peças agora conta também o drop histórico (pela data do post) — peça raspada não vaza mais como "sem drop"

### Notas
- Sem mudança nativa: `runtimeVersion` segue em `1.0.0`; entregue por OTA (frontend, OTA #25) + `scp` (backend)

## [1.2.0] — 2026-07-29

### Adicionado
- feat: **calendário de vendas** — captura a data da venda (editável, com data estimada que pede confirmação), tela navegável por mês com vendas por dia, custo/lucro por peça e métricas do mês (faturamento, lucro, margem e ROI)
- feat: **conta do Instagram com auto-login** salva no aparelho (login+senha no SecureStore, nunca no servidor) — reconecta num toque preenchendo e logando sozinho, resolvendo o vai-e-volta do checkpoint/confirmar email
- feat: **busca tolerante** nas peças — ignora acento, aceita palavras em qualquer ordem e tolera typo leve (subsequência); casa por nome e categoria (PT e traduzida)
- feat: **teclado desce** ao arrastar/tocar fora do input (lista de peças, editor, conta do Instagram e carrossel de nomear)

### Modificado
- update: **editor de peça repaginado** em seções (a peça, preço, medidas e detalhes, organização, venda, legenda do post)

### Corrigido
- fix: **calendário do editor** não trava mais entre trocas de mês e o clique rápido não some o nome do mês (mês+ano num estado só, com o vira-ano dentro do updater)
- fix: **data do editor** (meses, dias da semana e placeholder) traduzindo conforme o idioma selecionado
- fix: **worker** lê o total de posts pela página do perfil — removido o `web_profile_info` que às vezes dava 400 por bug do IG

### Notas
- Sem mudança nativa: `runtimeVersion` segue em `1.0.0`; entregue por OTA (frontend, OTA #18) + `scp` (worker)

## [1.1.0] — 2026-07-28

### Adicionado
- feat: **tema claro/escuro** no app inteiro, com troca animada (fade de "cortina" no driver nativo) e persistência
- feat: **idioma PT/EN** com transição de embaralhar letras (scramble); categorias traduzidas por dicionário (pela 1ª palavra do nome) e filtro reordenado alfabético pelo idioma ativo
- feat: **tela de Configurações** (engrenagem no Hub) com cards de tema e idioma
- feat: **notificações em PT/EN** conforme o idioma selecionado no app (o app manda o idioma, o backend responde localizado)
- feat: **contador OTA** no rodapé do Settings (sobe a cada `eas update` — prova de qual bundle está rodando de fato)

### Corrigido
- fix: scraper não reporta mais 0 posts como "finalizado" (raspagem incompleta mascarada de sucesso) — agora vira erro; o interceptador do feed colhe de mais endpoints além do graphql

### Removido
- chore: card de servidor (URL/token) do Settings — são fixos/embutidos no build

### Notas
- Sem mudança nativa: `runtimeVersion` segue em `1.0.0`; tudo entregue por OTA (frontend) + `scp` (backend/worker)

## [1.0.5] — 2026-07-26

### Corrigido
- fix: ajustes na tela de drops
  - no seletor de drop da peça, drops já **publicados** não aparecem (mantém o que a peça já está)
  - "adicionar peças" ao drop lista só peças manuais **disponíveis** (vendida não entra em drop novo)
  - salvar drop volta pra lista de drops

### Manutenção
- chore: alinha `package.json` e `backend/app.py` na versão (tinham ficado em 1.0.3 no bump parcial do 1.0.4)

## [1.0.4] — 2026-07-26

### Corrigido
- fix: **parar** um bot pelo app agora é **Ctrl+C** (SIGINT) — mostra o saldo e sai limpo, sem virar erro

### Manutenção
- chore: script do 2º túnel SSH (`:1081`) pro dm-followers (proxy residencial dedicado)

## [1.0.3] — 2026-07-22

### Corrigido
- fix: scraper resiliente aos perrengues do Instagram — 4 camadas no início da raspagem pra o worker não morrer com a instabilidade/bugs do IG:
  - tolera o `web_profile_info` dando 400 (bug de categoria de negócio do IG) e segue pela raspagem por scroll
  - lê o total de posts do topo do perfil (og:description/header) quando a API falha — recupera a % da barra
  - navegação com retry (fallback pra `wait_until="commit"` quando o IG aborta o carregamento com `ERR_ABORTED`)
  - espera o grid do feed renderizar antes de scrollar, evitando parar nos ~12 primeiros posts numa página crua

### Notas
- Mudança só no worker (deploy por `scp` no servidor); o app/OTA não muda, `runtimeVersion` segue em `1.0.0`

## [1.0.2] — 2026-07-10

### Adicionado
- feat: Live Activity usa o bundle do build — o app manda o próprio bundle (`.dev` / `.preview`) junto com o push token e o server usa como tópico do APNs, então os dois builds convivem sem brigar pelo `APNS_BUNDLE_ID`

### Notas
- `APNS_BUNDLE_ID` do `.env` vira apenas **fallback** (app antigo que não manda bundle); só bundles com prefixo `app.quasenada.brecho` são aceitos
- Sem mudança nativa: `runtimeVersion` segue em `1.0.0` e a correção foi entregue por **OTA** + deploy do backend

## [1.0.1] — 2026-07-10

### Adicionado
- feat: OTA via expo-updates — mudanças de JS chegam ao app pela internet, sem build nem loja (só o nativo ainda exige build)

### Corrigido
- fix: splash preenche a tela com o fundo laranja da marca (logo no tamanho certo)
- fix: widget do scraper desmonta ao parar a run (não fica mais preso na última %)
- fix: Hub mostra o total de drops (manuais + publicados), não só os manuais

### Notas
- `runtimeVersion` fixado em `1.0.0` (desacoplado da versão de vitrine) pra manter o OTA compatível com os builds já instalados
- Live Activity: `APNS_BUNDLE_ID` do servidor apontando pro bundle `.preview`

## [1.0.0] — 2026-07-10

Primeira versão cheia do Quase Nada Brechó — o lançamento.

### Adicionado
- feat: sincronização unificada com o app como fonte única da verdade — o worker virou raspador puro e o backend passou a reconciliar (casa por `#p` → `code` → nome); a planilha virou espelho gerado do app
- feat: log rico por peça na run (NOVA/RELACIONADA/ATUALIZADA/VENDIDA com diffs e TRAVADA pras travadas)
- feat: código `#p` sequencial por peça, com backfill do acervo e leitura de volta da legenda
- feat: template da peça com o código `#p` nas hashtags e VENDIDA em destaque
- feat: prévia real do dry-run (roda idêntico ao normal, só dá rollback em vez de gravar)
- feat: raspagem completa (`--full`) que re-lê o feed e recaptura as fotos quando os links do Insta expiram
- feat: trava de raspagem dupla (409 no backend + botões desabilitados no app)
- feat: reconexão automática dos logs ao vivo ao voltar do segundo plano
- feat: Live Activity nativa e widget flutuante interativo de progresso
- feat: categorias do dashboard viram atalho pra tela de peças já filtrada

### Modificado
- update: histórico polido — 3 métricas (atualizadas, relacionadas, vendidas), chips e filtros animados
- update: tela de peças com filtro animado e pílulas com press; dog do pull-to-refresh reposicionado

### Removido
- chore: gerador automático de drops (endpoint, backend, tela, rota e client)

### Documentação
- docs: README atualizado pra refletir a sincronização unificada e sem o gerador
