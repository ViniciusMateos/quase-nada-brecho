import React, { useEffect, useMemo, useState } from 'react';
import { Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { api, SituacaoInsta } from '@/lib/api';
import { msgErro } from '@/lib/apiClient';
import { haQuanto } from '@/lib/insta';
import { type Cores } from '@/theme';
import { useTheme } from '@/theme-context';
import { useI18n } from '@/i18n';
import { Pulsar } from '@/ui/components';

// "Conferido há 4 min" + "Conferir agora". Enquanto confere, chama `onAtualizar` de 2,5 em 2,5 s até
// o servidor terminar. Usada na tela Fila e na Atualizar.
export function ChecagemInsta({ s, onAtualizar }: { s: SituacaoInsta | null; onAtualizar: () => unknown }) {
  const { colors } = useTheme();
  const { t } = useI18n();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [pedida, setPedida] = useState<{ ultima: number; em: number } | null>(null);

  const conferindo = !!s?.rodando || (!!pedida && (s?.ultima ?? 0) <= pedida.ultima);

  useEffect(() => {
    if (!conferindo) return undefined;
    const id = setInterval(() => {
      if (pedida && Date.now() - pedida.em > 45000) setPedida(null);      // deu erro lá: não gira pra sempre
      onAtualizar();
    }, 2500);
    return () => clearInterval(id);
  }, [conferindo, pedida, onAtualizar]);

  async function conferir() {
    setPedida({ ultima: s?.ultima ?? 0, em: Date.now() });
    try { await api.instaConferir(); } catch (e) {
      setPedida(null);
      Alert.alert(t('common.oops'), msgErro(e, t('insta.err')));
    }
  }

  if (!s) return null;
  const ruim = !conferindo && (!s.conectado || !!s.erro);
  const titulo = conferindo ? t('insta.checking') : !s.conectado ? t('insta.off')
    : s.ultima ? t('insta.checked', { q: haQuanto(s.ultima, s.agora, t) }) : t('insta.never');
  return (
    <View style={styles.linha}>
      <Pulsar ativo={conferindo}>
        <Ionicons name={ruim ? 'alert-circle-outline' : 'logo-instagram'} size={20} color={ruim ? colors.alerta : colors.marca} />
      </Pulsar>
      <View style={{ flex: 1 }}>
        <Text style={styles.titulo}>{titulo}</Text>
        <Text style={styles.sub}>{ruim && s.erro ? s.erro : s.rapido_s ? t('insta.everyFast', { s: s.rapido_s, n: s.intervalo_min }) : t('insta.every', { n: s.intervalo_min })}</Text>
      </View>
      {s.conectado && !conferindo && (
        <TouchableOpacity onPress={conferir} activeOpacity={0.8} hitSlop={8} style={styles.botao}>
          <Text style={styles.botaoTxt}>{t('insta.checkNow')}</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

const makeStyles = (colors: Cores) => StyleSheet.create({
  linha: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  titulo: { color: colors.texto, fontSize: 14, fontWeight: '700' },
  sub: { color: colors.textoFraco, fontSize: 12, lineHeight: 16, marginTop: 1 },
  botao: { borderWidth: 1, borderColor: colors.marca, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7 },
  botaoTxt: { color: colors.marca, fontSize: 12, fontWeight: '700' },
});
