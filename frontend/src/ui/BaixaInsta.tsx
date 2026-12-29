import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { api, Baixa, EstadoBaixa, EtapaBaixa } from '@/lib/api';
import { msgErro } from '@/lib/apiClient';
import { useI18n } from '@/i18n';
import { type Cores } from '@/theme';
import { useTheme } from '@/theme-context';

// Baixa de venda no Instagram, dentro do editor da peça: marcou vendida → em 1 min o robô do emulador troca a
// legenda pra VENDIDO, posta o story de vendido e tira do destaque. Aqui mostra a contagem (com "fazer agora" e
// "não fazer"), o robô trabalhando e o resultado de cada etapa (com "tentar de novo" no que falhou).
const OK = ['ok', 'ja_estava', 'nao_estava', 'simulado'];
const ETAPAS: EtapaBaixa[] = ['legenda', 'story', 'destaque'];

export function BaixaInsta({ pecaId, vendida }: { pecaId: number | null; vendida: boolean }) {
  const { colors } = useTheme();
  const { t } = useI18n();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [est, setEst] = useState<EstadoBaixa | null>(null);
  const [agoraLocal, setAgoraLocal] = useState(Date.now() / 1000);
  const [ocupado, setOcupado] = useState(false);
  const desvio = useRef(0);                      // relógio do servidor − relógio do celular
  // marcou/desmarcou com o editor aberto (peça vendida antiga não ganha aviso de "desligada")
  const inicial = useRef({ pecaId, vendida });
  const [mexeu, setMexeu] = useState(false);
  useEffect(() => {
    if (inicial.current.pecaId !== pecaId) { inicial.current = { pecaId, vendida }; setMexeu(false); }
    else if (inicial.current.vendida !== vendida) setMexeu(true);
  }, [pecaId, vendida]);

  const carregar = useCallback(async () => {
    if (!pecaId) return;
    try {
      const r = await api.pecaBaixa(pecaId);
      desvio.current = r.agora - Date.now() / 1000;
      setEst(r);
    } catch { /* tenta na próxima */ }
  }, [pecaId]);

  // marcou/desmarcou: o salvamento automático leva ~1 s pra chegar no servidor
  useEffect(() => {
    setEst(null);
    if (!pecaId) return;
    carregar();
    const t1 = setTimeout(carregar, 1800);
    return () => clearTimeout(t1);
  }, [pecaId, vendida, carregar]);

  // enquanto espera ou o robô trabalha: relê a cada 3 s e anda o relógio da contagem
  const ativa = est?.baixa && (est.baixa.status === 'agendada' || est.baixa.status === 'enviada');
  useEffect(() => {
    if (!ativa) return;
    const a = setInterval(carregar, 3000);
    const b = setInterval(() => setAgoraLocal(Date.now() / 1000), 500);
    return () => { clearInterval(a); clearInterval(b); };
  }, [ativa, carregar]);

  async function acao(a: 'cancelar' | 'agora' | 'refazer') {
    if (!pecaId) return;
    setOcupado(true);
    try { setEst(await api.pecaBaixaAcao(pecaId, a)); }
    catch (e) { Alert.alert(t('common.oops'), msgErro(e, t('baixa.err'))); }
    finally { setOcupado(false); }
  }

  if (!pecaId || !est) return null;
  const b = est.baixa;
  if (!b) {
    if (!vendida || !mexeu) return null;
    const txt = est.motivo ? t('baixa.no', { motivo: est.motivo }) : !est.ligada ? t('baixa.off') : null;
    return txt ? (
      <View style={styles.nota}>
        <Ionicons name="logo-instagram" size={15} color={colors.textoFraco} />
        <Text style={styles.notaTxt}>{txt}</Text>
      </View>
    ) : null;
  }

  if (b.status === 'agendada') {
    const falta = Math.max(0, Math.ceil(b.sair_em - (agoraLocal + desvio.current)));
    return (
      <View style={styles.box}>
        <View style={styles.topo}>
          <Ionicons name="time-outline" size={18} color={colors.marca} />
          <Text style={styles.titulo}>{t('baixa.in', { t: `${Math.floor(falta / 60)}:${String(falta % 60).padStart(2, '0')}` })}</Text>
        </View>
        <Text style={styles.sub}>{t('baixa.what')}</Text>
        <View style={styles.botoes}>
          <Botaozinho icon="flash-outline" txt={t('baixa.now')} cor={colors.marca} onPress={() => acao('agora')} off={ocupado} styles={styles} />
          <Botaozinho icon="close" txt={t('baixa.cancel')} cor={colors.textoFraco} onPress={() => acao('cancelar')} off={ocupado} styles={styles} />
        </View>
      </View>
    );
  }

  if (b.status === 'enviada') {
    return (
      <View style={styles.box}>
        <View style={styles.topo}>
          <ActivityIndicator size="small" color={colors.marca} />
          <Text style={styles.titulo}>{t('baixa.running')}</Text>
        </View>
        <Text style={styles.sub}>{t('baixa.runningSub')}</Text>
      </View>
    );
  }

  if (b.status === 'cancelada') {
    if (!vendida) return null;
    return (
      <View style={styles.box}>
        <View style={styles.topo}>
          <Ionicons name="logo-instagram" size={18} color={colors.textoFraco} />
          <Text style={[styles.titulo, { color: colors.textoFraco }]}>{t('baixa.canceled')}</Text>
        </View>
        <View style={styles.botoes}>
          <Botaozinho icon="play-outline" txt={t('baixa.do')} cor={colors.marca} onPress={() => acao('refazer')} off={ocupado} styles={styles} />
        </View>
      </View>
    );
  }

  // feita | parcial | falhou
  const tudo = b.status === 'feita';
  const cor = tudo ? colors.ok : b.status === 'parcial' ? colors.alerta : colors.erro;
  return (
    <View style={[styles.box, { borderColor: cor }]}>
      <View style={styles.topo}>
        <Ionicons name={tudo ? 'checkmark-done' : 'alert-circle-outline'} size={18} color={cor} />
        <Text style={[styles.titulo, { color: cor }]}>
          {t(tudo ? 'baixa.done' : b.status === 'parcial' ? 'baixa.partial' : 'baixa.failed')}
        </Text>
      </View>
      {ETAPAS.filter((k) => b.passos.includes(k) || b.etapas[k]).map((k) => (
        <Etapa key={k} nome={t(`baixa.step.${k}`)} valor={b.etapas[k]} t={t} colors={colors} styles={styles} />
      ))}
      {!tudo && vendida && (
        <View style={styles.botoes}>
          <Botaozinho icon="refresh" txt={t('baixa.retry')} cor={colors.marca} onPress={() => acao('refazer')} off={ocupado} styles={styles} />
        </View>
      )}
    </View>
  );
}

function Etapa({ nome, valor, t, colors, styles }: {
  nome: string; valor?: string; t: (k: string, v?: Record<string, string | number>) => string;
  colors: Cores; styles: ReturnType<typeof makeStyles>;
}) {
  const v = valor ?? '';
  const ok = OK.includes(v);
  const detalhe = !v ? t('baixa.r.wait') : ok ? t(`baixa.r.${v}`) : v.replace(/^(falhou|pulada):\s*/, '');
  return (
    <View style={styles.etapa}>
      <Ionicons name={!v ? 'ellipse-outline' : ok ? 'checkmark-circle' : 'close-circle'} size={16}
        color={!v ? colors.textoFraco : ok ? colors.ok : colors.erro} />
      <Text style={styles.etapaNome}>{nome}</Text>
      <Text style={styles.etapaTxt} numberOfLines={2}>{detalhe}</Text>
    </View>
  );
}

function Botaozinho({ icon, txt, cor, onPress, off, styles }: {
  icon: React.ComponentProps<typeof Ionicons>['name']; txt: string; cor: string; onPress: () => void; off: boolean;
  styles: ReturnType<typeof makeStyles>;
}) {
  return (
    <TouchableOpacity style={[styles.botao, { borderColor: cor, opacity: off ? 0.5 : 1 }]} activeOpacity={0.8}
      onPress={onPress} disabled={off}>
      <Ionicons name={icon} size={15} color={cor} />
      <Text style={[styles.botaoTxt, { color: cor }]}>{txt}</Text>
    </TouchableOpacity>
  );
}

const makeStyles = (colors: Cores) => StyleSheet.create({
  box: { backgroundColor: colors.card2, borderRadius: 10, borderWidth: 1, borderColor: colors.border, padding: 12, gap: 8 },
  topo: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  titulo: { color: colors.texto, fontSize: 14, fontWeight: '700', flex: 1 },
  sub: { color: colors.textoFraco, fontSize: 12, lineHeight: 16 },
  botoes: { flexDirection: 'row', gap: 8, marginTop: 2 },
  botao: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 999, paddingVertical: 7, paddingHorizontal: 12 },
  botaoTxt: { fontSize: 13, fontWeight: '700' },
  etapa: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  etapaNome: { color: colors.texto, fontSize: 13, fontWeight: '600', width: 118 },
  etapaTxt: { color: colors.textoFraco, fontSize: 12, flex: 1 },
  nota: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 2 },
  notaTxt: { color: colors.textoFraco, fontSize: 12, flex: 1, lineHeight: 16 },
});
