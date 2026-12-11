import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '@/theme-context';
import { useI18n } from '@/i18n';
import type { EstadoAuto } from '@/lib/autoSalvar';

// Selo discreto do salvamento automático (no lugar do antigo botão "Salvar"):
// nuvem = salva sozinho · girando = salvando · check = salvo · nuvem cortada = falhou (tenta de novo).
export function IndicadorSalvo({ estado }: { estado: EstadoAuto }) {
  const { colors } = useTheme();
  const { t } = useI18n();
  const giro = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (estado !== 'salvando') { giro.stopAnimation(); giro.setValue(0); return; }
    const loop = Animated.loop(Animated.timing(giro, {
      toValue: 1, duration: 900, easing: Easing.linear, useNativeDriver: true,
    }));
    loop.start();
    return () => loop.stop();
  }, [estado, giro]);

  const cfg = {
    parado: { icon: 'cloud-outline' as const, cor: colors.textoFraco, txt: t('auto.idle') },
    salvando: { icon: 'sync-outline' as const, cor: colors.textoFraco, txt: t('auto.saving') },
    salvo: { icon: 'cloud-done-outline' as const, cor: colors.ok, txt: t('auto.saved') },
    erro: { icon: 'cloud-offline-outline' as const, cor: colors.erro, txt: t('auto.error') },
  }[estado];
  const rot = giro.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });

  return (
    <View style={styles.row}>
      <Animated.View style={estado === 'salvando' ? { transform: [{ rotate: rot }] } : undefined}>
        <Ionicons name={cfg.icon} size={14} color={cfg.cor} />
      </Animated.View>
      <Text style={[styles.txt, { color: cfg.cor }]} numberOfLines={1}>{cfg.txt}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  txt: { fontSize: 12, fontWeight: '600' },
});
