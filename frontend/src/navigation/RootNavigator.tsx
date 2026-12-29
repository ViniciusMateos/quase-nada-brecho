import React, { useMemo } from 'react';
import { DarkTheme, DefaultTheme, NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useTheme } from '@/theme-context';
import { useI18n } from '@/i18n';
import { BarraScraperGlobal } from '@/ui/BarraScraperGlobal';
import { BotaoVoltar } from '@/ui/BotaoVoltar';
import { interacaoBus } from '@/ui/interacaoBus';
import { HubScreen } from '@/screens/HubScreen';
import { PecasScreen } from '@/screens/PecasScreen';
import { CarrosselPecasScreen } from '@/screens/CarrosselPecasScreen';
import { FilaScreen } from '@/screens/FilaScreen';
import { DropsScreen } from '@/screens/DropsScreen';
import { DropDetailScreen } from '@/screens/DropDetailScreen';
import { DropFotosScreen } from '@/screens/DropFotosScreen';
import { PostarDropScreen } from '@/screens/PostarDropScreen';
import { HistoricoDropScreen } from '@/screens/HistoricoDropScreen';
import { DashboardScreen } from '@/screens/DashboardScreen';
import { SincronizarScreen } from '@/screens/SincronizarScreen';
import { RunScreen } from '@/screens/RunScreen';
import { HistoricoScreen } from '@/screens/HistoricoScreen';
import { MudancasScreen } from '@/screens/MudancasScreen';
import { InstagramLoginScreen } from '@/screens/InstagramLoginScreen';
import { ContaInstagramScreen } from '@/screens/ContaInstagramScreen';
import { ApiExternaScreen } from '@/screens/ApiExternaScreen';
import { CalendarioScreen } from '@/screens/CalendarioScreen';
import { SettingsScreen } from '@/screens/SettingsScreen';

export type RootStackParamList = {
  Hub: undefined;
  Pecas: { categoria?: string } | undefined;
  CarrosselPecas: { fotos: string[] };
  Fila: { pecaId?: number } | undefined;
  Drops: undefined;
  DropDetail: { dropId: number; nome: string };
  DropFotos: { dropId: number; nome: string };
  PostarDrop: { dropId: number; nome: string };
  HistoricoDrop: { data: string | null; titulo: string };
  Dashboard: undefined;
  Sincronizar: undefined;
  Run: { runId: string; nome: string };
  Historico: undefined;
  Mudancas: { pecaId?: number } | undefined;
  ContaInstagram: undefined;
  InstagramLogin: { label?: string; senha?: string } | undefined;
  Calendario: undefined;
  Settings: undefined;
  ApiExterna: undefined;
};

const Stack = createNativeStackNavigator<RootStackParamList>();
export const navigationRef = createNavigationContainerRef<RootStackParamList>();

export function RootNavigator() {
  const { colors, isDark } = useTheme();
  const { t } = useI18n();

  const navTheme = useMemo(() => {
    const base = isDark ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        background: colors.bg, card: colors.card, text: colors.texto,
        primary: colors.marca, border: colors.border,
      },
    };
  }, [colors, isDark]);

  return (
    // NÃO embrulhar o Stack.Navigator num <View> com onStartShouldSetResponderCapture:
    // embrulhar o native-stack + captura de responder bagunçava a área de toque do botão
    // de voltar do header NATIVO (ele parava de funcionar depois de mexer/scrollar na tela,
    // só o gesto de arrastar da borda voltava). A barra flutuante agora se recolhe sozinha
    // (timer) e quando você navega (onStateChange), sem precisar capturar toque nenhum.
    <NavigationContainer
      ref={navigationRef}
      theme={navTheme}
      onStateChange={() => interacaoBus.emitir()}>
      <Stack.Navigator
        screenOptions={{
          headerStyle: { backgroundColor: colors.card },
          headerTintColor: colors.texto,
          contentStyle: { backgroundColor: colors.bg },
          // Botão de voltar em JS (chama goBack()) no lugar do nativo, que trava no iOS 26
          // — ver BotaoVoltar. Só aparece quando dá pra voltar; o gesto de arrastar segue
          // funcionando normal.
          headerLeft: (props) => (props.canGoBack ? <BotaoVoltar {...props} /> : undefined),
        }}>
        <Stack.Screen name="Hub" component={HubScreen} options={{ headerShown: false }} />
        <Stack.Screen name="Pecas" component={PecasScreen} options={{ title: t('nav.pecas') }} />
        <Stack.Screen name="CarrosselPecas" component={CarrosselPecasScreen} options={{ headerShown: false, presentation: 'modal', gestureEnabled: false }} />
        <Stack.Screen name="Fila" component={FilaScreen} options={{ title: t('nav.fila') }} />
        <Stack.Screen name="Drops" component={DropsScreen} options={{ title: t('nav.drops') }} />
        <Stack.Screen name="DropDetail" component={DropDetailScreen}
          options={({ route }) => ({ title: route.params.nome })} />
        <Stack.Screen name="DropFotos" component={DropFotosScreen}
          options={({ route }) => ({ title: t('fotos.title', { nome: route.params.nome }) })} />
        <Stack.Screen name="PostarDrop" component={PostarDropScreen}
          options={({ route }) => ({ title: t('post.title', { nome: route.params.nome }) })} />
        <Stack.Screen name="HistoricoDrop" component={HistoricoDropScreen}
          options={({ route }) => ({ title: route.params.titulo })} />
        <Stack.Screen name="Dashboard" component={DashboardScreen} options={{ title: t('nav.dashboard') }} />
        <Stack.Screen name="Sincronizar" component={SincronizarScreen} options={{ title: t('nav.sync') }} />
        <Stack.Screen name="Run" component={RunScreen} options={({ route }) => ({ title: route.params.nome })} />
        <Stack.Screen name="Historico" component={HistoricoScreen} options={{ title: t('nav.history') }} />
        <Stack.Screen name="Mudancas" component={MudancasScreen} options={{ title: t('nav.changes') }} />
        <Stack.Screen name="Calendario" component={CalendarioScreen} options={{ title: t('nav.calendar') }} />
        <Stack.Screen name="ContaInstagram" component={ContaInstagramScreen} options={{ title: t('nav.account') }} />
        <Stack.Screen name="InstagramLogin" component={InstagramLoginScreen} options={{ title: t('nav.instagram') }} />
        <Stack.Screen name="Settings" component={SettingsScreen} options={{ title: t('nav.settings') }} />
        <Stack.Screen name="ApiExterna" component={ApiExternaScreen} options={{ title: t('nav.api') }} />
      </Stack.Navigator>
      <BarraScraperGlobal onAbrir={(runId) => {
        if (navigationRef.isReady()) navigationRef.navigate('Run', { runId, nome: 'Raspando o brechó' });
      }} />
    </NavigationContainer>
  );
}
