import axios from 'axios';
import { env } from '@/config/env';
import { getServerUrl, getToken } from '@/lib/tokenStorage';

// URL efetiva: a salva em Configurações tem prioridade sobre a do build.
export async function baseUrl(): Promise<string> {
  return (await getServerUrl()) || env.apiBaseUrl;
}

// Monta a URL absoluta de uma imagem (o backend devolve caminhos tipo /uploads/x.jpg).
export async function urlAbsoluta(caminho: string | null | undefined): Promise<string | null> {
  if (!caminho) return null;
  if (/^https?:\/\//.test(caminho)) return caminho;
  const base = (await baseUrl()).replace(/\/+$/, '');
  return `${base}${caminho.startsWith('/') ? '' : '/'}${caminho}`;
}

// Versão pequena da foto, pras listas (~10 KB): /uploads/x.jpg → /mini/x.jpg. Link de fora passa igual.
export const mini = (u: string) => u.replace(/^\/uploads\//, '/mini/');

// Cabeçalho de auth pra imagem que vem de rota protegida (ex.: prévia da edição de foto no expo-image).
export async function authHeaders(): Promise<Record<string, string>> {
  const token = (await getToken()) || env.apiToken;
  return token ? { Authorization: `Bearer ${token}`, 'Bypass-Tunnel-Reminder': '1' } : {};
}

const instance = axios.create({
  timeout: 30000,
  headers: { 'Content-Type': 'application/json', 'Bypass-Tunnel-Reminder': '1' },
});

instance.interceptors.request.use(async (config) => {
  config.baseURL = await baseUrl();
  const token = (await getToken()) || env.apiToken;   // salvo em Configurações ou o embutido
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// devolve direto o corpo (data), igual ao padrão dos outros apps
instance.interceptors.response.use((r) => r.data, (e) => Promise.reject(e));

export const http = {
  get: <T>(url: string) => instance.get(url) as unknown as Promise<T>,
  post: <T>(url: string, body?: unknown) => instance.post(url, body) as unknown as Promise<T>,
  put: <T>(url: string, body?: unknown) => instance.put(url, body) as unknown as Promise<T>,
  del: <T>(url: string) => instance.delete(url) as unknown as Promise<T>,
  // upload multipart (foto da peça)
  upload: <T>(url: string, form: FormData) =>
    instance.post(url, form, { headers: { 'Content-Type': 'multipart/form-data' } }) as unknown as Promise<T>,
};

// Texto que o backend mandou explicando a recusa ({detail}); sem ele, o padrão passado.
export function msgErro(e: unknown, padrao: string): string {
  const d = (e as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  return typeof d === 'string' && d ? d : padrao;
}
