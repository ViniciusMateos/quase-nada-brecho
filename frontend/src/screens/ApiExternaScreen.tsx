import React, { useCallback, useMemo, useState } from 'react';
import { Alert, ScrollView, Share, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { api, ApiCredencial, ApiPainel } from '@/lib/api';
import { type Cores } from '@/theme';
import { useTheme } from '@/theme-context';
import { useI18n } from '@/i18n';
import { Aparece, Botao, Card } from '@/ui/components';
import { TelaCarregando } from '@/ui/LoadingDog';

// clipboard nativo (expo-clipboard); cai pro Share se o módulo não estiver no build
let Clipboard: any = null;
try { Clipboard = require('expo-clipboard'); } catch { Clipboard = null; }
async function copiar(t: string) {
  try { if (Clipboard?.setStringAsync) { await Clipboard.setStringAsync(t); return; } } catch {}
  try { await Share.share({ message: t }); } catch {}
}

// 'AAAA-MM-DD HH:MM:SS' (UTC do SQLite) → 'DD/MM HH:MM' no fuso do aparelho
function fmt(s: string | null): string {
  if (!s) return '';
  const d = new Date(s.replace(' ', 'T') + 'Z');
  if (isNaN(d.getTime())) return s;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// Painel da API externa SÓ LEITURA que o Muse usa (OAuth 2.0 Client Credentials):
// URL base, gerar / trocar / revogar credencial em 1 toque e os acessos recentes.
export function ApiExternaScreen() {
  const { colors } = useTheme();
  const { t } = useI18n();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const [painel, setPainel] = useState<ApiPainel | null>(null);
  const [erro, setErro] = useState(false);
  const [nova, setNova] = useState<{ client_id: string; client_secret: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const carregar = useCallback(() => {
    return api.apiExternaPainel().then((p) => { setPainel(p); setErro(false); }).catch(() => setErro(true));
  }, []);
  useFocusEffect(useCallback(() => { carregar(); }, [carregar]));

  async function gerar(substituir: boolean) {
    setOcupado(true);
    try {
      const r = await api.apiExternaCriar(substituir);
      setNova({ client_id: r.credencial.client_id, client_secret: r.client_secret });
      await carregar();
    } catch { Alert.alert(t('common.oops'), t('api.error')); }
    finally { setOcupado(false); }
  }

  function trocar() {
    Alert.alert(t('api.swapTitle'), t('api.swapMsg'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('api.swap'), style: 'destructive', onPress: () => gerar(true) },
    ]);
  }

  function revogar(c: ApiCredencial) {
    Alert.alert(t('api.revokeTitle'), t('api.revokeMsg'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('api.revoke'), style: 'destructive',
        onPress: async () => {
          try { await api.apiExternaRevogar(c.id); await carregar(); }
          catch { Alert.alert(t('common.oops'), t('api.error')); }
        },
      },
    ]);
  }

  if (!painel) {
    return erro ? (
      <View style={[styles.tela, { padding: 24 }]}><Text style={styles.vazio}>{t('api.error')}</Text></View>
    ) : <TelaCarregando />;
  }
  const ativas = painel.credenciais.filter((c) => c.ativa);

  return (
    <ScrollView style={styles.tela} contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: insets.bottom + 28 }}>
      <Aparece>
        <Text style={styles.intro}>{t('api.intro', { min: painel.ttl_token_min })}</Text>
      </Aparece>

      <Aparece delay={40}>
        <Card style={{ gap: 12 }}>
          <LinhaCopiar label={t('api.base')} valor={painel.base_url} styles={styles} colors={colors} />
          <LinhaCopiar label={t('api.tokenUrl')} valor={painel.token_url} styles={styles} colors={colors} />
          <View>
            <Text style={styles.label}>{t('api.scopes')}</Text>
            <Text style={styles.mono}>{painel.escopos.join('  ')}</Text>
          </View>
        </Card>
      </Aparece>

      {/* credencial recém-criada: o segredo só aparece AGORA */}
      {nova && (
        <Aparece>
          <Card style={{ gap: 12, borderColor: colors.alerta }}>
            <View style={styles.linhaTopo}>
              <Ionicons name="key-outline" size={18} color={colors.alerta} />
              <Text style={styles.cardTitulo}>{t('api.newTitle')}</Text>
            </View>
            <Text style={[styles.sub, { color: colors.alerta }]}>{t('api.newWarn')}</Text>
            <LinhaCopiar label={t('api.clientId')} valor={nova.client_id} styles={styles} colors={colors} />
            <LinhaCopiar label={t('api.clientSecret')} valor={nova.client_secret} styles={styles} colors={colors} />
            <Botao title={t('api.gotIt')} cor={colors.card2} txtCor={colors.texto} onPress={() => setNova(null)} />
          </Card>
        </Aparece>
      )}

      <Aparece delay={80}>
        <Text style={styles.secao}>{t('api.creds')}</Text>
      </Aparece>
      {ativas.length === 0 && <Text style={styles.vazio}>{t('api.none')}</Text>}
      {painel.credenciais.map((c, i) => (
        <Aparece key={c.id} delay={100 + Math.min(i, 6) * 40}>
          <Card style={StyleSheet.flatten([{ gap: 6 }, !c.ativa && { opacity: 0.55 }])}>
            <View style={styles.linhaTopo}>
              <Ionicons name={c.ativa ? 'shield-checkmark-outline' : 'close-circle-outline'} size={18}
                color={c.ativa ? colors.ok : colors.textoFraco} />
              <Text style={[styles.mono, { flex: 1 }]} numberOfLines={1}>{c.client_id}</Text>
              <Text style={[styles.badge, { color: c.ativa ? colors.ok : colors.textoFraco }]}>
                {c.ativa ? t('api.active') : t('api.revoked')}
              </Text>
            </View>
            <Text style={styles.sub}>
              {t('api.created', { d: fmt(c.criado_em) })} · {t('api.secretEnd', { s: c.secret_final })}
            </Text>
            <Text style={styles.sub}>{c.ultimo_uso ? t('api.lastUse', { d: fmt(c.ultimo_uso) }) : t('api.neverUsed')}</Text>
            {c.trocar && <Text style={[styles.sub, { color: colors.alerta }]}>{t('api.rotate', { n: c.dias ?? 0 })}</Text>}
            {c.ativa && (
              <TouchableOpacity style={styles.revogar} onPress={() => revogar(c)} hitSlop={6}>
                <Ionicons name="ban-outline" size={15} color={colors.erro} />
                <Text style={styles.revogarTxt}>{t('api.revoke')}</Text>
              </TouchableOpacity>
            )}
          </Card>
        </Aparece>
      ))}

      <Aparece delay={160}>
        <View style={{ gap: 10 }}>
          {ativas.length === 0 ? (
            <Botao title={t('api.generate')} onPress={() => gerar(false)} loading={ocupado} />
          ) : (
            <>
              <Botao title={t('api.swap')} onPress={trocar} loading={ocupado} />
              {ativas.length < 2 && (
                <Botao title={t('api.addSecond')} cor={colors.card2} txtCor={colors.texto}
                  onPress={() => gerar(false)} disabled={ocupado} />
              )}
            </>
          )}
        </View>
      </Aparece>

      {painel.bloqueados.length > 0 && (
        <Aparece delay={180}>
          <Card style={{ gap: 6, borderColor: colors.erro }}>
            <Text style={styles.label}>{t('api.blocked')}</Text>
            {painel.bloqueados.map((b) => (
              <Text key={b.ip} style={styles.mono}>
                {b.ip}  {t('api.until', { h: fmt(new Date(b.ate * 1000).toISOString().slice(0, 19).replace('T', ' ')) })}
              </Text>
            ))}
          </Card>
        </Aparece>
      )}

      <Aparece delay={200}>
        <Text style={styles.secao}>{t('api.access')}</Text>
      </Aparece>
      <Aparece delay={220}>
        <Card style={{ gap: 8 }}>
          {painel.acessos.length === 0 ? (
            <Text style={styles.sub}>{t('api.noAccess')}</Text>
          ) : painel.acessos.map((a, i) => (
            <View key={i} style={styles.acesso}>
              <Text style={[styles.status, { color: a.status < 300 ? colors.ok : a.status < 500 ? colors.alerta : colors.erro }]}>
                {a.status}
              </Text>
              <View style={{ flex: 1 }}>
                <Text style={styles.mono} numberOfLines={1}>{a.metodo} {a.rota}</Text>
                <Text style={styles.subMini}>
                  {fmt(a.criado_em)}{a.cliente ? ` · …${a.cliente}` : ''} · {a.ip}
                </Text>
              </View>
            </View>
          ))}
        </Card>
      </Aparece>
    </ScrollView>
  );
}

// linha "rótulo + valor em mono + botão copiar" (vira "Copiado" por 2 s)
function LinhaCopiar({ label, valor, styles, colors }: {
  label: string; valor: string; styles: ReturnType<typeof makeStyles>; colors: Cores;
}) {
  const { t } = useI18n();
  const [ok, setOk] = useState(false);
  return (
    <View>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.copiarRow}>
        <Text selectable style={[styles.mono, { flex: 1 }]}>{valor}</Text>
        <TouchableOpacity hitSlop={8} onPress={() => { copiar(valor); setOk(true); setTimeout(() => setOk(false), 2000); }}
          style={[styles.copiarBtn, ok && { backgroundColor: colors.marca }]}>
          <Ionicons name={ok ? 'checkmark' : 'copy-outline'} size={14} color={ok ? '#FFFFFF' : colors.marca} />
          <Text style={[styles.copiarTxt, ok && { color: '#FFFFFF' }]}>{ok ? t('api.copied') : t('api.copy')}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const makeStyles = (colors: Cores) => StyleSheet.create({
  tela: { flex: 1, backgroundColor: colors.bg },
  intro: { color: colors.textoFraco, fontSize: 13, lineHeight: 19 },
  secao: { color: colors.textoFraco, fontSize: 12, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.5, marginLeft: 4 },
  vazio: { color: colors.textoFraco, textAlign: 'center', marginVertical: 8 },
  label: { color: colors.textoFraco, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', marginBottom: 4 },
  mono: { color: colors.texto, fontSize: 13, fontFamily: 'monospace' },
  linhaTopo: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cardTitulo: { color: colors.texto, fontSize: 16, fontWeight: '800' },
  badge: { fontSize: 12, fontWeight: '800' },
  sub: { color: colors.textoFraco, fontSize: 12, lineHeight: 17 },
  subMini: { color: colors.textoFraco, fontSize: 11, marginTop: 1 },
  revogar: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', marginTop: 4, paddingVertical: 4 },
  revogarTxt: { color: colors.erro, fontSize: 13, fontWeight: '700' },
  copiarRow: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.card2, borderRadius: 10, borderWidth: 1, borderColor: colors.border, paddingVertical: 8, paddingHorizontal: 10 },
  copiarBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, borderWidth: 1, borderColor: colors.marca },
  copiarTxt: { color: colors.marca, fontSize: 12, fontWeight: '700' },
  acesso: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  status: { width: 34, fontSize: 13, fontWeight: '800', fontFamily: 'monospace' },
});
