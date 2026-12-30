import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, StyleSheet, Text } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { type Cores } from '@/theme';
import { useTheme } from '@/theme-context';
import { Pressavel } from '@/ui/components';

// ─── pílula flutuante da ação das marcadas (ex.: "Anexar na #pX (n)", "Tirar do rascunho (n)") + lixeira
// redonda opcional: sobe com mola quando marca a 1ª, desce quando desmarca tudo, e o número dá um "pop" a
// cada marcada. Sem barra ocupando a tela. Nasceu nas fotos do drop; a tela de Peças usa a mesma. ───
export function AcoesFlutuantes({ visivel, n, texto, icone = 'arrow-up-circle', habilitado = true, baixo, onPrincipal, onExcluir }: {
  visivel: boolean; n: number; texto: string; icone?: React.ComponentProps<typeof Ionicons>['name'];
  habilitado?: boolean; baixo: number; onPrincipal: () => void; onExcluir?: () => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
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
        <Pressavel onPress={onPrincipal} style={StyleSheet.flatten([styles.pilulaFlut, !habilitado && { opacity: 0.55 }])}>
          <Ionicons name={icone} size={20} color="#FFFFFF" />
          <Text style={styles.pilulaFlutTxt} numberOfLines={1}>{ultimoTexto.current}</Text>
        </Pressavel>
      </Animated.View>
      {onExcluir && (
        <Pressavel onPress={onExcluir} style={styles.lixoFlut}>
          <Ionicons name="trash-outline" size={20} color={colors.erro} />
        </Pressavel>
      )}
    </Animated.View>
  );
}

const makeStyles = (colors: Cores) => StyleSheet.create({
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
