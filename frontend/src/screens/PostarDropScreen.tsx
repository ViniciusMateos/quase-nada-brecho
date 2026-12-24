import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, FlatList, KeyboardAvoidingView, Linking, Platform, ScrollView, StyleSheet, Text, TextInput,
  TouchableOpacity, View,
} from 'react-native';
import { Image } from 'expo-image';
import { RouteProp, useFocusEffect, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { api, PainelPostagem, PecaPostagem, ResultadoAgendar, SituacaoPublicacao } from '@/lib/api';
import { baseUrl, msgErro } from '@/lib/apiClient';
import { dataHora, hojeISO, paraEpoch, textoResumo } from '@/lib/postagem';
import { type Cores } from '@/theme';
import { useTheme } from '@/theme-context';
import { useI18n } from '@/i18n';
import { Aparece, Botao, Card, Pill, Pulsar } from '@/ui/components';
import { CampoData } from '@/ui/CampoData';
import { LoadingDog, TelaCarregando } from '@/ui/LoadingDog';
import type { RootStackParamList } from '@/navigation/RootNavigator';

// "2130" → "21:30" enquanto digita
function mascaraHora(v: string): string {
  const d = v.replace(/\D/g, '').slice(0, 4);
  return d.length > 2 ? `${d.slice(0, 2)}:${d.slice(2)}` : d;
}

// peça que precisa de ajuste pra sair (sem foto, formato, vendida…); a que já está no Instagram não conta
const naoVaiSair = (p: PecaPostagem) =>
  !!p.bloqueio && !p.no_instagram && (p.status === 'pendente' || p.status === 'falhou');

// Conferir e agendar as peças do drop no Instagram. Esta tela É a confirmação: mostra cada peça com
// as fotos na ordem, a legenda e o que ficaria de fora; o botão de baixo manda tudo de uma vez.
// Quem publica na hora é o servidor — aqui só acompanha.
export function PostarDropScreen() {
  const { colors } = useTheme();
  const { t } = useI18n();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const { dropId } = useRoute<RouteProp<RootStackParamList, 'PostarDrop'>>().params;

  const [painel, setPainel] = useState<PainelPostagem | null>(null);
  const [conta, setConta] = useState<SituacaoPublicacao | null>(null);
  const [erro, setErro] = useState(false);
  const [base, setBase] = useState('');
  const [agoraMesmo, setAgoraMesmo] = useState(false);
  const [data, setData] = useState(hojeISO());
  const [hora, setHora] = useState('21:00');
  const [desmarcadas, setDesmarcadas] = useState<Set<number>>(new Set());
  const [abertas, setAbertas] = useState<Set<number>>(new Set());
  const [enviando, setEnviando] = useState(false);
  const [ocupada, setOcupada] = useState<number | null>(null);     // peça com ação em andamento
  const [resultado, setResultado] = useState<ResultadoAgendar | null>(null);
  const relogio = useRef(0);          // diferença entre o relógio do servidor e o do aparelho (s)
  const lista = useRef<FlatList<PecaPostagem>>(null);

  useEffect(() => { baseUrl().then(setBase); }, []);

  const carregar = useCallback(async () => {
    try {
      const p = await api.postagemDrop(dropId);
      relogio.current = p.agora - Date.now() / 1000;
      setPainel(p); setErro(false);
    } catch { setErro(true); }
  }, [dropId]);
  const carregarConta = useCallback(() => api.situacaoPublicacao().then(setConta).catch(() => {}), []);
  useFocusEffect(useCallback(() => { carregar(); carregarConta(); }, [carregar, carregarConta]));

  // publicou mais uma → a conta do limite mudou
  const publicadas = painel?.pecas.filter((p) => p.status === 'publicada').length ?? 0;
  useEffect(() => { if (publicadas) carregarConta(); }, [publicadas, carregarConta]);

  // a data do drop já vem preenchida (se ainda não passou)
  useEffect(() => {
    api.getDrop(dropId).then((d) => { if (d.data && d.data.slice(0, 10) >= hojeISO()) setData(d.data.slice(0, 10)); }).catch(() => {});
  }, [dropId]);

  // acompanha sozinho: rápido quando está montando ou publicando, devagar enquanto só espera a hora
  const ritmo = useMemo(() => {
    if (!painel) return 0;
    const naFila = painel.pecas.filter((p) => p.status === 'agendada' || p.status === 'publicando');
    if (painel.teste?.estado === 'rodando' || naFila.some((p) => p.status === 'publicando')) return 4000;
    const prox = Math.min(...naFila.map((p) => p.publicar_em ?? Infinity));
    if (!naFila.length) return 0;
    return prox - painel.agora < 35 * 60 ? 5000 : 30000;
  }, [painel]);
  useFocusEffect(useCallback(() => {
    if (!ritmo) return undefined;
    const id = setInterval(carregar, ritmo);
    return () => clearInterval(id);
  }, [ritmo, carregar]));

  const pecas = painel?.pecas ?? [];
  const podem = pecas.filter((p) => p.pode_agendar);
  const marcadas = podem.filter((p) => !desmarcadas.has(p.peca_id));
  const naFila = pecas.filter((p) => p.status === 'agendada');
  const barradas = pecas.filter(naoVaiSair);
  const conectado = !!painel?.conta.conectado;
  const quando = agoraMesmo ? null : paraEpoch(data, hora);
  const passou = quando != null && quando < Date.now() / 1000 + relogio.current - 60;
  const erroQuando = agoraMesmo ? null : quando == null ? t('post.badTime') : passou ? t('post.past') : null;
  const sobra = conta?.cota ? Math.max(0, conta.cota.total - conta.cota.usado) : null;

  function alternar(id: number) {
    setDesmarcadas((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  }

  async function agendar() {
    if (enviando || !marcadas.length || erroQuando) return;
    setEnviando(true);
    try {
      const em = agoraMesmo ? Date.now() / 1000 + relogio.current : (quando as number);
      const r = await api.agendarPostagem(dropId, em, marcadas.map((p) => p.peca_id));
      setResultado(r);
      await carregar();
      lista.current?.scrollToOffset({ offset: 0, animated: true });
    } catch (e) {
      Alert.alert(t('common.oops'), msgErro(e, t('post.err')));
      await carregar();             // sem resposta não quer dizer que não agendou: mostra o estado de verdade
    } finally { setEnviando(false); }
  }

  async function acao(id: number | null, fn: () => Promise<unknown>) {
    setOcupada(id);
    try { await fn(); } catch (e) { Alert.alert(t('common.oops'), msgErro(e, t('post.err'))); }
    await carregar();
    setOcupada(null);
  }

  function cancelarTudo() {
    Alert.alert(t('post.cancelTitle'), t('post.cancelMsg', { n: naFila.length }), [
      { text: t('post.keep'), style: 'cancel' },
      { text: t('post.cancelDo'), style: 'destructive', onPress: () => { setResultado(null); acao(null, () => api.cancelarPostagem(dropId)); } },
    ]);
  }

  function liberar(p: PecaPostagem) {
    Alert.alert(t('post.releaseTitle'), t('post.releaseMsg'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('post.releaseDo'), onPress: () => acao(p.peca_id, () => api.liberarPostagem(dropId, p.peca_id)) },
    ]);
  }

  if (!painel) {
    return erro ? (
      <View style={[styles.tela, { padding: 24, gap: 16 }]}>
        <Text style={styles.vazio}>{t('post.err')}</Text>
      </View>
    ) : <TelaCarregando />;
  }

  // resumo do que já rolou; quem ficou de fora aparece com o motivo
  const contagem = textoResumo(pecas, t);
  const comErro = pecas.filter((p) => p.erro && (p.status === 'falhou' || p.status === 'pendente'));
  const emAndamento = naFila.length > 0 || pecas.some((p) => p.status === 'publicando');

  const q = quando != null ? dataHora(quando) : null;
  const n = marcadas.length;
  const titulo = !podem.length ? t('post.nothing') : !n ? t('post.pickPieces')
    : agoraMesmo || !q ? t(n === 1 ? 'post.nowOne' : 'post.nowN', { n })
      : t(n === 1 ? 'post.doOne' : 'post.doN', { n, d: q.d, h: q.h });

  const topo = (
    <View style={{ gap: 12, marginBottom: 4 }}>
      {/* conta e limite do dia */}
      {conectado ? (
        <Card style={{ gap: 4 }}>
          <View style={styles.linhaTopo}>
            <Ionicons name="logo-instagram" size={18} color={colors.marca} />
            <Text style={styles.cardTitulo}>{t('post.account', { u: painel.conta.usuario ?? '' })}</Text>
          </View>
          {conta && (
            <Text style={styles.sub}>
              {conta.cota ? t('post.quota', { u: conta.cota.usado, t: conta.cota.total })
                : `${t('post.quotaUnknown')}${conta.erro ? `: ${conta.erro}` : ''}`}
            </Text>
          )}
          {painel.conta.expira_em != null && painel.conta.expira_em - painel.agora < 7 * 86400 && (
            <Text style={[styles.sub, { color: colors.alerta }]}>{t('post.expires', { d: dataHora(painel.conta.expira_em).d })}</Text>
          )}
        </Card>
      ) : (
        <Card style={{ gap: 6, borderColor: colors.alerta }}>
          <View style={styles.linhaTopo}>
            <Ionicons name="alert-circle-outline" size={18} color={colors.alerta} />
            <Text style={styles.cardTitulo}>{t('post.offTitle')}</Text>
          </View>
          <Text style={styles.sub}>{t('post.offText')}</Text>
        </Card>
      )}

      {/* resposta do "agendar": quantas entraram e o motivo de cada uma que não */}
      {resultado && (emAndamento || !resultado.agendadas.length || resultado.puladas.length > 0) && (
        <Aparece>
          <Card style={{ gap: 6, borderColor: resultado.puladas.length ? colors.alerta : colors.ok }}>
            <View style={styles.linhaTopo}>
              <Ionicons name={resultado.agendadas.length ? 'checkmark-circle' : 'alert-circle-outline'} size={18}
                color={resultado.agendadas.length ? colors.ok : colors.alerta} />
              <Text style={styles.cardTitulo}>
                {!resultado.agendadas.length ? t('post.resNone')
                  : t(resultado.agendadas.length === 1 ? 'post.resOne' : 'post.resN', { n: resultado.agendadas.length })}
              </Text>
              <TouchableOpacity hitSlop={10} onPress={() => setResultado(null)}>
                <Ionicons name="close" size={18} color={colors.textoFraco} />
              </TouchableOpacity>
            </View>
            {resultado.puladas.length > 0 && <Text style={styles.sub}>{t('post.resOut')}</Text>}
            {resultado.puladas.map((p) => (
              <Text key={p.peca_id} style={styles.sub}>
                <Text style={styles.forte}>{p.nome || '—'}{p.num ? ` #p${p.num}` : ''}</Text>: {p.motivo}
              </Text>
            ))}
            {resultado.agendadas.length > 0 && <Text style={styles.sub}>{t('post.resHint')}</Text>}
          </Card>
        </Aparece>
      )}

      {contagem ? (
        <Card style={StyleSheet.flatten([{ gap: 6 }, comErro.length > 0 && { borderColor: colors.alerta }])}>
          <Text style={styles.cardTitulo}>{contagem}</Text>
          {comErro.map((p) => (
            <Text key={p.peca_id} style={styles.sub}>
              <Text style={styles.forte}>{p.nome || '—'}{p.num ? ` #p${p.num}` : ''}</Text>: {p.erro}
            </Text>
          ))}
        </Card>
      ) : null}

      {/* data e hora — só quando ainda tem peça pra agendar */}
      {podem.length > 0 && (
        <Card style={{ gap: 12 }}>
          <View style={styles.chips}>
            {[false, true].map((v) => (
              <TouchableOpacity key={String(v)} onPress={() => setAgoraMesmo(v)} activeOpacity={0.85}
                style={[styles.chip, agoraMesmo === v && styles.chipOn]}>
                <Text style={[styles.chipTxt, agoraMesmo === v && styles.chipTxtOn]}>{v ? t('post.now') : t('post.atTime')}</Text>
              </TouchableOpacity>
            ))}
          </View>
          {!agoraMesmo && (
            <View style={styles.quandoRow}>
              <View style={{ flex: 1 }}><CampoData label={t('post.date')} valor={data} onChange={setData} /></View>
              <View style={{ width: 92 }}>
                <Text style={styles.label}>{t('post.time')}</Text>
                <TextInput value={hora} onChangeText={(v) => setHora(mascaraHora(v))} keyboardType="number-pad"
                  maxLength={5} placeholder="21:00" placeholderTextColor={colors.textoFraco} selectTextOnFocus
                  style={styles.input} />
              </View>
            </View>
          )}
          {erroQuando && <Text style={[styles.sub, { color: colors.alerta }]}>{erroQuando}</Text>}
          {sobra != null && sobra < n && (
            <Text style={[styles.sub, { color: colors.alerta }]}>{t('post.willExceed', { n: sobra })}</Text>
          )}
          {barradas.length > 0 && (
            <Text style={[styles.sub, { color: colors.alerta }]}>
              {t('post.blocked', { l: barradas.map((p) => `${p.nome || '—'}${p.num ? ` #p${p.num}` : ''}`).join(', ') })}
            </Text>
          )}
          {painel.fotos_sem_peca > 0 && (
            <Text style={[styles.sub, { color: colors.alerta }]}>
              {t(painel.fotos_sem_peca === 1 ? 'post.looseOne' : 'post.looseN', { n: painel.fotos_sem_peca })}
            </Text>
          )}
        </Card>
      )}

      {podem.length > 0 && (
        <View style={styles.secaoRow}>
          <Text style={styles.secao}>{t('post.pieces', { s: n, n: pecas.length })}</Text>
          <TouchableOpacity hitSlop={10}
            onPress={() => setDesmarcadas(n ? new Set(podem.map((p) => p.peca_id)) : new Set())}>
            <Text style={styles.link}>{n ? t('post.none') : t('post.all')}</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );

  return (
    <KeyboardAvoidingView style={styles.tela} behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={insets.top + 44}>
      <FlatList
        ref={lista}
        data={pecas}
        keyExtractor={(p) => String(p.peca_id)}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ padding: 16, gap: 10, paddingBottom: 24 }}
        ListHeaderComponent={topo}
        ListEmptyComponent={<Text style={styles.vazio}>{t('post.empty')}</Text>}
        renderItem={({ item, index }) => (
          <Aparece delay={Math.min(index, 8) * 35}>
            <CartaoPeca p={item} base={base} styles={styles} colors={colors}
              marcada={item.pode_agendar && !desmarcadas.has(item.peca_id)}
              aberta={abertas.has(item.peca_id)}
              ocupada={ocupada === item.peca_id}
              teste={painel.teste?.peca_id === item.peca_id ? painel.teste : null}
              podeTestar={conectado && painel.teste?.estado !== 'rodando'}
              onMarcar={() => alternar(item.peca_id)}
              onAbrir={() => setAbertas((s) => { const k = new Set(s); if (k.has(item.peca_id)) k.delete(item.peca_id); else k.add(item.peca_id); return k; })}
              onTestar={() => acao(item.peca_id, () => api.testarPostagem(dropId, item.peca_id))}
              onTirar={() => acao(item.peca_id, () => api.cancelarPostagem(dropId, [item.peca_id]))}
              onLiberar={() => liberar(item)} />
          </Aparece>
        )}
      />
      {(podem.length > 0 || naFila.length > 0) && (
        <View style={[styles.rodape, { paddingBottom: insets.bottom + 12 }]}>
          {podem.length > 0 && (
            <Botao title={titulo} onPress={agendar} loading={enviando}
              disabled={!conectado || !n || !!erroQuando} />
          )}
          {naFila.length > 0 && (
            <Botao title={t('post.cancelN', { n: naFila.length })} cor={colors.card2} txtCor={colors.erro}
              onPress={cancelarTudo} disabled={enviando} />
          )}
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

function CartaoPeca({
  p, base, styles, colors, marcada, aberta, ocupada, teste, podeTestar, onMarcar, onAbrir, onTestar, onTirar, onLiberar,
}: {
  p: PecaPostagem; base: string; styles: ReturnType<typeof makeStyles>; colors: Cores;
  marcada: boolean; aberta: boolean; ocupada: boolean; teste: PainelPostagem['teste']; podeTestar: boolean;
  onMarcar: () => void; onAbrir: () => void; onTestar: () => void; onTirar: () => void; onLiberar: () => void;
}) {
  const { t } = useI18n();
  const jaLa = p.no_instagram && p.status === 'pendente';
  const fora = naoVaiSair(p);
  const chave = jaLa ? 'instagram' : fora ? 'fora' : p.status;
  const cor = p.status === 'publicada' || jaLa ? colors.ok : p.status === 'falhou' ? colors.erro
    : p.status === 'agendada' || p.status === 'publicando' ? colors.marca : fora ? colors.alerta : colors.textoFraco;
  const q = p.status === 'agendada' && p.publicar_em != null ? dataHora(p.publicar_em) : null;

  return (
    <Card style={StyleSheet.flatten([styles.peca, marcada && { borderColor: colors.marca }])}>
      <TouchableOpacity activeOpacity={0.8} disabled={!p.pode_agendar} onPress={onMarcar} style={styles.linhaTopo}>
        {p.pode_agendar && (
          <Ionicons name={marcada ? 'checkmark-circle' : 'ellipse-outline'} size={24} color={marcada ? colors.marca : colors.textoFraco} />
        )}
        <View style={{ flex: 1 }}>
          <Text style={styles.nome} numberOfLines={1}>{p.nome || '—'}</Text>
          <Text style={styles.sub}>
            {p.num ? `#p${p.num} · ` : ''}{t(p.n_fotos === 1 ? 'post.photoOne' : 'post.photoN', { n: p.n_fotos })}
          </Text>
        </View>
        <Pulsar ativo={p.status === 'publicando'}><Pill texto={t(`post.st.${chave}`)} cor={cor} /></Pulsar>
      </TouchableOpacity>

      {p.fotos.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {p.fotos.map((f, i) => (
            <View key={f}>
              <Image source={{ uri: /^https?:/.test(f) ? f : `${base}${f}` }} style={styles.foto} contentFit="cover" transition={150} />
              <View style={styles.fotoNum}><Text style={styles.fotoNumTxt}>{i + 1}</Text></View>
            </View>
          ))}
        </ScrollView>
      )}

      <TouchableOpacity activeOpacity={0.8} onPress={onAbrir} style={styles.legendaBox}>
        <Text style={styles.legenda} numberOfLines={aberta ? undefined : 5}>{p.legenda}</Text>
        <Text style={styles.linkMini}>{aberta ? t('post.less') : t('post.more')}</Text>
      </TouchableOpacity>

      {q && (
        <Text style={styles.sub}>{t('post.scheduledFor', { d: q.d, h: q.h })}{p.preparada ? ` · ${t('post.ready')}` : ''}</Text>
      )}
      {p.bloqueio && !jaLa ? <Aviso txt={p.bloqueio} cor={colors.alerta} styles={styles} /> : null}
      {p.erro ? <Aviso txt={p.erro} cor={p.status === 'falhou' ? colors.erro : colors.alerta} styles={styles} /> : null}
      {p.avisos.map((a) => <Aviso key={a} txt={a} cor={colors.alerta} styles={styles} />)}
      {teste && teste.estado !== 'rodando' ? (
        <Aviso txt={teste.msg} cor={teste.estado === 'ok' ? colors.ok : colors.erro} styles={styles}
          icone={teste.estado === 'ok' ? 'checkmark-circle' : undefined} />
      ) : null}

      <View style={styles.acoes}>
        {ocupada || teste?.estado === 'rodando' ? (
          <View style={styles.acao}>
            <LoadingDog size={20} />
            {teste?.estado === 'rodando' && <Text style={styles.sub}>{t('post.rehearsing')}</Text>}
          </View>
        ) : (
          <>
            {p.permalink && <Acao icone="open-outline" txt={t('post.openPost')} cor={colors.marca} styles={styles} onPress={() => Linking.openURL(p.permalink as string)} />}
            {p.pode_agendar && podeTestar && <Acao icone="flask-outline" txt={t('post.rehearse')} cor={colors.marca} styles={styles} onPress={onTestar} />}
            {p.status === 'agendada' && <Acao icone="close-circle-outline" txt={t('post.unschedule')} cor={colors.erro} styles={styles} onPress={onTirar} />}
            {p.status === 'publicada' && <Acao icone="refresh-outline" txt={t('post.release')} cor={colors.textoFraco} styles={styles} onPress={onLiberar} />}
          </>
        )}
      </View>
    </Card>
  );
}

function Aviso({ txt, cor, styles, icone = 'alert-circle-outline' }: {
  txt: string; cor: string; styles: ReturnType<typeof makeStyles>; icone?: React.ComponentProps<typeof Ionicons>['name'];
}) {
  return (
    <View style={styles.aviso}>
      <Ionicons name={icone} size={14} color={cor} style={{ marginTop: 1 }} />
      <Text style={[styles.avisoTxt, { color: cor }]}>{txt}</Text>
    </View>
  );
}

function Acao({ icone, txt, cor, styles, onPress }: {
  icone: React.ComponentProps<typeof Ionicons>['name']; txt: string; cor: string;
  styles: ReturnType<typeof makeStyles>; onPress: () => void;
}) {
  return (
    <TouchableOpacity style={styles.acao} hitSlop={6} onPress={onPress} activeOpacity={0.7}>
      <Ionicons name={icone} size={15} color={cor} />
      <Text style={[styles.acaoTxt, { color: cor }]}>{txt}</Text>
    </TouchableOpacity>
  );
}

const makeStyles = (colors: Cores) => StyleSheet.create({
  tela: { flex: 1, backgroundColor: colors.bg },
  linhaTopo: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cardTitulo: { color: colors.texto, fontSize: 15, fontWeight: '800', flex: 1 },
  sub: { color: colors.textoFraco, fontSize: 12, lineHeight: 17 },
  forte: { color: colors.texto, fontWeight: '700' },
  chips: { flexDirection: 'row', gap: 8 },
  chip: { borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 7 },
  chipOn: { backgroundColor: colors.marca, borderColor: colors.marca },
  chipTxt: { color: colors.texto, fontSize: 13 },
  chipTxtOn: { color: '#FFFFFF', fontWeight: '700' },
  quandoRow: { flexDirection: 'row', gap: 12, alignItems: 'flex-end' },
  label: { color: colors.textoFraco, fontSize: 12, fontWeight: '700', marginBottom: 8, textTransform: 'uppercase' },
  input: { backgroundColor: colors.card2, color: colors.texto, borderRadius: 10, padding: 12, borderWidth: 1, borderColor: colors.border, fontSize: 16, textAlign: 'center' },
  secaoRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginHorizontal: 4 },
  secao: { color: colors.textoFraco, fontSize: 12, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.5 },
  link: { color: colors.marca, fontSize: 13, fontWeight: '700' },
  linkMini: { color: colors.marca, fontSize: 11, fontWeight: '700', marginTop: 4 },
  vazio: { color: colors.textoFraco, textAlign: 'center', marginTop: 24, lineHeight: 20 },
  peca: { padding: 12, gap: 10 },
  nome: { color: colors.texto, fontSize: 15, fontWeight: '700' },
  foto: { width: 64, height: 80, borderRadius: 8, backgroundColor: colors.card2 },
  fotoNum: { position: 'absolute', top: 4, left: 4, minWidth: 17, height: 17, borderRadius: 9, backgroundColor: 'rgba(0,0,0,0.65)', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  fotoNumTxt: { color: '#FFFFFF', fontSize: 10, fontWeight: '800' },
  legendaBox: { backgroundColor: colors.card2, borderRadius: 10, padding: 10 },
  legenda: { color: colors.texto, fontSize: 12, lineHeight: 17 },
  aviso: { flexDirection: 'row', gap: 6 },
  avisoTxt: { flex: 1, fontSize: 12, lineHeight: 17 },
  acoes: { flexDirection: 'row', flexWrap: 'wrap', gap: 16 },
  acao: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 2 },
  acaoTxt: { fontSize: 13, fontWeight: '700' },
  rodape: { paddingHorizontal: 16, paddingTop: 12, gap: 8, backgroundColor: colors.card, borderTopWidth: 1, borderTopColor: colors.border },
});
