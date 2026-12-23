# Depois do assistente: o que preencher até a IA atender

A instalação deixa a plataforma no ar. Este roteiro mostra o que falta para a IA atender pelo seu negócio. Siga nesta ordem.

## 1. Conectar a IA e o WhatsApp
1. Na tela **IA**, aba **Modelos e chaves**, salve a chave da IA que vai responder. Em seguida, em **Trocar**, escolha o modelo.

   | | OpenAI | Anthropic (Claude) | Google (Gemini) |
   |---|---|---|---|
   | Responder, ler imagem e PDF | Sim | Sim | Sim |
   | Ouvir áudio | Sim | Só com uma chave da OpenAI, do Gemini ou da Groq junto. Sem ela, a IA pede para a pessoa escrever | Sim |
   | Consultar os seus documentos | Busca pelo significado | Busca por palavras. Com a chave da OpenAI ou do Gemini junto, busca pelo significado | Busca pelo significado |

   Cada uma tem três modelos: econômico, equilibrado e mais capaz. Comece pelo equilibrado. Dá para trocar quando quiser, e as chaves podem ficar salvas juntas. Se você salvar a chave da OpenAI depois de subir documentos só com a do Gemini (ou o contrário), suba os documentos de novo, para a busca pelo significado voltar a alcançá-los.
2. Em **Ajustes › WhatsApp e Instagram**, conecte o número pela Zernio (oficial) ou por QR code (UAZAPI).

## 2. Configuração inicial
1. Abra [modelos/configuracao_inicial.sql](modelos/configuracao_inicial.sql) e troque tudo que está entre `<` e `>`: o nome da sua IA, o nome da empresa, o endereço da sua página de pagamento e o seu WhatsApp.
2. Cole no **SQL Editor** do Supabase e execute uma vez só.

Esse passo acrescenta a etapa "Recebeu o link" no funil, cria os rascunhos dos modelos da Meta e liga o **modo de teste**: a IA só responde o número que você informou.

## 3. Ensinar a IA
1. Copie [modelos/instrucoes_da_ia.md](modelos/instrucoes_da_ia.md) e preencha o que está entre colchetes e em caixa alta. Os marcadores `[HANDOFF]`, `[LINK:codigo]`, `[BOLETO:codigo]`, `[PAGINA:codigo]` e `[MEDIA:rotulo]` são do sistema e ficam como estão.
2. Cole na tela **IA**, aba **Instruções**.
3. Cadastre os seus produtos em **Ajustes › Produtos e promoção**. Confira a parcela na página de pagamento real de cada um.
4. Na aba **Materiais**, suba os documentos que a IA deve consultar, um por assunto.
5. Se você usa só a Anthropic, sem chave da OpenAI, do Gemini nem da Groq, apague das instruções a linha que diz que a IA entende áudio.
6. Na aba **Atendimento**, salve o horário da equipe.

## 4. Pagamento (Hotmart e Eduzz)
Com a loja ligada, a compra confirmada fecha o card sozinha, quem desiste no pagamento entra no funil e os Resultados mostram as vendas. Dá para usar as duas ao mesmo tempo.

**Hotmart.** Em **Ajustes › Hotmart**, salve o hottok antes de criar o webhook e siga a própria tela.

**Eduzz**
1. Em [console.eduzz.com](https://console.eduzz.com), abra **Configurações › Chaves de Acesso**, clique em **+ Nova Secret**, dê um nome e copie o valor.
2. Na plataforma, abra **Ajustes › Eduzz**, cole a chave e salve. Copie o endereço que aparece embaixo.
3. De volta ao Console, clique em **+ Nova configuração**: dê um nome, escolha a mesma chave, cole o endereço e clique em **Verificar URL**.
4. Marque os eventos de fatura (os que começam com `myeduzz.invoice`) e o abandono de carrinho (`sun.cart_abandonment`).
5. Ligue o backup. Sem ele, um aviso que falhar pode se perder.
6. Crie a configuração e **ative**. Ela nasce desligada.
7. Faça uma compra de teste e confira em **Ajustes › Eduzz**. Se aparecer "Não reconheci. Qual produto é este?", escolha o produto do catálogo uma vez.

Em **Ajustes › Produtos e promoção**, cole o link da loja em que o produto é vendido. O cupom entra sozinho no link das duas.

Quem vende por outra plataforma usa os links normalmente, mas a venda é marcada à mão no funil.

### Pedir o WhatsApp antes do pagamento (opcional)
O arquivo `site/pre-checkout.js` vai no seu site e pede nome e WhatsApp antes de abrir o link da Hotmart ou da Eduzz. O topo do arquivo mostra a linha para colar. A página do produto precisa estar preenchida no catálogo.

## 5. E-mail da equipe (Resend)
Com isto ligado, os convites e a recuperação de senha chegam por e-mail, com o nome da sua empresa.
1. Crie uma conta no [Resend](https://resend.com), adicione o domínio da sua empresa e copie os registros que ele mostra para o DNS do domínio. Espere aparecer como verificado.
2. Crie uma chave com permissão de envio.
3. Em **Ajustes › E-mail**, cole a chave, escreva o nome e o e-mail do remetente e clique em **Salvar e enviar um teste**. A plataforma só salva se o teste sair.

Sem o Resend, os convites continuam pelo link, para mandar no WhatsApp. Já a recuperação de senha usa o e-mail padrão do Supabase, que só entrega para quem é membro do projeto lá.

## 6. Testar
Converse com a IA pelo número que você liberou, uma mensagem por vez, como um cliente faria. Teste: só "oi"; preço logo de cara; uma dúvida dos seus documentos; "achei caro"; "vou pensar"; um áudio; uma imagem; pedir uma pessoa; recusar. Para recomeçar do zero, envie `#limpar`.

## 7. Ligar para os clientes
1. Desligue o modo de teste na tela da IA.
2. Envie os modelos para aprovação da Meta em **Campanhas › Modelos aprovados**.
3. Ligue o retorno automático em **Campanhas › Mensagens automáticas**. Ele vem desligado.
4. No primeiro dia, leia todas as conversas e ajuste as instruções.
