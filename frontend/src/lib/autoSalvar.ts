import { useCallback, useEffect, useRef, useState } from 'react';

// Salvamento automático — o app não tem botão de salvar: mexeu, salva sozinho.
//
// Observa `valor`; quando a `chave(valor)` (o que de fato vai pro backend, em JSON) muda em relação
// ao último salvo, espera `atraso` ms sem mudança nova e chama `salvar(valor)`. Um save por vez: se
// mudou de novo durante o voo, o próximo sai depois. Falhou → tenta de novo sozinho (4 s).
// `salvarAgora()` força na hora (fechar a tela/sheet, dividir conjunto…). `marcarSalvo(v)` diz "isto
// já está no backend" (ao abrir/carregar) — sem isso o 1º render já dispararia um save.
export type EstadoAuto = 'parado' | 'salvando' | 'salvo' | 'erro';

export function useAutoSalvar<T>(opts: {
  ativo: boolean;
  valor: T | null;
  chave: (v: T) => string;
  salvar: (v: T) => Promise<void>;
  podeSalvar?: (v: T) => boolean;   // ex.: peça nova ainda vazia não cria nada
  atraso?: number;
}) {
  const { ativo, valor, atraso = 800 } = opts;
  const [estado, setEstado] = useState<EstadoAuto>('parado');
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const valorRef = useRef<T | null>(valor);
  valorRef.current = valor;
  const ultima = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const emVoo = useRef<Promise<boolean> | null>(null);
  const vivo = useRef(true);

  useEffect(() => {
    vivo.current = true;
    return () => {
      vivo.current = false;
      if (timer.current) clearTimeout(timer.current);
      if (retry.current) clearTimeout(retry.current);
    };
  }, []);

  const salvarAgora = useCallback(async (): Promise<boolean> => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (retry.current) { clearTimeout(retry.current); retry.current = null; }
    while (emVoo.current) { try { await emVoo.current; } catch { /* noop */ } }
    const v = valorRef.current;
    const o = optsRef.current;
    if (v == null) return true;
    const k = o.chave(v);
    if (k === ultima.current) return true;                   // nada novo
    if (o.podeSalvar && !o.podeSalvar(v)) return true;       // ainda não tem o que salvar
    if (vivo.current) setEstado('salvando');
    const voo = (async () => {
      try {
        await o.salvar(v);
        ultima.current = k;
        if (vivo.current) setEstado('salvo');
        return true;
      } catch {
        if (vivo.current) {
          setEstado('erro');
          retry.current = setTimeout(() => { salvarAgora(); }, 4000);
        }
        return false;
      }
    })();
    emVoo.current = voo;
    try { return await voo; } finally { if (emVoo.current === voo) emVoo.current = null; }
  }, []);

  const marcarSalvo = useCallback((v: T) => {
    ultima.current = optsRef.current.chave(v);
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    setEstado('parado');
  }, []);

  useEffect(() => {
    if (!ativo || valor == null) return;
    if (optsRef.current.chave(valor) === ultima.current) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { timer.current = null; salvarAgora(); }, atraso);
  }, [ativo, valor, atraso, salvarAgora]);

  return { estado, salvarAgora, marcarSalvo };
}
