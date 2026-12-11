import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, PanResponder, Pressable, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { AjustesFoto, FotoDrop } from '@/lib/api';
import { authHeaders } from '@/lib/apiClient';
import { type Cores } from '@/theme';
import { useTheme } from '@/theme-context';
import { useI18n } from '@/i18n';
import { LoadingDog } from '@/ui/LoadingDog';

export const AJ_ZERO: AjustesFoto = { exposicao: 0, contraste: 0, saturacao: 0, temperatura: 0 };
const CONTROLES: { k: keyof AjustesFoto; icon: React.ComponentProps<typeof Ionicons>['name'] }[] = [
  { k: 'exposicao', icon: 'sunny-outline' },
  { k: 'contraste', icon: 'contrast-outline' },
  { k: 'saturacao', icon: 'color-palette-outline' },
  { k: 'temperatura', icon: 'thermometer-outline' },
];

// Editor leve de foto do drop (overlay de tela cheia — NÃO é Modal: dois Modais crasham no iOS).
// A prévia vem do servidor (900px, ~0,2 s) com os ajustes; o servidor edita sempre a partir do
// ORIGINAL. Sem botão de salvar: fechar aplica sozinho se mudou ("Original" zera = volta à original).
export function EditorFoto({ foto, base, onFechar }: {
  foto: FotoDrop; base: string; onFechar: (ajustes: AjustesFoto | null) => void;
}) {
  const { colors } = useTheme();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const inicial = useRef<AjustesFoto>({ ...AJ_ZERO, ...(foto.ajustes || {}) }).current;
  const [aj, setAj] = useState<AjustesFoto>(inicial);
  const [previaAj, setPreviaAj] = useState<AjustesFoto>(inicial);
  const [headers, setHeaders] = useState<Record<string, string> | null>(null);
  const [pronta, setPronta] = useState<string | null>(null);      // última prévia que já carregou
  const [carregando, setCarregando] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const entra = useRef(new Animated.Value(0)).current;

  useEffect(() => { authHeaders().then(setHeaders); }, []);
  useEffect(() => {
    Animated.spring(entra, { toValue: 1, friction: 9, tension: 80, useNativeDriver: true }).start();
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [entra]);

  // prévia segue os controles com um respiro (não pede uma por pixel arrastado)
  function mudar(k: keyof AjustesFoto, v: number, soltou = false) {
    const novo = { ...aj, [k]: v };
    setAj(novo);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setPreviaAj(novo), soltou ? 0 : 160);
  }
  function original() {
    setAj(AJ_ZERO);
    setPreviaAj(AJ_ZERO);
  }
  function fechar() {
    const mudou = JSON.stringify(aj) !== JSON.stringify(inicial);
    Animated.timing(entra, { toValue: 0, duration: 160, useNativeDriver: true }).start(() => onFechar(mudou ? aj : null));
  }

  const q = `exposicao=${previaAj.exposicao}&contraste=${previaAj.contraste}&saturacao=${previaAj.saturacao}&temperatura=${previaAj.temperatura}`;
  const urlPrevia = `${base}/drops/fotos/${foto.id}/previa?${q}`;
  useEffect(() => { setCarregando(true); }, [urlPrevia]);

  return (
    <Animated.View style={[StyleSheet.absoluteFillObject, styles.fundo, { opacity: entra }]}>
      <View style={[styles.topo, { paddingTop: insets.top + 6 }]}>
        <TouchableOpacity onPress={fechar} hitSlop={10} style={styles.topoBtn}>
          <Ionicons name="chevron-down" size={26} color="#FFFFFF" />
        </TouchableOpacity>
        <Text style={styles.titulo}>{t('editf.title')}</Text>
        <TouchableOpacity onPress={original} hitSlop={10} style={styles.topoBtn}>
          <Text style={styles.originalTxt}>{t('editf.original')}</Text>
        </TouchableOpacity>
      </View>

      <Animated.View style={[styles.fotoArea, { transform: [{ scale: entra.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] }) }] }]}>
        {/* camada de baixo = última prévia pronta (não pisca enquanto a nova carrega) */}
        <Image source={pronta && headers ? { uri: pronta, headers } : { uri: `${base}${foto.url}` }}
          style={StyleSheet.absoluteFillObject} contentFit="contain" />
        {headers && (
          <Image source={{ uri: urlPrevia, headers }} style={StyleSheet.absoluteFillObject} contentFit="contain"
            transition={120} cachePolicy="none"
            onLoad={() => { setPronta(urlPrevia); setCarregando(false); }}
            onError={() => setCarregando(false)} />
        )}
        {carregando && (
          <View style={styles.spinner}><LoadingDog size={26} color="#FFFFFF" /></View>
        )}
      </Animated.View>

      <View style={[styles.controles, { paddingBottom: insets.bottom + 16 }]}>
        {CONTROLES.map(({ k, icon }) => (
          <ControleSlider key={k} icon={icon} label={t(`editf.${k}` as any)} valor={aj[k]}
            onMudar={(v, soltou) => mudar(k, v, soltou)} colors={colors} styles={styles} />
        ))}
        <Text style={styles.dica}>{t('editf.hint')}</Text>
      </View>
    </Animated.View>
  );
}

// controle deslizante de -100 a +100 (PanResponder — o app não tem slider nativo); tocar no rótulo zera
function ControleSlider({ icon, label, valor, onMudar, colors, styles }: {
  icon: React.ComponentProps<typeof Ionicons>['name']; label: string; valor: number;
  onMudar: (v: number, soltou?: boolean) => void; colors: Cores; styles: ReturnType<typeof makeStyles>;
}) {
  const [largura, setLargura] = useState(0);
  const larg = useRef(0);
  larg.current = largura;
  const ini = useRef(0);
  const valorRef = useRef(valor);
  valorRef.current = valor;
  const onMudarRef = useRef(onMudar);
  onMudarRef.current = onMudar;
  const pos = (v: number) => ((v + 100) / 200) * larg.current;
  const paraValor = (x: number) => Math.round(Math.max(-100, Math.min(100, (x / Math.max(1, larg.current)) * 200 - 100)));
  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (e) => {
      // toque direto no trilho pula pro ponto; arrastar continua de onde está
      ini.current = e.nativeEvent.locationX;
      onMudarRef.current(paraValor(ini.current));
    },
    onPanResponderMove: (_e, g) => onMudarRef.current(paraValor(ini.current + g.dx)),
    onPanResponderRelease: (_e, g) => onMudarRef.current(paraValor(ini.current + g.dx), true),
  })).current;
  const x = pos(valor);
  const meio = larg.current / 2;
  return (
    <View style={styles.ctrl}>
      <TouchableOpacity style={styles.ctrlTopo} onPress={() => onMudar(0, true)} hitSlop={6}>
        <Ionicons name={icon} size={15} color="#FFFFFF" />
        <Text style={styles.ctrlLabel}>{label}</Text>
        <Text style={[styles.ctrlValor, valor !== 0 && { color: colors.marca }]}>{valor > 0 ? `+${valor}` : valor}</Text>
      </TouchableOpacity>
      <View style={styles.trilhoArea} onLayout={(e) => setLargura(e.nativeEvent.layout.width)} {...pan.panHandlers}>
        {/* as peças de dentro não pegam o toque: o locationX tem que ser relativo ao trilho inteiro */}
        <View pointerEvents="none" style={styles.trilho} />
        {largura > 0 && (
          <View pointerEvents="none" style={[styles.trilhoCheio, { left: Math.min(meio, x), width: Math.abs(x - meio) }]} />
        )}
        <View pointerEvents="none" style={styles.marcaMeio} />
        {largura > 0 && <View pointerEvents="none" style={[styles.bolinha, { left: x - 11 }]} />}
      </View>
    </View>
  );
}

const makeStyles = (colors: Cores) => StyleSheet.create({
  fundo: { backgroundColor: '#0B0B0C' },
  topo: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, paddingBottom: 6 },
  topoBtn: { padding: 6, minWidth: 64 },
  titulo: { color: '#FFFFFF', fontSize: 16, fontWeight: '800' },
  originalTxt: { color: colors.marca, fontSize: 14, fontWeight: '800', textAlign: 'right' },
  fotoArea: { flex: 1, marginHorizontal: 12 },
  spinner: { position: 'absolute', right: 10, top: 10, backgroundColor: 'rgba(0,0,0,0.45)', borderRadius: 18, padding: 4 },
  controles: { paddingHorizontal: 20, paddingTop: 10, gap: 10 },
  ctrl: { gap: 2 },
  ctrlTopo: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  ctrlLabel: { color: '#FFFFFF', fontSize: 13, fontWeight: '700', flex: 1 },
  ctrlValor: { color: '#9A9A9A', fontSize: 13, fontWeight: '800', minWidth: 36, textAlign: 'right' },
  trilhoArea: { height: 30, justifyContent: 'center' },
  trilho: { height: 4, borderRadius: 2, backgroundColor: '#3A3A3D' },
  trilhoCheio: { position: 'absolute', height: 4, borderRadius: 2, backgroundColor: colors.marca },
  marcaMeio: { position: 'absolute', left: '50%', marginLeft: -1, width: 2, height: 12, borderRadius: 1, backgroundColor: '#6A6A6E' },
  bolinha: { position: 'absolute', width: 22, height: 22, borderRadius: 11, backgroundColor: '#FFFFFF', shadowColor: '#000', shadowOpacity: 0.4, shadowRadius: 4, shadowOffset: { width: 0, height: 2 } },
  dica: { color: '#8A8A8E', fontSize: 11, textAlign: 'center', marginTop: 2 },
});
