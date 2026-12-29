import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, SectionList, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Image } from 'expo-image';
import { RouteProp, useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { api, MudancaInsta, Peca, SituacaoInsta } from '@/lib/api';
import { baseUrl, mini, msgErro } from '@/lib/apiClient';
import { type Cores } from '@/theme';
import { useTheme } from '@/theme-context';
import { useI18n } from '@/i18n';
import { Card, Pill } from '@/ui/components';
import { ChecagemInsta } from '@/ui/ChecagemInsta';
import { EditorPeca, evVisual } from '@/ui/EditorPeca';
import { TelaCarregando } from '@/ui/LoadingDog';
import { useDogRefresh } from '@/ui/DogRefresh';
import type { RootStackParamList } from '@/navigation/RootNavigator';

// O que o Instagram mudou nas peças sozinho (checagem a cada 10 min; os mais antigos podem ser da raspagem
// pelo emulador). Cada mudança também chega por push. Tocar abre a peça.
// 'YYYY-MM-DD HH:MM:SS' do SQLite é UTC.
const data = (s: string) => new Date(s.replace(' ', 'T') + 'Z');
const dia = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const dois = (n: number) => String(n).padStart(2, '0');

export function MudancasScreen() {
  const { colors } = useTheme();
  const { t } = useI18n();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const nav = useNavigation<NativeStackNavigationProp<RootStackParamList>>();

  const [lista, setLista] = useState<MudancaInsta[] | null>(null);
  const [situacao, setSituacao] = useState<SituacaoInsta | null>(null);
  const [erro, setErro] = useState(false);
  const [base, setBase] = useState('');
  const [editar, setEditar] = useState<Peca | null>(null);
  const route = useRoute<RouteProp<RootStackParamList, 'Mudancas'>>();

  useEffect(() => { baseUrl().then(setBase); }, []);
  const carregar = useCallback(() => api.instaMudancas()
    .then((r) => { setLista(r.mudancas); setSituacao(r.situacao); setErro(false); })
    .catch(() => setErro(true)), []);
  useFocusEffect(useCallback(() => { carregar(); }, [carregar]));
  const { scrollProps, dog, spacerEl } = useDogRefresh(carregar);

  async function verPeca(id: number) {
    try {
      const p = (await api.listPecas()).pecas.find((x) => x.id === id);
      if (p) setEditar(p);
    } catch (e) { Alert.alert(t('common.oops'), msgErro(e, t('insta.err'))); }
  }

  // veio do push da baixa: abre a peça direto (1x por peça)
  const aberta = useRef<number | null>(null);
  useEffect(() => {
    const id = route.params?.pecaId;
    if (id && aberta.current !== id) { aberta.current = id; verPeca(id); }
  }, [route.params?.pecaId]);

  const secoes = useMemo(() => {
    const hoje = new Date();
    const ontem = new Date(hoje.getTime() - 86400000);
    const out: { titulo: string; data: MudancaInsta[] }[] = [];
    for (const m of lista ?? []) {
      const d = data(m.criado_em);
      const titulo = dia(d) === dia(hoje) ? t('mud.today') : dia(d) === dia(ontem) ? t('mud.yesterday')
        : `${dois(d.getDate())}/${dois(d.getMonth() + 1)}`;
      if (out[out.length - 1]?.titulo !== titulo) out.push({ titulo, data: [] });
      out[out.length - 1].data.push(m);
    }
    return out;
  }, [lista, t]);

  if (!lista) {
    return erro
      ? <View style={styles.tela}><Text style={styles.vazio}>{t('insta.err')}</Text></View>
      : <TelaCarregando />;
  }

  return (
    <View style={styles.tela}>
      {dog}
      <SectionList
        sections={secoes}
        keyExtractor={(m) => String(m.id)}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 24 }}
        {...scrollProps}
        ListHeaderComponent={(
          <View style={{ gap: 12, marginBottom: 4 }}>
            {spacerEl}
            <Card style={{ padding: 12, gap: 10 }}>
              <ChecagemInsta s={situacao} onAtualizar={carregar} />
              <Text style={styles.sub}>{t('mud.desc')}</Text>
            </Card>
          </View>
        )}
        renderSectionHeader={({ section }) => <Text style={styles.dia}>{section.titulo}</Text>}
        ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
        ListEmptyComponent={<Text style={styles.vazio}>{t('mud.empty')}</Text>}
        renderItem={({ item }) => <Linha m={item} base={base} onPress={() => verPeca(item.peca_id)} />}
        ListFooterComponent={(
          <TouchableOpacity onPress={() => nav.navigate('Sincronizar')} activeOpacity={0.7} style={styles.rodape}>
            <Ionicons name="construct-outline" size={14} color={colors.textoFraco} />
            <Text style={styles.rodapeTxt}>{t('mud.reserve')}</Text>
          </TouchableOpacity>
        )}
      />
      <EditorPeca visible={!!editar} peca={editar} onClose={() => setEditar(null)} onSaved={carregar} />
    </View>
  );
}

function Linha({ m, base, onPress }: { m: MudancaInsta; base: string; onPress: () => void }) {
  const { colors } = useTheme();
  const { t } = useI18n();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const vis = evVisual(m.tipo);
  const cor = vis.cor === 'ok' ? colors.ok : vis.cor === 'marca' ? colors.marca : vis.cor === 'alerta' ? colors.alerta : colors.textoFraco;
  const rotulo = m.tipo ? t(`editor.ev${m.tipo}` as never) : '';
  const d = data(m.criado_em);
  return (
    <TouchableOpacity activeOpacity={0.8} onPress={onPress}>
      <Card style={styles.linha}>
        {m.imagem_url ? (
          <Image source={{ uri: /^https?:/.test(m.imagem_url) ? m.imagem_url : `${base}${mini(m.imagem_url)}` }}
            style={styles.foto} contentFit="cover" transition={150} />
        ) : (
          <View style={[styles.foto, styles.fotoVazia]}><Ionicons name="shirt-outline" size={18} color={colors.textoFraco} /></View>
        )}
        <View style={{ flex: 1, gap: 3 }}>
          <View style={styles.topo}>
            <Text style={styles.nome} numberOfLines={1}>{m.nome || '—'}{m.num ? <Text style={styles.num}>{`  #p${m.num}`}</Text> : null}</Text>
            <Text style={styles.hora}>{dois(d.getHours())}:{dois(d.getMinutes())}</Text>
          </View>
          <View style={styles.topo}>
            <Pill texto={rotulo && !rotulo.startsWith('editor.') ? rotulo : (m.tipo ?? '')} cor={cor} />
          </View>
          {m.texto ? <Text style={styles.texto} numberOfLines={3}>{m.texto}</Text> : null}
        </View>
      </Card>
    </TouchableOpacity>
  );
}

const makeStyles = (colors: Cores) => StyleSheet.create({
  tela: { flex: 1, backgroundColor: colors.bg },
  vazio: { color: colors.textoFraco, textAlign: 'center', marginTop: 24, paddingHorizontal: 24, lineHeight: 20 },
  sub: { color: colors.textoFraco, fontSize: 12, lineHeight: 17 },
  dia: { color: colors.textoFraco, fontSize: 12, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.5, marginTop: 14, marginBottom: 8, marginLeft: 4 },
  linha: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 10 },
  foto: { width: 46, height: 58, borderRadius: 8, backgroundColor: colors.card2 },
  fotoVazia: { alignItems: 'center', justifyContent: 'center' },
  topo: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  nome: { color: colors.texto, fontSize: 14, fontWeight: '700', flex: 1 },
  num: { color: colors.textoFraco, fontWeight: '600' },
  hora: { color: colors.textoFraco, fontSize: 11 },
  texto: { color: colors.textoFraco, fontSize: 12, lineHeight: 17 },
  rodape: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 20, padding: 8 },
  rodapeTxt: { color: colors.textoFraco, fontSize: 12 },
});
