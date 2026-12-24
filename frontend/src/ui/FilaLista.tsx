import React, { useMemo } from 'react';
import { Linking, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { ComentarioInsta } from '@/lib/api';
import { dataHora } from '@/lib/postagem';
import { type Cores } from '@/theme';
import { useTheme } from '@/theme-context';
import { useI18n } from '@/i18n';

// Comentários de um post na ordem em que chegaram; quem pediu fila ganha a posição.
// Usada na tela Fila e no editor da peça. Tocar na pessoa abre o perfil dela.
export function FilaLista({ lista, escondidos }: { lista: ComentarioInsta[]; escondidos: number }) {
  const { colors } = useTheme();
  const { t } = useI18n();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  return (
    <View style={{ gap: 8 }}>
      {lista.map((c) => {
        const quando = c.criado_em ? dataHora(c.criado_em) : null;
        const feita = !!c.resposta || c.sumiu;
        const dm = c.dm === 'enviada' ? t('fila.dmSent') : c.dm === 'enviando' ? t('fila.dmSending')
          : c.dm === 'falhou' ? t('fila.dmFail', { e: c.dm_erro ?? '' }) : null;
        return (
          <TouchableOpacity key={c.id} activeOpacity={0.7} style={styles.linha} disabled={!c.usuario}
            onPress={() => Linking.openURL(`https://www.instagram.com/${c.usuario}/`)}>
            <View style={[styles.pos, c.posicao != null && !feita && { backgroundColor: colors.marca }]}>
              {c.posicao != null
                ? <Text style={[styles.posTxt, !feita && { color: '#FFFFFF' }]}>{c.posicao}</Text>
                : <Ionicons name="chatbubble-outline" size={12} color={colors.textoFraco} />}
            </View>
            <View style={{ flex: 1 }}>
              <View style={styles.topo}>
                <Text style={[styles.nome, feita && { color: colors.textoFraco }]} numberOfLines={1}>
                  {c.usuario ? `@${c.usuario}` : t('fila.noUser')}
                </Text>
                {quando && <Text style={styles.quando}>{quando.d} {quando.h}</Text>}
              </View>
              <Text style={[styles.texto, c.sumiu && { textDecorationLine: 'line-through' }]} numberOfLines={3}>{c.texto}</Text>
              {c.resposta ? (
                <View style={styles.extra}>
                  <Ionicons name="checkmark-circle" size={13} color={colors.ok} />
                  <Text style={styles.extraTxt} numberOfLines={2}>{t('fila.you', { t: c.resposta })}</Text>
                </View>
              ) : null}
              {c.sumiu && <Text style={styles.extraTxt}>{t('fila.gone')}</Text>}
              {dm && (
                <View style={styles.extra}>
                  <Ionicons name={c.dm === 'falhou' ? 'alert-circle-outline' : 'paper-plane-outline'} size={13}
                    color={c.dm === 'falhou' ? colors.alerta : colors.ok} />
                  <Text style={styles.extraTxt}>{dm}</Text>
                </View>
              )}
              {c.resp === 'falhou' && !c.resposta && (
                <View style={styles.extra}>
                  <Ionicons name="alert-circle-outline" size={13} color={colors.alerta} />
                  <Text style={styles.extraTxt}>{t('fila.respFail', { e: c.resp_erro ?? '' })}</Text>
                </View>
              )}
            </View>
          </TouchableOpacity>
        );
      })}
      {escondidos > 0 && (
        <View style={styles.escondidos}>
          <Ionicons name="eye-off-outline" size={15} color={colors.alerta} />
          <Text style={styles.escondidosTxt}>{t(escondidos === 1 ? 'fila.hiddenOne' : 'fila.hiddenN', { n: escondidos })}</Text>
        </View>
      )}
    </View>
  );
}

const makeStyles = (colors: Cores) => StyleSheet.create({
  linha: { flexDirection: 'row', gap: 10, backgroundColor: colors.card2, borderRadius: 10, padding: 10 },
  pos: { width: 24, height: 24, borderRadius: 12, backgroundColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  posTxt: { color: colors.textoFraco, fontSize: 12, fontWeight: '800' },
  topo: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  nome: { color: colors.texto, fontSize: 14, fontWeight: '700', flex: 1 },
  quando: { color: colors.textoFraco, fontSize: 11 },
  texto: { color: colors.textoFraco, fontSize: 13, lineHeight: 18, marginTop: 1 },
  extra: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4 },
  extraTxt: { color: colors.textoFraco, fontSize: 12, lineHeight: 16, flexShrink: 1 },
  escondidos: { flexDirection: 'row', gap: 8, borderRadius: 10, borderWidth: 1, borderColor: colors.border, padding: 10 },
  escondidosTxt: { color: colors.textoFraco, fontSize: 12, lineHeight: 17, flex: 1 },
});
