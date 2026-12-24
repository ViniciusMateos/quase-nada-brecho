import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, FlatList, KeyboardAvoidingView, Linking, Platform, StyleSheet, Switch, Text, TextInput, TouchableOpacity, View,
} from 'react-native';
import { Image } from 'expo-image';
import { RouteProp, useFocusEffect, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { api, MensagemAuto, PainelFila, Peca, PecaFila } from '@/lib/api';
import { baseUrl, mini, msgErro } from '@/lib/apiClient';
import { useAutoSalvar } from '@/lib/autoSalvar';
import { type Cores } from '@/theme';
import { useTheme } from '@/theme-context';
import { useI18n } from '@/i18n';
import { Card, Pill } from '@/ui/components';
import { ChecagemInsta } from '@/ui/ChecagemInsta';
import { EditorPeca } from '@/ui/EditorPeca';
import { FilaLista } from '@/ui/FilaLista';
import { IndicadorSalvo } from '@/ui/IndicadorSalvo';
import { TelaCarregando } from '@/ui/LoadingDog';
import { useDogRefresh } from '@/ui/DogRefresh';
import type { RootStackParamList } from '@/navigation/RootNavigator';

function brl(n: number) {
  const [int, dec] = Math.abs(n).toFixed(2).split('.');
  return `R$ ${int.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${dec}`;
}

// Quem quis cada peça ("fila", "quero", "ainda tem?"…), na ordem. Primeiro as peças com alguém esperando resposta.
// Responder é no próprio Instagram: o botão leva pro post, e a resposta aparece aqui na próxima checagem.
export function FilaScreen() {
  const { colors } = useTheme();
  const { t } = useI18n();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const daNotificacao = useRoute<RouteProp<RootStackParamList, 'Fila'>>().params?.pecaId;

  const [painel, setPainel] = useState<PainelFila | null>(null);
  const [erro, setErro] = useState(false);
  const [base, setBase] = useState('');
  const [editar, setEditar] = useState<Peca | null>(null);

  useEffect(() => { baseUrl().then(setBase); }, []);
  const carregar = useCallback(() => api.fila().then((p) => { setPainel(p); setErro(false); }).catch(() => setErro(true)), []);
  useFocusEffect(useCallback(() => {
    carregar();
    const id = setInterval(carregar, 30000);
    return () => clearInterval(id);
  }, [carregar, daNotificacao]));
  const { scrollProps, dog, spacerEl } = useDogRefresh(carregar);

  async function verPeca(id: number) {
    try {
      const p = (await api.listPecas()).pecas.find((x) => x.id === id);
      if (p) setEditar(p);
    } catch (e) { Alert.alert(t('common.oops'), msgErro(e, t('insta.err'))); }
  }

  // veio da notificação: a peça dela vai pro topo
  const pecas = useMemo(() => {
    const l = painel?.pecas ?? [];
    const alvo = l.find((p) => p.peca_id === daNotificacao);
    return alvo ? [alvo, ...l.filter((p) => p !== alvo)] : l;
  }, [painel, daNotificacao]);

  if (!painel) {
    return erro
      ? <View style={styles.tela}><Text style={styles.vazio}>{t('insta.err')}</Text></View>
      : <TelaCarregando />;
  }

  return (
    <KeyboardAvoidingView style={styles.tela} behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={insets.top + 44}>
      {dog}
      <FlatList
        data={pecas}
        keyExtractor={(p) => String(p.peca_id)}
        contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: insets.bottom + 24 }}
        keyboardShouldPersistTaps="handled"
        {...scrollProps}
        ListHeaderComponent={(
          <View style={{ gap: 12 }}>
            {spacerEl}
            <Card style={{ padding: 12 }}><ChecagemInsta s={painel.situacao} onAtualizar={carregar} /></Card>
            <CartaoMensagem dm={painel.dm} onMudou={carregar} />
          </View>
        )}
        ListEmptyComponent={<Text style={styles.vazio}>{t('fila.empty')}</Text>}
        renderItem={({ item }) => (
          <CartaoPeca p={item} base={base} destaque={item.peca_id === daNotificacao} onVer={() => verPeca(item.peca_id)} />
        )}
      />
      <EditorPeca visible={!!editar} peca={editar} onClose={() => setEditar(null)} onSaved={carregar} />
    </KeyboardAvoidingView>
  );
}

function CartaoPeca({ p, base, destaque, onVer }: { p: PecaFila; base: string; destaque: boolean; onVer: () => void }) {
  const { colors } = useTheme();
  const { t } = useI18n();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const selo = p.vendida ? { texto: t('fila.sold'), cor: colors.ok }
    : p.esperando ? { texto: t(p.esperando === 1 ? 'fila.waitOne' : 'fila.waitN', { n: p.esperando }), cor: colors.marca }
      : p.fila.length ? { texto: t('fila.answered'), cor: colors.textoFraco } : { texto: t('fila.onlyHidden'), cor: colors.alerta };
  const corPost = p.esperando ? '#FFFFFF' : colors.marca;

  return (
    <Card style={StyleSheet.flatten([styles.peca, destaque && { borderColor: colors.marca }])}>
      <TouchableOpacity activeOpacity={0.8} onPress={onVer} style={styles.topo}>
        {p.imagem_url ? (
          <Image source={{ uri: /^https?:/.test(p.imagem_url) ? p.imagem_url : `${base}${mini(p.imagem_url)}` }}
            style={styles.foto} contentFit="cover" transition={150} />
        ) : (
          <View style={[styles.foto, styles.fotoVazia]}><Ionicons name="shirt-outline" size={20} color={colors.textoFraco} /></View>
        )}
        <View style={{ flex: 1 }}>
          <Text style={styles.nome} numberOfLines={2}>{p.nome || '—'}</Text>
          <Text style={styles.sub}>{[p.num ? `#p${p.num}` : '', p.venda ? brl(p.venda) : ''].filter(Boolean).join(' · ')}</Text>
        </View>
        <Pill texto={selo.texto} cor={selo.cor} />
      </TouchableOpacity>

      <FilaLista lista={p.fila} escondidos={p.escondidos} />

      <View style={styles.acoes}>
        <TouchableOpacity activeOpacity={0.8} onPress={onVer} style={[styles.acao, { borderColor: colors.border }]}>
          <Text style={[styles.acaoTxt, { color: colors.texto }]}>{t('fila.seePiece')}</Text>
        </TouchableOpacity>
        <TouchableOpacity activeOpacity={0.85} onPress={() => Linking.openURL(p.permalink)}
          style={[styles.acao, { flex: 2, borderColor: colors.marca }, p.esperando > 0 && { backgroundColor: colors.marca }]}>
          <Ionicons name="logo-instagram" size={16} color={corPost} />
          <Text style={[styles.acaoTxt, { color: corPost }]}>{t(p.esperando ? 'fila.reply' : 'fila.openPost')}</Text>
        </TouchableOpacity>
      </View>
    </Card>
  );
}

// Direct automático pra quem quer a peça, com um texto pra peça à venda (vai com o link do post) e outro pra
// vendida, e a resposta "@pessoa mandei dm" no comentário. Nasce desligado; a conta precisa liberar no Instagram
// (quando não está liberada o servidor recusa e aqui aparece o passo a passo).
type Textos = Pick<MensagemAuto, 'texto' | 'texto_vendida' | 'texto_resposta'>;
const CAMPOS = [
  { campo: 'texto', padrao: 'padrao', rotulo: 'dm.forSale', min: 5, max: 800 },
  { campo: 'texto_vendida', padrao: 'padrao_vendida', rotulo: 'dm.sold', min: 5, max: 800 },
  { campo: 'texto_resposta', padrao: 'padrao_resposta', rotulo: 'dm.reply', min: 2, max: 200 },
] as const;

function CartaoMensagem({ dm, onMudou }: { dm: MensagemAuto; onMudou: () => unknown }) {
  const { colors } = useTheme();
  const { t } = useI18n();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [textos, setTextos] = useState<Textos>({ texto: dm.texto, texto_vendida: dm.texto_vendida, texto_resposta: dm.texto_resposta });
  const [aberto, setAberto] = useState(false);
  const [indo, setIndo] = useState<boolean | null>(null);        // pra onde a chave está indo
  const [indoResp, setIndoResp] = useState<boolean | null>(null);
  const [recusa, setRecusa] = useState<string | null>(null);

  const auto = useAutoSalvar<Textos>({
    ativo: true, valor: textos, chave: (v) => JSON.stringify(CAMPOS.map((c) => v[c.campo].trim())),
    podeSalvar: (v) => CAMPOS.every((c) => v[c.campo].trim().length >= c.min),
    salvar: async (v) => { await api.instaMensagem(Object.fromEntries(CAMPOS.map((c) => [c.campo, v[c.campo].trim()]))); },
  });
  const { marcarSalvo, salvarAgora } = auto;
  useEffect(() => { marcarSalvo(textos); }, []);               // o que veio do servidor já está salvo
  useEffect(() => () => { salvarAgora(); }, [salvarAgora]);      // saiu da tela no meio da digitação

  async function mudar(v: boolean) {
    setIndo(v);
    try {
      await salvarAgora();
      await api.instaMensagem({ ligada: v });
      setRecusa(null);
      await onMudou();
    } catch (e) { setRecusa(msgErro(e, t('insta.err'))); } finally { setIndo(null); }
  }

  async function mudarResposta(v: boolean) {
    setIndoResp(v);
    try {
      await api.instaMensagem({ responder: v });
      await onMudou();
    } catch (e) { Alert.alert(t('common.oops'), msgErro(e, t('insta.err'))); } finally { setIndoResp(null); }
  }

  const problema = recusa ?? (dm.problema ? t('dm.stopped', { m: dm.problema }) : null);
  return (
    <Card style={{ padding: 12, gap: 10 }}>
      <View style={styles.topo}>
        <View style={{ flex: 1 }}>
          <Text style={styles.nome}>{t('dm.title')}</Text>
          <Text style={styles.sub}>
            {t(dm.ligada ? 'dm.on' : 'dm.off')}
            {dm.enviadas ? ` ${t(dm.enviadas === 1 ? 'dm.sentOne' : 'dm.sentN', { n: dm.enviadas })}.` : ''}
          </Text>
        </View>
        <Switch value={indo ?? dm.ligada} disabled={indo != null} onValueChange={mudar}
          trackColor={{ true: colors.marca, false: colors.border }} thumbColor="#fff" />
      </View>

      {problema && (
        <View style={styles.aviso}>
          <Text style={styles.avisoTxt}>{problema}</Text>
          <Text style={styles.avisoTitulo}>{t('dm.howTitle')}</Text>
          <Text style={styles.sub}>{t('dm.how')}</Text>
        </View>
      )}

      <View style={[styles.topo, !dm.ligada && { opacity: 0.5 }]}>
        <View style={{ flex: 1 }}>
          <Text style={styles.opcao}>{t('dm.replyTitle')}</Text>
          <Text style={styles.sub}>
            {dm.problema_resposta ? t('dm.stopped', { m: dm.problema_resposta }) : t('dm.replyDesc', { t: textos.texto_resposta.trim() })}
          </Text>
        </View>
        <Switch value={indoResp ?? dm.responder} disabled={!dm.ligada || indoResp != null} onValueChange={mudarResposta}
          trackColor={{ true: colors.marca, false: colors.border }} thumbColor="#fff" />
      </View>

      {aberto ? (
        <View style={{ gap: 6 }}>
          {CAMPOS.map(({ campo, padrao, rotulo, max }) => (
            <View key={campo} style={{ gap: 6, marginBottom: 4 }}>
              <View style={styles.rodape}>
                <Text style={styles.rotulo}>{t(rotulo)}</Text>
                {textos[campo].trim() !== dm[padrao] && (
                  <TouchableOpacity onPress={() => setTextos((v) => ({ ...v, [campo]: dm[padrao] }))} hitSlop={8}>
                    <Text style={styles.link}>{t('dm.reset')}</Text>
                  </TouchableOpacity>
                )}
              </View>
              <TextInput value={textos[campo]} onChangeText={(v) => setTextos((a) => ({ ...a, [campo]: v }))}
                multiline maxLength={max} textAlignVertical="top" style={[styles.input, max < 800 && { minHeight: 44 }]} />
            </View>
          ))}
          <Text style={styles.sub}>{t('dm.hint')}</Text>
          <View style={styles.rodape}>
            <IndicadorSalvo estado={auto.estado} />
            <TouchableOpacity onPress={() => setAberto(false)} hitSlop={8}><Text style={styles.link}>{t('dm.close')}</Text></TouchableOpacity>
          </View>
        </View>
      ) : (
        <TouchableOpacity onPress={() => setAberto(true)} activeOpacity={0.7} style={styles.previa}>
          {CAMPOS.map(({ campo, rotulo }) => (
            <View key={campo}>
              <Text style={styles.rotulo}>{t(rotulo)}</Text>
              <Text style={styles.previaTxt}>{campo === 'texto_resposta' ? `${t('dm.person')} ` : ''}{textos[campo]}</Text>
              {campo === 'texto' && <Text style={styles.sub}>{t('dm.plusPost')}</Text>}
            </View>
          ))}
          <Text style={styles.link}>{t('dm.edit')}</Text>
        </TouchableOpacity>
      )}
    </Card>
  );
}

const makeStyles = (colors: Cores) => StyleSheet.create({
  tela: { flex: 1, backgroundColor: colors.bg },
  vazio: { color: colors.textoFraco, textAlign: 'center', marginTop: 24, paddingHorizontal: 24, lineHeight: 20 },
  peca: { padding: 12, gap: 10 },
  topo: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  foto: { width: 52, height: 65, borderRadius: 8, backgroundColor: colors.card2 },
  fotoVazia: { alignItems: 'center', justifyContent: 'center' },
  nome: { color: colors.texto, fontSize: 15, fontWeight: '700' },
  opcao: { color: colors.texto, fontSize: 14, fontWeight: '600' },
  sub: { color: colors.textoFraco, fontSize: 12, lineHeight: 17, marginTop: 1 },
  acoes: { flexDirection: 'row', gap: 10 },
  acao: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderWidth: 1, borderRadius: 10, paddingVertical: 10 },
  acaoTxt: { fontSize: 13, fontWeight: '700' },
  aviso: { backgroundColor: colors.card2, borderRadius: 10, borderWidth: 1, borderColor: colors.alerta, padding: 10, gap: 4 },
  avisoTxt: { color: colors.texto, fontSize: 13, lineHeight: 18 },
  avisoTitulo: { color: colors.textoFraco, fontSize: 11, fontWeight: '800', textTransform: 'uppercase', marginTop: 4 },
  rotulo: { color: colors.textoFraco, fontSize: 11, fontWeight: '800', textTransform: 'uppercase' },
  input: { backgroundColor: colors.card2, color: colors.texto, borderRadius: 10, padding: 12, borderWidth: 1, borderColor: colors.border, fontSize: 14, lineHeight: 20, minHeight: 88 },
  rodape: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  link: { color: colors.marca, fontSize: 12, fontWeight: '700' },
  previa: { backgroundColor: colors.card2, borderRadius: 10, padding: 10, gap: 8 },
  previaTxt: { color: colors.texto, fontSize: 13, lineHeight: 18 },
});
