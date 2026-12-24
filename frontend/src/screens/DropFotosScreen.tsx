import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, Animated, Dimensions, Easing, LayoutAnimation, Platform, Pressable, ScrollView, StyleSheet,
  Text, TouchableOpacity, UIManager, View,
} from 'react-native';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { useFocusEffect, useRoute, RouteProp } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { api, AjustesFoto, FotoDrop, Peca } from '@/lib/api';
import { baseUrl, mini } from '@/lib/apiClient';
import { fotoParaCarrossel } from '@/lib/foto';
import { type Cores } from '@/theme';
import { useTheme } from '@/theme-context';
import { useI18n } from '@/i18n';
import { Pressavel } from '@/ui/components';
import { MenuContexto } from '@/ui/MenuContexto';
import { LoadingDog, TelaCarregando } from '@/ui/LoadingDog';
import { GradeArrastavel } from '@/ui/GradeArrastavel';
import { EditorFoto } from '@/ui/EditorFoto';
import type { RootStackParamList } from '@/navigation/RootNavigator';

if (Platform.OS === 'android') UIManager.setLayoutAnimationEnabledExperimental?.(true);

type R = RouteProp<RootStackParamList, 'DropFotos'>;
type Ret = { x: number; y: number; w: number; h: number };
type Voo = { chave: string; id: number; url: string; de: Ret; para: Ret; ini: number; fim: number };
type Envio = { fase: 'abrindo' | 'preparando' | 'enviando'; feito: number; total: number; falhas: number };
type Pendente = { chave: string; uri: string; status: 'fila' | 'subindo' | 'erro' };

const COLS = 3;
const GAP = 6;
const CW = 76;            // miniatura do carrossel
const CH = 95;
const PAD = 2;
const VOO_MS = 440;      // duração de cada voo

// grade/carrossel se rearrumam deslizando (foto saindo da pasta, voltando, sendo apagada)
const suave = () => LayoutAnimation.configureNext({
  duration: 260,
  create: { type: 'easeInEaseOut', property: 'opacity' },
  update: { type: 'spring', springDamping: 0.82 },
  delete: { type: 'easeInEaseOut', property: 'opacity' },
});

// na aterrissagem: só desliza o que mudou de lugar (a pasta fechando o buraco) — SEM fade em quem
// nasce, senão a foto do carrossel "pisca" quando a voadora sai
const soDesliza = () => LayoutAnimation.configureNext({
  duration: 260, update: { type: 'spring', springDamping: 0.85 },
});

// data da foto pra ordenar igual ao app Fotos: EXIF (original → digitalizada → modificada), senão o
// número do arquivo (IMG_1234), senão a ordem em que vieram do seletor
function chaveData(a: ImagePicker.ImagePickerAsset, i: number): string {
  const e: any = a.exif || {};
  const d = e.DateTimeOriginal || e['{Exif}']?.DateTimeOriginal || e.DateTimeDigitized
    || e['{Exif}']?.DateTimeDigitized || e.DateTime || e['{TIFF}']?.DateTime || '';
  const n = parseInt(((a.fileName || '').match(/(\d+)(?!.*\d)/) || ['', ''])[1] || '0', 10);
  return `${String(d || '9999').replace(/[^\d]/g, '').padEnd(14, '9')}-${String(n).padStart(9, '0')}-${String(i).padStart(5, '0')}`;
}

// "Pasta do drop": sobe TODAS as fotos do álbum do drop de uma vez (por data, igual ao Fotos). Na pasta,
// tocar MARCA a foto com o número da ordem do carrossel (ela fica lá); "Anexar" manda as marcadas, nessa
// ordem, pra peça escolhida — elas saem voando pro carrossel. No carrossel: segurar e arrastar reordena;
// tocar abre o menu (mover, ver, editar, tirar). Editor leve (exposição, contraste, saturação,
// temperatura) direto na foto. Tudo salva na hora.
export function DropFotosScreen() {
  const { colors } = useTheme();
  const { t } = useI18n();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const { params } = useRoute<R>();
  const [base, setBase] = useState('');
  const [fotos, setFotos] = useState<FotoDrop[] | null>(null);
  const [pecas, setPecas] = useState<Peca[]>([]);
  const [sel, setSel] = useState<number | null>(null);          // peça escolhida
  const [envio, setEnvio] = useState<Envio | null>(null);
  const [pendentes, setPendentes] = useState<Pendente[]>([]);    // fotos do álbum ainda subindo
  const [menu, setMenu] = useState<{ x: number; y: number; foto: FotoDrop } | null>(null);
  const [grande, setGrande] = useState<string | null>(null);     // foto aberta em tela cheia
  const [editando, setEditando] = useState<FotoDrop | null>(null);
  const [marcadas, setMarcadas] = useState<number[]>([]);        // ids na ORDEM em que foram tocados
  const [voos, setVoos] = useState<Voo[]>([]);
  const [voando, setVoando] = useState<Set<number>>(new Set());  // no ar: some da pasta, escondida no carrossel
  const seguroPouso = useRef<ReturnType<typeof setTimeout> | null>(null);   // se um voo não avisar, pousa assim mesmo
  const recarregarAoPousar = useRef(false);
  // chegada em andamento: as fotos que estão voando JÁ ocupam o lugar delas no carrossel (invisíveis),
  // cada uma acende quando a voadora pousa em cima, e o carrossel desliza pra esquerda abrindo espaço
  const [chegada, setChegada] = useState<{
    pid: number; fotos: FotoDrop[];
    deslize: Animated.AnimatedAddition<number>;                     // translateX do conteúdo do carrossel
    acende: Map<number, Animated.AnimatedInterpolation<number>>;    // opacidade de cada uma que chega
  } | null>(null);
  const chegandoRef = useRef(false);
  const relogio = useRef(new Animated.Value(0)).current;   // ms desde o início da chegada (nativo)
  const compensa = useRef(new Animated.Value(0)).current;  // troca o deslize pela rolagem sem pular
  const [arrastando, setArrastando] = useState(false);
  const fila = useRef<Promise<unknown>>(Promise.resolve());     // mudanças vão em ordem pro servidor
  const pendentesFila = useRef(0);
  const fotosRef = useRef<FotoDrop[]>([]);
  fotosRef.current = fotos ?? [];
  const raizRef = useRef<View>(null);
  const stripBox = useRef<View>(null);
  const stripRef = useRef<ScrollView>(null);
  const stripScroll = useRef(0);
  const celulas = useRef(new Map<number, View | null>());
  const chipsRef = useRef<ScrollView>(null);
  const chipsLarg = useRef(0);
  const chipsPos = useRef(new Map<number, { x: number; w: number }>());
  const centralizouInicio = useRef(false);

  // rola a fileira de peças pra deixar a peça `id` no meio (não precisa arrastar pra achar qual é)
  const centralizar = useCallback((id: number, animado = true) => {
    const p = chipsPos.current.get(id);
    if (!p || !chipsRef.current || !chipsLarg.current) return;
    chipsRef.current.scrollTo({ x: Math.max(0, p.x + p.w / 2 - chipsLarg.current / 2), animated: animado });
  }, []);
  useEffect(() => { if (sel != null) centralizar(sel); }, [sel, centralizar]);

  useEffect(() => { baseUrl().then(setBase); }, []);
  const src = useCallback((u: string) => ({ uri: /^(https?|file|ph|assets-library):/.test(u) ? u : `${base}${u}` }), [base]);

  const carregar = useCallback(async () => {
    try {
      const [f, d] = await Promise.all([api.listFotosDrop(params.dropId), api.getDrop(params.dropId)]);
      setFotos(f.fotos);
      const ps = [...d.pecas].sort((a, b) => (a.num ?? 0) - (b.num ?? 0));
      setPecas(ps);
      setSel((s) => (s != null && ps.some((p) => p.id === s) ? s : ps[0]?.id ?? null));
      setMarcadas((m) => m.filter((id) => f.fotos.some((x) => x.id === id && x.peca_id == null)));
    } catch {
      setFotos((f) => f ?? []);
    }
  }, [params.dropId]);
  useFocusEffect(useCallback(() => { carregar(); }, [carregar]));

  // uma chamada de cada vez, na ordem dos toques; quando a fila esvazia, alinha com o servidor
  function enfileirar(fn: () => Promise<unknown>) {
    pendentesFila.current += 1;
    fila.current = fila.current.then(fn).catch(() => {
      Alert.alert(t('common.oops'), t('fotos.error'));
    }).finally(() => {
      pendentesFila.current -= 1;
      if (pendentesFila.current === 0) {
        // com foto no ar, recarregar agora faria a grade pular embaixo do voo → espera pousar
        if (chegandoRef.current) recarregarAoPousar.current = true;
        else carregar();
      }
    });
  }

  const pasta = useMemo(() => (fotos ?? []).filter((f) => f.peca_id == null).sort((a, b) => a.ordem - b.ordem), [fotos]);
  const carrossel = useCallback((pid: number) =>
    (fotos ?? []).filter((f) => f.peca_id === pid).sort((a, b) => a.ordem - b.ordem), [fotos]);
  const pecaSel = pecas.find((p) => p.id === sel) || null;
  const semFoto = pecas.filter((p) => carrossel(p.id).length === 0).length;
  const codigo = (p: Peca) => (p.num != null ? `#p${p.num}` : `#${p.id}`);

  // ─── medidas pra animação do voo (coordenadas relativas à tela) ───
  const medirJanela = (v: View | null) => new Promise<Ret | null>((res) => {
    if (!v) return res(null);
    v.measureInWindow((x, y, w, h) => res(w ? { x, y, w, h } : null));
  });

  // CHEGADA EM FILA num RELÓGIO SÓ (nativo): um Animated.Value conta os milissegundos da chegada e
  // TUDO é função dele — o voo de cada foto, o deslize do carrossel, a foto de verdade acendendo
  // embaixo da voadora e a voadora sumindo. Antes eram vários timers/encadeamentos do JS: cada passo
  // atrasava um pouco, o deslize ficava pra trás e as últimas "pulavam" pro fim. Agora o JS só liga o
  // relógio e só volta quando ele acaba (pra arrumar a pasta). Ninguém atrasa ninguém.
  function curva(ini: number, fim: number, saida: [number, number] = [0, 1]) {
    // ease-out cúbico em 10 pedaços (interpolação nativa não aceita função de easing)
    const N = 10;
    const ent: number[] = [], sai: number[] = [];
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      ent.push(ini + (fim - ini) * t);
      sai.push(saida[0] + (saida[1] - saida[0]) * (1 - Math.pow(1 - t, 3)));
    }
    return relogio.interpolate({ inputRange: ent, outputRange: sai, extrapolate: 'clamp' });
  }

  // ─── pasta: tocar marca/desmarca com o número da ordem ───
  function alternar(id: number) {
    setMarcadas((m) => (m.includes(id) ? m.filter((x) => x !== id) : [...m, id]));
  }
  // "Anexar": as marcadas vão, NA ORDEM em que foram tocadas, pro fim do carrossel da peça — voando
  async function anexar() {
    if (sel == null || !marcadas.length || chegada || chegandoRef.current) return;
    const pid = sel;
    const chegam = marcadas.map((id) => pasta.find((f) => f.id === id)).filter((f): f is FotoDrop => !!f);
    if (!chegam.length) return;
    chegandoRef.current = true;
    const ids = chegam.map((f) => f.id);
    const base0 = fotosRef.current.filter((x) => x.peca_id === pid).length;
    // (1) mede tudo de uma vez: a tela, o carrossel e as fotos de origem
    const [raiz, caixa, ...origens] = await Promise.all([
      medirJanela(raizRef.current), medirJanela(stripBox.current),
      ...ids.map((id) => medirJanela(celulas.current.get(id) ?? null)),
    ]);
    // rolagem do carrossel no momento em que CADA uma pousa: só anda quando o lugar dela não cabe
    const passo = CW + 8;
    const O0 = stripScroll.current;
    const offs: number[] = [];
    let off = O0;
    chegam.forEach((_f, k) => {
      if (caixa) off = Math.max(off, (base0 + k) * passo + CW + PAD * 2 - caixa.w);
      offs.push(off);
    });
    const offFim = offs[offs.length - 1] ?? O0;
    const escalona = Math.max(60, Math.min(120, Math.round(1500 / chegam.length)));   // ritmo dos pousos
    const novos: Voo[] = [];
    if (raiz && caixa) {
      chegam.forEach((f, k) => {
        const de = origens[k];
        if (!de) return;
        novos.push({
          chave: `${f.id}-${Date.now()}`, id: f.id, url: f.url, ini: k * escalona, fim: k * escalona + VOO_MS,
          de: { x: de.x - raiz.x, y: de.y - raiz.y, w: de.w, h: de.h },
          para: {   // o lugar DELA no carrossel, com a rolagem que vai ter quando ela pousar
            x: caixa.x + PAD + (base0 + k) * passo - offs[k] - raiz.x,
            y: caixa.y + (caixa.h - CH) / 2 - raiz.y, w: CW, h: CH,
          },
        });
      });
    }
    // o servidor já fica sabendo agora (se sair da tela no meio do voo, não perde)
    enfileirar(() => api.loteFotosDrop(params.dropId, 'atribuir', ids, pid));
    setMarcadas([]);
    // (3) fim: o carrossel troca o deslize pela rolagem de verdade (compensa + scrollTo no mesmo
    // instante = nada se mexe na tela) e, 2 quadros depois, a pasta se arruma (1 render só)
    let encerrou = false;
    const encerrar = () => {
      if (encerrou) return;
      encerrou = true;
      if (seguroPouso.current) { clearTimeout(seguroPouso.current); seguroPouso.current = null; }
      compensa.setValue(offFim - O0);
      stripRef.current?.scrollTo({ x: offFim, animated: false });
      stripScroll.current = offFim;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        soDesliza();
        setFotos((fs) => (fs ?? []).map((x) => {
          const k = ids.indexOf(x.id);
          return k >= 0 ? { ...x, peca_id: pid, ordem: base0 + k + 1 } : x;
        }));
        setVoando(new Set());
        setChegada(null);
        setVoos([]);
        chegandoRef.current = false;
        if (recarregarAoPousar.current) { recarregarAoPousar.current = false; setTimeout(carregar, 350); }
      }));
    };
    if (!novos.length) { encerrar(); return; }
    // (2) monta tudo em função do relógio e liga ele DEPOIS que a tela montou as voadoras/lugares
    relogio.setValue(0);
    compensa.setValue(0);
    const pousos = novos.map((v) => v.fim);
    const deslize = Animated.add(relogio.interpolate({
      inputRange: [0, ...pousos],
      outputRange: [0, ...novos.map((v) => -(offs[ids.indexOf(v.id)] - O0))],
      extrapolate: 'clamp',
    }), compensa);
    const acende = new Map<number, Animated.AnimatedInterpolation<number>>();
    novos.forEach((v) => acende.set(v.id, relogio.interpolate({
      inputRange: [v.fim - 1, v.fim], outputRange: [0, 1], extrapolate: 'clamp',
    })));
    const total = pousos[pousos.length - 1] + 40;
    setVoando(new Set(ids));
    setChegada({ pid, fotos: chegam, deslize, acende });
    setVoos(novos);
    seguroPouso.current = setTimeout(encerrar, total + 2500);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      Animated.timing(relogio, {
        toValue: total, duration: total, easing: Easing.linear, useNativeDriver: true, isInteraction: false,
      }).start(() => encerrar());
    }));
  }
  function excluirIds(ids: number[]) {
    if (!ids.length) return;
    Alert.alert(t('fotos.deleteTitle'), ids.length > 1 ? t('fotos.deleteManyMsg', { n: ids.length }) : t('fotos.deleteMsg'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('fotos.delete'), style: 'destructive', onPress: () => {
          suave();
          setFotos((fs) => (fs ?? []).filter((x) => !ids.includes(x.id)));
          setMarcadas((m) => m.filter((x) => !ids.includes(x)));
          enfileirar(() => (ids.length > 1 ? api.loteFotosDrop(params.dropId, 'excluir', ids) : api.delFotoDrop(ids[0])));
        },
      },
    ]);
  }

  // ─── carrossel ───
  function tirarDaPeca(f: FotoDrop) {
    suave();
    setFotos((fs) => (fs ?? []).map((x) => (x.id === f.id ? { ...x, peca_id: null, ordem: 99999 } : x)));
    enfileirar(() => api.atribuirFotoDrop(f.id, null));
  }
  function devolverTodas() {
    if (sel == null) return;
    const ids = carrossel(sel).map((f) => f.id);
    if (!ids.length) return;
    suave();
    setFotos((fs) => (fs ?? []).map((x) => (ids.includes(x.id) ? { ...x, peca_id: null, ordem: 99999 + x.ordem } : x)));
    enfileirar(() => api.loteFotosDrop(params.dropId, 'atribuir', ids, null));
  }
  function mover(f: FotoDrop, dir: -1 | 1) {
    if (f.peca_id == null) return;
    const lista = carrossel(f.peca_id);
    const i = lista.findIndex((x) => x.id === f.id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= lista.length) return;
    const a = lista[i], b = lista[j];
    suave();
    setFotos((fs) => (fs ?? []).map((x) => (x.id === a.id ? { ...x, ordem: b.ordem } : x.id === b.id ? { ...x, ordem: a.ordem } : x)));
    enfileirar(() => api.moverFotoDrop(f.id, dir));
  }
  // segurar e arrastar no carrossel → ordem nova (a GradeArrastavel já animou)
  function reordenar(pid: number, novos: FotoDrop[]) {
    const ids = novos.map((f) => f.id);
    setFotos((fs) => (fs ?? []).map((x) => {
      const k = ids.indexOf(x.id);
      return k >= 0 ? { ...x, ordem: k + 1 } : x;
    }));
    enfileirar(() => api.ordenarCarrossel(pid, ids));
  }
  function proximaPeca() {
    const i = pecas.findIndex((p) => p.id === sel);
    const depois = [...pecas.slice(i + 1), ...pecas.slice(0, Math.max(0, i))];
    const alvo = depois.find((p) => carrossel(p.id).length === 0) || pecas[(i + 1) % Math.max(1, pecas.length)];
    if (alvo && !chegada) { stripScroll.current = 0; setSel(alvo.id); }
  }

  // ─── editor: fechar aplica sozinho se mudou ───
  function fimEdicao(f: FotoDrop, aj: AjustesFoto | null) {
    setEditando(null);
    if (!aj) return;
    enfileirar(async () => {
      const nova = await api.editarFotoDrop(f.id, aj);
      setFotos((fs) => (fs ?? []).map((x) => (x.id === nova.id ? { ...x, ...nova } : x)));
    });
  }

  // ─── subir o álbum do drop de uma vez ───
  async function adicionar() {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) { Alert.alert(t('common.oops'), t('fotos.needPerm')); return; }
    // já mostra "carregando" ANTES de abrir: quando o seletor fecha o iOS ainda está copiando as
    // fotos (dá alguns segundos em 60 fotos) e a tela não pode parecer travada
    setEnvio({ fase: 'abrindo', feito: 0, total: 0, falhas: 0 });
    let res: ImagePicker.ImagePickerResult;
    try {
      res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: 0, quality: 1, exif: true,
        preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
      });
    } catch {
      setEnvio(null);
      return;
    }
    if (res.canceled || !res.assets.length) { setEnvio(null); return; }
    const assets = res.assets
      .map((a, i) => ({ a, k: chaveData(a, i) }))
      .sort((x, y) => (x.k < y.k ? -1 : x.k > y.k ? 1 : 0))
      .map((x) => x.a);
    const n = assets.length;
    // as N fotos aparecem NA HORA na pasta (a miniatura local), cada uma vira a de verdade quando sobe
    const chaves = assets.map((_, k) => `p${Date.now()}-${k}`);
    suave();
    setPendentes(assets.map((a, k) => ({ chave: chaves[k], uri: a.uri, status: 'fila' as const })));
    let feito = 0, falhas = 0;
    setEnvio({ fase: 'preparando', feito: 0, total: n, falhas: 0 });
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));   // deixa a tela pintar
    // comprime até 3 na frente e sobe UMA de cada vez, na ordem da data
    const preparar = (k: number) => fotoParaCarrossel(assets[k].uri, assets[k].width).catch(() => null);
    const prontas: (Promise<FormData | null> | undefined)[] = [];
    for (let k = 0; k < Math.min(3, n); k++) prontas[k] = preparar(k);
    for (let k = 0; k < n; k++) {
      if (k + 3 < n) prontas[k + 3] = preparar(k + 3);
      setPendentes((ps) => ps.map((p) => (p.chave === chaves[k] ? { ...p, status: 'subindo' } : p)));
      const form = await prontas[k];
      prontas[k] = undefined;
      let nova: FotoDrop | null = null;
      for (let tentativa = 0; tentativa < 2 && form && !nova; tentativa++) {
        try { nova = await api.uploadFotoDrop(params.dropId, form); } catch { /* tenta de novo 1x */ }
      }
      if (nova) {
        feito++;
        const f = nova;
        setFotos((fs) => [...(fs ?? []), f]);
        setPendentes((ps) => ps.filter((p) => p.chave !== chaves[k]));
      } else {
        falhas++;
        setPendentes((ps) => ps.map((p) => (p.chave === chaves[k] ? { ...p, status: 'erro' } : p)));
      }
      setEnvio({ fase: 'enviando', feito, total: n, falhas });
      await new Promise((r) => setTimeout(r, 0));
    }
    await carregar();
    setEnvio(null);
    setPendentes((ps) => ps.filter((p) => p.status === 'erro'));
    if (falhas) Alert.alert(t('common.oops'), t('fotos.failed', { n: falhas }));
  }

  if (!fotos) return <TelaCarregando />;

  const larg = Dimensions.get('window').width;
  const lado = Math.floor((larg - 32 - GAP * (COLS - 1)) / COLS);
  const total = fotos.length + pendentes.filter((p) => p.status !== 'erro').length;
  const naPasta = pasta.length + pendentes.filter((p) => p.status !== 'erro').length;
  const idsChegada = new Set((chegada?.fotos ?? []).map((f) => f.id));
  const carr = pecaSel
    ? (chegada && chegada.pid === pecaSel.id
      ? [...carrossel(pecaSel.id).filter((f) => !idsChegada.has(f.id)), ...chegada.fotos]
      : carrossel(pecaSel.id))
    : [];

  return (
    <View style={styles.tela} ref={raizRef} collapsable={false}>
      {/* ── fixo em cima: álbum, peças e o carrossel da peça escolhida ── */}
      <View style={styles.topo}>
        <View style={styles.linhaEnvio}>
          <Ionicons name="images-outline" size={18} color={colors.marca} />
          <Text style={styles.cardTitulo} numberOfLines={1}>{t('drops.photosSub', { n: total, s: naPasta })}</Text>
          <View style={{ flex: 1 }} />
          {!envio && (
            <Pressavel onPress={adicionar} style={styles.addBtn}>
              <Ionicons name="add" size={16} color="#FFFFFF" />
              <Text style={styles.addTxt}>{t('fotos.addShort')}</Text>
            </Pressavel>
          )}
        </View>
        {envio ? (
          <View style={{ gap: 6 }}>
            <View style={styles.linha}>
              <LoadingDog size={20} color={colors.marca} />
              <Text style={styles.sub}>
                {envio.fase === 'abrindo' ? t('fotos.opening')
                  : envio.fase === 'preparando' ? t('fotos.preparing', { t: envio.total })
                  : t('fotos.sending', { f: envio.feito + envio.falhas, t: envio.total })}
              </Text>
            </View>
            <BarraProgresso pct={envio.total ? (envio.feito + envio.falhas) / envio.total : 0} colors={colors} />
          </View>
        ) : pecas.length > 0 && total > 0 ? (
          semFoto === 0 && pasta.length === 0 ? (
            <View style={styles.linha}>
              <Ionicons name="checkmark-circle" size={15} color={colors.ok} />
              <Text style={[styles.sub, { color: colors.ok, fontWeight: '700' }]}>{t('fotos.ready')}</Text>
            </View>
          ) : semFoto > 0 ? <Text style={styles.sub}>{t('fotos.missing', { n: semFoto })}</Text> : null
        ) : (
          <Text style={styles.dica}>{t('fotos.hint')}</Text>
        )}

        {/* peças do drop — a escolhida fica sempre CENTRALIZADA na fileira */}
        <ScrollView ref={chipsRef} horizontal showsHorizontalScrollIndicator={false}
          onLayout={(e) => { chipsLarg.current = e.nativeEvent.layout.width; }}
          contentContainerStyle={{ gap: 8, paddingVertical: 2 }}>
          {pecas.map((p) => (
            <View key={p.id} onLayout={(e) => {
              chipsPos.current.set(p.id, { x: e.nativeEvent.layout.x, w: e.nativeEvent.layout.width });
              if (p.id === sel && !centralizouInicio.current) { centralizouInicio.current = true; centralizar(p.id, false); }
            }}>
              <ChipPeca peca={p} n={carrossel(p.id).length} on={p.id === sel} codigo={codigo(p)}
                src={src} colors={colors} styles={styles}
                onPress={() => { if (p.id !== sel && !chegada) { stripScroll.current = 0; setSel(p.id); } }} />
            </View>
          ))}
        </ScrollView>

        {/* carrossel da peça escolhida — é pra cá que as fotos voam; segurar e arrastar reordena */}
        {pecaSel && (
          <View style={styles.carrCard}>
            <View style={styles.linha}>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardTitulo} numberOfLines={1}>{codigo(pecaSel)} · {pecaSel.nome || pecaSel.item || ''}</Text>
                <Text style={styles.sub}>{carr.length > 1 ? t('fotos.carouselDrag', { n: carr.length }) : t('fotos.carousel', { n: carr.length })}</Text>
              </View>
              {carr.length > 0 && (
                <TouchableOpacity onPress={devolverTodas} hitSlop={8} style={styles.iconBtn}>
                  <Ionicons name="return-up-back" size={18} color={colors.textoFraco} />
                </TouchableOpacity>
              )}
              <Pressavel onPress={proximaPeca} style={styles.proxima}>
                <Text style={styles.proximaTxt}>{t('fotos.next')}</Text>
                <Ionicons name="chevron-forward" size={15} color="#FFFFFF" />
              </Pressavel>
            </View>
            <View ref={stripBox} collapsable={false} style={{ height: CH + 4, justifyContent: 'center' }}>
              {carr.length === 0 ? (
                <View style={styles.slotVazio}>
                  <Ionicons name="arrow-down-outline" size={16} color={colors.textoFraco} />
                  <Text style={styles.dica}>{t('fotos.noPhotos')}</Text>
                </View>
              ) : (
                <ScrollView ref={stripRef} horizontal showsHorizontalScrollIndicator={false} scrollEnabled={!arrastando && !chegada}
                  contentContainerStyle={{ paddingHorizontal: PAD }}
                  scrollEventThrottle={16} onScroll={(e) => { stripScroll.current = e.nativeEvent.contentOffset.x; }}
                  >
                  <Animated.View style={{ width: carr.length * CW + (carr.length - 1) * 8, transform: [{ translateX: chegada ? chegada.deslize : 0 }] }}>
                    <GradeArrastavel
                      itens={carr} chave={(f) => String(f.id)} altura={CH} larguraItem={CW} colunas={Math.max(1, carr.length)} gap={8}
                      onArrastando={setArrastando}
                      onReordenar={(novos) => reordenar(pecaSel.id, novos)}
                      render={(f, i, ajuda) => (
                        <ItemCarrossel foto={f} pos={i + 1} escondido={voando.has(f.id) && !idsChegada.has(f.id)} opacidade={chegada?.acende.get(f.id)}
                          erguido={ajuda.erguido}
                          src={src} styles={styles} colors={colors}
                          onPress={(x, y) => setMenu({ x, y, foto: f })}
                          onSegurar={ajuda.segurar} onSoltar={ajuda.dedoSaiu} />
                      )} />
                  </Animated.View>
                </ScrollView>
              )}
            </View>
          </View>
        )}
      </View>

      {/* ── cabeçalho da pasta: todas / nenhuma ── */}
      <View style={styles.pastaHead}>
        <Text style={styles.secao} numberOfLines={1}>{t('fotos.folder', { n: naPasta })}</Text>
        <View style={{ flex: 1 }} />
        {pasta.length > 0 && (
          <>
            <Pressavel onPress={() => setMarcadas(pasta.map((f) => f.id))} style={styles.pilula}>
              <Ionicons name="checkmark-done" size={14} color={colors.marca} />
              <Text style={styles.pilulaTxt}>{t('fotos.all')}</Text>
            </Pressavel>
            {marcadas.length > 0 && (
              <Pressavel onPress={() => setMarcadas([])} style={styles.pilula}>
                <Ionicons name="close" size={14} color={colors.textoFraco} />
                <Text style={[styles.pilulaTxt, { color: colors.textoFraco }]}>{t('fotos.none')}</Text>
              </Pressavel>
            )}
          </>
        )}
      </View>
      {/* ── a pasta do drop (rola) ── */}
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: insets.bottom + (marcadas.length ? 96 : 28) }}>
        {pasta.length === 0 && pendentes.length === 0 ? (
          total > 0 ? <Text style={[styles.dica, { marginTop: 8 }]}>{t('fotos.folderEmpty')}</Text> : null
        ) : (
          <View style={styles.grade}>
            {pasta.map((f) => (
              <CelulaPasta key={f.id} foto={f} lado={lado} src={src} colors={colors} styles={styles}
                ordem={marcadas.indexOf(f.id) + 1} saindo={voando.has(f.id)}
                registrar={(v) => celulas.current.set(f.id, v)}
                onPress={() => alternar(f.id)}
                onLongPress={(x, y) => setMenu({ x, y, foto: f })} />
            ))}
            {pendentes.map((p) => (
              <CelulaPendente key={p.chave} p={p} lado={lado} colors={colors} styles={styles} />
            ))}
          </View>
        )}
      </ScrollView>

      {/* ── botões flutuantes (pílula) das marcadas — sem barra ocupando a tela ── */}
      <AcoesFlutuantes visivel={marcadas.length > 0} n={marcadas.length} baixo={insets.bottom + 14}
        texto={pecaSel ? t('fotos.attach', { p: codigo(pecaSel), n: marcadas.length }) : t('fotos.pickPiece')}
        habilitado={sel != null} colors={colors} styles={styles}
        onAnexar={anexar} onExcluir={() => excluirIds([...marcadas])} />

      {/* ── fotos voando da pasta pro carrossel ── */}
      {voos.map((v) => (
        <FotoVoando key={v.chave} voo={v} src={src} curva={curva} relogio={relogio} />
      ))}

      <MenuContexto
        visible={!!menu} x={menu?.x ?? 0} y={menu?.y ?? 0} onClose={() => setMenu(null)}
        itens={menu ? (menu.foto.peca_id != null ? [
          { label: t('fotos.left'), icon: 'arrow-back', onPress: () => { const f = menu.foto; setMenu(null); mover(f, -1); } },
          { label: t('fotos.right'), icon: 'arrow-forward', onPress: () => { const f = menu.foto; setMenu(null); mover(f, 1); } },
          { label: t('fotos.edit'), icon: 'options-outline', onPress: () => { const f = menu.foto; setMenu(null); setTimeout(() => setEditando(f), 220); } },
          { label: t('fotos.view'), icon: 'expand-outline', onPress: () => { const u = menu.foto.url; setMenu(null); setTimeout(() => setGrande(u), 220); } },
          { label: t('fotos.unassign'), icon: 'return-up-back', cor: colors.erro, onPress: () => { const f = menu.foto; setMenu(null); tirarDaPeca(f); } },
        ] : [
          { label: t('fotos.edit'), icon: 'options-outline', onPress: () => { const f = menu.foto; setMenu(null); setTimeout(() => setEditando(f), 220); } },
          { label: t('fotos.view'), icon: 'expand-outline', onPress: () => { const u = menu.foto.url; setMenu(null); setTimeout(() => setGrande(u), 220); } },
          { label: t('fotos.delete'), icon: 'trash-outline', cor: colors.erro, onPress: () => { const f = menu.foto; setMenu(null); setTimeout(() => excluirIds([f.id]), 220); } },
        ]) : []}
      />

      {/* tela cheia e editor — overlays comuns (não são Modal: dois Modais juntos crasham no iOS) */}
      {grande && <FotoGrande url={grande} src={src} topo={insets.top} onFechar={() => setGrande(null)} />}
      {editando && <EditorFoto foto={editando} base={base} onFechar={(aj) => fimEdicao(editando, aj)} />}
    </View>
  );
}

// ─── peça no topo: aperta ao tocar e o contador dá um "pop" quando chega foto ───
function ChipPeca({ peca, n, on, codigo, src, colors, styles, onPress }: {
  peca: Peca; n: number; on: boolean; codigo: string; src: (u: string) => { uri: string };
  colors: Cores; styles: ReturnType<typeof makeStyles>; onPress: () => void;
}) {
  const pop = useRef(new Animated.Value(1)).current;
  const antes = useRef(n);
  useEffect(() => {
    if (n !== antes.current) {
      antes.current = n;
      pop.setValue(1.45);
      Animated.spring(pop, { toValue: 1, friction: 4, tension: 160, useNativeDriver: true }).start();
    }
  }, [n, pop]);
  return (
    <Pressavel onPress={onPress} style={StyleSheet.flatten([styles.chip, on && { borderColor: colors.marca, backgroundColor: colors.card2 }])}>
      {peca.imagem_url ? (
        <Image source={src(mini(peca.imagem_url))} style={styles.chipThumb} contentFit="cover" transition={150} />
      ) : (
        <View style={[styles.chipThumb, styles.vazia]}>
          <Ionicons name="shirt-outline" size={15} color={colors.textoFraco} />
        </View>
      )}
      <View>
        <Text style={[styles.chipCod, on && { color: colors.marca }]}>{codigo}</Text>
        <Animated.View style={[styles.linha, { transform: [{ scale: pop }] }]}>
          <Ionicons name={n ? 'checkmark-circle' : 'ellipse-outline'} size={12} color={n ? colors.ok : colors.textoFraco} />
          <Text style={styles.chipN}>{n}</Text>
        </Animated.View>
      </View>
    </Pressavel>
  );
}

// ─── foto da pasta: tocar marca com o NÚMERO da ordem (pop) e borda laranja; ela fica na pasta ───
function CelulaPasta({ foto, lado, src, colors, styles, ordem, saindo, registrar, onPress, onLongPress }: {
  foto: FotoDrop; lado: number; src: (u: string) => { uri: string }; colors: Cores;
  styles: ReturnType<typeof makeStyles>; ordem: number; saindo: boolean;
  registrar: (v: View | null) => void; onPress: () => void; onLongPress: (x: number, y: number) => void;
}) {
  const marcada = ordem > 0;
  const pop = useRef(new Animated.Value(marcada ? 1 : 0)).current;
  useEffect(() => {
    Animated.spring(pop, { toValue: marcada ? 1 : 0, friction: 5, tension: 180, useNativeDriver: true }).start();
  }, [marcada, pop]);
  const encolhe = pop.interpolate({ inputRange: [0, 1], outputRange: [1, 0.92] });
  return (
    <Pressavel onPress={onPress} onLongPress={onLongPress}>
      <View ref={registrar} collapsable={false} style={saindo ? { opacity: 0 } : undefined}>
        <Animated.View style={{ transform: [{ scale: encolhe }] }}>
          <Image source={src(foto.url)} style={{ width: lado, height: Math.round(lado * 1.25), borderRadius: 8, backgroundColor: colors.card2 }}
            contentFit="cover" transition={150} recyclingKey={String(foto.id)} />
          {marcada && <View style={[StyleSheet.absoluteFillObject, styles.marcadaBorda]} />}
        </Animated.View>
        <View style={[styles.ordemBox, marcada && { backgroundColor: colors.marca, borderColor: colors.marca }]}>
          {marcada && (
            <Animated.Text style={[styles.ordemTxt, { transform: [{ scale: pop }] }]}>{ordem}</Animated.Text>
          )}
        </View>
        {foto.editada && (
          <View style={styles.editadaTag}><Ionicons name="options" size={10} color="#FFFFFF" /></View>
        )}
      </View>
    </Pressavel>
  );
}

// ─── foto do álbum ainda subindo: miniatura local + estado (na fila / subindo / falhou) ───
function CelulaPendente({ p, lado, colors, styles }: {
  p: Pendente; lado: number; colors: Cores; styles: ReturnType<typeof makeStyles>;
}) {
  const pulso = useRef(new Animated.Value(0.55)).current;
  useEffect(() => {
    if (p.status !== 'subindo') { pulso.setValue(p.status === 'erro' ? 0.35 : 0.55); return; }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulso, { toValue: 0.85, duration: 500, useNativeDriver: true }),
      Animated.timing(pulso, { toValue: 0.55, duration: 500, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [p.status, pulso]);
  return (
    <View>
      <Animated.View style={{ opacity: pulso }}>
        <Image source={{ uri: p.uri }} style={{ width: lado, height: Math.round(lado * 1.25), borderRadius: 8, backgroundColor: colors.card2 }}
          contentFit="cover" />
      </Animated.View>
      <View style={styles.pendenteIcone}>
        {p.status === 'subindo' ? <LoadingDog size={18} color="#FFFFFF" />
          : <Ionicons name={p.status === 'erro' ? 'alert-circle' : 'time-outline'} size={16} color={p.status === 'erro' ? colors.erro : '#FFFFFF'} />}
      </View>
    </View>
  );
}

// ─── foto no carrossel: invisível enquanto voa; pop ao pousar; erguida enquanto arrasta ───
function ItemCarrossel({ foto, pos, escondido, opacidade, erguido, src, styles, colors, onPress, onSegurar, onSoltar }: {
  foto: FotoDrop; pos: number; escondido: boolean; opacidade?: Animated.AnimatedInterpolation<number>; erguido: boolean; src: (u: string) => { uri: string };
  styles: ReturnType<typeof makeStyles>; colors: Cores; onPress: (x: number, y: number) => void;
  onSegurar: () => void; onSoltar: () => void;
}) {
  const esc = useRef(new Animated.Value(1)).current;
  const estava = useRef(escondido);
  useEffect(() => {
    if (estava.current && !escondido) {
      esc.setValue(1.06);   // só um assentar de leve (a voadora já chega no tamanho certo)
      Animated.spring(esc, { toValue: 1, friction: 6, tension: 200, useNativeDriver: true }).start();
    }
    estava.current = escondido;
  }, [escondido, esc]);
  return (
    <Pressable onPress={(e) => onPress(e.nativeEvent.pageX, e.nativeEvent.pageY)}
      onLongPress={onSegurar} onPressOut={onSoltar} delayLongPress={260}>
      {/* opacidade (acende no pouso, valor próprio) e escala (nativo) em camadas separadas */}
      <Animated.View style={{ opacity: opacidade ?? (escondido ? 0 : 1) }}>
        <Animated.View style={[{ transform: [{ scale: esc }] }, erguido && styles.erguido]}>
          <Image source={src(foto.url)} style={[styles.carrFoto, erguido && { borderColor: colors.marca, borderWidth: 2 }]}
            contentFit="cover" transition={0} recyclingKey={String(foto.id)} />
          <View style={styles.badge}><Text style={styles.badgeTxt}>{pos}</Text></View>
        </Animated.View>
      </Animated.View>
    </Pressable>
  );
}

// ─── pílula flutuante "Anexar na #pX (n)" + lixeira redonda: sobe com mola quando marca a 1ª foto,
// desce quando desmarca tudo, e o número dá um "pop" a cada foto marcada ───
function AcoesFlutuantes({ visivel, n, texto, habilitado, baixo, colors, styles, onAnexar, onExcluir }: {
  visivel: boolean; n: number; texto: string; habilitado: boolean; baixo: number; colors: Cores;
  styles: ReturnType<typeof makeStyles>; onAnexar: () => void; onExcluir: () => void;
}) {
  const a = useRef(new Animated.Value(visivel ? 1 : 0)).current;
  const pop = useRef(new Animated.Value(1)).current;
  const [montado, setMontado] = useState(visivel);
  const ultimoTexto = useRef(texto);
  if (visivel) ultimoTexto.current = texto;          // na saída mantém o texto (não mostra "0")
  useEffect(() => {
    if (visivel) {
      setMontado(true);
      Animated.spring(a, { toValue: 1, friction: 7, tension: 90, useNativeDriver: true }).start();
    } else {
      Animated.timing(a, { toValue: 0, duration: 180, useNativeDriver: true }).start(({ finished }) => {
        if (finished) setMontado(false);
      });
    }
  }, [visivel, a]);
  useEffect(() => {
    if (!visivel || !n) return;
    pop.setValue(0.9);
    Animated.spring(pop, { toValue: 1, friction: 4, tension: 200, useNativeDriver: true }).start();
  }, [n, visivel, pop]);
  if (!montado) return null;
  const sobe = a.interpolate({ inputRange: [0, 1], outputRange: [90, 0] });
  return (
    <Animated.View pointerEvents={visivel ? 'box-none' : 'none'}
      style={[styles.flutuante, { bottom: baixo, opacity: a, transform: [{ translateY: sobe }] }]}>
      <Animated.View style={{ transform: [{ scale: pop }] }}>
        <Pressavel onPress={onAnexar} style={StyleSheet.flatten([styles.pilulaFlut, !habilitado && { opacity: 0.55 }])}>
          <Ionicons name="arrow-up-circle" size={20} color="#FFFFFF" />
          <Text style={styles.pilulaFlutTxt} numberOfLines={1}>{ultimoTexto.current}</Text>
        </Pressavel>
      </Animated.View>
      <Pressavel onPress={onExcluir} style={styles.lixoFlut}>
        <Ionicons name="trash-outline" size={20} color={colors.erro} />
      </Pressavel>
    </Animated.View>
  );
}

// ─── a foto voando da pasta até o slot do carrossel (arco pra cima + encolhe) ───
function FotoVoando({ voo, src, curva, relogio }: {
  voo: Voo; src: (u: string) => { uri: string };
  curva: (ini: number, fim: number, saida?: [number, number]) => Animated.AnimatedInterpolation<number>;
  relogio: Animated.Value;
}) {
  const { de, para, ini, fim } = voo;
  const dx = (para.x + para.w / 2) - (de.x + de.w / 2);
  const dy = (para.y + para.h / 2) - (de.y + de.h / 2);
  const escala = para.w / Math.max(1, de.w);
  const p = useMemo(() => curva(ini, fim), []);  // eslint-disable-line react-hooks/exhaustive-deps
  const tx = p.interpolate({ inputRange: [0, 1], outputRange: [0, dx] });
  const ty = p.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, dy / 2 - 36, dy] });
  const sc = p.interpolate({ inputRange: [0, 0.25, 1], outputRange: [1, 1.08, escala] });
  const rot = p.interpolate({ inputRange: [0, 0.5, 1], outputRange: ['0deg', '-6deg', '0deg'] });
  // some 1 quadro depois de pousar (a de verdade acende embaixo nesse instante)
  const vis = useMemo(() => relogio.interpolate({ inputRange: [fim, fim + 17], outputRange: [1, 0], extrapolate: 'clamp' }), []);  // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Animated.View pointerEvents="none" style={{ position: 'absolute', left: de.x, top: de.y, width: de.w, height: de.h, opacity: vis }}>
      <Animated.View style={{ flex: 1, transform: [{ translateX: tx }, { translateY: ty }, { scale: sc }, { rotate: rot }] }}>
        <Image source={src(voo.url)} style={{ width: '100%', height: '100%', borderRadius: 8 }} contentFit="cover" />
      </Animated.View>
    </Animated.View>
  );
}

// ─── foto em tela cheia: entra com fade + zoom ───
function FotoGrande({ url, src, topo, onFechar }: { url: string; src: (u: string) => { uri: string }; topo: number; onFechar: () => void }) {
  const a = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.spring(a, { toValue: 1, friction: 8, tension: 90, useNativeDriver: true }).start();
  }, [a]);
  const fechar = () => Animated.timing(a, { toValue: 0, duration: 160, useNativeDriver: true }).start(() => onFechar());
  return (
    <Animated.View style={[StyleSheet.absoluteFillObject, { backgroundColor: 'rgba(0,0,0,0.94)', opacity: a }]}>
      <Pressable style={{ flex: 1 }} onPress={fechar}>
        <Animated.View style={{ flex: 1, transform: [{ scale: a.interpolate({ inputRange: [0, 1], outputRange: [0.88, 1] }) }] }}>
          <Image source={src(url)} style={{ width: '100%', height: '100%' }} contentFit="contain" />
        </Animated.View>
        <View style={{ position: 'absolute', right: 16, top: topo + 8, padding: 6 }}>
          <Ionicons name="close" size={26} color="#FFFFFF" />
        </View>
      </Pressable>
    </Animated.View>
  );
}

// ─── barra de progresso que anda suave ───
function BarraProgresso({ pct, colors }: { pct: number; colors: Cores }) {
  const w = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(w, { toValue: Math.max(0, Math.min(1, pct)), duration: 300, useNativeDriver: false }).start();
  }, [pct, w]);
  return (
    <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.card2, overflow: 'hidden' }}>
      <Animated.View style={{ height: 6, backgroundColor: colors.marca, width: w.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) }} />
    </View>
  );
}

const makeStyles = (colors: Cores) => StyleSheet.create({
  tela: { flex: 1, backgroundColor: colors.bg },
  topo: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 10, gap: 10, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.bg },
  linhaEnvio: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  linha: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  cardTitulo: { color: colors.texto, fontSize: 15, fontWeight: '800', flexShrink: 1 },
  sub: { color: colors.textoFraco, fontSize: 12 },
  dica: { color: colors.textoFraco, fontSize: 12, lineHeight: 17, flexShrink: 1 },
  secao: { color: colors.textoFraco, fontSize: 12, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.4, flexShrink: 1 },
  addBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: colors.marca, borderRadius: 999, paddingVertical: 8, paddingHorizontal: 14 },
  addTxt: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, paddingHorizontal: 8, borderRadius: 12, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.card },
  chipThumb: { width: 32, height: 40, borderRadius: 6, backgroundColor: colors.card2 },
  vazia: { alignItems: 'center', justifyContent: 'center' },
  chipCod: { color: colors.texto, fontSize: 13, fontWeight: '800' },
  chipN: { color: colors.textoFraco, fontSize: 11, fontWeight: '700' },
  carrCard: { backgroundColor: colors.card, borderRadius: 14, padding: 10, borderWidth: 1, borderColor: colors.border, gap: 8 },
  iconBtn: { padding: 6, marginRight: 4 },
  proxima: { flexDirection: 'row', alignItems: 'center', gap: 2, backgroundColor: colors.marca, borderRadius: 999, paddingVertical: 7, paddingLeft: 14, paddingRight: 10 },
  proximaTxt: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  slotVazio: { height: CH, borderRadius: 10, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.border, alignItems: 'center', justifyContent: 'center', gap: 4, paddingHorizontal: 16 },
  carrFoto: { width: CW, height: CH, borderRadius: 8, backgroundColor: colors.card2 },
  erguido: { shadowColor: '#000', shadowOpacity: 0.4, shadowRadius: 8, shadowOffset: { width: 0, height: 4 } },
  badge: { position: 'absolute', top: 4, left: 4, minWidth: 20, height: 20, borderRadius: 10, backgroundColor: colors.marca, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5 },
  badgeTxt: { color: '#FFFFFF', fontSize: 11, fontWeight: '800' },
  pastaHead: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8 },
  pilula: { flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, borderRadius: 999, paddingVertical: 6, paddingHorizontal: 12 },
  pilulaTxt: { color: colors.marca, fontSize: 12, fontWeight: '800' },
  grade: { flexDirection: 'row', flexWrap: 'wrap', gap: GAP },
  marcadaBorda: { borderRadius: 8, borderWidth: 3, borderColor: colors.marca, backgroundColor: 'rgba(255,130,52,0.16)' },
  ordemBox: { position: 'absolute', top: 6, right: 6, width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: '#FFFFFF', backgroundColor: 'rgba(0,0,0,0.25)', alignItems: 'center', justifyContent: 'center' },
  ordemTxt: { color: '#FFFFFF', fontSize: 12, fontWeight: '900' },
  editadaTag: { position: 'absolute', bottom: 6, left: 6, width: 18, height: 18, borderRadius: 9, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center' },
  pendenteIcone: { position: 'absolute', top: 6, right: 6, width: 26, height: 26, borderRadius: 13, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center' },
  flutuante: { position: 'absolute', left: 16, right: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 },
  pilulaFlut: {
    flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.marca, borderRadius: 999,
    paddingVertical: 13, paddingLeft: 16, paddingRight: 20, maxWidth: 280,
    shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 8,
  },
  pilulaFlutTxt: { color: '#FFFFFF', fontSize: 15, fontWeight: '800', flexShrink: 1 },
  lixoFlut: {
    width: 48, height: 48, borderRadius: 24, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border,
    alignItems: 'center', justifyContent: 'center',
    shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 10, shadowOffset: { width: 0, height: 5 }, elevation: 7,
  },
});
