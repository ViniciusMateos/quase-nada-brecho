import React, { useEffect } from 'react';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import * as Notifications from 'expo-notifications';
import { RootNavigator, navigationRef } from '@/navigation/RootNavigator';
import { registrarPush } from '@/lib/push';
import { ThemeProvider, useTheme } from '@/theme-context';
import { LanguageProvider } from '@/i18n';

function Conteudo() {
  const { isDark } = useTheme();
  useEffect(() => {
    // registra o device pra push (start/fim). No-op no Expo Go / simulador.
    registrarPush();
    // tocou na notificação → abre a tela dela (raspagem, fila, o que o Instagram mudou ou a peça da baixa)
    const sub = Notifications.addNotificationResponseReceivedListener((resp) => {
      const d = (resp.notification.request.content.data ?? {}) as { runId?: string; tipo?: string; peca_id?: number };
      // app aberto pela própria notificação: a navegação ainda está subindo, espera ela
      const abrir = (resta: number) => {
        if (!navigationRef.isReady()) { if (resta > 0) setTimeout(() => abrir(resta - 1), 200); return; }
        if (d.runId) navigationRef.navigate('Run', { runId: d.runId, nome: 'Raspando o brechó' });
        else if (d.tipo === 'fila') navigationRef.navigate('Fila', { pecaId: d.peca_id });
        else if (d.tipo === 'mudancas') navigationRef.navigate('Mudancas');
        else if (d.tipo === 'baixa') navigationRef.navigate('Mudancas', { pecaId: d.peca_id });
      };
      abrir(25);
    });
    return () => sub.remove();
  }, []);

  return (
    <>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <RootNavigator />
    </>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <LanguageProvider>
          <Conteudo />
        </LanguageProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
