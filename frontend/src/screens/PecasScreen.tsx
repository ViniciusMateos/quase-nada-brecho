import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, Animated, FlatList, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View,
} from 'react-native';
import { Image } from 'expo-image';
import { RouteProp, useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { api, DropResumo, Peca } from '@/lib/api';
import { baseUrl, mini, msgErro } from '@/lib/apiClient';
import { type Cores } from '@/theme';
import { useTheme } from '@/theme-context';
import { Aparece, Botao, Pressavel } from '@/ui/components';
import { AcoesFlutuantes } from '@/ui/AcoesFlutuantes';
import { BottomSheet } from '@/ui/BottomSheet';
import { EditorPeca } from '@/ui/EditorPeca';
import { MenuContexto } from '@/ui/MenuContexto';
import { LoadingDog, TelaCarregando } from '@/ui/LoadingDog';
import { useDogRefresh } from '@/ui/DogRefresh';
import { useI18n } from '@/i18n';
import { traduzCategoria } from '@/i18n/categorias';
import { TextoScramble } from '@/ui/TextoScramble';
import type { RootStackParamList } from '@/navigation/RootNavigator';

type Nav = NativeStackNavigationProp<RootStackParamList>;

type FStatus = 'qualquer' | 'disponivel' | 'vendida' | 'rascunho';
type FDrop = 'qualquer' | 'sem' | 'em' | 'publicado' | 'agendado' | 'rascunho';
type FConsig = 'qualquer' | 'sim' | 'nao';
type FOrigem = 'qualquer' | 'manual' | 'scraper';
type FiltrosAv = { status: FStatus; drop: FDrop; consignado: FConsig; origem: FOrigem };
const FILTROS_PADRAO: FiltrosAv = { status: 'qualquer', drop: 'qualquer', consignado: 'qualquer', origem: 'qualquer' };

function brl(n: number) {
  const [int, dec] = Math.abs(n).toFixed(2).split('.');
  return `R$ ${int.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${dec}`;
}
// quanto eu recebo de uma peça consignada — % da venda ou valor fixo (nunca mais que a venda)
function recebeConsig(p: Peca): number {
  if (p.consig_tipo === 'valor') return Math.min(p.consig_valor || 0, p.venda);
  return p.venda * ((p.consig_pct || 0) / 100);
}
// % equivalente do que recebo sobre a venda (pra mostrar a % quando é valor fixo)
function pctStr(recebe: number, venda: number): string {
  if (venda <= 0) return '0%';
  const p = (recebe / venda) * 100;
  return `${Number.isInteger(p) ? p : p.toFixed(1)}%`;
}

// ─── busca tolerante: sem acento, minúsculo, pontuação vira espaço ───
// range U+0300–U+036F = as marcas de acento que o NFD separa da letra base
const RE_ACENTO = /[̀-ͯ]/g;
function normBusca(s: string): string {
  return (s || '')
    .normalize('NFD').replace(RE_ACENTO, '')   // "camisá"→"camisa", "não"→"nao"
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')               // pontuação/símbolo vira espaço
    .trim();
}
// as letras de `alvo` aparecem em ordem dentro de `texto` (tolera letra faltando/trocada)
function subsequencia(alvo: string, texto: string): boolean {
  let i = 0;
  for (let j = 0; j < texto.length && i < alvo.length; j++) if (texto[j] === alvo[i]) i++;
  return i === alvo.length;
}
// casa se CADA palavra da busca aparece no texto (ordem livre — "nike camisa" acha "camisa nike");
// palavra com 4+ letras ainda casa por subsequência (typo/letra a menos: "camsa" acha "camisa").
// Código da peça (#p438): "p438" / "#p438" / "P438" casa SÓ a peça 438 (exato — senão p43 trazia
// p430…p439 e a subsequência trazia p483); número puro ("438") casa a peça 438 OU o número no texto
// (ex.: "air max 90"), sem subsequência.
function casaBusca(texto: string, busca: string, num: number | null): boolean {
  const alvo = normBusca(texto);
  const semEspaco = alvo.replace(/ /g, '');
  // "#p 438" / "p 438" (com espaço) vira um termo só: "p438"
  const termos = normBusca(busca).replace(/\bp (\d+)\b/g, 'p$1').split(' ').filter(Boolean);
  if (!termos.length) return true;
  return termos.every((termo) => {
    const cod = /^p(\d+)$/.exec(termo);
    if (cod) return num != null && num === Number(cod[1]);
    if (/^\d+$/.test(termo)) return (num != null && num === Number(termo)) || alvo.includes(termo);
    return alvo.includes(termo) || (termo.length >= 4 && subsequencia(termo, semEspaco));
  });
}

export function PecasScreen() {
  const { colors } = useTheme();
  const { t, lang } = useI18n();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const route = useRoute<RouteProp<RootStackParamList, 'Pecas'>>();
  const [pecas, setPecas] = useState<Peca[] | null>(null);
  const [drops, setDrops] = useState<DropResumo[]>([]);
  const [base, setBase] = useState('');
  const [filtros, setFiltros] = useState<FiltrosAv>(FILTROS_PADRAO);
  const [avancadoAberto, setAvancadoAberto] = useState(false);
  const [ordem, setOrdem] = useState<'recente' | 'antiga'>('recente');
  // categoria já vem filtrada quando chega do Dashboard (toque numa categoria)
  const [categoria, setCategoria] = useState<string | null>(route.params?.categoria ?? null);
  const [dropAberto, setDropAberto] = useState(false);
  const [busca, setBusca] = useState('');
  // editor compartilhado (@/ui/EditorPeca): null = fechado; { peca:null } = nova; { peca } = editar
  const [editar, setEditar] = useState<{ peca: Peca | null } | null>(null);
  const [tick, setTick] = useState(0);   // muda a cada troca de filtro → re-anima os cards
  const bump = () => setTick((t) => t + 1);

  // Drop a que a peça pertence: manual (pelo drop_id) ou histórico do scraper (pela data do post).
  function dropDaPeca(drop_id: number | null, postado_em: string | null): DropResumo | undefined {
    if (drop_id != null) return drops.find((d) => d.tipo === 'manual' && d.id === drop_id);
    if (postado_em) return drops.find((d) => d.tipo === 'historico' && d.data === postado_em);
    return undefined;
  }
  // "Drop N" (numeração cronológica do resumo) — ou null se a peça não está em drop nenhum.
  function rotuloDrop(drop_id: number | null, postado_em: string | null): string | null {
    const d = dropDaPeca(drop_id, postado_em);
    return d ? `Drop ${d.numero}` : null;
  }
  // Entra no drop da peça (usado pelo menu de segurar). Fecha o menu antes.
  function irPraDrop(drop_id: number | null, postado_em: string | null) {
    const d = dropDaPeca(drop_id, postado_em);
    if (!d) return;
    setMenu(null);
    if (d.tipo === 'manual' && d.id != null) nav.navigate('DropDetail', { dropId: d.id, nome: `Drop ${d.numero}` });
    else nav.navigate('HistoricoDrop', { data: d.data, titulo: `Drop ${d.numero}` });
  }
  const [menu, setMenu] = useState<{ x: number; y: number; peca: Peca } | null>(null);
  const [apagandoPeca, setApagandoPeca] = useState<number | null>(null);
  const [recarregando, setRecarregando] = useState(false);

  // ─── modo de seleção múltipla (apagar várias, tirar várias do rascunho) ───
  const [selMode, setSelMode] = useState(false);
  const [sel, setSel] = useState<Set<number>>(new Set());
  function entrarSelecao(id?: number) {
    setSelMode(true);
    setSel(id != null ? new Set([id]) : new Set());
  }
  function sairSelecao() { setSelMode(false); setSel(new Set()); }
  function toggleSel(id: number) {
    setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }
  function excluirSelecionadas() {
    const ids = [...sel];
    if (!ids.length) return;
    Alert.alert(t('pecas.deleteSelTitle'), t('pecas.deleteSelMsg', { n: ids.length }), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'), style: 'destructive',
        onPress: async () => {
          setRecarregando(true);
          for (const id of ids) { try { await api.delPeca(id); } catch {} }
          sairSelecao();
          await carregar();
          setRecarregando(false);
        },
      },
    ]);
  }

  // tira do rascunho as marcadas que são rascunho (o resto da seleção não muda). O servidor exige só o
  // nome; o preço dá pra pôr depois. Uma que falhar não segura as outras e aparece no aviso no fim.
  function tirarDoRascunho(ids: number[]) {
    if (!ids.length) return;
    Alert.alert(t('pecas.completeSelTitle'), t('pecas.completeSelMsg', { n: ids.length }), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('pecas.completeSelOk'),
        onPress: async () => {
          setRecarregando(true);
          let falhas: { id: number; motivo: string }[];
          try {
            falhas = (await api.completarPecas(ids)).falhas;
          } catch (e) {
            setRecarregando(false);
            Alert.alert(t('common.oops'), msgErro(e, t('pecas.completeSelErr')));
            return;
          }
          const rotulo = (id: number) => {
            const x = pecas?.find((q) => q.id === id);
            return x?.num != null ? `#p${x.num}` : x?.nome || `#${id}`;
          };
          sairSelecao();
          await carregar();
          setRecarregando(false);
          if (falhas.length) {
            Alert.alert(t('common.oops'), t('pecas.completeSelFail', {
              n: falhas.length, lista: falhas.map((f) => `${rotulo(f.id)}: ${f.motivo}`).join('\n'),
            }));
          }
        },
      },
    ]);
  }

  useEffect(() => { baseUrl().then(setBase); }, []);

  function excluirPeca(peca: Peca) {
    setMenu(null);
    Alert.alert(t('pecas.deleteTitle'), t('pecas.deleteMsg', { nome: peca.nome || peca.item || `#${peca.id}` }), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'), style: 'destructive',
        onPress: async () => {
          setApagandoPeca(peca.id);
          try { await api.delPeca(peca.id); await carregar(); } catch {}
          finally { setApagandoPeca(null); }
        },
      },
    ]);
  }

  // Escolhe várias fotos e manda pro carrossel de nomear (estilo Insta).
  async function importarVarias() {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) { Alert.alert(t('common.oops'), t('pecas.needPhotoPerm')); return; }
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'], allowsMultipleSelection: true, quality: 0.6, selectionLimit: 0,
    });
    if (res.canceled || !res.assets.length) return;
    nav.navigate('CarrosselPecas', { fotos: res.assets.map((a) => a.uri) });
  }

  const carregar = useCallback(() => {
    // só mostra o "Atualizando…" se o refetch demorar (evita piscar em navegação normal;
    // aparece quando você acabou de subir várias peças e a lista está sincronizando)
    let t: ReturnType<typeof setTimeout> | null = setTimeout(() => setRecarregando(true), 450);
    return Promise.all([
      api.listPecas().then((r) => setPecas(r.pecas)).catch(() => setPecas([])),
      api.listDropsTodos().then((r) => setDrops(r.drops)).catch(() => setDrops([])),
    ]).finally(() => { if (t) { clearTimeout(t); t = null; } setRecarregando(false); });
  }, []);
  useFocusEffect(useCallback(() => { carregar(); }, [carregar]));
  const { scrollProps, dog, spacerEl } = useDogRefresh(carregar, 162);

  // URL absoluta (Insta) passa direto; caminho relativo (/uploads) recebe o host
  const img = (u: string | null) => (u ? { uri: /^https?:/.test(u) ? u : `${base}${mini(u)}` } : undefined);

  // ordena pela categoria JÁ TRADUZIDA — assim a lista fica alfabética no idioma ativo
  // (em EN reordena por "pants/sneakers/t-shirt…", não pela ordem do português)
  const categorias = useMemo(
    () => Array.from(new Set((pecas ?? []).map((p) => (p.item ?? '').trim()).filter(Boolean)))
      .sort((a, b) => traduzCategoria(a, lang).localeCompare(traduzCategoria(b, lang))),
    [pecas, lang],
  );

  const filtradas = useMemo(() => {
    const b = busca.trim().toLowerCase();
    const arr = (pecas ?? []).filter((p) => {
      // status
      if (filtros.status === 'disponivel' && (p.vendida || p.rascunho)) return false;   // rascunho ainda não está à venda
      if (filtros.status === 'rascunho' && !p.rascunho) return false;
      if (filtros.status === 'vendida' && !p.vendida) return false;
      // estado do drop. "sem drop" = fora de QUALQUER drop (manual por drop_id, histórico pela
      // data do post). Raspado tem drop pelo postado_em, por isso checo pelo dropDaPeca.
      if (filtros.drop !== 'qualquer') {
        const d = dropDaPeca(p.drop_id, p.postado_em);
        if (filtros.drop === 'sem' && d) return false;
        if (filtros.drop === 'em' && !d) return false;
        // histórico (raspado) = post real já publicado; drop manual conta pelo status
        if (filtros.drop === 'publicado' && !(d && (d.tipo === 'historico' || d.status === 'publicado'))) return false;
        if (filtros.drop === 'agendado' && !(d && d.tipo === 'manual' && d.status === 'agendado')) return false;
        if (filtros.drop === 'rascunho' && !(d && d.tipo === 'manual' && d.status === 'rascunho')) return false;
      }
      // consignado
      if (filtros.consignado === 'sim' && !p.consignado) return false;
      if (filtros.consignado === 'nao' && p.consignado) return false;
      // origem (criada no app x raspada do Insta)
      if (filtros.origem === 'manual' && p.origem !== 'manual') return false;
      if (filtros.origem === 'scraper' && p.origem === 'manual') return false;
      if (categoria && (p.item ?? '').trim() !== categoria) return false;
      // busca tolerante (sem acento, ordem livre, typo): nome + categoria (PT e traduzida) + código #p
      if (b && !casaBusca(`${p.nome ?? ''} ${p.item ?? ''} ${traduzCategoria(p.item ?? '', lang)}`, b, p.num)) return false;
      return true;
    });
    // ordena por recência (data do post; peça manual sem data = mais recente), desempata por id.
    // Ascendente (antiga→recente) e inverte quando o padrão é recente. Mesma regra p/ TODOS os filtros.
    arr.sort((a, x) => {
      const ka = a.postado_em ?? '9999-99-99';
      const kx = x.postado_em ?? '9999-99-99';
      if (ka !== kx) return ka < kx ? -1 : 1;
      return a.id - x.id;
    });
    if (ordem === 'recente') arr.reverse();
    return arr;
  }, [pecas, drops, filtros, busca, ordem, categoria, lang]);

  // rascunhos entre as marcadas: a pílula "Tirar do rascunho" só aparece quando tem algum
  const rascSel = useMemo(() => (pecas ?? []).filter((p) => p.rascunho && sel.has(p.id)).map((p) => p.id), [pecas, sel]);
  const todasMarcadas = filtradas.length > 0 && filtradas.every((p) => sel.has(p.id));

  // quantos filtros avançados estão ativos (pro selo no botão "Filtros")
  const nAvancados = (filtros.drop !== 'qualquer' ? 1 : 0) + (filtros.consignado !== 'qualquer' ? 1 : 0) + (filtros.origem !== 'qualquer' ? 1 : 0);

  if (!pecas) return <TelaCarregando />;
  const nRascunhos = pecas.filter((p) => p.rascunho).length;

  return (
    <View style={styles.tela}>
      {dog}
      {selMode ? (
        <View style={styles.topo}>
          <TouchableOpacity style={styles.selCancel} onPress={sairSelecao} hitSlop={8}>
            <Ionicons name="close" size={22} color={colors.texto} />
          </TouchableOpacity>
          <Text style={styles.selCount}>{t('pecas.selectedCount', { n: sel.size })}</Text>
          <TouchableOpacity style={[styles.selExcluir, !sel.size && { opacity: 0.4 }]}
            disabled={!sel.size} onPress={excluirSelecionadas}>
            <Ionicons name="trash" size={16} color="#FFFFFF" />
            <Text style={styles.selExcluirTxt}>{t('pecas.deleteSelected')}</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <View style={styles.topo}>
          <View style={styles.buscaBox}>
            <Ionicons name="search" size={16} color={colors.textoFraco} />
            <TextInput value={busca} onChangeText={setBusca} placeholder={t('pecas.search')}
              placeholderTextColor={colors.textoFraco} style={styles.buscaInput} />
          </View>
          <TouchableOpacity style={styles.bulkBtn} onPress={() => entrarSelecao()}>
            <Ionicons name="checkmark-done-outline" size={20} color={colors.marca} />
          </TouchableOpacity>
          <TouchableOpacity style={styles.bulkBtn} onPress={importarVarias}>
            <Ionicons name="images-outline" size={20} color={colors.marca} />
          </TouchableOpacity>
          <TouchableOpacity style={styles.addBtn} onPress={() => setEditar({ peca: null })}>
            <Ionicons name="add" size={22} color="#FFFFFF" />
          </TouchableOpacity>
        </View>
      )}
      <View style={styles.chips}>
        {/* rascunhos (garimpo que chegou pela API) só aparecem quando tem algum pra completar */}
        {([...(nRascunhos || filtros.status === 'rascunho' ? ['rascunho'] : []), 'qualquer', 'disponivel', 'vendida'] as FStatus[]).map((s) => (
          <ChipBtn key={s} on={filtros.status === s} onPress={() => { setFiltros((f) => ({ ...f, status: s })); bump(); }}>
            <Text style={[styles.chipTxt, filtros.status === s && styles.chipTxtOn]}>
              {s === 'qualquer' ? t('pecas.all', { n: pecas.length }) : s === 'rascunho' ? t('pecas.drafts', { n: nRascunhos }) : s === 'disponivel' ? t('pecas.available') : t('pecas.sold')}
            </Text>
          </ChipBtn>
        ))}
        {categorias.length > 0 && (
          <ChipBtn on={!!categoria} onPress={() => setDropAberto(true)} extra={styles.chipDrop}>
            <Ionicons name="pricetag-outline" size={12} color={categoria ? '#FFFFFF' : colors.marca} />
            <TextoScramble ativo={lang === 'en'} numberOfLines={1}
              style={[styles.chipTxt, !!categoria && styles.chipTxtOn]}
              text={categoria ? traduzCategoria(categoria, lang) : t('pecas.category')} />
            <Ionicons name="chevron-down" size={12} color={categoria ? '#FFFFFF' : colors.textoFraco} />
          </ChipBtn>
        )}
        <ChipBtn on={nAvancados > 0} onPress={() => setAvancadoAberto(true)} extra={styles.chipDrop}>
          <Ionicons name="options-outline" size={13} color={nAvancados > 0 ? '#FFFFFF' : colors.marca} />
          <Text style={[styles.chipTxt, nAvancados > 0 && styles.chipTxtOn]}>{t('pecas.advanced')}</Text>
          {nAvancados > 0 && <View style={styles.badge}><Text style={styles.badgeTxt}>{nAvancados}</Text></View>}
        </ChipBtn>
        <ChipBtn onPress={() => { setOrdem((o) => (o === 'recente' ? 'antiga' : 'recente')); bump(); }} extra={styles.chipOrdem}>
          <Ionicons name="swap-vertical" size={13} color={colors.marca} />
          <Text style={styles.chipTxt}>{ordem === 'recente' ? t('pecas.recent') : t('pecas.old')}</Text>
        </ChipBtn>
      </View>

      {/* contagem do que o filtro/busca/categoria atuais deixaram na lista */}
      <View style={styles.contagemRow}>
        <Text style={styles.contagem}>
          {filtradas.length === 1 ? t('pecas.countOne') : t('pecas.countN', { n: filtradas.length })}
        </Text>
        {selMode && filtradas.length > 0 && (
          <TouchableOpacity style={styles.selTodas} hitSlop={6}
            onPress={() => setSel(todasMarcadas ? new Set() : new Set(filtradas.map((p) => p.id)))}>
            <Ionicons name={todasMarcadas ? 'close' : 'checkmark-done'} size={14} color={todasMarcadas ? colors.textoFraco : colors.marca} />
            <Text style={[styles.selTodasTxt, todasMarcadas && { color: colors.textoFraco }]}>
              {todasMarcadas ? t('pecas.selNone') : t('pecas.selAll')}
            </Text>
          </TouchableOpacity>
        )}
      </View>

      <FlatList
        key={tick}
        data={filtradas}
        keyExtractor={(p) => String(p.id)}
        contentContainerStyle={{ paddingHorizontal: 12, paddingTop: 6, paddingBottom: insets.bottom + (selMode && rascSel.length ? 96 : 24), gap: 8 }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        {...scrollProps}
        ListHeaderComponent={spacerEl}
        ListEmptyComponent={<Text style={styles.vazio}>{t('pecas.empty')}</Text>}
        renderItem={({ item, index }) => (
          <Aparece delay={Math.min(index, 8) * 30}>
            <Pressavel style={[styles.linha, selMode && sel.has(item.id) && styles.linhaSel]}
              onPress={() => (selMode ? toggleSel(item.id) : setEditar({ peca: item }))}
              onLongPress={(x, y) => (selMode ? toggleSel(item.id) : setMenu({ x, y, peca: item }))}>
              {selMode && (
                <View style={[styles.check, sel.has(item.id) && styles.checkOn]}>
                  {sel.has(item.id) ? <Ionicons name="checkmark" size={14} color="#FFFFFF" /> : null}
                </View>
              )}
              {item.imagem_url ? (
                <Image source={img(item.imagem_url)} style={styles.thumb} contentFit="cover" transition={150} />
              ) : (
                <View style={[styles.thumb, styles.thumbVazia]}>
                  <Ionicons name="shirt-outline" size={20} color={colors.textoFraco} />
                </View>
              )}
              <View style={{ flex: 1 }}>
                <View style={styles.nomeRow}>
                  <Text style={styles.nome} numberOfLines={1}>{item.nome || item.item || `Peça ${item.id}`}</Text>
                  {item.so_manual && <Ionicons name="lock-closed" size={11} color={colors.textoFraco} />}
                  {item.rascunho && (
                    <View style={[styles.consigTag, { backgroundColor: colors.textoFraco }]}>
                      <Text style={styles.consigTagTxt}>{t('pecas.draft')}</Text>
                    </View>
                  )}
                  {!!item.fila && (
                    <View style={[styles.consigTag, item.vendida && { backgroundColor: colors.textoFraco }]}>
                      <Ionicons name="chatbubble" size={8} color="#FFFFFF" />
                      <Text style={styles.consigTagTxt}>{t('pecas.fila', { n: item.fila })}</Text>
                    </View>
                  )}
                  {item.consignado && (
                    <View style={styles.consigTag}>
                      <Ionicons name="people" size={9} color="#FFFFFF" />
                      <Text style={styles.consigTagTxt}>{t('pecas.consig')}</Text>
                    </View>
                  )}
                </View>
                <Text style={styles.sub} numberOfLines={1}>
                  {[traduzCategoria(item.item, lang), item.tamanho && t('pecas.size', { t: item.tamanho }), rotuloDrop(item.drop_id, item.postado_em), item.rascunho && item.fonte].filter(Boolean).join(' · ') || '—'}
                </Text>
              </View>
              <View style={styles.valores}>
                <Text style={styles.venda}>{brl(item.venda)}</Text>
                {item.consignado ? (
                  <Text style={styles.recebe}>{item.consig_tipo === 'valor'
                    ? t('pecas.receiveFixed', { v: brl(recebeConsig(item)), p: pctStr(recebeConsig(item), item.venda) })
                    : t('pecas.receivePct', { v: brl(recebeConsig(item)), p: item.consig_pct || 0 })}</Text>
                ) : (
                  <Text style={styles.compra}>{t('pecas.buy', { v: brl(item.compra) })}</Text>
                )}
              </View>
              {/* verde=vendida · laranja=postada(Insta) disponível · laranja escuro=em drop futuro · cinza=avulsa */}
              <View style={[styles.dot, {
                backgroundColor: item.vendida
                  ? colors.ok
                  : item.origem === 'scraper'
                    ? colors.marca
                    : item.drop_id != null
                      ? colors.laranjaEscuro
                      : colors.textoFraco,
              }]} />
              {apagandoPeca === item.id && (
                <View style={styles.linhaApagando}><LoadingDog size={22} color={colors.marca} /></View>
              )}
            </Pressavel>
          </Aparece>
        )}
        initialNumToRender={10}
        maxToRenderPerBatch={8}
        windowSize={7}
        removeClippedSubviews
      />

      {/* marcou rascunho na seleção: tira todos de uma vez (mesma pílula das fotos do drop) */}
      <AcoesFlutuantes visivel={selMode && rascSel.length > 0} n={rascSel.length} baixo={insets.bottom + 14}
        texto={t('pecas.completeSel', { n: rascSel.length })} icone="checkmark-circle"
        onPrincipal={() => tirarDoRascunho(rascSel)} />

      {/* editor de peça — componente compartilhado (mesmo da tela de Drops) */}
      <EditorPeca visible={!!editar} peca={editar?.peca ?? null}
        onClose={() => setEditar(null)} onSaved={carregar} />

      <MenuContexto
        visible={!!menu} x={menu?.x ?? 0} y={menu?.y ?? 0} onClose={() => setMenu(null)}
        itens={menu ? [
          { label: t('pecas.select'), icon: 'checkmark-done-outline', onPress: () => { const p = menu.peca; setMenu(null); entrarSelecao(p.id); } },
          ...(dropDaPeca(menu.peca.drop_id, menu.peca.postado_em)
            ? [{ label: t('common.viewInDrop'), icon: 'albums-outline' as const, onPress: () => irPraDrop(menu.peca.drop_id, menu.peca.postado_em) }]
            : []),
          { label: t('common.edit'), icon: 'create-outline', onPress: () => { const p = menu.peca; setMenu(null); setTimeout(() => setEditar({ peca: p }), 180); } },
          { label: t('common.delete'), icon: 'trash-outline', cor: colors.erro, onPress: () => excluirPeca(menu.peca) },
        ] : []}
      />

      {recarregando && (
        <View style={styles.recarregandoOverlay} pointerEvents="none">
          <View style={styles.recarregandoCard}>
            <LoadingDog size={44} />
            <Text style={styles.recarregandoTxt}>{t('pecas.updating')}</Text>
          </View>
        </View>
      )}

      <Modal visible={dropAberto} transparent animationType="fade" onRequestClose={() => setDropAberto(false)}>
        <Pressable style={styles.dropFundo} onPress={() => setDropAberto(false)}>
          <Pressable style={styles.dropLista} onPress={() => {}}>
            <Text style={styles.dropTitulo}>{t('pecas.filterByCategory')}</Text>
            <ScrollView>
              <TouchableOpacity style={styles.dropItem} onPress={() => { setCategoria(null); setDropAberto(false); bump(); }}>
                <Text style={[styles.dropItemTxt, !categoria && styles.dropItemTxtOn]}>{t('pecas.allCategories')}</Text>
                {!categoria && <Ionicons name="checkmark" size={18} color={colors.marca} />}
              </TouchableOpacity>
              {categorias.map((cat) => (
                <TouchableOpacity key={cat} style={styles.dropItem} onPress={() => { setCategoria(cat); setDropAberto(false); bump(); }}>
                  <TextoScramble ativo={lang === 'en'} numberOfLines={1}
                    style={[styles.dropItemTxt, categoria === cat && styles.dropItemTxtOn]}
                    text={traduzCategoria(cat, lang)} />
                  {categoria === cat && <Ionicons name="checkmark" size={18} color={colors.marca} />}
                </TouchableOpacity>
              ))}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      {/* ── filtro avançado: dimensões combináveis (status + drop + consignado + origem) ── */}
      <BottomSheet visible={avancadoAberto} onClose={() => setAvancadoAberto(false)}
        footer={
          <>
            <Text style={styles.sheetCount}>
              {filtradas.length === 1 ? t('pecas.countOne') : t('pecas.countN', { n: filtradas.length })}
            </Text>
            <Botao title={t('pecas.clearFilters')} cor={colors.card2} txtCor={colors.texto}
              onPress={() => { setFiltros(FILTROS_PADRAO); setCategoria(null); bump(); }} />
          </>
        }>
        <View style={styles.sheetTopo}>
          <Text style={styles.sheetTitulo}>{t('pecas.advTitle')}</Text>
          <TouchableOpacity onPress={() => setAvancadoAberto(false)} hitSlop={10}>
            <Ionicons name="close" size={24} color={colors.textoFraco} />
          </TouchableOpacity>
        </View>
        <ScrollView style={{ maxHeight: 440 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
          <Seg label={t('pecas.fStatus')} valor={filtros.status} styles={styles}
            onSel={(v) => { setFiltros((f) => ({ ...f, status: v as FStatus })); bump(); }}
            opcoes={[{ v: 'qualquer', txt: t('pecas.any') }, { v: 'disponivel', txt: t('pecas.available') }, { v: 'vendida', txt: t('pecas.sold') }, ...(nRascunhos ? [{ v: 'rascunho', txt: t('pecas.drafts', { n: nRascunhos }) }] : [])]} />
          <Seg label={t('pecas.fDrop')} valor={filtros.drop} styles={styles}
            onSel={(v) => { setFiltros((f) => ({ ...f, drop: v as FDrop })); bump(); }}
            opcoes={[{ v: 'qualquer', txt: t('pecas.any') }, { v: 'sem', txt: t('pecas.dropNone') }, { v: 'em', txt: t('pecas.dropIn') }, { v: 'publicado', txt: t('pecas.dropPublished') }, { v: 'agendado', txt: t('pecas.dropScheduled') }, { v: 'rascunho', txt: t('pecas.dropDraft') }]} />
          <Seg label={t('pecas.fConsig')} valor={filtros.consignado} styles={styles}
            onSel={(v) => { setFiltros((f) => ({ ...f, consignado: v as FConsig })); bump(); }}
            opcoes={[{ v: 'qualquer', txt: t('pecas.any') }, { v: 'sim', txt: t('pecas.yes') }, { v: 'nao', txt: t('pecas.no') }]} />
          <Seg label={t('pecas.fOrigem')} valor={filtros.origem} styles={styles}
            onSel={(v) => { setFiltros((f) => ({ ...f, origem: v as FOrigem })); bump(); }}
            opcoes={[{ v: 'qualquer', txt: t('pecas.any') }, { v: 'manual', txt: t('pecas.origManual') }, { v: 'scraper', txt: t('pecas.origScraper') }]} />
        </ScrollView>
      </BottomSheet>
    </View>
  );
}

// bloco de uma dimensão do filtro avançado: rótulo + pílulas (uma opção ativa por vez)
function Seg({ label, valor, opcoes, onSel, styles }: {
  label: string; valor: string; opcoes: { v: string; txt: string }[];
  onSel: (v: string) => void; styles: ReturnType<typeof makeStyles>;
}) {
  return (
    <View style={styles.segBloco}>
      <Text style={styles.segLabel}>{label}</Text>
      <View style={styles.segRow}>
        {opcoes.map((o) => (
          <TouchableOpacity key={o.v} style={[styles.segChip, valor === o.v && styles.segChipOn]} onPress={() => onSel(o.v)}>
            <Text style={[styles.segChipTxt, valor === o.v && styles.segChipTxtOn]}>{o.txt}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );
}

function ChipBtn({ on, onPress, extra, children }:
  { on?: boolean; onPress: () => void; extra?: object; children: React.ReactNode }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const scale = useRef(new Animated.Value(1)).current;
  const anima = (to: number) =>
    Animated.spring(scale, { toValue: to, useNativeDriver: true, friction: 6, tension: 140 }).start();
  return (
    <Pressable onPress={onPress} onPressIn={() => anima(0.9)} onPressOut={() => anima(1)}>
      <Animated.View style={[styles.chip, on && styles.chipOn, extra, { transform: [{ scale }] }]}>
        {children}
      </Animated.View>
    </Pressable>
  );
}

const makeStyles = (colors: Cores) => StyleSheet.create({
  tela: { flex: 1, backgroundColor: colors.bg },
  topo: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingTop: 12 },
  buscaBox: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.card2, borderRadius: 10, paddingHorizontal: 12, borderWidth: 1, borderColor: colors.border },
  buscaInput: { flex: 1, color: colors.texto, paddingVertical: 10 },
  bulkBtn: { width: 42, height: 42, borderRadius: 12, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.marca, backgroundColor: colors.card },
  addBtn: { backgroundColor: colors.marca, width: 42, height: 42, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  chips: { flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingTop: 12, paddingBottom: 8, flexWrap: 'wrap' },
  chip: { borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  chipOn: { backgroundColor: colors.marca, borderColor: colors.marca },
  chipTxt: { color: colors.texto, fontSize: 12 },
  chipTxtOn: { color: '#FFFFFF', fontWeight: '700' },
  contagem: { color: colors.textoFraco, fontSize: 12, fontWeight: '600', paddingHorizontal: 14, paddingBottom: 4 },
  contagemRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingRight: 12 },
  selTodas: { flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, borderRadius: 999, paddingVertical: 5, paddingHorizontal: 12, marginBottom: 4 },
  selTodasTxt: { color: colors.marca, fontSize: 12, fontWeight: '800' },
  badge: { marginLeft: 4, minWidth: 16, height: 16, borderRadius: 8, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  badgeTxt: { color: colors.marca, fontSize: 10, fontWeight: '800' },
  sheetTopo: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  sheetTitulo: { color: colors.texto, fontSize: 18, fontWeight: '800' },
  sheetCount: { color: colors.textoFraco, fontSize: 12, fontWeight: '600', textAlign: 'center' },
  segBloco: { marginBottom: 16 },
  segLabel: { color: colors.textoFraco, fontSize: 12, fontWeight: '700', textTransform: 'uppercase', marginBottom: 8 },
  segRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  segChip: { borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 },
  segChipOn: { backgroundColor: colors.marca, borderColor: colors.marca },
  segChipTxt: { color: colors.texto, fontSize: 13 },
  segChipTxtOn: { color: '#FFFFFF', fontWeight: '700' },
  chipOrdem: { flexDirection: 'row', alignItems: 'center', gap: 4, borderColor: colors.marca, marginLeft: 'auto' },
  chipDrop: { flexDirection: 'row', alignItems: 'center', gap: 4, borderColor: colors.marca, maxWidth: 150 },
  dropFundo: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', alignItems: 'center', padding: 32 },
  dropLista: { backgroundColor: colors.card, borderRadius: 16, borderWidth: 1, borderColor: colors.border, width: '100%', maxHeight: '70%', paddingVertical: 8 },
  dropTitulo: { color: colors.textoFraco, fontSize: 12, fontWeight: '700', textTransform: 'uppercase', paddingHorizontal: 16, paddingVertical: 8 },
  dropItem: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 13 },
  dropItemTxt: { color: colors.texto, fontSize: 15, flex: 1 },
  dropItemTxtOn: { color: colors.marca, fontWeight: '700' },
  templateBox: { backgroundColor: colors.card2, borderRadius: 10, borderWidth: 1, borderColor: colors.border, padding: 12, gap: 8 },
  templateTopo: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  copiarBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, borderWidth: 1, borderColor: colors.marca },
  copiarTxt: { color: colors.marca, fontSize: 12, fontWeight: '700' },
  templateTxt: { color: colors.texto, fontSize: 13, lineHeight: 20, fontFamily: 'monospace' },
  inputMultiline: { minHeight: 72, paddingTop: 12 },
  condRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  condSufixo: { color: colors.textoFraco, fontSize: 16, fontWeight: '700' },
  tipoChip: { borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5 },
  tipoChipOn: { backgroundColor: colors.marca, borderColor: colors.marca },
  tipoChipTxt: { color: colors.texto, fontSize: 12 },
  tipoChipTxtOn: { color: '#FFFFFF', fontWeight: '700' },
  medidaRow: { gap: 8, backgroundColor: colors.card, borderRadius: 10, borderWidth: 1, borderColor: colors.border, padding: 10 },
  medidaValorRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  medidaInput: { flex: 1, backgroundColor: colors.card2, color: colors.texto, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, borderWidth: 1, borderColor: colors.border },
  cmTxt: { color: colors.textoFraco, fontSize: 13 },
  addMedida: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, paddingVertical: 8, borderRadius: 10, borderWidth: 1, borderColor: colors.marca, borderStyle: 'dashed' },
  addMedidaTxt: { color: colors.marca, fontSize: 13, fontWeight: '700' },
  recarregandoOverlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(15,15,15,0.55)' },
  recarregandoCard: { backgroundColor: colors.card, borderRadius: 16, paddingHorizontal: 28, paddingVertical: 22, alignItems: 'center', gap: 10, borderWidth: 1, borderColor: colors.border },
  recarregandoTxt: { color: colors.texto, fontSize: 14, fontWeight: '600' },
  linha: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.card, borderRadius: 12, padding: 10, borderWidth: 1, borderColor: colors.border },
  linhaSel: { borderColor: colors.marca, backgroundColor: colors.card2 },
  check: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: colors.textoFraco, alignItems: 'center', justifyContent: 'center' },
  checkOn: { backgroundColor: colors.marca, borderColor: colors.marca },
  selCancel: { width: 40, height: 42, alignItems: 'flex-start', justifyContent: 'center' },
  selCount: { flex: 1, color: colors.texto, fontSize: 16, fontWeight: '800' },
  selExcluir: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.erro, borderRadius: 12, paddingHorizontal: 14, height: 42 },
  selExcluirTxt: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  linhaApagando: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(15,15,15,0.72)', borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  thumb: { width: 44, height: 55, borderRadius: 8, backgroundColor: colors.card2 },
  thumbVazia: { alignItems: 'center', justifyContent: 'center' },
  nomeRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  nome: { color: colors.texto, fontSize: 15, fontWeight: '600', flexShrink: 1 },
  consigTag: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: colors.marca, borderRadius: 6, paddingHorizontal: 5, paddingVertical: 2 },
  consigTagTxt: { color: '#FFFFFF', fontSize: 9, fontWeight: '800', textTransform: 'uppercase' },
  sub: { color: colors.textoFraco, fontSize: 12, marginTop: 2 },
  valores: { alignItems: 'flex-end', maxWidth: 130 },
  venda: { color: colors.texto, fontSize: 14, fontWeight: '700' },
  compra: { color: colors.textoFraco, fontSize: 11, marginTop: 2 },
  recebe: { color: colors.marca, fontSize: 11, marginTop: 2, fontWeight: '600', textAlign: 'right' },
  consigRow: { gap: 6 },
  consigInputWrap: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  consigPreview: { color: colors.marca, fontSize: 13, fontWeight: '600' },
  dot: { width: 10, height: 10, borderRadius: 5 },
  vazio: { color: colors.textoFraco, textAlign: 'center', marginTop: 24 },
  modalFundo: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
  modal: { backgroundColor: colors.bg, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 16, maxHeight: '92%', borderTopWidth: 1, borderColor: colors.border },
  modalTopo: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  modalTitulo: { color: colors.texto, fontSize: 18, fontWeight: '800' },
  fotoBox: { alignSelf: 'center', width: 168, height: 210, borderRadius: 16, backgroundColor: colors.card2, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' },
  fotoPreview: { width: '100%', height: '100%' },
  fotoVazia: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 6 },
  fotoVaziaTxt: { color: colors.textoFraco, fontSize: 12 },
  fotoEditar: { position: 'absolute', bottom: 8, right: 8, backgroundColor: colors.marca, width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  dupla: { flexDirection: 'row', gap: 12 },
  campoLabel: { color: colors.textoFraco, fontSize: 12, fontWeight: '600', marginBottom: 6 },
  input: { backgroundColor: colors.card2, color: colors.texto, borderRadius: 10, padding: 12, borderWidth: 1, borderColor: colors.border },
  dropChip: { borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 },
  dropChipOn: { backgroundColor: colors.marca, borderColor: colors.marca },
  dropChipTxt: { color: colors.texto, fontSize: 13 },
  dropChipTxtOn: { color: '#FFFFFF', fontWeight: '700' },
  verDrop: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10, backgroundColor: colors.card2, borderRadius: 10, paddingVertical: 11, paddingHorizontal: 12, borderWidth: 1, borderColor: colors.marca },
  verDropTxt: { color: colors.marca, fontSize: 14, fontWeight: '700', flex: 1 },
  notaScraper: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.card2, borderRadius: 10, padding: 12, borderWidth: 1, borderColor: colors.border },
  notaScraperTxt: { color: colors.textoFraco, fontSize: 12, flex: 1, lineHeight: 16 },
  linhaBool: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: colors.card, borderRadius: 10, padding: 12, borderWidth: 1, borderColor: colors.border },
  boolLabel: { color: colors.texto, fontSize: 15, fontWeight: '600' },
  boolSub: { color: colors.textoFraco, fontSize: 11, marginTop: 2, lineHeight: 15 },
});
