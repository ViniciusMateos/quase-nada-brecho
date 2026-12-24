"""
Conecta a conta do brechó na API oficial do Instagram. Roda no SERVIDOR:

    python configurar_instagram.py            pede o token (não aparece na tela) e guarda
    python configurar_instagram.py status     mostra a conta, a validade e a cota de hoje
    python configurar_instagram.py remover    apaga o token do servidor

O token vem do painel da Meta, na configuração da API do Instagram ("Unified login" nos apps novos,
"Instagram login" nos antigos). Serve qualquer um dos dois: o programa descobre qual é.
"""
import getpass
import sys
import time

import instagram_api as ig


def mostrar():
    c = ig.conta()
    if not c["conectado"]:
        print("Instagram: não conectado.")
        return
    dias = int((c["expira_em"] - time.time()) // 86400) if c["expira_em"] else None
    print(f"Instagram: conectado como @{c['usuario']}. " + {
        "renova": f"Token vale mais {dias} dias (renova sozinho).",
        "nunca": "O token não vence. Trate como senha: se vazar, revogue no painel da Meta.",
        "data": f"O token vence em {dias} dias e NÃO renova sozinho (o app avisa antes).",
        "desconhecida": "A Meta não disse até quando o token vale."}[ig.validade()])
    try:
        q = ig.cota()
        print(f"Posts pela API nas últimas 24 h: {q['usado']} de {q['total']}." if q else "Cota: o Instagram não informou.")
    except (ig.ErroIG, ig.SemResposta) as e:
        print(f"Não consegui ler a cota: {e}")


def main():
    acao = sys.argv[1] if len(sys.argv) > 1 else "conectar"
    if acao == "status":
        return mostrar()
    if acao == "remover":
        ig.remover()
        return print("Token apagado do servidor.")
    if acao != "conectar":
        return print(__doc__)
    token = getpass.getpass("Cole o token e aperte Enter (não aparece na tela): ")
    try:
        ig.salvar_token(token)
    except (ValueError, ig.ErroIG, ig.SemResposta) as e:
        sys.exit(f"Não deu: {e}")
    mostrar()


if __name__ == "__main__":
    main()
