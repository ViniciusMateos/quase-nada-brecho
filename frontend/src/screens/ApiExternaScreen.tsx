import React, { useCallback, useMemo, useState } from 'react';
import { Alert, ScrollView, Share, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { api, ApiCredencial, ApiPainel, ApiTipo } from '@/lib/api';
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

const brl = (cents: number) => `R$ ${(cents / 100).toFixed(2).replace('.', ',')}`;

// Painel da API que o Muse usa: a chave de leitura lê tudo e a do garimpo só registra garimpo. Cada
// uma é um segredo só (o cofre do Muse guarda um por conexão). O par client_id + client_secret antigo
// da leitura (OAuth) aparece até ser revogado. Gerar / trocar / revogar em 1 toque e os acessos recentes.
export function ApiExternaScreen() {
  const { colors } = useTheme();
  const { t } = useI18n();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const [painel, setPainel] = useState<ApiPainel | null>(null);
  const [erro, setErro] = useState(false);
  const [nova, setNova] = useState<{ tipo: ApiTipo; chave: string } | null>(null);
  const [ocupado, setOcupado] = useState<ApiTipo | null>(null);

  const carregar = useCallback(() => {
    return api.apiExternaPainel().then((p) => { setPainel(p); setErro(false); }).catch(() => setErro(true));
  }, []);
  useFocusEffect(useCallback(() => { carregar(); }, [carregar]));

  async function gerar(tipo: ApiTipo, substituir: boolean) {
    setOcupado(tipo);
    try {
      const r = await api.apiExternaCriar(tipo, substituir);
      setNova({ tipo, chave: r.client_secret });
      await carregar();
    } catch { Alert.alert(t('common.oops'), t('api.error')); }
    finally { setOcupado(null); }
  }

  function trocar(tipo: ApiTipo) {
    Alert.alert(t(`api.swapTitle.${tipo}`), t(`api.swapMsg.${tipo}`), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t(`api.swap.${tipo}`), style: 'destructive', onPress: () => gerar(tipo, true) },
    ]);
  }

  function revogar(c: ApiCredencial) {
    Alert.alert(t(`api.revokeTitle.${c.tipo}`), t(`api.revokeMsg.${c.tipo}`), [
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
  const temAntiga = painel.credenciais.some((c) => c.ativa && !c.chave_unica);
  // chave recém-criada: só aparece AGORA (fica na seção do tipo dela)
  const segredo = nova && (
    <Aparece>
      <Card style={{ gap: 12, borderColor: colors.alerta }}>
        <View style={styles.linhaTopo}>
          <Ionicons name="key-outline" size={18} color={colors.alerta} />
          <Text style={styles.cardTitulo}>{t(`api.newTitle.${nova.tipo}`)}</Text>
        </View>
        <Text style={[styles.sub, { color: colors.alerta }]}>{t('api.newWarn')}</Text>
        <LinhaCopiar label={t('api.key')} valor={nova.chave} styles={styles} colors={colors} />
        <Botao title={t('api.gotIt')} cor={colors.card2} txtCor={colors.texto} onPress={() => setNova(null)} />
      </Card>
    </Aparece>
  );

  return (
    <ScrollView style={styles.tela} contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: insets.bottom + 28 }}>
      <Aparece>
        <Text style={styles.intro}>{t('api.intro')}</Text>
      </Aparece>

      <Aparece delay={40}>
        <Card style={{ gap: 12 }}>
          <LinhaCopiar label={t('api.base')} valor={painel.base_url} styles={styles} colors={colors} />
          <View>
            <Text style={styles.label}>{t('api.keyHow')}</Text>
            <Text style={styles.mono}>Authorization: Bearer {t('api.keyPh')}</Text>
          </View>
          {temAntiga && <LinhaCopiar label={t('api.tokenUrl')} valor={painel.token_url} styles={styles} colors={colors} />}
          <View>
            <Text style={styles.label}>{t('api.scopes')}</Text>
            <Text style={styles.mono}>{painel.escopos.join('  ')}</Text>
          </View>
        </Card>
      </Aparece>

      {/* uma por função: a chave de leitura não escreve e a do garimpo não lê */}
      {(['leitura', 'escrita'] as ApiTipo[]).map((tipo) => {
        const lista = painel.credenciais.filter((c) => c.tipo === tipo);
        const ativas = lista.filter((c) => c.ativa);
        const temChave = ativas.some((c) => c.chave_unica);   // só a antiga ativa = oferece gerar a chave sem derrubar ela
        return (
          <React.Fragment key={tipo}>
            <Aparece delay={80}>
              <Text style={styles.secao}>{t(`api.creds.${tipo}`)}</Text>
              <Text style={[styles.sub, { marginLeft: 4, marginTop: 4 }]}>{t(`api.creds.${tipo}.sub`)}</Text>
            </Aparece>
            {tipo === 'escrita' && (
              <Aparece delay={90}>
                <Card>
                  <LinhaCopiar label={t('api.garimpoUrl')} valor={painel.garimpo_url} styles={styles} colors={colors} />
                </Card>
              </Aparece>
            )}
            {ativas.length === 0 && <Text style={styles.vazio}>{t(`api.none.${tipo}`)}</Text>}
            {lista.map((c, i) => (
              <Aparece key={c.id} delay={100 + Math.min(i, 6) * 40}>
                <Card style={StyleSheet.flatten([{ gap: 6 }, !c.ativa && { opacity: 0.55 }])}>
                  <View style={styles.linhaTopo}>
                    <Ionicons name={c.ativa ? 'shield-checkmark-outline' : 'close-circle-outline'} size={18}
                      color={c.ativa ? colors.ok : colors.textoFraco} />
                    <Text style={[styles.mono, { flex: 1 }]} numberOfLines={1}>{t(c.chave_unica ? 'api.keyEnd' : 'api.oldEnd', { s: c.secret_final })}</Text>
                    <Text style={[styles.badge, { color: c.ativa ? colors.ok : colors.textoFraco }]}>
                      {c.ativa ? t('api.active') : t('api.revoked')}
                    </Text>
                  </View>
                  <Text style={styles.sub}>{t('api.created', { d: fmt(c.criado_em) })}</Text>
                  <Text style={styles.sub}>{c.ultimo_uso ? t('api.lastUse', { d: fmt(c.ultimo_uso) }) : t('api.neverUsed')}</Text>
                  {c.ativa && !c.chave_unica && <Text style={[styles.sub, { color: colors.alerta }]}>{t('api.oldHint')}</Text>}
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
            {nova?.tipo === tipo && segredo}
            <Aparece delay={160}>
              <View style={{ gap: 10 }}>
                {!temChave ? (
                  <Botao title={t(`api.generate.${tipo}`)} onPress={() => gerar(tipo, false)} loading={ocupado === tipo} disabled={!!ocupado} />
                ) : (
                  <>
                    <Botao title={t(`api.swap.${tipo}`)} onPress={() => trocar(tipo)} loading={ocupado === tipo} disabled={!!ocupado} />
                    {tipo === 'leitura' && ativas.length < 2 && (
                      <Botao title={t('api.addSecond')} cor={colors.card2} txtCor={colors.texto}
                        onPress={() => gerar(tipo, false)} disabled={!!ocupado} />
                    )}
                  </>
                )}
              </View>
            </Aparece>
          </React.Fragment>
        );
      })}

      {/* auditoria: cada garimpo registrado pela API */}
      {painel.escritas.length > 0 && (
        <Aparece delay={170}>
          <Text style={[styles.secao, { marginBottom: 10 }]}>{t('api.writes')}</Text>
          <Card style={{ gap: 8 }}>
            {painel.escritas.map((e) => (
              <View key={e.id}>
                <Text style={styles.mono} numberOfLines={1}>
                  {e.fonte ?? '—'} · {t('api.writeLine', { n: e.pecas, v: brl(e.total_cents) })}
                </Text>
                <Text style={styles.subMini}>
                  {fmt(e.criado_em)}{e.resultado === 'repetido' ? ` · ${t('api.writeRepeat')}` : ''}{e.cliente ? ` · …${e.cliente}` : ''}{e.ip ? ` · ${e.ip}` : ''}
                </Text>
              </View>
            ))}
          </Card>
        </Aparece>
      )}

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
