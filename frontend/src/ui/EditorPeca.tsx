import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Animated, Linking, ScrollView, Share, StyleSheet, Switch, Text, TextInput, TouchableOpacity, UIManager, View } from 'react-native';
import { Image } from 'expo-image';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { api, DropResumo, EventoPeca, Peca, PecaCampos, PostInsta } from '@/lib/api';
import { baseUrl, msgErro } from '@/lib/apiClient';
import { fotoParaUpload } from '@/lib/foto';
import { useI18n } from '@/i18n';
import { traduzCategoria } from '@/i18n/categorias';
import { TextoScramble } from '@/ui/TextoScramble';
import { type Cores } from '@/theme';
import { useTheme } from '@/theme-context';
import { Botao } from '@/ui/components';
import { BottomSheet } from '@/ui/BottomSheet';
import { CampoData } from '@/ui/CampoData';
import { BaixaInsta } from '@/ui/BaixaInsta';
import { FilaLista } from '@/ui/FilaLista';
import { IndicadorSalvo } from '@/ui/IndicadorSalvo';
import { useAutoSalvar } from '@/lib/autoSalvar';

// data de hoje em YYYY-MM-DD (local, não UTC)
const hojeISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
import type { RootStackParamList } from '@/navigation/RootNavigator';

type Nav = NativeStackNavigationProp<RootStackParamList>;

// Ao focar QUALQUER campo, rola o editor pra deixar o campo acima do teclado (a sheet já sobe
// o rodapé Excluir). Fornecido pelo EditorPeca e consumido pelo <Campo> e pelos inputs.
const RevelarCtx = createContext<(target?: number | null) => void>(() => {});

const num = (t: string) => {
  const n = parseFloat((t || '').replace(',', '.'));
  return isNaN(n) ? 0 : n;
};

// quanto eu recebo de uma peça consignada — % da venda ou um valor fixo (nunca mais que a venda)
function recebeConsig(venda: number, tipo: 'pct' | 'valor', pct: number, valor: number): number {
  if (tipo === 'valor') return Math.min(valor, venda);
  return venda * (pct / 100);
}
// % equivalente do que recebo sobre a venda (pra mostrar a % quando é valor fixo)
function pctStr(recebe: number, venda: number): string {
  if (venda <= 0) return '0%';
  const p = (recebe / venda) * 100;
  return `${Number.isInteger(p) ? p : p.toFixed(1)}%`;
}

// clipboard nativo (expo-clipboard). Cai pro Share se o nativo ainda não estiver no build.
let Clipboard: any = null;
try { Clipboard = require('expo-clipboard'); } catch { Clipboard = null; }
async function copiarTexto(t: string) {
  try { if (Clipboard?.setStringAsync) { await Clipboard.setStringAsync(t); return; } } catch {}
  try { await Share.share({ message: t }); } catch {}
}

// medidas especiais (só boné/tênis): cada uma tem um tipo + valor (cm).
type Medida = { tipo: string; valor: string };
const TIPOS_MEDIDA = ['Circunferência', 'Palmilha'] as const;
const ABREV: Record<string, string> = { Circunferência: 'circunferência', Palmilha: 'palmilha' };
function parseMedidas(s: string | null): Medida[] {
  if (!s) return [];
  try {
    const a = JSON.parse(s);
    return Array.isArray(a) ? a.filter((m) => m && m.tipo).map((m) => ({ tipo: String(m.tipo), valor: String(m.valor ?? '') })) : [];
  } catch { return []; }
}
function serializeMedidas(ms: Medida[]): string {
  const limpo = ms.filter((m) => String(m.valor).trim());
  return limpo.length ? JSON.stringify(limpo) : '';
}

type Form = {
  id: number | null; nome: string; item: string; tamanho: string; largura: string; comprimento: string;
  medidas: Medida[]; observacao: string; condicao: string; compra: string; venda: string; vendida: boolean;
  consignado: boolean; consigTipo: 'pct' | 'valor'; consigPct: string; consigValor: string; soManual: boolean;
  template: string; codigo: number | null;
  drop_id: number | null; imagem_url: string | null; fotoLocal: string | null; origem: string; code: string | null;
  postado_em: string | null; vendidaEm: string; vendaEstimada: boolean;
  // só leitura: rascunho que veio do garimpo pela API
  rascunho: boolean; fonte: string | null; adquiridaEm: string | null; garimpoNota: string | null; notaMuse: string | null;
};
const FORM_VAZIO: Form = {
  id: null, nome: '', item: '', tamanho: '', largura: '', comprimento: '', medidas: [], observacao: '',
  condicao: '', compra: '', venda: '', vendida: false, consignado: false, consigTipo: 'pct', consigPct: '',
  consigValor: '', soManual: false, template: '', codigo: null,
  drop_id: null, imagem_url: null, fotoLocal: null, origem: 'manual', code: null, postado_em: null,
  vendidaEm: '', vendaEstimada: false,
  rascunho: false, fonte: null, adquiridaEm: null, garimpoNota: null, notaMuse: null,
};
function paraForm(p: Peca): Form {
  return {
    id: p.id, nome: p.nome ?? '', item: p.item ?? '', tamanho: p.tamanho ?? '',
    largura: p.largura ?? '', comprimento: p.comprimento ?? '',
    medidas: parseMedidas(p.medida), observacao: p.observacao ?? '',
    condicao: p.condicao ?? '', compra: p.compra ? String(p.compra) : '', venda: p.venda ? String(p.venda) : '',
    vendida: p.vendida, consignado: p.consignado,
    consigTipo: p.consig_tipo === 'valor' ? 'valor' : 'pct',
    consigPct: p.consig_pct != null ? String(p.consig_pct) : '',
    consigValor: p.consig_valor != null ? String(p.consig_valor) : '',
    soManual: p.so_manual, template: p.template ?? '', codigo: p.num ?? null,
    drop_id: p.drop_id, imagem_url: p.imagem_url, fotoLocal: null,
    origem: p.origem ?? 'manual', code: p.code, postado_em: p.postado_em,
    vendidaEm: p.vendida_em ?? '', vendaEstimada: p.venda_estimada,
    rascunho: !!p.rascunho, fonte: p.fonte ?? null, adquiridaEm: p.adquirida_em ?? null, garimpoNota: p.garimpo_nota ?? null, notaMuse: p.nota_muse ?? null,
  };
}

// foto escolhida no aparelho que ainda precisa subir (URL http = já está no servidor)
const fotoPendente = (f: Form) => (f.fotoLocal && !/^https?:/.test(f.fotoLocal) ? f.fotoLocal : null);
// peça NOVA só é criada quando já tem algo de verdade (abrir "nova" e fechar não cria lixo nem gasta #p)
const temConteudo = (f: Form) => f.nome.trim().length >= 2 || !!fotoPendente(f) || num(f.venda) > 0;

// Campos que vão pro backend ao salvar (salvamento automático e o Dividir, que salva antes de dividir).
function camposDoForm(form: Form): PecaCampos {
  return {
    nome: form.nome.trim(), item: form.item.trim(), tamanho: form.tamanho.trim(),
    largura: form.largura.trim(), comprimento: form.comprimento.trim(),
    medida: serializeMedidas(form.medidas), observacao: form.observacao.trim(),
    condicao: form.condicao.trim(), compra: num(form.compra), venda: num(form.venda),
    vendida: form.vendida, drop_id: form.drop_id,
    vendida_em: form.vendida ? (form.vendidaEm || null) : null,
    venda_estimada: form.vendaEstimada,
    consignado: form.consignado, consig_tipo: form.consigTipo,
    consig_pct: form.consignado && form.consigTipo === 'pct' ? num(form.consigPct) : null,
    consig_valor: form.consignado && form.consigTipo === 'valor' ? num(form.consigValor) : null,
    so_manual: form.soManual, template: form.template.trim() || null,
  };
}

// Gera o template da legenda pra copiar/colar no post (mesmo formato do brechó).
function gerarTemplate(f: Form): string {
  const L: string[] = [];
  // peça vendida (pelo scraper ou pelo toggle): '| ❌VENDIDA❌' no topo + linha em branco,
  // e sem o preço (omitido mais abaixo) — mesmo formato do post vendido no Insta.
  if (f.vendida) {
    L.push('| ❌VENDIDA❌');
    L.push('');
    L.push((f.nome.trim() || f.item.trim()).trim());
  } else {
    L.push(`| ${f.nome.trim() || f.item.trim()}`.trimEnd());
  }
  const partes: string[] = [];
  if (f.largura.trim()) partes.push(`l ${f.largura.trim()}cm`);
  if (f.comprimento.trim()) partes.push(`c ${f.comprimento.trim()}cm`);
  f.medidas.filter((m) => String(m.valor).trim())
    .forEach((m) => {
      const nome = (ABREV[m.tipo] ?? (m.tipo || '').toLowerCase()).trim();
      const val = String(m.valor).trim();
      partes.push(nome ? `${nome} ${val}cm` : `${val}cm`);
    });
  const medStr = partes.join(' ');
  const tam = f.tamanho.trim();
  if (tam && medStr) L.push(`tam.: ${tam} (${medStr})`);
  else if (tam) L.push(`tam.: ${tam}`);
  else if (medStr) L.push(`(${medStr})`);
  if (f.condicao.trim()) L.push(`condição: ${f.condicao.trim()}`);
  L.push('');
  const v = num(f.venda);
  if (!f.vendida && v > 0) L.push(`R$:${Number.isInteger(v) ? v : String(v).replace('.', ',')}`);
  const obs = f.observacao.trim();
  if (obs) { L.push(''); L.push(obs); }
  L.push('');
  L.push('comente "fila"');
  L.push('.');
  L.push('.');
  // código da peça (#p<num>) junto das hashtags — é a chave de match da raspagem
  const tags = ['#brechoonline', '#brecho'];
  if (f.codigo != null) tags.push(`#p${f.codigo}`);
  L.push(tags.join(' '));
  return L.join('\n').replace(/\n{3,}/g, '\n\n');
}

// Sheet de edição/criação de peça — compartilhado por todas as telas (Peças e Drops).
// `visible` abre; `peca` = null cria uma nova. SEM botão de salvar: cada alteração salva sozinha
// (0,8 s depois de parar de mexer) e fechar salva o que faltou. Ao fechar/excluir chama onSaved().
export function EditorPeca({
  visible, peca, onClose, onSaved,
}: { visible: boolean; peca: Peca | null; onClose: () => void; onSaved: () => void }) {
  const { colors } = useTheme();
  const { t, lang } = useI18n();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const nav = useNavigation<Nav>();
  const [form, setForm] = useState<Form | null>(null);
  const [drops, setDrops] = useState<DropResumo[]>([]);
  const [historico, setHistorico] = useState<EventoPeca[] | null>(null);
  const [base, setBase] = useState('');
  const [dividir, setDividir] = useState<{ nome: string; venda: string; data: string } | null>(null);
  const [dividindo, setDividindo] = useState(false);
  const [mostrarMedida, setMostrarMedida] = useState(false);
  const [completando, setCompletando] = useState(false);
  const [prints, setPrints] = useState<string[]>([]);             // prints do garimpo (o Muse anexa pela API)
  const [printVisto, setPrintVisto] = useState<string | null>(null);   // print aberto na foto de cima
  const [post, setPost] = useState<PostInsta | null>(null);              // números e comentários do post dela
  const scrollRef = useRef<ScrollView>(null);

  // rola o editor pra revelar o campo focado acima do teclado (mede a posição do input dentro
  // do conteúdo e leva ele pra ~90px do topo). Espera o teclado/sheet assentarem antes de medir.
  const revelarCampo = useCallback((target?: number | null) => {
    const sv = scrollRef.current;
    if (!sv || target == null) return;
    const inner = sv.getInnerViewNode?.();
    if (inner == null) return;
    setTimeout(() => {
      try {
        UIManager.measureLayout(
          target as number, inner,
          () => {},
          (_x: number, y: number) => sv.scrollTo({ y: Math.max(0, y - 90), animated: true }),
        );
      } catch { /* noop */ }
    }, 140);
  }, []);

  // ─── salvamento automático ───
  const idCriado = useRef<number | null>(null);        // peça nova já criada nesta sessão do editor
  const fotoEnviada = useRef<string | null>(null);     // foto local que já subiu
  const camposSalvos = useRef<string>('');             // JSON dos campos que o backend já tem
  const auto = useAutoSalvar<Form>({
    ativo: visible,
    valor: form,
    chave: (f) => JSON.stringify({ c: camposDoForm(f), foto: fotoPendente(f) }),
    podeSalvar: (f) => !!(f.id ?? idCriado.current) || temConteudo(f),
    salvar: async (f) => {
      const campos = camposDoForm(f);
      const kc = JSON.stringify(campos);
      let id = f.id ?? idCriado.current;
      if (!id) {
        const p = await api.addPeca(campos);
        id = p.id;
        idCriado.current = p.id;
        setForm((cur) => (cur ? { ...cur, id: p.id, codigo: p.num ?? cur.codigo } : cur));
        camposSalvos.current = kc;
      } else if (kc !== camposSalvos.current) {
        await api.editPeca(id, campos);
        camposSalvos.current = kc;
      }
      const foto = fotoPendente(f);
      if (foto && foto !== fotoEnviada.current) {
        await api.uploadImagem(id, await fotoParaUpload(foto));
        fotoEnviada.current = foto;
      }
    },
  });

  // fecha na hora e salva o que faltou em segundo plano; a lista recarrega depois do save
  function fechar() {
    onClose();
    auto.salvarAgora().then((ok) => {
      if (!ok) Alert.alert(t('editor.oops'), t('editor.saveFailed'));
      onSaved();
    });
  }

  useEffect(() => { baseUrl().then(setBase); }, []);
  useEffect(() => {
    if (visible) {
      const f = peca ? paraForm(peca) : { ...FORM_VAZIO };
      setForm(f);
      idCriado.current = null;
      fotoEnviada.current = null;
      camposSalvos.current = JSON.stringify(camposDoForm(f));
      auto.marcarSalvo(f);
      setDividir(null);
      setMostrarMedida(f.medidas.length > 0);
      api.listDropsTodos().then((r) => setDrops(r.drops)).catch(() => {});
      // histórico da peça (o que aconteceu com ela) — só pra peça já existente
      setHistorico(null);
      if (peca?.id) api.pecaHistorico(peca.id).then((r) => setHistorico(r.eventos)).catch(() => setHistorico([]));
    }
  }, [visible, peca]);
  useEffect(() => {
    setPrints([]); setPrintVisto(null);
    if (!visible || !peca?.id || !peca.garimpo_id) return;
    let vivo = true;      // trocou de peça antes de responder: ignora
    api.garimpoFotos(peca.id).then((r) => { if (vivo) setPrints(r.fotos); }).catch(() => {});
    return () => { vivo = false; };
  }, [visible, peca]);

  useEffect(() => {
    setPost(null);
    if (!visible || !peca?.id || !peca.code) return;
    let vivo = true;
    api.pecaInstagram(peca.id).then((r) => { if (vivo) setPost(r.post); }).catch(() => {});
    return () => { vivo = false; };
  }, [visible, peca]);

  // Drop a que a peça pertence: manual (pelo drop_id) ou histórico do scraper (pela data do post).
  function dropDaPeca(drop_id: number | null, postado_em: string | null): DropResumo | undefined {
    if (drop_id != null) return drops.find((d) => d.tipo === 'manual' && d.id === drop_id);
    if (postado_em) return drops.find((d) => d.tipo === 'historico' && d.data === postado_em);
    return undefined;
  }
  // Entra no drop da peça. Fecha a sheet antes (senão ela fica cobrindo o drop).
  function irPraDrop(drop_id: number | null, postado_em: string | null) {
    const d = dropDaPeca(drop_id, postado_em);
    if (!d) return;
    fechar();
    if (d.tipo === 'manual' && d.id != null) nav.navigate('DropDetail', { dropId: d.id, nome: `Drop ${d.numero}` });
    else nav.navigate('HistoricoDrop', { data: d.data, titulo: `Drop ${d.numero}` });
  }

  async function escolherFoto(daCamera: boolean) {
    if (!form) return;
    const perm = daCamera
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) { Alert.alert(t('editor.oops'), t('editor.needPhotoPerm')); return; }
    const res = daCamera
      ? await ImagePicker.launchCameraAsync({ quality: 0.7 })
      : await ImagePicker.launchImageLibraryAsync({ quality: 0.7, mediaTypes: ['images'] });
    if (!res.canceled && res.assets[0]) { setPrintVisto(null); setForm({ ...form, fotoLocal: res.assets[0].uri }); }
  }

  function pedirFoto() {
    Alert.alert(t('editor.photoTitle'), undefined, [
      { text: t('editor.takePhoto'), onPress: () => escolherFoto(true) },
      { text: t('editor.pickGallery'), onPress: () => escolherFoto(false) },
      { text: t('editor.cancel'), style: 'cancel' },
    ]);
  }

  // "Dividir conjunto": salva o que estava editando, separa a parte vendida numa peça nova e fecha
  async function fazerDivisao() {
    if (!form?.id || !dividir) return;
    const parte = num(dividir.venda);
    if (!dividir.nome.trim() || parte <= 0 || parte >= num(form.venda)) return;
    setDividindo(true);
    try {
      if (!(await auto.salvarAgora())) throw new Error('save');
      await api.dividirPeca(form.id, { nome: dividir.nome.trim(), venda: parte, vendida_em: dividir.data || hojeISO() });
      onClose(); onSaved();
    } catch {
      Alert.alert(t('editor.oops'), t('editor.splitFail'));
    } finally {
      setDividindo(false);
    }
  }

  // rascunho do garimpo → peça de verdade: salva o que está na tela e o servidor confere nome e preço
  async function completar() {
    if (!form?.id) return;
    setCompletando(true);
    try {
      if (!(await auto.salvarAgora())) throw new Error('save');
      await api.completarPeca(form.id);
      setForm((f) => (f ? { ...f, rascunho: false } : f));
      onSaved();
    } catch (e) {
      Alert.alert(t('editor.oops'), msgErro(e, t('editor.saveFailed')));
    } finally {
      setCompletando(false);
    }
  }

  function excluir() {
    if (!form?.id) return;
    Alert.alert(t('editor.deleteItem'), t('editor.deleteMsg'), [
      { text: t('editor.cancel'), style: 'cancel' },
      {
        text: t('editor.delete'), style: 'destructive',
        onPress: async () => {
          auto.marcarSalvo(form);   // nada de salvar o que está sendo apagado
          try { await api.delPeca(form.id!); onClose(); onSaved(); } catch {}
        },
      },
    ]);
  }

  const imgUrl = form?.imagem_url;
  const previa = printVisto ? `${base}${printVisto}` : form?.fotoLocal ?? (imgUrl ? (/^https?:/.test(imgUrl) ? imgUrl : `${base}${imgUrl}`) : null);

  // com um print só, que já é a capa, a tira não acrescenta nada
  const mostrarPrints = prints.length > 1 || (prints.length === 1 && !!(form?.fotoLocal || !imgUrl?.startsWith(prints[0])));
  const printAberto = printVisto ?? (form?.fotoLocal ? null : prints.find((u) => imgUrl?.startsWith(u)) ?? null);

  return (
    <BottomSheet visible={visible} onClose={fechar}
      footer={form?.id ? (
        form.rascunho ? (
          <View style={styles.dupla}>
            <View style={{ flex: 2 }}>
              <Botao title={t('editor.delete')} cor={colors.card2} txtCor={colors.erro} onPress={excluir} />
            </View>
            <View style={{ flex: 3 }}>
              <Botao title={t('editor.complete')} onPress={completar} loading={completando}
                disabled={!form.nome.trim() || num(form.venda) <= 0} />
            </View>
          </View>
        ) : <Botao title={t('editor.deleteItem')} cor={colors.card2} txtCor={colors.erro} onPress={excluir} />
      ) : undefined}>
      <View style={styles.topo}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={styles.titulo}>{form?.id ? t('editor.editTitle') : t('editor.newTitle')}</Text>
          <IndicadorSalvo estado={auto.estado} />
        </View>
        <TouchableOpacity onPress={fechar} hitSlop={10}>
          <Ionicons name="close" size={24} color={colors.textoFraco} />
        </TouchableOpacity>
      </View>
      {/* keyboardDismissMode="none": ARRASTAR mantém o teclado (pra rolar até o campo de
          descrição lá embaixo); o teclado só fecha no TOQUE de verdade (persistTaps handled). */}
      {form && (
        <RevelarCtx.Provider value={revelarCampo}>
        <ScrollView ref={scrollRef} style={{ flexShrink: 1 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="none"
          showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 12, paddingBottom: 8 }}>
          <TouchableOpacity style={styles.fotoBox} onPress={pedirFoto} activeOpacity={0.85}>
            {previa ? (
              <Image source={previa} style={styles.fotoPreview} contentFit="cover" transition={150} />
            ) : (
              <View style={styles.fotoVazia}>
                <Ionicons name="camera" size={26} color={colors.textoFraco} />
                <Text style={styles.fotoVaziaTxt}>{t('editor.addPhoto')}</Text>
              </View>
            )}
            <View style={styles.fotoEditar}>
              <Ionicons name="pencil" size={14} color="#FFFFFF" />
            </View>
          </TouchableOpacity>

          {/* veio do garimpo pela API. Enquanto é rascunho fica fora de drop, estoque e dashboard */}
          {(form.rascunho || form.fonte) && (
            <View style={[styles.templateBox, form.rascunho && { borderColor: colors.marca }]}>
              <View style={styles.histTopo}>
                <Text style={styles.boolLabel}>{form.rascunho ? t('editor.draftTitle') : t('editor.sourceTitle')}</Text>
                {form.adquiridaEm ? <Text style={styles.histData}>{fmtDataEvento(form.adquiridaEm)}</Text> : null}
              </View>
              {form.fonte ? <Text style={styles.boolSub}>{t('editor.draftFrom', { f: form.fonte })}</Text> : null}
              {form.garimpoNota ? <Text style={styles.boolSub}>{form.garimpoNota}</Text> : null}
              {form.notaMuse ? (
                <View style={styles.notaMuse}>
                  <View style={styles.notaMuseTopo}>
                    <Ionicons name="chatbox-ellipses-outline" size={14} color={colors.marca} />
                    <Text style={styles.notaMuseTitulo}>{t('editor.museNote')}</Text>
                  </View>
                  <Text selectable style={styles.notaMuseTxt}>{form.notaMuse}</Text>
                  <Text style={styles.boolSub}>{t('editor.museNoteHint')}</Text>
                </View>
              ) : null}
              {mostrarPrints && (
                <>
                  <Text style={styles.boolSub}>{t('editor.prints')}</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
                    contentContainerStyle={{ gap: 8 }}>
                    {prints.map((u, i) => (
                      <TouchableOpacity key={u} activeOpacity={0.8} accessibilityLabel={t('editor.printN', { n: i + 1 })}
                        onPress={() => setPrintVisto(printVisto === u ? null : u)}>
                        <Image source={`${base}${u}`} style={[styles.print, u === printAberto && { borderColor: colors.marca }]}
                          contentFit="cover" transition={150} />
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                </>
              )}
              {form.rascunho && (
                <Text style={styles.boolSub}>
                  {form.nome.trim() && num(form.venda) > 0 ? t('editor.draftReady') : t('editor.draftMissing')}
                </Text>
              )}
            </View>
          )}

          {/* o que o Instagram diz do post dela: números e quem comentou (o servidor lê sozinho) */}
          {post && (
            <>
              <Secao icon="logo-instagram" titulo={t('editor.secInsta')} styles={styles} colors={colors} />
              <View style={styles.numeros}>
                <Numero valor={String(post.curtidas)} rotulo={t('insta.likes')} styles={styles} />
                <Numero valor={String(post.comentarios)} rotulo={t('insta.comments')} styles={styles} />
                <Numero valor={String(post.lista.filter((c) => c.posicao != null).length)} rotulo={t('insta.queue')} styles={styles} />
                {post.dias_ate_vender != null && (
                  <Numero rotulo={t('insta.soldIn')} styles={styles}
                    valor={post.dias_ate_vender === 0 ? t('insta.sameDay') : t(post.dias_ate_vender === 1 ? 'insta.days1' : 'insta.daysN', { n: post.dias_ate_vender })} />
                )}
              </View>
              <FilaLista lista={post.lista} escondidos={post.escondidos} />
              <TouchableOpacity style={[styles.verDrop, { marginTop: 0 }]} activeOpacity={0.8} onPress={() => Linking.openURL(post.permalink)}>
                <Ionicons name="logo-instagram" size={16} color={colors.marca} />
                <Text style={styles.verDropTxt}>
                  {t(!form.vendida && post.lista.some((c) => c.posicao != null && !c.resposta && !c.sumiu) ? 'fila.reply' : 'fila.openPost')}
                </Text>
                <Ionicons name="chevron-forward" size={16} color={colors.marca} />
              </TouchableOpacity>
            </>
          )}

          <Secao icon="pricetag-outline" titulo={t('editor.secItem')} styles={styles} colors={colors} />
          <Campo label={t('editor.name')} valor={form.nome} onChange={(v) => {
            // categoria = 1ª palavra do nome, mas só enquanto não for editada na mão
            const nova = v.trim().split(/\s+/)[0] || '';
            const antiga = form.nome.trim().split(/\s+/)[0] || '';
            const itemAuto = !form.item.trim() || form.item.trim() === antiga;
            setForm({ ...form, nome: v, item: itemAuto ? nova : form.item });
          }} />
          <Campo label={t('editor.category')} valor={form.item} onChange={(v) => setForm({ ...form, item: v })} />
          {/* prévia da categoria traduzida (EN): anima ao completar a 1ª palavra do nome */}
          {lang === 'en' && form.item.trim() ? (
            <TextoScramble ativo text={`→ ${traduzCategoria(form.item, lang)}`}
              style={styles.categoriaEn} numberOfLines={1} />
          ) : null}

          <Secao icon="cash-outline" titulo={t('editor.secPrice')} styles={styles} colors={colors} />
          <View style={styles.dupla}>
            <Campo label={t('editor.cost')} valor={form.compra} numerico placeholder="0" style={{ flex: 1 }}
              onChange={(v) => setForm({ ...form, compra: v })} />
            <Campo label={t('editor.sale')} valor={form.venda} numerico placeholder="0" style={{ flex: 1 }}
              onChange={(v) => setForm({ ...form, venda: v })} />
          </View>

          <Secao icon="resize-outline" titulo={t('editor.secDetails')} styles={styles} colors={colors} />
          <View style={styles.dupla}>
            <Campo label={t('editor.size')} valor={form.tamanho} style={{ flex: 1 }}
              onChange={(v) => setForm({ ...form, tamanho: v })} />
            <View style={{ flex: 1 }}>
              <Text style={styles.campoLabel}>{t('editor.condition')}</Text>
              <View style={styles.condRow}>
                <TextInput value={form.condicao.split('/')[0] || ''}
                  onChangeText={(v) => {
                    let d = v.replace(/\D/g, '').slice(0, 2);
                    if (parseInt(d || '0', 10) > 10) d = '10';
                    setForm({ ...form, condicao: d ? `${d}/10` : '' });
                  }}
                  keyboardType="numeric" maxLength={2} placeholder="9" placeholderTextColor={colors.textoFraco}
                  onFocus={(e) => revelarCampo(e.nativeEvent.target)}
                  style={[styles.input, { flex: 1 }]} />
                <Text style={styles.condSufixo}>/10</Text>
              </View>
            </View>
          </View>
          <View style={styles.dupla}>
            <Campo label={t('editor.width')} valor={form.largura} numerico style={{ flex: 1 }}
              onChange={(v) => setForm({ ...form, largura: v.replace(/[^\d.,]/g, '') })} />
            <Campo label={t('editor.length')} valor={form.comprimento} numerico style={{ flex: 1 }}
              onChange={(v) => setForm({ ...form, comprimento: v.replace(/[^\d.,]/g, '') })} />
          </View>

          <View style={styles.linhaBool}>
            <Text style={styles.boolLabel}>{t('editor.specialMeasure')}</Text>
            <Switch value={mostrarMedida || form.medidas.length > 0}
              onValueChange={(v) => {
                setMostrarMedida(v);
                if (v && form.medidas.length === 0) setForm({ ...form, medidas: [{ tipo: 'Circunferência', valor: '' }] });
                if (!v) setForm({ ...form, medidas: [] });
              }}
              trackColor={{ true: colors.marca, false: colors.border }} thumbColor="#fff" />
          </View>
          {(mostrarMedida || form.medidas.length > 0) && (
            <View style={{ gap: 10 }}>
              {form.medidas.map((m, i) => (
                <View key={i} style={styles.medidaRow}>
                  {/* sugestões rápidas — clica pra preencher o nome (ou digita o seu no campo) */}
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }} keyboardShouldPersistTaps="handled">
                    {TIPOS_MEDIDA.map((t) => (
                      <TouchableOpacity key={t}
                        onPress={() => { const ms = [...form.medidas]; ms[i] = { ...ms[i], tipo: t }; setForm({ ...form, medidas: ms }); }}
                        style={[styles.tipoChip, m.tipo === t && styles.tipoChipOn]}>
                        <Text style={[styles.tipoChipTxt, m.tipo === t && styles.tipoChipTxtOn]}>{t}</Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                  <View style={styles.medidaValorRow}>
                    <TextInput value={m.tipo} placeholder={t('editor.measureNamePh')} placeholderTextColor={colors.textoFraco}
                      style={[styles.medidaInput, { flex: 1 }]} onFocus={(e) => revelarCampo(e.nativeEvent.target)}
                      onChangeText={(v) => { const ms = [...form.medidas]; ms[i] = { ...ms[i], tipo: v }; setForm({ ...form, medidas: ms }); }} />
                    <TextInput value={m.valor} keyboardType="numeric" placeholder={t('editor.cm')}
                      placeholderTextColor={colors.textoFraco} style={[styles.medidaInput, { flex: 0, width: 60, textAlign: 'center' }]}
                      onFocus={(e) => revelarCampo(e.nativeEvent.target)}
                      onChangeText={(v) => { const ms = [...form.medidas]; ms[i] = { ...ms[i], valor: v.replace(/[^\d.,]/g, '') }; setForm({ ...form, medidas: ms }); }} />
                    <Text style={styles.cmTxt}>{t('editor.cm')}</Text>
                    <TouchableOpacity hitSlop={8}
                      onPress={() => setForm({ ...form, medidas: form.medidas.filter((_, j) => j !== i) })}>
                      <Ionicons name="close-circle" size={22} color={colors.textoFraco} />
                    </TouchableOpacity>
                  </View>
                </View>
              ))}
              <TouchableOpacity style={styles.addMedida}
                onPress={() => setForm({ ...form, medidas: [...form.medidas, { tipo: '', valor: '' }] })}>
                <Ionicons name="add" size={16} color={colors.marca} />
                <Text style={styles.addMedidaTxt}>{t('editor.addMeasure')}</Text>
              </TouchableOpacity>
            </View>
          )}

          <Campo label={t('editor.notes')} valor={form.observacao} multiline
            placeholder={t('editor.notesPh')} onChange={(v) => setForm({ ...form, observacao: v })} />

          <Secao icon="albums-outline" titulo={t('editor.secOrg')} styles={styles} colors={colors} />
          {form.origem === 'scraper' ? (
            <>
              <View style={styles.notaScraper}>
                <Ionicons name="logo-instagram" size={15} color={colors.textoFraco} />
                <Text style={styles.notaScraperTxt}>{t('editor.scraperNote')}</Text>
              </View>
              {(() => {
                const d = dropDaPeca(form.drop_id, form.postado_em);
                return d ? (
                  <TouchableOpacity style={styles.verDrop} activeOpacity={0.8}
                    onPress={() => irPraDrop(form.drop_id, form.postado_em)}>
                    <Ionicons name="albums-outline" size={16} color={colors.marca} />
                    <Text style={styles.verDropTxt}>{t('editor.viewDropPost', { n: d.numero })}</Text>
                    <Ionicons name="chevron-forward" size={16} color={colors.marca} />
                  </TouchableOpacity>
                ) : null;
              })()}
            </>
          ) : (
            form.rascunho ? <Text style={styles.boolSub}>{t('editor.draftNoDrop')}</Text> : <>
              <Text style={styles.campoLabel}>{t('editor.drop')}</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                <TouchableOpacity onPress={() => setForm({ ...form, drop_id: null })}
                  style={[styles.dropChip, form.drop_id == null && styles.dropChipOn]}>
                  <Text style={[styles.dropChipTxt, form.drop_id == null && styles.dropChipTxtOn]}>{t('editor.none')}</Text>
                </TouchableOpacity>
                {drops.filter((d) => d.tipo === 'manual'
                  && (d.status !== 'publicado' || d.id === form.drop_id)).map((d) => (
                  <TouchableOpacity key={d.id} onPress={() => setForm({ ...form, drop_id: d.id })}
                    style={[styles.dropChip, form.drop_id === d.id && styles.dropChipOn]}>
                    <Text style={[styles.dropChipTxt, form.drop_id === d.id && styles.dropChipTxtOn]}>Drop {d.numero}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
              {(() => {
                const d = dropDaPeca(form.drop_id, null);
                return d ? (
                  <TouchableOpacity style={styles.verDrop} activeOpacity={0.8}
                    onPress={() => irPraDrop(form.drop_id, null)}>
                    <Ionicons name="albums-outline" size={16} color={colors.marca} />
                    <Text style={styles.verDropTxt}>{t('editor.viewDropStatus', { n: d.numero, status: d.status })}</Text>
                    <Ionicons name="chevron-forward" size={16} color={colors.marca} />
                  </TouchableOpacity>
                ) : null;
              })()}
            </>
          )}

          <View style={styles.linhaBool}>
            <View style={{ flex: 1, paddingRight: 12 }}>
              <Text style={styles.boolLabel}>{t('editor.manualLabel')}</Text>
              <Text style={styles.boolSub}>{t('editor.manualSub')}</Text>
            </View>
            <Switch value={form.soManual} onValueChange={(v) => setForm({ ...form, soManual: v })}
              trackColor={{ true: colors.marca, false: colors.border }} thumbColor="#fff" />
          </View>

          <Secao icon="checkmark-done-outline" titulo={t('editor.secSale')} styles={styles} colors={colors} />
          <View style={styles.linhaBool}>
            <Text style={styles.boolLabel}>{t('editor.sold')}</Text>
            <Switch value={form.vendida} onValueChange={(v) => setForm({ ...form, vendida: v,
              vendidaEm: v ? (form.vendidaEm || hojeISO()) : '', vendaEstimada: v ? form.vendaEstimada : false })}
              trackColor={{ true: colors.ok, false: colors.border }} thumbColor="#fff" />
          </View>
          {form.vendida && (
            <View style={{ gap: 8 }}>
              <CampoData label={t('editor.soldOn')} valor={form.vendidaEm}
                onChange={(v) => setForm({ ...form, vendidaEm: v, vendaEstimada: false })} />
              {form.vendaEstimada ? (
                <>
                  <Text style={styles.estimadaHint}>{t('editor.soldEstimated')}</Text>
                  <TouchableOpacity style={styles.confirmBtn} activeOpacity={0.85}
                    onPress={() => setForm({ ...form, vendaEstimada: false })}>
                    <Ionicons name="checkmark-circle" size={18} color={colors.ok} />
                    <Text style={styles.confirmBtnTxt}>{t('editor.confirmDate')}</Text>
                  </TouchableOpacity>
                </>
              ) : form.vendidaEm ? (
                <View style={styles.confirmadoRow}>
                  <Ionicons name="checkmark-circle" size={15} color={colors.ok} />
                  <Text style={styles.confirmadoTxt}>{t('editor.dateConfirmed')}</Text>
                </View>
              ) : null}
            </View>
          )}
          {/* baixa no Instagram (legenda, story, destaque) pelo robô do emulador — só peça com post */}
          {peca?.code ? <BaixaInsta pecaId={form.id} vendida={form.vendida} /> : null}
          {/* vendeu só UMA parte de um conjunto: a parte vira peça vendida, o conjunto fica com o resto.
              Quadro DENTRO do editor (não outra sheet/modal por cima — dois modais crasham no iOS). */}
          {form.id && !form.vendida && !form.rascunho && num(form.venda) > 0 ? (
            dividir ? (
              <View style={styles.templateBox}>
                <Text style={styles.boolSub}>{t('editor.splitHint')}</Text>
                <Campo label={t('editor.splitName')} valor={dividir.nome} placeholder={t('editor.splitNamePh')}
                  onChange={(v) => setDividir({ ...dividir, nome: v })} />
                <Campo label={t('editor.splitPrice')} valor={dividir.venda} numerico placeholder="0"
                  onChange={(v) => setDividir({ ...dividir, venda: v.replace(/[^\d.,]/g, '') })} />
                <CampoData label={t('editor.soldOn')} valor={dividir.data}
                  onChange={(v) => setDividir({ ...dividir, data: v })} />
                {(() => {
                  const parte = num(dividir.venda);
                  const total = num(form.venda);
                  if (parte <= 0) return null;
                  const ok = parte < total;
                  return (
                    <Text style={[styles.consigPreview, !ok && { color: colors.erro }]}>
                      {ok ? t('editor.splitPreview', { resto: brl(total - parte) }) : t('editor.splitErr', { total: brl(total) })}
                    </Text>
                  );
                })()}
                <Botao title={t('editor.splitDo')} onPress={fazerDivisao} loading={dividindo}
                  disabled={dividindo || !dividir.nome.trim() || num(dividir.venda) <= 0 || num(dividir.venda) >= num(form.venda)} />
                <Botao title={t('editor.cancel')} cor={colors.card} txtCor={colors.texto} onPress={() => setDividir(null)} />
              </View>
            ) : (
              <TouchableOpacity style={styles.verDrop} activeOpacity={0.8}
                onPress={() => setDividir({ nome: '', venda: '', data: hojeISO() })}>
                <Ionicons name="git-branch-outline" size={16} color={colors.marca} />
                <Text style={styles.verDropTxt}>{t('editor.split')}</Text>
                <Ionicons name="chevron-forward" size={16} color={colors.marca} />
              </TouchableOpacity>
            )
          ) : null}

          <View style={styles.linhaBool}>
            <Text style={styles.boolLabel}>{t('editor.consignment')}</Text>
            <Switch value={form.consignado} onValueChange={(v) => setForm({ ...form, consignado: v })}
              trackColor={{ true: colors.marca, false: colors.border }} thumbColor="#fff" />
          </View>
          {form.consignado && (
            <View style={styles.consigRow}>
              {/* toggle: % da venda OU valor fixo em R$ (um campo só) */}
              <View style={styles.consigModo}>
                {(['pct', 'valor'] as const).map((modo) => (
                  <TouchableOpacity key={modo} onPress={() => setForm({ ...form, consigTipo: modo })}
                    style={[styles.modoChip, form.consigTipo === modo && styles.modoChipOn]}>
                    <Text style={[styles.modoChipTxt, form.consigTipo === modo && styles.modoChipTxtOn]}>
                      {modo === 'pct' ? t('editor.consigPct') : t('editor.consigFixed')}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              {form.consigTipo === 'pct' ? (
                <>
                  <Text style={styles.campoLabel}>{t('editor.consigPctLabel')}</Text>
                  <View style={styles.consigInputWrap}>
                    <TextInput value={form.consigPct} keyboardType="numeric" maxLength={3}
                      placeholder="40" placeholderTextColor={colors.textoFraco} style={[styles.input, { flex: 1 }]}
                      onFocus={(e) => revelarCampo(e.nativeEvent.target)}
                      onChangeText={(v) => setForm({ ...form, consigPct: v.replace(/[^\d]/g, '').slice(0, 3) })} />
                    <Text style={styles.condSufixo}>%</Text>
                  </View>
                </>
              ) : (
                <>
                  <Text style={styles.campoLabel}>{t('editor.consigFixedLabel')}</Text>
                  <View style={styles.consigInputWrap}>
                    <Text style={styles.condSufixo}>R$</Text>
                    <TextInput value={form.consigValor} keyboardType="numeric"
                      placeholder="5" placeholderTextColor={colors.textoFraco} style={[styles.input, { flex: 1 }]}
                      onFocus={(e) => revelarCampo(e.nativeEvent.target)}
                      onChangeText={(v) => setForm({ ...form, consigValor: v.replace(/[^\d.,]/g, '') })} />
                  </View>
                </>
              )}
              {(() => {
                const venda = num(form.venda);
                const recebe = recebeConsig(venda, form.consigTipo, num(form.consigPct), num(form.consigValor));
                return (
                  <Text style={styles.consigPreview}>
                    {t('editor.consigPreview', {
                      recebe: brl(recebe),
                      pct: form.consigTipo === 'valor' ? ` (${pctStr(recebe, venda)})` : '',
                      venda: brl(venda),
                    })}
                  </Text>
                );
              })()}
            </View>
          )}

          <Secao icon="document-text-outline" titulo={t('editor.secCaption')} styles={styles} colors={colors} />
          {/* template pra copiar/colar na hora de postar — editável nas peças manuais */}
          {(() => {
            const gerado = gerarTemplate(form);
            const manual = form.soManual;   // só edita quando o toggle "Manual" está ligado
            const custom = form.template.trim() !== '';
            return (
              <View style={styles.templateBox}>
                <View style={styles.templateTopo}>
                  <Text style={styles.campoLabel}>{t('editor.templatePost')}{manual ? t('editor.editableSuffix') : ''}</Text>
                  <BotaoCopiar texto={manual && custom ? form.template : gerado} />
                </View>
                {manual ? (
                  <>
                    <TextInput
                      value={custom ? form.template : gerado}
                      onChangeText={(v) => setForm({ ...form, template: v })}
                      multiline textAlignVertical="top"
                      placeholder={t('editor.templatePh')} placeholderTextColor={colors.textoFraco}
                      onFocus={() => setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 240)}
                      style={styles.templateInput} />
                    {custom && (
                      <TouchableOpacity onPress={() => setForm({ ...form, template: '' })} hitSlop={6}>
                        <Text style={styles.templateReset}>{t('editor.backToAuto')}</Text>
                      </TouchableOpacity>
                    )}
                  </>
                ) : (
                  <Text selectable style={styles.templateTxt}>{gerado}</Text>
                )}
              </View>
            );
          })()}

          {form.id ? (
            <>
              <Secao icon="time-outline" titulo={t('editor.secHistory')} styles={styles} colors={colors} />
              {historico === null ? null : historico.length === 0 ? (
                <Text style={styles.histVazio}>{t('editor.historyEmpty')}</Text>
              ) : (
                <View style={styles.histLista}>
                  {historico.map((ev) => {
                    const vis = evVisual(ev.tipo);
                    const cor = vis.cor === 'ok' ? colors.ok : vis.cor === 'marca' ? colors.marca
                      : vis.cor === 'alerta' ? colors.alerta : colors.textoFraco;
                    const lbl = ev.tipo ? t(`editor.ev${ev.tipo}` as any) : '';
                    return (
                      <View key={ev.id} style={styles.histItem}>
                        <View style={styles.histIcone}>
                          <Ionicons name={vis.icon} size={15} color={cor} />
                        </View>
                        <View style={{ flex: 1 }}>
                          <View style={styles.histTopo}>
                            <Text style={[styles.histTipo, { color: cor }]}>{lbl && !lbl.startsWith('editor.') ? lbl : ev.tipo}</Text>
                            <Text style={styles.histData}>{fmtDataEvento(ev.criado_em)}</Text>
                          </View>
                          {ev.texto ? <Text style={styles.histTexto}>{ev.texto}</Text> : null}
                          <Text style={styles.histOrigem}>{origemLabel(ev.origem, t)}</Text>
                        </View>
                      </View>
                    );
                  })}
                </View>
              )}
            </>
          ) : null}

          {form.code && !post && (
            <Botao title={t('editor.openInstagram')} cor={colors.card2} txtCor={colors.marca}
              onPress={() => Linking.openURL(`https://www.instagram.com/p/${form.code}/`)} />
          )}
        </ScrollView>
        </RevelarCtx.Provider>
      )}
    </BottomSheet>
  );
}

function brl(n: number) {
  const [int, dec] = Math.abs(n).toFixed(2).split('.');
  return `R$ ${int.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${dec}`;
}

// ícone + cor de cada tipo de evento do histórico da peça
export function evVisual(tipo: string | null): { icon: React.ComponentProps<typeof Ionicons>['name']; cor: 'ok' | 'marca' | 'alerta' | 'fraco' } {
  switch (tipo) {
    case 'VENDIDA': return { icon: 'checkmark-done', cor: 'ok' };
    case 'DESMARCADA': return { icon: 'arrow-undo', cor: 'fraco' };
    case 'CONFERIR': return { icon: 'alert-circle-outline', cor: 'alerta' };
    case 'DIVIDIDA': return { icon: 'git-branch-outline', cor: 'marca' };
    case 'ATUALIZADA': return { icon: 'sync', cor: 'marca' };
    case 'RELACIONADA': return { icon: 'link', cor: 'marca' };
    case 'NOVA': return { icon: 'sparkles', cor: 'marca' };
    case 'CRIADA': return { icon: 'add-circle-outline', cor: 'fraco' };
    case 'GARIMPO': return { icon: 'basket-outline', cor: 'marca' };
    case 'NOTA': return { icon: 'chatbox-ellipses-outline', cor: 'marca' };
    case 'COMPLETADA': return { icon: 'checkmark-circle-outline', cor: 'ok' };
    case 'PUBLICADA': return { icon: 'paper-plane-outline', cor: 'ok' };
    case 'LIBERADA': return { icon: 'refresh-outline', cor: 'fraco' };
    case 'BAIXA': return { icon: 'logo-instagram', cor: 'ok' };
    default: return { icon: 'ellipse-outline', cor: 'fraco' };
  }
}
// 'YYYY-MM-DD HH:MM:SS' → 'DD/MM/AAAA' (só a data; é o que importa no histórico)
function fmtDataEvento(s: string): string {
  const d = (s || '').slice(0, 10).split('-');
  return d.length === 3 ? `${d[2]}/${d[1]}/${d[0]}` : s;
}
function origemLabel(origem: string, t: (k: string) => string): string {
  if (origem === 'manual') return t('editor.evManual');
  if (origem === 'histórico') return t('editor.evHist');
  if (origem === 'garimpo') return t('editor.evApi');
  if (origem === 'app') return t('editor.evApp');
  if (origem === 'instagram') return t('editor.evInsta');
  return t('editor.evScraper');
}

function Campo({ label, valor, onChange, numerico, multiline, placeholder, style }:
  { label: string; valor: string; onChange: (v: string) => void; numerico?: boolean; multiline?: boolean; placeholder?: string; style?: object }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const revelar = useContext(RevelarCtx);
  return (
    <View style={style}>
      <Text style={styles.campoLabel}>{label}</Text>
      <TextInput value={valor} onChangeText={onChange} keyboardType={numerico ? 'numeric' : 'default'}
        multiline={multiline} textAlignVertical={multiline ? 'top' : 'center'}
        placeholder={placeholder} placeholderTextColor={colors.textoFraco}
        onFocus={(e) => revelar(e.nativeEvent.target)}
        style={[styles.input, multiline && styles.inputMultiline]} />
    </View>
  );
}

// Cabeçalho de seção do editor — agrupa os campos por assunto (peça, preço, venda…).
function Secao({ icon, titulo, styles, colors }: {
  icon: React.ComponentProps<typeof Ionicons>['name']; titulo: string;
  styles: ReturnType<typeof makeStyles>; colors: Cores;
}) {
  return (
    <View style={styles.secaoRow}>
      <Ionicons name={icon} size={14} color={colors.marca} />
      <Text style={styles.secaoTxt}>{titulo}</Text>
      <View style={styles.secaoLinha} />
    </View>
  );
}

function Numero({ valor, rotulo, styles }: { valor: string; rotulo: string; styles: ReturnType<typeof makeStyles> }) {
  return (
    <View style={styles.numero}>
      <Text style={styles.numeroValor} numberOfLines={1} adjustsFontSizeToFit>{valor}</Text>
      <Text style={styles.boolSub} numberOfLines={1}>{rotulo}</Text>
    </View>
  );
}

// Botão "Copiar" que vira "Copiado" (laranja escuro) por 2s, com animação.
function BotaoCopiar({ texto }: { texto: string }) {
  const { colors } = useTheme();
  const { t } = useI18n();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [copiado, setCopiado] = React.useState(false);
  const anim = React.useRef(new Animated.Value(0)).current;
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  function aoCopiar() {
    copiarTexto(texto);
    setCopiado(true);
    Animated.spring(anim, { toValue: 1, useNativeDriver: false, friction: 6, tension: 80 }).start();
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      Animated.timing(anim, { toValue: 0, duration: 200, useNativeDriver: false }).start(() => setCopiado(false));
    }, 2000);
  }

  const bg = anim.interpolate({ inputRange: [0, 1], outputRange: ['rgba(0,0,0,0)', colors.laranjaEscuro] });
  const borda = anim.interpolate({ inputRange: [0, 1], outputRange: [colors.marca, colors.laranjaEscuro] });
  const corTxt = anim.interpolate({ inputRange: [0, 1], outputRange: [colors.marca, '#FFFFFF'] });

  return (
    <TouchableOpacity activeOpacity={0.85} onPress={aoCopiar} hitSlop={8}>
      <Animated.View style={[styles.copiarBtn, { backgroundColor: bg, borderColor: borda, transform: [{ scale: anim.interpolate({ inputRange: [0, 1], outputRange: [1, 1.06] }) }] }]}>
        <Ionicons name={copiado ? 'checkmark' : 'copy-outline'} size={14} color={copiado ? '#FFFFFF' : colors.marca} />
        <Animated.Text style={[styles.copiarTxt, { color: corTxt }]}>{copiado ? t('editor.copied') : t('editor.copy')}</Animated.Text>
      </Animated.View>
    </TouchableOpacity>
  );
}

const makeStyles = (colors: Cores) => StyleSheet.create({
  topo: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  titulo: { color: colors.texto, fontSize: 18, fontWeight: '800' },
  fotoBox: { alignSelf: 'center', width: 168, height: 210, borderRadius: 16, backgroundColor: colors.card2, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' },
  fotoPreview: { width: '100%', height: '100%' },
  print: { width: 60, height: 75, borderRadius: 8, borderWidth: 2, borderColor: colors.border, backgroundColor: colors.card },
  fotoVazia: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 6 },
  fotoVaziaTxt: { color: colors.textoFraco, fontSize: 12 },
  fotoEditar: { position: 'absolute', bottom: 8, right: 8, backgroundColor: colors.marca, width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  notaMuse: { backgroundColor: colors.card, borderRadius: 8, padding: 10, gap: 4 },
  notaMuseTopo: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  notaMuseTitulo: { color: colors.marca, fontSize: 12, fontWeight: '700' },
  notaMuseTxt: { color: colors.texto, fontSize: 14, lineHeight: 20 },
  dupla: { flexDirection: 'row', gap: 12 },
  numeros: { flexDirection: 'row', gap: 8 },
  numero: { flex: 1, alignItems: 'center', backgroundColor: colors.card2, borderRadius: 10, paddingVertical: 8, paddingHorizontal: 4 },
  numeroValor: { color: colors.texto, fontSize: 16, fontWeight: '800' },
  campoLabel: { color: colors.textoFraco, fontSize: 12, fontWeight: '600', marginBottom: 6 },
  categoriaEn: { color: colors.marca, fontSize: 12, fontWeight: '700', marginTop: -6, marginLeft: 2 },
  estimadaHint: { color: colors.alerta, fontSize: 11, marginLeft: 2 },
  secaoRow: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 6, marginBottom: 2 },
  secaoTxt: { color: colors.marca, fontSize: 12, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.4 },
  secaoLinha: { flex: 1, height: 1, backgroundColor: colors.border, marginLeft: 2 },
  confirmBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: colors.card2, borderRadius: 10, paddingVertical: 11, borderWidth: 1, borderColor: colors.ok },
  confirmBtnTxt: { color: colors.ok, fontSize: 14, fontWeight: '800' },
  confirmadoRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: 2 },
  confirmadoTxt: { color: colors.ok, fontSize: 12, fontWeight: '700' },
  input: { backgroundColor: colors.card2, color: colors.texto, borderRadius: 10, padding: 12, borderWidth: 1, borderColor: colors.border },
  inputMultiline: { minHeight: 72, paddingTop: 12 },
  condRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  condSufixo: { color: colors.textoFraco, fontSize: 16, fontWeight: '700' },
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
  consigRow: { gap: 6 },
  consigModo: { flexDirection: 'row', gap: 8, marginBottom: 2 },
  modoChip: { flex: 1, alignItems: 'center', borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingVertical: 8 },
  modoChipOn: { backgroundColor: colors.marca, borderColor: colors.marca },
  modoChipTxt: { color: colors.texto, fontSize: 13 },
  modoChipTxtOn: { color: '#FFFFFF', fontWeight: '700' },
  consigInputWrap: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  consigPreview: { color: colors.textoFraco, fontSize: 12, lineHeight: 16 },
  templateBox: { backgroundColor: colors.card2, borderRadius: 10, borderWidth: 1, borderColor: colors.border, padding: 12, gap: 8 },
  templateTopo: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  copiarBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, borderWidth: 1, borderColor: colors.marca },
  copiarTxt: { color: colors.marca, fontSize: 12, fontWeight: '700' },
  templateTxt: { color: colors.texto, fontSize: 13, lineHeight: 20, fontFamily: 'monospace' },
  templateInput: { color: colors.texto, fontSize: 13, lineHeight: 20, fontFamily: 'monospace', backgroundColor: colors.bg, borderRadius: 8, borderWidth: 1, borderColor: colors.border, padding: 10, minHeight: 120, maxHeight: 240 },
  templateReset: { color: colors.marca, fontSize: 12, fontWeight: '700', marginTop: 8, textAlign: 'right' },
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
  histVazio: { color: colors.textoFraco, fontSize: 13, fontStyle: 'italic', marginLeft: 2 },
  histLista: { gap: 8 },
  histItem: { flexDirection: 'row', gap: 10, backgroundColor: colors.card, borderRadius: 10, padding: 10, borderWidth: 1, borderColor: colors.border },
  histIcone: { width: 30, height: 30, borderRadius: 15, backgroundColor: colors.card2, alignItems: 'center', justifyContent: 'center' },
  histTopo: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  histTipo: { fontSize: 14, fontWeight: '800' },
  histData: { color: colors.textoFraco, fontSize: 11 },
  histTexto: { color: colors.texto, fontSize: 13, marginTop: 2, lineHeight: 18 },
  histOrigem: { color: colors.textoFraco, fontSize: 10, marginTop: 3, textTransform: 'uppercase', letterSpacing: 0.3 },
});
