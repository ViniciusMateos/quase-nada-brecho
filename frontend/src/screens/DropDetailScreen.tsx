import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, FlatList, Modal, StyleSheet, Text, TextInput, TouchableOpacity, View,
} from 'react-native';
import { Image } from 'expo-image';
import { useFocusEffect, useNavigation, useRoute, RouteProp } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { api, DropCampos, DropDetalhe, Peca, PecaPostagem } from '@/lib/api';
import { baseUrl, mini } from '@/lib/apiClient';
import { resumoPostagem, textoResumo } from '@/lib/postagem';
import { type Cores, statusDrop } from '@/theme';
import { useTheme } from '@/theme-context';
import { useI18n } from '@/i18n';
import { Aparece, Botao, Pressavel } from '@/ui/components';
import { BottomSheet } from '@/ui/BottomSheet';
import { EditorPeca } from '@/ui/EditorPeca';
import { MenuContexto } from '@/ui/MenuContexto';
import { CampoData } from '@/ui/CampoData';
import { LoadingDog, TelaCarregando } from '@/ui/LoadingDog';
import { IndicadorSalvo } from '@/ui/IndicadorSalvo';
import { useAutoSalvar } from '@/lib/autoSalvar';
import type { RootStackParamList } from '@/navigation/RootNavigator';

type R = RouteProp<RootStackParamList, 'DropDetail'>;

function brl(n: number) {
  const [int, dec] = Math.abs(n).toFixed(2).split('.');
  return `R$ ${int.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${dec}`;
}
// consignado: quanto recebo (% da venda ou valor fixo) + a % equivalente
function recebeConsig(p: Peca): number {
  if (p.consig_tipo === 'valor') return Math.min(p.consig_valor || 0, p.venda);
  return p.venda * ((p.consig_pct || 0) / 100);
}
function pctStr(recebe: number, venda: number): string {
  if (venda <= 0) return '0%';
  const p = (recebe / venda) * 100;
  return `${Number.isInteger(p) ? p : p.toFixed(1)}%`;
}
const STATUS_ORDEM = ['rascunho', 'agendado', 'publicado'];

export function DropDetailScreen() {
  const { colors } = useTheme();
  const { t } = useI18n();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const nav = useNavigation();
  const { params } = useRoute<R>();
  const [drop, setDrop] = useState<DropDetalhe | null>(null);
  const [todas, setTodas] = useState<Peca[]>([]);
  const [base, setBase] = useState('');
  const [nome, setNome] = useState('');
  const [data, setData] = useState('');
  const [status, setStatus] = useState('rascunho');
  const [addOpen, setAddOpen] = useState(false);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [verVendidas, setVerVendidas] = useState(false);   // vendidas sem drop: escondidas até pedir
  const [adicionando, setAdicionando] = useState(false);
  const [removendo, setRemovendo] = useState<number | null>(null);
  const [editarPeca, setEditarPeca] = useState<Peca | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; peca: Peca } | null>(null);
  const [fotosCont, setFotosCont] = useState<{ total: number; pasta: number } | null>(null);
  const [postagem, setPostagem] = useState<PecaPostagem[] | null>(null);

  useEffect(() => { baseUrl().then(setBase); }, []);

  // data/status salvam SOZINHOS (sem botão): mexeu → salva 0,6 s depois; sair da tela salva o que faltou
  type CamposDrop = { nome: string; data: string; status: string };
  const camposDrop = useMemo<CamposDrop | null>(() => (drop ? { nome, data, status } : null), [drop, nome, data, status]);
  const noServidor = useRef<CamposDrop | null>(null);
  const auto = useAutoSalvar<CamposDrop>({
    ativo: !!drop,
    valor: camposDrop,
    atraso: 600,
    chave: (c) => JSON.stringify({ nome: c.nome.trim() || 'Drop', data: c.data.trim() || null, status: c.status }),
    // manda só o que ele mexeu: data e status também mudam no servidor (agendar e publicar o drop)
    salvar: async (c) => {
      const s = noServidor.current;
      const campos: DropCampos = {};
      if (c.nome !== s?.nome) campos.nome = c.nome.trim() || 'Drop';
      if (c.data !== s?.data) campos.data = c.data.trim() || null;
      if (c.status !== s?.status) campos.status = c.status;
      if (Object.keys(campos).length) await api.editDrop(params.dropId, campos);
      noServidor.current = c;
    },
  });
  const autoRef = useRef(auto);
  autoRef.current = auto;
  useEffect(() => () => { autoRef.current.salvarAgora(); }, []);   // saiu da tela → salva o pendente

  // os campos do drop são do usuário depois do 1º carregamento — recarregar (voltar do editor de
  // peça, etc.) não pode sobrescrever o que ele acabou de mexer e ainda está salvando
  const carregouCampos = useRef(false);
  const carregar = useCallback(() => {
    return Promise.all([
      api.getDrop(params.dropId).then((d) => {
        setDrop(d);
        if (!carregouCampos.current) {
          carregouCampos.current = true;
          const c = { nome: d.nome, data: d.data ?? '', status: d.status };
          setNome(c.nome); setData(c.data); setStatus(c.status);
          noServidor.current = c;
          autoRef.current.marcarSalvo(c);
        }
      }).catch(() => setDrop(null)),
      api.listPecas().then((r) => setTodas(r.pecas)).catch(() => setTodas([])),
      api.listFotosDrop(params.dropId).then((r) => setFotosCont({
        total: r.fotos.length, pasta: r.fotos.filter((f) => f.peca_id == null).length,
      })).catch(() => {}),
      api.postagemDrop(params.dropId).then((r) => setPostagem(r.pecas)).catch(() => {}),
    ]);
  }, [params.dropId]);
  useFocusEffect(useCallback(() => { carregar(); }, [carregar]));

  // agendar muda a data e o status do drop no servidor: salva o pendente antes de ir e relê na volta
  async function abrirPostagem() {
    await auto.salvarAgora();
    carregouCampos.current = false;
    (nav as any).navigate('PostarDrop', { dropId: params.dropId, nome: params.nome });
  }

  const img = (u: string | null) => (u ? { uri: /^https?:/.test(u) ? u : `${base}${mini(u)}` } : undefined);

  function excluir() {
    Alert.alert(t('drops.deleteDrop'), t('drops.deleteMsg'), [
      { text: t('drops.cancel'), style: 'cancel' },
      {
        text: t('drops.delete'), style: 'destructive',
        onPress: async () => {
          auto.marcarSalvo({ nome, data, status });   // não salva o drop que está sendo apagado
          try { await api.delDrop(params.dropId); nav.goBack(); } catch {}
        },
      },
    ]);
  }

  function removerPeca(peca: Peca) {
    Alert.alert(t('drops.removePieceTitle'), t('drops.removePieceMsg', { nome: peca.nome || peca.item || `Peça ${peca.id}` }), [
      { text: t('drops.cancel'), style: 'cancel' },
      {
        text: t('drops.remove'), style: 'destructive',
        onPress: async () => {
          setRemovendo(peca.id);
          try { await api.editPeca(peca.id, { drop_id: null }); await carregar(); } catch {}
          finally { setRemovendo(null); }
        },
      },
    ]);
  }

  async function confirmarAdd() {
    setAdicionando(true);
    try {
      await Promise.all([...sel].map((id) => api.editPeca(id, { drop_id: params.dropId })));
      setSel(new Set()); setAddOpen(false); await carregar();
    } catch { Alert.alert(t('drops.errorTitle'), t('drops.addError')); }
    finally { setAdicionando(false); }
  }

  if (!drop) return <TelaCarregando />;

  // só peças MANUAIS SEM DROP nenhum: peça já em outro drop (qualquer status, mesmo agendado)
  // NÃO aparece — senão "rouba" de outro drop. Vendida fica fora da lista e da contagem de
  // disponíveis (30/12: o colete do garimpo que vendeu antes de ir pra drop aparecia como
  // disponível); pra registrar no drop uma que já vendeu (retroativo, set/26) tem o
  // "Mostrar as vendidas sem drop" no fim da lista.
  const semDrop = todas.filter((p) => p.drop_id == null && p.origem === 'manual' && !p.rascunho);
  const disponiveis = semDrop.filter((p) => !p.vendida);
  const vendidasSemDrop = semDrop.filter((p) => p.vendida);
  const foraDoDrop = verVendidas ? [...disponiveis, ...vendidasSemDrop] : disponiveis;
  const alternarVendidas = () => {
    if (verVendidas) setSel((s) => new Set([...s].filter((id) => !vendidasSemDrop.some((p) => p.id === id))));
    setVerVendidas((v) => !v);
  };
  const totalVenda = drop.pecas.reduce((s, p) => s + p.venda, 0);
  const post = resumoPostagem(postagem ?? []);
  const postSub = textoResumo(postagem ?? [], t, true) || t('post.cardNew');

  return (
    <View style={styles.tela}>
      <FlatList
        data={drop.pecas}
        keyExtractor={(p) => String(p.id)}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={{ padding: 16, gap: 8, paddingBottom: insets.bottom + 28 }}
        ListHeaderComponent={
          <Aparece>
            <View style={styles.card}>
              <View style={styles.autoRow}><IndicadorSalvo estado={auto.estado} /></View>
              <CampoData label={t('drops.date')} valor={data} onChange={setData} />
              <Text style={styles.label}>{t('drops.status')}</Text>
              <View style={styles.statusRow}>
                {STATUS_ORDEM.map((s) => (
                  <TouchableOpacity key={s} onPress={() => setStatus(s)}
                    style={[styles.stChip, status === s && { backgroundColor: statusDrop(colors)[s].cor, borderColor: statusDrop(colors)[s].cor }]}>
                    <Text style={[styles.stTxt, status === s && { color: '#FFFFFF', fontWeight: '700' }]}>
                      {statusDrop(colors)[s].label}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <View style={{ height: 6 }} />
              <TouchableOpacity style={styles.excluirInline} onPress={excluir}>
                <Ionicons name="trash-outline" size={15} color={colors.erro} />
                <Text style={styles.excluirTxt}>{t('drops.deleteDrop')}</Text>
              </TouchableOpacity>
            </View>

            {/* fotos do drop: sobe o álbum inteiro e monta o carrossel de cada peça */}
            <TouchableOpacity style={styles.fotosCard} activeOpacity={0.85}
              onPress={() => (nav as any).navigate('DropFotos', { dropId: params.dropId, nome: params.nome })}>
              <View style={styles.fotosIcone}>
                <Ionicons name="images-outline" size={20} color={colors.marca} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.fotosTitulo}>{t('drops.photos')}</Text>
                <Text style={styles.fotosSub}>
                  {fotosCont && fotosCont.total > 0
                    ? t('drops.photosSub', { n: fotosCont.total, s: fotosCont.pasta })
                    : t('drops.photosEmpty')}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={colors.textoFraco} />
            </TouchableOpacity>

            {/* agendar todas as peças no Instagram (a tela que abre é a conferência) */}
            {post.interessa && (
              <TouchableOpacity style={[styles.fotosCard, styles.postCard]} activeOpacity={0.85} onPress={abrirPostagem}>
                <View style={[styles.fotosIcone, styles.postIcone]}>
                  <Ionicons name="paper-plane" size={19} color="#FFFFFF" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.fotosTitulo, styles.postTxt]}>{t('post.card')}</Text>
                  <Text style={[styles.fotosSub, styles.postTxt]}>{postSub}</Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color="#FFFFFF" />
              </TouchableOpacity>
            )}

            <View style={styles.resumo}>
              <Text style={styles.resumoTxt}>
                {t('drops.summary', { n: drop.pecas.length, v: brl(totalVenda) })}
              </Text>
              <TouchableOpacity onPress={() => { setVerVendidas(false); setAddOpen(true); }} style={styles.addPecas}>
                <Ionicons name="add" size={16} color="#FFFFFF" />
                <Text style={styles.addPecasTxt}>{t('drops.pieces')}</Text>
              </TouchableOpacity>
            </View>
          </Aparece>
        }
        ListEmptyComponent={<Text style={styles.vazio}>{t('drops.emptyPieces')}</Text>}
        renderItem={({ item, index }) => (
          <Aparece delay={Math.min(index, 10) * 45}>
            <Pressavel style={StyleSheet.flatten([styles.linha, item.consignado && styles.linhaConsig])}
              onPress={() => setEditarPeca(item)}
              onLongPress={(x, y) => setMenu({ x, y, peca: item })}>
              {item.imagem_url ? (
                <Image source={img(item.imagem_url)} style={styles.thumb} contentFit="cover" transition={150} />
              ) : (
                <View style={[styles.thumb, styles.thumbVazia]}>
                  <Ionicons name="shirt-outline" size={18} color={colors.textoFraco} />
                </View>
              )}
              <View style={{ flex: 1 }}>
                <View style={styles.nomeRow}>
                  <Text style={styles.nome} numberOfLines={1}>{item.nome || item.item || `Peça ${item.id}`}</Text>
                  {item.consignado && (
                    <View style={styles.consigTag}>
                      <Ionicons name="people" size={9} color="#FFFFFF" />
                      <Text style={styles.consigTagTxt}>{t('drops.consig')}</Text>
                    </View>
                  )}
                </View>
                {item.consignado && (
                  <Text style={styles.recebe}>
                    {t('drops.receives', { v: brl(recebeConsig(item)) })} {item.consig_tipo === 'valor' ? `(${t('drops.fixed')} · ${pctStr(recebeConsig(item), item.venda)})` : `(${item.consig_pct || 0}%)`}
                  </Text>
                )}
              </View>
              {removendo === item.id ? (
                <LoadingDog size={22} color={colors.marca} />
              ) : (
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={styles.venda}>{brl(item.venda)}</Text>
                  <Text style={[styles.tag, { color: item.vendida ? colors.ok : colors.textoFraco }]}>
                    {item.vendida ? t('drops.sold') : t('drops.available')}
                  </Text>
                </View>
              )}
            </Pressavel>
          </Aparece>
        )}
      />

      {/* adicionar peças (sheet com grabber + arrastar pra fechar) */}
      <BottomSheet visible={addOpen} onClose={() => setAddOpen(false)}>
        <View style={styles.modalTopo}>
          <Text style={styles.modalTitulo}>{t('drops.addPieces')}</Text>
          <TouchableOpacity onPress={() => setAddOpen(false)} hitSlop={10}>
            <Ionicons name="close" size={24} color={colors.textoFraco} />
          </TouchableOpacity>
        </View>
        <FlatList
          data={foraDoDrop}
          keyExtractor={(p) => String(p.id)}
          style={{ maxHeight: 420 }}
          showsVerticalScrollIndicator={false}
          ListEmptyComponent={<Text style={styles.vazio}>{t('drops.emptyCatalog')}</Text>}
          ListFooterComponent={vendidasSemDrop.length > 0 ? (
            <TouchableOpacity onPress={alternarVendidas} style={styles.verVendidas} hitSlop={6}>
              <Ionicons name={verVendidas ? 'eye-off-outline' : 'eye-outline'} size={15} color={colors.textoFraco} />
              <Text style={styles.verVendidasTxt}>
                {verVendidas ? t('drops.hideSold') : t('drops.showSold', { n: vendidasSemDrop.length })}
              </Text>
            </TouchableOpacity>
          ) : null}
          renderItem={({ item, index }) => {
            const on = sel.has(item.id);
            return (
              <Aparece delay={Math.min(index, 8) * 30}>
                <TouchableOpacity style={styles.pick} onPress={() => {
                  const n = new Set(sel); on ? n.delete(item.id) : n.add(item.id); setSel(n);
                }}>
                  {item.imagem_url ? (
                    <Image source={img(item.imagem_url)} style={styles.pickThumb} contentFit="cover" transition={150} />
                  ) : (
                    <View style={[styles.pickThumb, styles.thumbVazia]}>
                      <Ionicons name="shirt-outline" size={16} color={colors.textoFraco} />
                    </View>
                  )}
                  <View style={{ flex: 1 }}>
                    <Text style={styles.nome} numberOfLines={1}>{item.nome || item.item || `Peça ${item.id}`}</Text>
                    <Text style={styles.sub}>
                      {item.drop_nome ? t('drops.inDrop', { nome: item.drop_nome }) : t('drops.noDrop')} · {brl(item.venda)}
                      {item.vendida ? <Text style={{ color: colors.ok }}> · {t('drops.sold')}</Text> : null}
                    </Text>
                  </View>
                  <Ionicons name={on ? 'checkmark-circle' : 'ellipse-outline'} size={22}
                    color={on ? colors.marca : colors.textoFraco} />
                </TouchableOpacity>
              </Aparece>
            );
          }}
        />
        {disponiveis.length > 0 && (
          <Text style={styles.dispCount}>{t('drops.availableCount', { n: disponiveis.length })}</Text>
        )}
        <View style={{ height: 12 }} />
        <Botao title={sel.size ? t('drops.addN', { n: sel.size }) : t('drops.selectPieces')} onPress={confirmarAdd} disabled={!sel.size} loading={adicionando} />
      </BottomSheet>

      <EditorPeca visible={!!editarPeca} peca={editarPeca} onClose={() => setEditarPeca(null)} onSaved={carregar} />

      <MenuContexto
        visible={!!menu} x={menu?.x ?? 0} y={menu?.y ?? 0} onClose={() => setMenu(null)}
        itens={menu ? [
          { label: t('drops.edit'), icon: 'create-outline', onPress: () => { const p = menu.peca; setMenu(null); setTimeout(() => setEditarPeca(p), 180); } },
          { label: t('drops.removeFromDrop'), icon: 'remove-circle-outline', cor: colors.erro, onPress: () => { const p = menu.peca; setMenu(null); removerPeca(p); } },
        ] : []}
      />
    </View>
  );
}

const makeStyles = (colors: Cores) => StyleSheet.create({
  tela: { flex: 1, backgroundColor: colors.bg },
  card: { backgroundColor: colors.card, borderRadius: 16, padding: 16, borderWidth: 1, borderColor: colors.border, marginBottom: 12 },
  autoRow: { flexDirection: 'row', justifyContent: 'flex-end', marginBottom: -4 },
  fotosCard: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.card, borderRadius: 14, padding: 12, borderWidth: 1, borderColor: colors.marca, marginBottom: 12 },
  fotosIcone: { width: 38, height: 38, borderRadius: 10, backgroundColor: colors.card2, alignItems: 'center', justifyContent: 'center' },
  postCard: { backgroundColor: colors.marca },
  postIcone: { backgroundColor: 'rgba(255,255,255,0.22)' },
  postTxt: { color: '#FFFFFF' },
  fotosTitulo: { color: colors.texto, fontSize: 15, fontWeight: '800' },
  fotosSub: { color: colors.textoFraco, fontSize: 12, marginTop: 2 },
  label: { color: colors.textoFraco, fontSize: 12, fontWeight: '700', marginBottom: 6, marginTop: 10, textTransform: 'uppercase' },
  input: { backgroundColor: colors.card2, color: colors.texto, borderRadius: 10, padding: 12, borderWidth: 1, borderColor: colors.border },
  statusRow: { flexDirection: 'row', gap: 8 },
  stChip: { borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 7 },
  stTxt: { color: colors.texto, fontSize: 13 },
  resumo: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
  resumoTxt: { color: colors.textoFraco, fontSize: 13 },
  addPecas: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: colors.marca, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  addPecasTxt: { color: '#FFFFFF', fontWeight: '700', fontSize: 13 },
  linha: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.card, borderRadius: 12, padding: 10, borderWidth: 1, borderColor: colors.border },
  linhaConsig: { borderColor: colors.marca },
  thumb: { width: 44, height: 55, borderRadius: 8, backgroundColor: colors.card2 },
  thumbVazia: { alignItems: 'center', justifyContent: 'center' },
  nomeRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  nome: { color: colors.texto, fontSize: 15, fontWeight: '600', flexShrink: 1 },
  consigTag: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: colors.marca, borderRadius: 999, paddingHorizontal: 6, paddingVertical: 2 },
  consigTagTxt: { color: '#FFFFFF', fontSize: 9, fontWeight: '700' },
  recebe: { color: colors.marca, fontSize: 12, fontWeight: '600', marginTop: 2 },
  sub: { color: colors.textoFraco, fontSize: 12, marginTop: 2 },
  venda: { color: colors.texto, fontSize: 14, fontWeight: '700' },
  tag: { fontSize: 11, marginTop: 2, fontWeight: '600' },
  vazio: { color: colors.textoFraco, textAlign: 'center', marginTop: 24, lineHeight: 20 },
  excluirInline: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 12, marginTop: 4 },
  excluirTxt: { color: colors.erro, fontSize: 14, fontWeight: '600' },
  modalFundo: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
  modal: { backgroundColor: colors.bg, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 16, borderTopWidth: 1, borderColor: colors.border },
  modalTopo: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  modalTitulo: { color: colors.texto, fontSize: 18, fontWeight: '800' },
  pick: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  pickThumb: { width: 40, height: 50, borderRadius: 8, backgroundColor: colors.card2 },
  dispCount: { color: colors.textoFraco, fontSize: 12, textAlign: 'center', marginTop: 10 },
  verVendidas: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 12 },
  verVendidasTxt: { color: colors.textoFraco, fontSize: 13 },
});
