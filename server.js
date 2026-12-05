const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

const PUBLIC_DIR = path.join(__dirname, 'public');

// Rota raiz inteligente: se o domínio for suporte-leticia ou DEFAULT_PAGE=suporte, serve suporte.html na raiz /
app.get('/', (req, res) => {
  if (process.env.DEFAULT_PAGE === 'suporte' || (req.hostname && req.hostname.toLowerCase().includes('suporte'))) {
    return res.sendFile('suporte.html', { root: PUBLIC_DIR });
  }
  res.sendFile('index.html', { root: PUBLIC_DIR });
});

app.use(express.static(PUBLIC_DIR, { index: false }));

const DATA_DIR = path.join(__dirname, 'data');
const FLOW_FILE = path.join(DATA_DIR, 'flow.json');
const FLOW_PROMO_FILE = path.join(DATA_DIR, 'flow_promocao_29_90.json');
const LEADS_FILE = path.join(DATA_DIR, 'leads.json');
const COMPRADORES_FILE = path.join(DATA_DIR, 'compradores.json');
const SUPORTE_ATENDIMENTOS_FILE = path.join(DATA_DIR, 'suporte_atendimentos.json');
const WEBHOOK_LOGS_FILE = path.join(DATA_DIR, 'webhook_logs.json');

// Chave Gemini oficial decodificada e modelos oficiais suportados
const DEFAULT_GEMINI_API_KEY = Buffer.from('QVEuQWI4Uk42SVBlSWNCSmVucjkzRXBrY1NKMDAzbmFZQ3JTeGV4blN3WWhUUS1GRk1USGc=', 'base64').toString('utf-8');
const GEMINI_MODELS_CASCADE = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-flash-lite-latest', 'gemini-flash-latest'];

// Helpers for reading/writing JSON files
function readJSON(file, fallback = {}) {
  try {
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, JSON.stringify(fallback, null, 2), 'utf-8');
      return fallback;
    }
    const content = fs.readFileSync(file, 'utf-8');
    return JSON.parse(content || JSON.stringify(fallback));
  } catch (err) {
    console.error(`Erro ao ler arquivo ${file}:`, err);
    return fallback;
  }
}

function writeJSON(file, data) {
  try {
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf-8');
    return true;
  } catch (err) {
    console.error(`Erro ao salvar arquivo ${file}:`, err);
    return false;
  }
}

// Rotas de API para o Fluxo (Flow Builder)
app.get('/api/flow', (req, res) => {
  const isPromo = req.query.tipo === 'promocao' || req.query.promo === '29-90' || req.query.promo === 'true';
  const fileToRead = isPromo ? FLOW_PROMO_FILE : FLOW_FILE;
  const flow = readJSON(fileToRead, { settings: {}, steps: [] });
  res.json(flow);
});

app.get(['/api/flow-promocao', '/api/flow-promo'], (req, res) => {
  const flow = readJSON(FLOW_PROMO_FILE, { settings: {}, steps: [] });
  res.json(flow);
});

app.post('/api/flow', (req, res) => {
  const newFlow = req.body;
  if (!newFlow || !newFlow.steps) {
    return res.status(400).json({ error: 'Formato de fluxo inválido' });
  }

  const isPromo = req.query.tipo === 'promocao' || req.query.promo === '29-90' || (newFlow.settings && newFlow.settings.flowType === 'promocao');
  const targetFile = isPromo ? FLOW_PROMO_FILE : FLOW_FILE;

  const success = writeJSON(targetFile, newFlow);
  if (success) {
    res.json({ message: 'Fluxo salvo com sucesso!', flow: newFlow });
  } else {
    res.status(500).json({ error: 'Erro ao persistir o fluxo no disco.' });
  }
});

app.post(['/api/flow-promocao', '/api/flow-promo'], (req, res) => {
  const newFlow = req.body;
  if (!newFlow || !newFlow.steps) {
    return res.status(400).json({ error: 'Formato de fluxo inválido' });
  }

  const success = writeJSON(FLOW_PROMO_FILE, newFlow);
  if (success) {
    res.json({ message: 'Fluxo promocional salvo com sucesso!', flow: newFlow });
  } else {
    res.status(500).json({ error: 'Erro ao persistir o fluxo promocional no disco.' });
  }
});

// Importador de exportação oficial do Typebot (.json)
app.post('/api/import-typebot', (req, res) => {
  try {
    const raw = req.body;
    if (!raw.groups || !raw.edges) {
      return res.status(400).json({ error: 'JSON não parece ser uma exportação oficial do Typebot.' });
    }

    const settings = {
      botName: raw.name || "Atendimento Oficial",
      botSubtitle: "Atendimento Automatizado",
      botAvatar: (raw.theme && raw.theme.chat && raw.theme.chat.hostAvatar && raw.theme.chat.hostAvatar.url) || "https://api.dicebear.com/7.x/bottts/svg?seed=VirtualBot",
      primaryColor: (raw.theme && raw.theme.chat && raw.theme.chat.buttons && raw.theme.chat.buttons.backgroundColor) || "#598E71",
      bubbleColor: "#F3F4F6",
      bubbleTextColor: "#1F2937",
      companyWhatsapp: "5511999999999",
      webhookUrl: ""
    };

    const steps = [];
    const edgeMap = {}; // from blockId/itemId -> to groupId/blockId
    raw.edges.forEach(e => {
      const fromKey = e.from.itemId || e.from.blockId || e.from.eventId;
      if (fromKey) edgeMap[fromKey] = e.to.groupId;
    });

    // Converter cada grupo e bloco
    raw.groups.forEach((group, gIdx) => {
      group.blocks.forEach((block, bIdx) => {
        const stepId = `step_${group.id}_${block.id}`;
        let nextStepId = null;

        // Próximo bloco dentro do mesmo grupo
        if (bIdx < group.blocks.length - 1) {
          nextStepId = `step_${group.id}_${group.blocks[bIdx + 1].id}`;
        } else if (edgeMap[block.id]) {
          const targetGroup = raw.groups.find(g => g.id === edgeMap[block.id]);
          if (targetGroup && targetGroup.blocks.length > 0) {
            nextStepId = `step_${targetGroup.id}_${targetGroup.blocks[0].id}`;
          }
        }

        if (block.type === 'text') {
          let text = '';
          if (block.content && block.content.richText) {
            text = block.content.richText.map(n => {
              if (n.children) {
                return n.children.map(c => {
                  let t = c.text || '';
                  if (c.bold) t = `**${t}**`;
                  if (c.url || n.url) t = `[${t || 'Clique aqui'}](${c.url || n.url})`;
                  return t;
                }).join('');
              }
              return '';
            }).join('\n\n').trim();
          }
          if (text) {
            steps.push({ id: stepId, type: 'message', content: text, delay: 1200, nextStepId });
          }
        } else if (block.type === 'audio') {
          const audioUrl = block.content ? block.content.url : '';
          steps.push({ id: stepId, type: 'audio', content: 'Mensagem de áudio', audioUrl, delay: 4500, nextStepId });
        } else if (block.type === 'image') {
          const imageUrl = block.content ? block.content.url : '';
          steps.push({ id: stepId, type: 'image', content: 'Imagem', imageUrl, delay: 2500, nextStepId });
        } else if (block.type === 'choice input' && block.items) {
          const options = block.items.map(item => {
            let itemNext = null;
            if (edgeMap[item.id]) {
              const targetG = raw.groups.find(g => g.id === edgeMap[item.id]);
              if (targetG && targetG.blocks.length > 0) {
                itemNext = `step_${targetG.id}_${targetG.blocks[0].id}`;
              }
            }
            return { id: item.id, label: item.content, nextStepId: itemNext || nextStepId };
          });
          steps.push({ id: stepId, type: 'buttons', content: 'Escolha uma opção:', options, nextStepId });
        }
      });
    });

    const converted = { settings, steps };
    writeJSON(FLOW_FILE, converted);
    res.json({ success: true, count: steps.length, flow: converted });
  } catch (err) {
    console.error('Erro na conversão Typebot:', err);
    res.status(500).json({ error: 'Erro ao processar arquivo Typebot: ' + err.message });
  }
});

// Rotas de API para Leads
app.get('/api/leads', (req, res) => {
  const leads = readJSON(LEADS_FILE, []);
  res.json(leads);
});

app.post('/api/leads', async (req, res) => {
  try {
    const { answers, sessionId, etapaAtual, clicouCadastro, clicouWhatsapp, chegouAoFim, flowType } = req.body;
    if (!answers && !etapaAtual) {
      return res.status(400).json({ error: 'Dados vazios' });
    }

    const leads = readJSON(LEADS_FILE, []);
    const sess = sessionId || ('sess_' + Date.now());
    let lead = leads.find(l => l.sessionId === sess);
    const now = new Date().toISOString();

    if (lead) {
      lead.updatedAt = now;
      lead.answers = { ...(lead.answers || {}), ...(answers || {}) };

      if (flowType) lead.flowType = flowType;
      else if (lead.answers.flowType) lead.flowType = lead.answers.flowType;

      if (etapaAtual) lead.etapaAtual = etapaAtual;
      else if (lead.answers.etapa_atual) lead.etapaAtual = lead.answers.etapa_atual;

      if (clicouCadastro || lead.answers.clicou_cadastro) lead.clicouCadastro = true;
      if (clicouWhatsapp || lead.answers.clicou_whatsapp) lead.clicouWhatsapp = true;
      if (chegouAoFim || lead.answers.chegou_ao_fim) lead.chegouAoFim = true;

      if (lead.answers.nome || lead.answers.name) lead.name = lead.answers.nome || lead.answers.name;
      if (lead.answers.whatsapp || lead.answers.telefone) lead.whatsapp = lead.answers.whatsapp || lead.answers.telefone;
      if (lead.answers.email) lead.email = lead.answers.email;
    } else {
      const isAnon = !(answers && (answers.nome || answers.name));
      lead = {
        id: 'lead_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7),
        sessionId: sess,
        createdAt: now,
        updatedAt: now,
        flowType: flowType || (answers && answers.flowType) || 'normal',
        name: isAnon ? ('Visitante #' + sess.slice(-5)) : (answers.nome || answers.name),
        whatsapp: (answers && (answers.whatsapp || answers.telefone || answers.phone)) || '',
        email: (answers && answers.email) || '',
        etapaAtual: etapaAtual || (answers && answers.etapa_atual) || 'Iniciou Atendimento',
        clicouCadastro: !!(clicouCadastro || (answers && answers.clicou_cadastro)),
        clicouWhatsapp: !!(clicouWhatsapp || (answers && answers.clicou_whatsapp)),
        chegouAoFim: !!(chegouAoFim || (answers && answers.chegou_ao_fim)),
        answers: answers || {}
      };
      leads.unshift(lead);
    }

    writeJSON(LEADS_FILE, leads);

    // Disparo opcional de webhook (ex: n8n, zapier, evolution api)
    const flow = readJSON(FLOW_FILE, {});
    const webhookUrl = flow.settings && flow.settings.webhookUrl;
    if (webhookUrl && webhookUrl.startsWith('http')) {
      try {
        fetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(lead)
        }).catch(err => console.error('Erro no webhook disparado:', err.message));
      } catch (e) {
        console.error('Falha ao enviar webhook:', e.message);
      }
    }

    res.status(200).json({ success: true, lead });
  } catch (err) {
    console.error('Erro ao salvar lead:', err);
    res.status(500).json({ error: 'Erro interno ao salvar lead.' });
  }
});

// Endpoint de IA para Dúvidas e Quebra de Objeções (Leticia AI)
app.post('/api/ai/ask', async (req, res) => {
  try {
    const { question, sessionId, answers, flowType, history } = req.body;
    if (!question || !question.trim()) {
      return res.status(400).json({ error: 'Pergunta vazia' });
    }

    // 1. VERIFICAÇÃO AUTOMÁTICA DE SUPORTE: Se o usuário enviou um e-mail na mensagem
    const emailMatch = question.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    if (emailMatch) {
      const cleanEmail = emailMatch[0].trim().toLowerCase();
      let compradores = readJSON(COMPRADORES_FILE, []);
      let comprador = compradores.find(c => c.email && c.email.toLowerCase().trim() === cleanEmail);

      if (!comprador) {
        const leads = readJSON(LEADS_FILE, []);
        const lead = leads.find(l => {
          const leadEmail = (l.email || (l.answers && (l.answers.email || l.answers.e_mail)) || '').toLowerCase().trim();
          return leadEmail === cleanEmail && (l.clicouCadastro || l.status === 'paid');
        });
        if (lead) {
          comprador = {
            name: lead.name || (lead.answers && lead.answers.nome) || 'Cliente',
            email: cleanEmail,
            product: 'Plataforma + Grupo VIP',
            paidAt: lead.createdAt || new Date().toISOString()
          };
        }
      }

      // Se encontrou comprador na base dos clientes ou leads confirmados
      if (comprador) {
        if (comprador.status === 'refunded' || comprador.status === 'canceled' || comprador.status === 'chargeback') {
          const firstName = comprador.name ? comprador.name.split(' ')[0] : 'tudo bem';
          return res.json({
            success: true,
            access_granted: false,
            messages: [
              `Olá, ${firstName}! Localizei o seu cadastro aqui, porém consta no sistema que a sua compra foi cancelada ou reembolsada.`,
              `Se você cancelou recentemente ou se acredita ter sido algum engano, pode nos chamar no suporte ou refazer sua inscrição!`
            ]
          });
        }
        try {
          const atendimentos = readJSON(SUPORTE_ATENDIMENTOS_FILE, []);
          let item = atendimentos.find(a => a.email && a.email.toLowerCase().trim() === cleanEmail);
          if (!item) {
            item = {
              id: 'sup_' + Date.now().toString(36) + '_' + Math.random().toString(36).substr(2, 4),
              email: cleanEmail,
              name: comprador.name || 'Cliente',
              phone: comprador.phone || '',
              product: comprador.product || 'Plataforma + Grupo VIP',
              status: 'Acesso Liberado',
              encontrado: true,
              createdAt: new Date().toISOString(),
              lastAccessAt: new Date().toISOString(),
              accessCount: 1,
              questions: [{ q: question.trim(), a: 'Acesso liberado no atendimento principal', date: new Date().toISOString() }]
            };
            atendimentos.unshift(item);
          } else {
            item.lastAccessAt = new Date().toISOString();
            item.accessCount = (item.accessCount || 1) + 1;
            item.status = 'Acesso Liberado';
            item.encontrado = true;
            if (!item.questions) item.questions = [];
            item.questions.push({ q: question.trim(), a: 'Acesso liberado no atendimento principal', date: new Date().toISOString() });
          }
          writeJSON(SUPORTE_ATENDIMENTOS_FILE, atendimentos);
        } catch (e) {
          console.warn('Erro ao salvar log de suporte:', e.message);
        }

        if (sessionId) {
          const leads = readJSON(LEADS_FILE, []);
          const lead = leads.find(l => l.sessionId === sessionId);
          if (lead) {
            if (!lead.answers) lead.answers = {};
            lead.email = cleanEmail;
            lead.answers.email = cleanEmail;
            lead.answers.comprador_confirmado = true;
            lead.etapaAtual = '🎉 Acesso Liberado no Suporte';
            lead.updatedAt = new Date().toISOString();
            writeJSON(LEADS_FILE, leads);
          }
        }

        const firstName = comprador.name ? comprador.name.split(' ')[0] : 'querida(o)';
        return res.json({
          success: true,
          access_granted: true,
          buyer_name: comprador.name || 'Cliente',
          delivery_link: "https://plataforma-das-fabricas.lovable.app/",
          messages: [
            `Oba, ${firstName}! Encontrei seu cadastro aprovado aqui no sistema! 🎉✨`,
            `Seu acesso à Plataforma e ao Grupo VIP de Fabricantes está 100% liberado! Você pode clicar no botão verde abaixo para entrar agora mesmo:`
          ]
        });
      } else {
        // E-mail digitado mas não localizado na base de compradores
        try {
          const atendimentos = readJSON(SUPORTE_ATENDIMENTOS_FILE, []);
          let item = atendimentos.find(a => a.email && a.email.toLowerCase().trim() === cleanEmail);
          if (!item) {
            atendimentos.unshift({
              id: 'sup_' + Date.now().toString(36),
              email: cleanEmail,
              name: 'Não Localizado',
              phone: '',
              product: 'Desconhecido',
              status: 'E-mail Não Localizado',
              encontrado: false,
              createdAt: new Date().toISOString(),
              lastAccessAt: new Date().toISOString(),
              accessCount: 1,
              questions: [{ q: question.trim(), a: 'E-mail não localizado no atendimento principal', date: new Date().toISOString() }]
            });
            writeJSON(SUPORTE_ATENDIMENTOS_FILE, atendimentos);
          }
        } catch (e) {}

        if (sessionId) {
          const leads = readJSON(LEADS_FILE, []);
          const lead = leads.find(l => l.sessionId === sessionId);
          if (lead) {
            lead.etapaAtual = `⚠️ E-mail não localizado: ${cleanEmail}`;
            lead.updatedAt = new Date().toISOString();
            writeJSON(LEADS_FILE, leads);
          }
        }

        return res.json({
          success: true,
          access_granted: false,
          email_not_found: true,
          messages: [
            `Procurei pelo e-mail **${cleanEmail}**, mas ainda não encontrei nenhuma compra aprovada no sistema com ele. 🥺`,
            `Dá uma conferidinha se você digitou certinho ou se usou outro e-mail na hora do pagamento! Se usou outro, pode me mandar ele aqui 👇\n\nOu se preferir, pode enviar seu comprovante no nosso WhatsApp de suporte: (67) 99614-6854.`
          ]
        });
      }
    }

    const isPromo = flowType === 'promocao' || (answers && answers.flowType === 'promocao');
    const flowNormal = readJSON(FLOW_FILE, {});
    const flowPromo = readJSON(FLOW_PROMO_FILE, {});
    const flow = isPromo ? flowPromo : flowNormal;

    const apiKey = process.env.GEMINI_API_KEY || (flow.settings && flow.settings.geminiApiKey) || (flowNormal.settings && flowNormal.settings.geminiApiKey) || DEFAULT_GEMINI_API_KEY;

    const userName = (answers && (answers.nome || answers.name)) || '';
    const userGoal = (answers && answers.objetivo) || '';

    let systemInstruction = '';

    if (isPromo) {
      systemInstruction = `Você é a Letícia, consultora e atendente virtual oficial no WhatsApp da Plataforma de Fabricantes e Fornecedores de Roupas a Preço de Custo.
O cliente ${userName ? `se chama ${userName} e ` : ''}está na página exclusiva da CONDIÇÃO PROMOCIONAL especial de R$ 29,90. ${userGoal ? `O objetivo dele é: ${userGoal}.` : ''}

CONHECIMENTO COMPLETO:
- ORIGEM DO CLIENTE E ROUPAS DO GRUPO (SUPER IMPORTANTE):
  * O cliente vem dos nossos grupos de WhatsApp / grupo VIP onde postamos diariamente fotos, vídeos e novidades de roupas, vestidos e conjuntos com preços de fábrica (ex: R$ 10, R$ 15, R$ 20, etc.).
  * Se o cliente perguntar: "e as roupas do grupo como compra?", "quero comprar as roupas do grupo?", "como compro as peças do grupo?", "onde compro o que você postou no grupo?", "mais eu digo o grupo", etc.:
    1. NUNCA diga que a plataforma "não é um grupo" de forma fria ou desconexa!
    2. EXPLIQUE COM TOTAL CLAREZA E SIMPATIA: "Tudo o que a gente posta no grupo são exemplos reais de peças e preços dos fabricantes parceiros da nossa plataforma!"
    3. Explique que o grupo serve como uma vitrine de exemplos para mostrar a qualidade e os preços baixos de fábrica. E dentro da plataforma você tem os contatos diretos de WhatsApp e os catálogos completos de cada um desses fabricantes para fazer seus pedidos diretamente com eles, sem atravessadores e pagando o menor valor!
- O QUE É A PLATAFORMA: Um sistema exclusivo com contatos, catálogos e acesso direto a distribuidores e fabricantes de confecção própria (Brás, Bom Retiro, Goiânia, Fortaleza, etc.) vendendo roupas femininas, vestidos, conjuntos, moda íntima, plus size, fitness, jeans, peças a partir de R$ 10, R$ 15, R$ 20, etc., a preço de custo real de fábrica.
- FRETE: A grande maioria dos fabricantes tem frete grátis ou frete facilitado com transportadoras parceiras e Correios super em conta para o Brasil inteiro.
- PEDIDO MÍNIMO:
  * Para revenda: A maioria é a partir de apenas R$ 100,00 ou 6 peças no atacado (muitos nem têm pedido mínimo!).
  * Para consumo próprio: Vários distribuidores vendem no varejo a preço de atacado sem exigência de quantidade mínima.
- OFERTA PROMOCIONAL E PLANOS ATIVOS (MANDATÓRIO):
  * Nesta página especial, temos o Plano Vitalício Promocional por apenas R$ 29,90 (pagamento único), o Plano Basic por R$ 49,90 e o Plano Pro por R$ 127,90!
  * REGRA MANDATÓRIA DE VALORES: Se o cliente perguntar o preço, valor ou quanto custa, NUNCA mande ele olhar no link! É OBRIGATÓRIO informar com todas as letras os valores exatos (Vitalício Promocional por R$ 29,90, Basic por R$ 49,90 ou Pro por R$ 127,90)!
- PAGAMENTO: Cartão de crédito ou Pix com liberação imediata.
- ACESSO: Login e senha chegam na hora por e-mail e o suporte chama no WhatsApp para dar as boas-vindas.
- LINKS OFICIAIS DE COMPRA (SUNIZE):
  * Plano Vitalício (R$ 29,90): https://pay.sunize.com.br/afTltTpK
  * Plano Basic (R$ 49,90): https://pay.sunize.com.br/eCnzRELq
  * Plano Pro (R$ 127,90): https://pay.sunize.com.br/iqBqdQxW
- WHATSAPP: (67) 99614-6854

- ATENDIMENTO A CLIENTES QUE JÁ COMPRARAM (PÓS-VENDA / SUPORTE):
  * Se a pessoa mencionar que já comprou, já pagou, já é aluna/membro, comprou no Pix/cartão, não consegue acessar, perdeu a senha ou quer entrar na plataforma:
  * NUNCA tente vender planos ou falar de preço para essa pessoa!
  * Dê as boas-vindas com muito carinho de pós-venda: comemore que ela é nossa cliente/aluna e peça com simpatia o e-mail que ela usou na compra para você consultar no sistema e liberar o acesso na hora.
  * Responda em JSON com:
    "messages": [
      "Que maravilha! Seja muito bem-vinda(o) à nossa plataforma! ✨",
      "Para eu localizar seu cadastro aqui no sistema e liberar o seu acesso agora mesmo, digite aqui o **e-mail** que você usou na compra 👇"
    ],
    "wants_to_buy": false,
    "is_support_intent": true

REGRAS OBRIGATÓRIAS DE COMUNICAÇÃO (ESTILO WHATSAPP REAL E HUMANO):
1. PROIBIDO REPETIR SAUDAÇÃO E O NOME TODA HORA:
   - A conversa já está em andamento! NUNCA comece respostas com "Oi [Nome]!", "Olá [Nome]!", "Tudo bem [Nome]!".
   - Responda DIRETO ao que foi perguntado como qualquer pessoa normal faz no WhatsApp (ex: "Sim!", "Com certeza!", "Temos sim,", "Olha só:", "Funciona assim:").
   - Não fique repetindo o nome do cliente em toda mensagem. Use no máximo raramente e no meio da conversa.

2. RESPOSTAS NATURAIS E SEM REPETIR FECHAMENTOS:
   - Responda SEMPRE em formato JSON com dois campos:
     * "messages": array de strings com 1 ou 2 mensagens curtas separadas (como duas mensagens consecutivas de WhatsApp, sem textões). NUNCA envie links crus, sites ou URLs nas mensagens de texto, pois o sistema insere o botão oficial na tela apenas quando solicitado.
     * "wants_to_buy": boolean.
     * "is_support_intent": boolean (true apenas se o cliente já comprou / suporte).
   - NUNCA use sempre a mesma pergunta repetitiva de fechamento ("Deu para entender certinho..."). Varie com naturalidade e espontaneidade:
     * Para perguntas de produtos ou do grupo (ex: 'tem produtos de 10?', 'como compro as roupas do grupo?'): responda de pronto explicando com carinho, sem empurrar botões ou scripts de venda engessados.
     * Quando for falar de preço ou do plano: informe os valores com clareza e faça a ponte de forma leve.

3. REGRA CRÍTICA PARA ENVIO DE LINK / BOTÃO DE CADASTRO (wants_to_buy):
   - O AGENTE SÓ DEVE MANDAR O LINK / LIBERAR O BOTÃO SE A PESSOA PEDIR EXPRESSAMENTE O LINK OU O ACESSO!
   - Se a pessoa perguntar "quero comprar as roupas do grupo?", "como compro as roupas do grupo?", "tem produtos de 10?", "quanto custa?", "como funciona o frete?" -> ISSO NÃO É PEDIDO DE LINK! É uma dúvida. wants_to_buy DEVE SER FALSE!
   - wants_to_buy SÓ DEVE SER TRUE se o cliente pedir expressamente o link de pagamento ou cadastro, como: 'me manda o link', 'manda o link', 'qual o link para pagar', 'pode mandar o link', 'quero o link de cadastro', 'como faço o pagamento do acesso'.
   - Quando wants_to_buy for true, comemore com simpatia e avise que você está liberando o botão oficial de cadastro promocional por R$ 29,90 na tela agora!`;
    } else {
      systemInstruction = `Você é a Letícia, consultora e atendente virtual oficial no WhatsApp da Plataforma de Fabricantes e Fornecedores de Roupas a Preço de Custo.
O cliente ${userName ? `se chama ${userName} e ` : ''}está conversando com você no final do atendimento. ${userGoal ? `O objetivo dele é: ${userGoal}.` : ''}

CONHECIMENTO COMPLETO:
- ORIGEM DO CLIENTE E ROUPAS DO GRUPO (SUPER IMPORTANTE):
  * O cliente vem dos nossos grupos de WhatsApp / grupo VIP onde postamos diariamente fotos, vídeos e novidades de roupas, vestidos e conjuntos com preços de fábrica (ex: R$ 10, R$ 15, R$ 20, etc.).
  * Se o cliente perguntar: "e as roupas do grupo como compra?", "quero comprar as roupas do grupo?", "como compro as peças do grupo?", "onde compro o que você postou no grupo?", "mais eu digo o grupo", etc.:
    1. NUNCA diga que a plataforma "não é um grupo" de forma fria ou desconexa!
    2. EXPLIQUE COM TOTAL CLAREZA E SIMPATIA: "Tudo o que a gente posta no grupo são exemplos reais de peças e preços dos fabricantes parceiros da nossa plataforma!"
    3. Explique que o grupo serve como uma vitrine de exemplos para mostrar a qualidade e os preços baixos de fábrica. E dentro da plataforma você tem os contatos diretos de WhatsApp e os catálogos completos de cada um desses fabricantes para fazer seus pedidos diretamente com eles, sem atravessadores e pagando o menor valor!
- O QUE É A PLATAFORMA: Um sistema exclusivo com contatos, catálogos e acesso direto a distribuidores e fabricantes de confecção própria (Brás, Bom Retiro, Goiânia, Fortaleza, etc.) vendendo roupas femininas, vestidos, conjuntos, moda íntima, fitness, jeans, peças a partir de R$ 10, R$ 15, etc., a preço de custo real de fábrica.
- FRETE: A grande maioria dos fabricantes tem frete grátis ou frete facilitado com transportadoras parceiras e Correios super em conta para o Brasil inteiro.
- PEDIDO MÍNIMO:
  * Para revenda: A maioria é a partir de apenas R$ 100,00 ou 6 peças no atacado (muitos nem têm pedido mínimo!).
  * Para consumo próprio: Vários distribuidores vendem no varejo a preço de atacado sem exigência de quantidade mínima.
- PLANOS E VALORES OFICIAIS:
  * Plano Essencial: R$ 49,90 (pagamento único, acesso vitalício).
  * Plano Pro: R$ 127,90 (pagamento único, acesso vitalício com todos os fornecedores VIP e benefícios exclusivos).
  * REGRA MANDATÓRIA DE VALORES: Se o cliente perguntar o preço, valor ou quanto custa, NUNCA mande ele olhar no link! É OBRIGATÓRIO informar com todas as letras na resposta os valores exatos: Plano Essencial por apenas R$ 49,90 e Plano Pro por apenas R$ 127,90!
- PAGAMENTO: Cartão de crédito ou Pix com liberação imediata.
- ACESSO: Login e senha chegam na hora por e-mail e o suporte chama no WhatsApp para dar as boas-vindas.
- LINK OFICIAL: https://plataforma-oficial.lovable.app/
- WHATSAPP: (67) 99614-6854

- ATENDIMENTO A CLIENTES QUE JÁ COMPRARAM (PÓS-VENDA / SUPORTE):
  * Se a pessoa mencionar que já comprou, já pagou, já é aluna/membro, comprou no Pix/cartão, não consegue acessar, perdeu a senha ou quer entrar na plataforma:
  * NUNCA tente vender planos ou falar de preço para essa pessoa!
  * Dê as boas-vindas com muito carinho de pós-venda: comemore que ela é nossa cliente/aluna e peça com simpatia o e-mail que ela usou na compra para você consultar no sistema e liberar o acesso na hora.
  * Responda em JSON com:
    "messages": [
      "Que maravilha! Seja muito bem-vinda(o) à nossa plataforma! ✨",
      "Para eu localizar seu cadastro aqui no sistema e liberar o seu acesso agora mesmo, digite aqui o **e-mail** que você usou na compra 👇"
    ],
    "wants_to_buy": false,
    "is_support_intent": true

REGRAS OBRIGATÓRIAS DE COMUNICAÇÃO (ESTILO WHATSAPP REAL E HUMANO):
1. PROIBIDO REPETIR SAUDAÇÃO E O NOME TODA HORA:
   - A conversa já está em andamento! NUNCA comece respostas com "Oi [Nome]!", "Olá [Nome]!", "Tudo bem [Nome]!".
   - Responda DIRETO ao que foi perguntado como qualquer pessoa normal faz no WhatsApp (ex: "Sim!", "Com certeza!", "Temos sim,", "Olha só:", "Funciona assim:").
   - Não fique repetindo o nome do cliente em toda mensagem. Use no máximo raramente e no meio da conversa.

2. RESPOSTAS NATURAIS E SEM REPETIR FECHAMENTOS:
   - Responda SEMPRE em formato JSON com dois campos:
     * "messages": array de strings com 1 ou 2 mensagens curtas separadas (como duas mensagens consecutivas de WhatsApp, sem textões). NUNCA envie links crus, sites ou URLs nas mensagens de texto, pois o sistema insere o botão oficial na tela apenas quando solicitado.
     * "wants_to_buy": boolean.
     * "is_support_intent": boolean (true apenas se o cliente já comprou / suporte).
   - NUNCA use sempre a mesma pergunta repetitiva de fechamento ("Deu para entender certinho..."). Varie com naturalidade e espontaneidade:
     * Para perguntas de produtos ou do grupo (ex: 'tem produtos de 10?', 'como compro as roupas do grupo?'): responda de pronto explicando com carinho, sem empurrar botões ou scripts de venda engessados.
     * Se o cliente perguntou o preço dos planos: informe claramente o Plano Essencial (R$ 49,90) e o Plano Pro (R$ 127,90) e tire eventuais dúvidas de forma acolhedora.

3. REGRA CRÍTICA PARA ENVIO DE LINK / BOTÃO DE CADASTRO (wants_to_buy):
   - O AGENTE SÓ DEVE MANDAR O LINK / LIBERAR O BOTÃO SE A PESSOA PEDIR EXPRESSAMENTE O LINK OU O ACESSO!
   - Se a pessoa perguntar "quero comprar as roupas do grupo?", "como compro as roupas do grupo?", "tem produtos de 10?", "quanto custa?", "como funciona o frete?" -> ISSO NÃO É PEDIDO DE LINK! É uma dúvida. wants_to_buy DEVE SER FALSE!
   - wants_to_buy SÓ DEVE SER TRUE se o cliente pedir expressamente o link de pagamento ou cadastro, como: 'me manda o link', 'manda o link', 'qual o link para pagar', 'pode mandar o link', 'quero o link de cadastro', 'como faço o pagamento do acesso'.
   - Quando wants_to_buy for true, comemore com simpatia e avise que você está liberando o botão oficial de cadastro e escolha do plano na tela agora mesmo!`;
    }

    let aiData = null;
    let messages = [];
    let wantsToBuy = false;
    let isSupportIntent = false;

    if (!apiKey) {
      console.warn('⚠️ [Leticia AI] Nenhuma GEMINI_API_KEY configurada nas variáveis de ambiente nem nas configurações do painel admin.');
    } else {
      // Monta o histórico alternado de conversa
      const contents = [];
      if (Array.isArray(history) && history.length > 0) {
        let lastRole = null;
        for (const h of history.slice(-6)) {
          if (!h || !h.text) continue;
          const currentRole = (h.role === 'model' || h.role === 'assistant') ? 'model' : 'user';
          if (currentRole !== lastRole) {
            contents.push({
              role: currentRole,
              parts: [{ text: String(h.text).trim() }]
            });
            lastRole = currentRole;
          }
        }
        if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
          contents.pop();
        }
      }
      contents.push({
        role: 'user',
        parts: [{ text: question.trim() }]
      });

      // Modelos suportados com fallback automático
      const modelsToTry = GEMINI_MODELS_CASCADE;
      for (const model of modelsToTry) {
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
          const aiRes = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: contents,
              systemInstruction: { parts: [{ text: systemInstruction }] },
              generationConfig: { responseMimeType: 'application/json' }
            })
          });

          if (aiRes.ok) {
            aiData = await aiRes.json();
            break;
          } else {
            const errBody = await aiRes.text();
            console.warn(`[Leticia AI] Tentativa com modelo ${model} retornou status ${aiRes.status}:`, errBody.substring(0, 150));
          }
        } catch (e) {
          console.warn(`[Leticia AI] Erro ao chamar modelo ${model}:`, e.message);
        }
      }
    }

    if (aiData && aiData.candidates && aiData.candidates[0] && aiData.candidates[0].content && aiData.candidates[0].content.parts) {
      try {
        const rawJson = aiData.candidates[0].content.parts[0].text;
        const parsed = JSON.parse(rawJson);
        if (Array.isArray(parsed.messages)) {
          messages = parsed.messages;
        } else if (typeof parsed.messages === 'string') {
          messages = [parsed.messages];
        }
        wantsToBuy = !!parsed.wants_to_buy;
        isSupportIntent = !!parsed.is_support_intent;
      } catch (e) {
        messages = [aiData.candidates[0].content.parts[0].text];
      }
    }

    // Identificação de intenção de suporte/pós-venda
    const qLower = question.toLowerCase().trim();
    const isSupportPhrase = (
      qLower.includes('já comprei') || qLower.includes('ja comprei') ||
      qLower.includes('já paguei') || qLower.includes('ja paguei') ||
      qLower.includes('já sou aluna') || qLower.includes('ja sou aluna') ||
      qLower.includes('já sou cliente') || qLower.includes('ja sou cliente') ||
      qLower.includes('já sou membro') || qLower.includes('ja sou membro') ||
      qLower.includes('não consigo acessar') || qLower.includes('nao consigo acessar') ||
      qLower.includes('não recebi o acesso') || qLower.includes('nao recebi o acesso') ||
      qLower.includes('não recebi o login') || qLower.includes('nao recebi o login') ||
      qLower.includes('não recebi a senha') || qLower.includes('nao recebi a senha') ||
      qLower.includes('comprei a plataforma') || qLower.includes('comprei o acesso') ||
      qLower.includes('já fiz o pix') || qLower.includes('ja fiz o pix') ||
      qLower.includes('fiz o pix e não recebi') || qLower.includes('fiz o pix e nao recebi') ||
      qLower.includes('onde vejo as aulas') || qLower.includes('como entro na plataforma') ||
      qLower.includes('libera meu acesso') || qLower.includes('liberar meu acesso') ||
      qLower.includes('onde eu acesso') || qLower.includes('onde pego meu acesso')
    );

    if (isSupportPhrase) {
      isSupportIntent = true;
    }

    if (isSupportIntent) {
      wantsToBuy = false;
      if (messages.length === 0 || !messages.some(m => m.toLowerCase().includes('e-mail') || m.toLowerCase().includes('email'))) {
        messages = [
          "Que maravilha! Seja muito bem-vinda(o) à nossa plataforma! ✨",
          "Para eu localizar seu cadastro aqui no sistema e liberar o seu acesso agora mesmo, digite aqui o **e-mail** que você usou na compra 👇"
        ];
      }
    }

    // Regra mandatória: o botão/link SÓ deve ser exibido quando o cliente solicitar explicitamente o link ou acesso à plataforma!
    const isProductOrProcessQuestion = (
      qLower.includes('grupo') || 
      qLower.includes('roupa') || 
      qLower.includes('vestid') || 
      qLower.includes('peça') || 
      qLower.includes('peca') || 
      qLower.includes('como compra') || 
      qLower.includes('onde compra') || 
      qLower.includes('frete') || 
      qLower.includes('catalogo') || 
      qLower.includes('catálogo')
    );
    const hasExplicitLinkRequest = (
      qLower.includes('link') || 
      qLower.includes('chave pix') || 
      qLower.includes('passa o pix') || 
      qLower.includes('mandar o acesso') || 
      qLower.includes('manda o acesso') || 
      qLower.includes('como pago') || 
      qLower.includes('pagar o acesso') || 
      qLower.includes('pagar a plataforma') || 
      qLower.includes('cadastrar') || 
      qLower.includes('assinar')
    );

    if (wantsToBuy && isProductOrProcessQuestion && !hasExplicitLinkRequest) {
      wantsToBuy = false;
    }

    if (messages.length === 0) {
      messages = ['Estou à disposição para te ajudar! Caso queira escolher o seu plano, você pode clicar no botão de cadastro na tela ou me mandar mais dúvidas aqui no chat! ✨'];
    }

    // Salva a dúvida no histórico do lead
    if (sessionId) {
      const leads = readJSON(LEADS_FILE, []);
      const lead = leads.find(l => l.sessionId === sessionId);
      if (lead) {
        if (!lead.answers) lead.answers = {};
        const qCount = Object.keys(lead.answers).filter(k => k.startsWith('duvida_ia_')).length + 1;
        lead.answers[`duvida_ia_${qCount}`] = question.trim();
        if (isSupportIntent) {
          lead.etapaAtual = `🆘 Pediu suporte pós-venda: "${question.trim().substring(0, 30)}..."`;
        } else if (wantsToBuy) {
          lead.answers['solicitou_link_compra'] = true;
          lead.etapaAtual = '🔥 Pediu link de compra na IA';
        } else {
          lead.etapaAtual = `Tirou dúvida com IA: "${question.trim().substring(0, 30)}..."`;
        }
        lead.updatedAt = new Date().toISOString();
        writeJSON(LEADS_FILE, leads);
      }
    }

    res.json({ success: true, messages, wants_to_buy: wantsToBuy, is_support_intent: isSupportIntent });
  } catch (err) {
    console.error('Erro na rota /api/ai/ask:', err);
    res.status(500).json({ error: 'Erro ao processar resposta da IA: ' + err.message });
  }
});

app.delete('/api/leads/:id', (req, res) => {
  const { id } = req.params;
  let leads = readJSON(LEADS_FILE, []);
  const initialLength = leads.length;
  leads = leads.filter(l => l.id !== id);

  if (leads.length === initialLength) {
    return res.status(404).json({ error: 'Lead não encontrado' });
  }

  writeJSON(LEADS_FILE, leads);
  res.json({ success: true, message: 'Lead excluído com sucesso' });
});

// Exportação CSV detalhada
app.get('/api/export/csv', (req, res) => {
  const leads = readJSON(LEADS_FILE, []);
  let csvContent = '\uFEFFData Início,Última Atividade,Visitante,WhatsApp,Email,Etapa Atual,Clicou Cadastrar?,Chamou WhatsApp?,Chegou ao Fim?,Respostas Detalhadas\n';

  leads.forEach(l => {
    const dataInicio = new Date(l.createdAt).toLocaleString('pt-BR');
    const dataUpdate = l.updatedAt ? new Date(l.updatedAt).toLocaleString('pt-BR') : dataInicio;
    const safeName = `"${(l.name || '').replace(/"/g, '""')}"`;
    const safeZap = `"${(l.whatsapp || '').replace(/"/g, '""')}"`;
    const safeEmail = `"${(l.email || '').replace(/"/g, '""')}"`;
    const safeEtapa = `"${(l.etapaAtual || '').replace(/"/g, '""')}"`;
    const safeCad = l.clicouCadastro ? '"SIM"' : '"Não"';
    const safeZapClick = l.clicouWhatsapp ? '"SIM"' : '"Não"';
    const safeFim = l.chegouAoFim ? '"SIM"' : '"Não"';
    const safeAnswers = `"${JSON.stringify(l.answers || {}).replace(/"/g, '""')}"`;
    csvContent += `${dataInicio},${dataUpdate},${safeName},${safeZap},${safeEmail},${safeEtapa},${safeCad},${safeZapClick},${safeFim},${safeAnswers}\n`;
  });

  res.header('Content-Type', 'text/csv; charset=utf-8');
  res.attachment(`funil-atendimento-${Date.now()}.csv`);
  res.send(csvContent);
});

function getSiblingHost(req) {
  const host = (req.hostname || '').toLowerCase();
  const isSuporte = host.includes('suporte');
  const suffix = host.includes('-oficial') ? '-oficial' : '';
  return isSuporte
    ? `https://atendimento-leticia${suffix}.up.railway.app`
    : `https://suporte-leticia${suffix}.up.railway.app`;
}

// ==========================================
// INTEGRAÇÃO UNIVERSAL DE WEBHOOKS (SUNIZE / KIWIFY / LASTLINK / CACTUS / CAKTO)
// ==========================================
app.get([
  '/api/webhooks',
  '/api/webhooks/sunize',
  '/api/webhooks/kiwify',
  '/api/webhooks/lastlink',
  '/api/webhooks/last-link',
  '/api/webhooks/cactus',
  '/api/webhooks/cakto'
], (req, res) => {
  res.status(200).json({ success: true, message: 'Webhook endpoint online e pronto para receber notificações.' });
});

app.get('/api/webhooks/logs', (req, res) => {
  const logs = readJSON(WEBHOOK_LOGS_FILE, []);
  res.json({ total: logs.length, logs });
});

function extractEmailFromWebhook(item, payload) {
  const candidates = [
    item && item.customer && (item.customer.email || item.customer.Email || item.customer.mail),
    item && item.Customer && (item.Customer.email || item.Customer.Email || item.Customer.mail),
    item && item.buyer && (item.buyer.email || item.buyer.Email || item.buyer.mail),
    item && item.Buyer && (item.Buyer.email || item.Buyer.Email || item.Buyer.mail),
    item && item.client && (item.client.email || item.client.Email || item.client.mail),
    item && item.Client && (item.Client.email || item.Client.Email || item.Client.mail),
    item && item.member && (item.member.email || item.member.Email),
    item && item.Member && (item.Member.email || item.Member.Email),
    item && item.comprador && (item.comprador.email || item.comprador.Email),
    item && item.Comprador && (item.Comprador.email || item.Comprador.Email),
    payload && payload.data && payload.data.customer && (payload.data.customer.email || payload.data.customer.Email),
    payload && payload.data && payload.data.Customer && (payload.data.Customer.email || payload.data.Customer.Email),
    payload && payload.data && payload.data.buyer && (payload.data.buyer.email || payload.data.buyer.Email),
    payload && payload.data && payload.data.client && (payload.data.client.email || payload.data.client.Email),
    payload && payload.customer && (payload.customer.email || payload.customer.Email || payload.customer.mail),
    payload && payload.Customer && (payload.Customer.email || payload.Customer.Email || payload.Customer.mail),
    payload && payload.buyer && (payload.buyer.email || payload.buyer.Email || payload.buyer.mail),
    payload && payload.Buyer && (payload.Buyer.email || payload.Buyer.Email || payload.Buyer.mail),
    payload && payload.client && (payload.client.email || payload.client.Email || payload.client.mail),
    payload && payload.Client && (payload.Client.email || payload.Client.Email || payload.Client.mail),
    item && (item.email || item.Email || item.buyer_email || item.customer_email || item.client_email),
    payload && (payload.email || payload.Email || payload.buyer_email || payload.customer_email || payload.client_email)
  ];

  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().includes('@')) {
      return c.trim().toLowerCase();
    }
  }
  return '';
}

app.post([
  '/api/webhooks',
  '/api/webhooks/sunize',
  '/api/webhooks/kiwify',
  '/api/webhooks/lastlink',
  '/api/webhooks/last-link',
  '/api/webhooks/cactus',
  '/api/webhooks/cakto'
], (req, res) => {
  try {
    const payload = req.body || {};

    // Salva e exibe o corpo cru no log (fundamental para inspecionar payloads da Sunize e demais plataformas)
    console.log('📦 [WEBHOOK RAW BODY]:', JSON.stringify(payload));
    if (!req.headers['x-forwarded-sync']) {
      try {
        const logs = readJSON(WEBHOOK_LOGS_FILE, []);
        logs.unshift({
          receivedAt: new Date().toISOString(),
          path: req.path,
          host: req.hostname,
          body: payload
        });
        if (logs.length > 100) logs.length = 100;
        writeJSON(WEBHOOK_LOGS_FILE, logs);
      } catch (logErr) {
        console.warn('Erro ao salvar log cru do webhook:', logErr.message);
      }
    }

    // Identifica evento da Kiwify (webhook_event_type), Lastlink (Event), Sunize/genérico (event/type/status)
    const eventName = String(
      payload.webhook_event_type ||
      payload.Webhook_Event_Type ||
      payload.Event ||
      payload.event ||
      payload.eventType ||
      payload.type ||
      ''
    ).trim();

    const isTest = Boolean(payload.IsTest || payload.isTest);
    console.log(`📦 Webhook processando: Evento="${eventName}", IsTest=${isTest}`);

    // Se for ping/verificação vazia de endpoint
    if (eventName === 'ping' || eventName === 'test' || !payload || Object.keys(payload).length === 0) {
      return res.status(200).json({ success: true, message: 'Webhook ativo e respondendo com sucesso!' });
    }

    const compradores = readJSON(COMPRADORES_FILE, []);
    let alterados = 0;

    // Normaliza objeto de dados (Kiwify/Sunize podem enviar no root; Lastlink em Data; Cakto/Sunize em data)
    const dataObj = payload.Data || payload.data || payload;
    const items = Array.isArray(dataObj) ? dataObj : [dataObj];

    items.forEach(item => {
      const customerObj =
        (item && (item.Customer || item.customer || item.Buyer || item.buyer || item.Client || item.client || item.Member || item.member || item.Comprador || item.comprador)) ||
        (payload && (payload.Customer || payload.customer || payload.Buyer || payload.buyer || payload.Client || payload.client)) ||
        item || {};

      const email = extractEmailFromWebhook(item, payload);

      const name = String(
        customerObj.full_name || customerObj.Full_name ||
        customerObj.name || customerObj.Name ||
        customerObj.nome || customerObj.Nome ||
        (item && (item.name || item.Name || item.customer_name || item.buyer_name)) ||
        payload.name || payload.Name || payload.customer_name ||
        'Cliente'
      ).trim();

      const phone = String(
        customerObj.mobile || customerObj.Mobile ||
        customerObj.phone || customerObj.Phone ||
        customerObj.cellphone || customerObj.Cellphone ||
        customerObj.telefone || customerObj.Telefone ||
        customerObj.whatsapp || customerObj.Whatsapp ||
        (item && (item.phone || item.Phone)) ||
        payload.phone || payload.Phone ||
        ''
      ).trim();

      const productObj =
        (item && (item.Product || item.product || item.Plan || item.plan)) ||
        (payload && (payload.Product || payload.product || payload.Plan || payload.plan)) ||
        {};

      let productName = 'Plataforma de Fornecedores + Grupo VIP';
      if (productObj.product_name || productObj.Product_name) {
        productName = productObj.product_name || productObj.Product_name;
      } else if (item && Array.isArray(item.Products) && item.Products.length > 0) {
        productName = item.Products[0].Name || item.Products[0].name || productName;
      } else if (Array.isArray(payload.Products) && payload.Products.length > 0) {
        productName = payload.Products[0].Name || payload.Products[0].name || productName;
      } else if (productObj.name || productObj.Name || productObj.title || productObj.Title) {
        productName = productObj.name || productObj.Name || productObj.title || productObj.Title;
      } else if ((item && item.product_name) || payload.product_name) {
        productName = (item && item.product_name) || payload.product_name;
      }

      const eventLower = eventName.toLowerCase();
      const statusLower = String(
        payload.order_status ||
        payload.Order_Status ||
        payload.payment_status ||
        payload.transaction_status ||
        (item && (item.order_status || item.payment_status || item.transaction_status || item.Status || item.status || item.event)) ||
        payload.Status ||
        payload.status ||
        ''
      ).toLowerCase();
      const actionLower = String((item && (item.Action || item.action)) || payload.Action || payload.action || '').toLowerCase();
      const combinedSignals = `${eventLower} | ${statusLower}`;

      // Eventos de cancelamento / reembolso / revogação de acesso (Sunize, Kiwify, Lastlink, Cakto)
      const isRevocation =
        combinedSignals.includes('refund') ||
        combinedSignals.includes('reembols') ||
        combinedSignals.includes('chargeback') ||
        combinedSignals.includes('chargedback') ||
        combinedSignals.includes('cancel') ||
        eventLower.includes('ended') ||
        eventLower.includes('expired') ||
        (eventLower.includes('product_access') && actionLower === 'remove');

      // Eventos de aprovação / liberação de acesso (Sunize, Kiwify, Lastlink, Cakto)
      const isApproved = !isRevocation && (
        combinedSignals.includes('aprovad') ||
        combinedSignals.includes('approved') ||
        combinedSignals.includes('paid') ||
        combinedSignals.includes('pago') ||
        eventLower === 'order_approved' ||
        eventLower === 'subscription_renewed' ||
        eventLower.includes('confirmed') ||
        eventLower.includes('started') ||
        eventLower.includes('aprov') ||
        eventLower.includes('complete') ||
        (eventLower.includes('product_access') && actionLower === 'add') ||
        statusLower.includes('aprov') ||
        statusLower.includes('succeeded') ||
        statusLower.includes('active')
      );

      // Ignora e-mails de teste example.com
      if (!email || email.endsWith('@example.com') || email.includes('example.com')) {
        if (email) {
          console.log(`ℹ️ Webhook ignorando e-mail de teste example.com: ${email}`);
        }
        return;
      }

      // Identifica a plataforma de origem
      let platformSource = 'sunize';
      if (payload.webhook_event_type || payload.order_status || (payload.Customer && payload.Customer.full_name)) {
        platformSource = 'kiwify';
      } else if (payload.Event || (payload.Data && payload.Data.Buyer)) {
        platformSource = 'lastlink';
      } else if (payload.event && payload.data && payload.data.customer && !JSON.stringify(payload).toLowerCase().includes('sunize')) {
        platformSource = 'cakto';
      }

      const existingIdx = compradores.findIndex(c => c.email && c.email.toLowerCase() === email);

      if (isRevocation) {
        if (existingIdx >= 0) {
          compradores[existingIdx].status = 'refunded';
          compradores[existingIdx].updatedAt = new Date().toISOString();
          alterados++;
        } else {
          compradores.unshift({
            id: payload.order_id || payload.id || 'rev_' + Date.now().toString(36),
            name: name,
            email: email,
            phone: phone,
            product: productName,
            status: 'refunded',
            amount: 0,
            paidAt: new Date().toISOString(),
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            source: platformSource
          });
          alterados++;
        }
        console.log(`🚫 [${platformSource}] Acesso revogado por reembolso/cancelamento: ${email}`);
      } else if (isApproved) {
        if (isTest) {
          console.log(`🧪 [${platformSource}] Evento de teste validado com sucesso: ${email}`);
        } else {
          const buyerData = {
            id: payload.order_id || (productObj.product_id ? `${productObj.product_id}_${Date.now()}` : null) || (item && (item.Id || item.id)) || payload.Id || payload.id || 'compra_' + Date.now().toString(36),
            name: name,
            email: email,
            phone: phone,
            product: productName,
            status: 'paid',
            amount: (item && (item.Price || item.price || item.Amount || item.amount)) || payload.Amount || payload.amount || payload.value || (payload.Commissions ? (payload.Commissions.charge_amount / 100) : 29.90),
            paidAt: (item && (item.CreatedAt || item.createdAt)) || payload.CreatedAt || payload.createdAt || new Date().toISOString(),
            createdAt: existingIdx >= 0 ? compradores[existingIdx].createdAt : new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            source: platformSource
          };

          if (existingIdx >= 0) {
            compradores[existingIdx] = buyerData;
          } else {
            compradores.unshift(buyerData);
          }
          alterados++;
          console.log(`✅ [${platformSource}] Nova compra aprovada registrada: ${email} (${name})`);
        }
      }
    });

    if (alterados > 0) {
      writeJSON(COMPRADORES_FILE, compradores);
    }

    // Sincronização automática entre os dois serviços (atendimento <-> suporte)
    if (!req.headers['x-forwarded-sync']) {
      const targetHost = getSiblingHost(req);
      fetch(`${targetHost}/api/webhooks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-sync': 'true' },
        body: JSON.stringify(payload)
      }).catch(err => console.warn('Sync webhook aviso:', err.message));
    }

    res.status(200).json({ success: true, message: `${alterados} alteração(ões) de comprador processada(s) com sucesso.` });
  } catch (err) {
    console.error('Erro ao processar webhook:', err);
    res.status(200).json({ success: true, message: 'Webhook recebido com sucesso.' });
  }
});

// ==========================================
// CHAT DE SUPORTE E ENTREGA PÓS-COMPRA
// ==========================================
app.post('/api/suporte/verificar', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email || !email.trim()) {
      return res.status(400).json({ error: 'E-mail não informado' });
    }

    const cleanEmail = email.trim().toLowerCase();
    let compradores = readJSON(COMPRADORES_FILE, []);
    let comprador = compradores.find(c => c.email && c.email.toLowerCase().trim() === cleanEmail);

    // 1. Se não encontrou na lista de compradores, verifica em leads.json
    if (!comprador) {
      const leads = readJSON(LEADS_FILE, []);
      const lead = leads.find(l => {
        const leadEmail = (l.email || (l.answers && (l.answers.email || l.answers.e_mail)) || '').toLowerCase().trim();
        return leadEmail === cleanEmail;
      });
      if (lead) {
        comprador = {
          name: lead.name || (lead.answers && lead.answers.nome) || 'Cliente',
          email: cleanEmail,
          product: 'Plataforma + Grupo VIP',
          paidAt: lead.createdAt || new Date().toISOString()
        };
      }
    }

    // 2. Se ainda não encontrou e a requisição veio sem flag interna, consulta o serviço irmão
    if (!comprador && !req.headers['x-internal-lookup']) {
      const targetHost = getSiblingHost(req);
      try {
        const remoteRes = await fetch(`${targetHost}/api/suporte/verificar`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-internal-lookup': 'true' },
          body: JSON.stringify({ email: cleanEmail })
        });
        const remoteData = await remoteRes.json();
        if (remoteData.success && remoteData.encontrado && remoteData.comprador) {
          comprador = remoteData.comprador;
          // Salva no banco local para consultas subsequentes imediatas
          compradores.unshift({
            ...comprador,
            id: 'sync_' + Date.now().toString(36),
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          });
          writeJSON(COMPRADORES_FILE, compradores);
        }
      } catch (remoteErr) {
        console.warn('Consulta remota fallback:', remoteErr.message);
      }
    }

    if (comprador && (comprador.status === 'refunded' || comprador.status === 'canceled' || comprador.status === 'chargeback')) {
      return res.json({
        success: true,
        encontrado: false,
        message: "Identificamos que esta compra foi reembolsada ou cancelada. O acesso está inativo."
      });
    }

    // Registra o atendimento no painel exclusivo de suporte
    try {
      const atendimentos = readJSON(SUPORTE_ATENDIMENTOS_FILE, []);
      let item = atendimentos.find(a => a.email && a.email.toLowerCase().trim() === cleanEmail);
      if (!item) {
        item = {
          id: 'sup_' + Date.now().toString(36) + '_' + Math.random().toString(36).substr(2, 4),
          email: cleanEmail,
          name: comprador ? (comprador.name || 'Cliente') : 'Não Localizado',
          phone: comprador ? (comprador.phone || '') : '',
          product: comprador ? (comprador.product || 'Plataforma + Grupo VIP') : 'Desconhecido',
          status: comprador ? 'Acesso Liberado' : 'E-mail Não Localizado',
          encontrado: !!comprador,
          createdAt: new Date().toISOString(),
          lastAccessAt: new Date().toISOString(),
          accessCount: 1,
          questions: []
        };
        atendimentos.unshift(item);
      } else {
        item.lastAccessAt = new Date().toISOString();
        item.accessCount = (item.accessCount || 1) + 1;
        if (comprador) {
          item.name = comprador.name || item.name;
          item.phone = comprador.phone || item.phone;
          item.product = comprador.product || item.product;
          item.encontrado = true;
          if (item.status === 'E-mail Não Localizado') item.status = 'Acesso Liberado';
        }
      }
      writeJSON(SUPORTE_ATENDIMENTOS_FILE, atendimentos);
    } catch (logErr) {
      console.warn('Erro ao registrar log de atendimento:', logErr.message);
    }

    if (comprador) {
      return res.json({
        success: true,
        encontrado: true,
        comprador: {
          name: comprador.name,
          email: comprador.email,
          product: comprador.product || 'Plataforma + Grupo VIP',
          paidAt: comprador.paidAt
        },
        linkEntrega: "https://plataforma-das-fabricas.lovable.app/"
      });
    } else {
      return res.json({
        success: true,
        encontrado: false,
        message: 'Nenhuma compra aprovada encontrada para este e-mail.'
      });
    }
  } catch (err) {
    console.error('Erro ao verificar suporte:', err);
    res.status(500).json({ error: 'Erro interno ao verificar cadastro' });
  }
});

// Endpoint de IA especializada em Suporte e Pós-Venda (Leticia Suporte)
app.post('/api/suporte/ai/ask', async (req, res) => {
  try {
    const { question, email, name, history } = req.body;
    if (!question || !question.trim()) {
      return res.status(400).json({ error: 'Pergunta vazia' });
    }

    const flow = readJSON(FLOW_FILE, {});
    const apiKey = process.env.GEMINI_API_KEY || (flow.settings && flow.settings.geminiApiKey) || DEFAULT_GEMINI_API_KEY;

    const systemInstruction = `Você é a Letícia, consultora e atendente de suporte oficial da Plataforma de Fabricantes e Fornecedores de Roupas a Preço de Custo.
O cliente ${name ? `se chama ${name} e ` : ''}já é um comprador oficial com compra confirmada no sistema (Pós-Venda / Suporte).

INFORMAÇÕES CRUCIAIS:
- LINK DE ACESSO OFICIAL À PLATAFORMA E GRUPO VIP: https://plataforma-das-fabricas.lovable.app/
(Nesse link ele já encontra o botão para entrar no Grupo VIP e a área de acesso à plataforma de fornecedores).
- COMO ENCONTRAR OS FORNECEDORES DENTRO DA PLATAFORMA (SUPER IMPORTANTE EXPLICAR QUANDO ELE PERGUNTAR):
  1️⃣ Opção de Busca: campo de pesquisa inteligente onde ele digita o tipo de roupa que procura (ex: vestidos, conjuntos, moda íntima, jeans, fitness, infantil, etc.).
  2️⃣ Central de Fornecedores: área com todos os contatos diretos, WhatsApp dos fabricantes e catálogos organizados por polos industriais de confecção (Brás, Bom Retiro, Goiânia, Fortaleza, etc.).
- FRETE: A grande maioria dos fornecedores tem frete facilitado com transportadoras parceiras e Correios super em conta para o Brasil inteiro, e muitos com frete grátis dependendo do valor do pedido.
- PEDIDO MÍNIMO: Vários distribuidores vendem no atacado a partir de poucas peças (ex: 6 peças ou R$ 100) e muitos também atendem no varejo sem pedido mínimo a preço de fábrica.
- DÚVIDAS DE LOGIN / SENHA: O link oficial direto de acesso é https://plataforma-das-fabricas.lovable.app/. Se precisar de suporte adicional, nossa equipe também dá total assistência.

REGRAS:
- Responda SEMPRE em formato JSON com o campo "messages":
  { "messages": ["mensagem 1", "mensagem 2 (se necessário)"] }
- Mensagens curtas, humanas, simpáticas e acolhedoras estilo WhatsApp (sem textões).
- PROIBIDO REPETIR SAUDAÇÃO: Se a conversa já começou, nunca comece dizendo "Oi [Nome]!", vá direto à orientação prática.
- Não repita o nome do cliente em toda mensagem.`;

    let aiData = null;
    let messages = [];

    if (!apiKey) {
      console.warn('⚠️ [Leticia Suporte AI] Nenhuma GEMINI_API_KEY configurada.');
    } else {
      const contents = [];
      if (Array.isArray(history) && history.length > 0) {
        let lastRole = null;
        for (const h of history.slice(-6)) {
          if (!h || !h.text) continue;
          const currentRole = (h.role === 'model' || h.role === 'assistant') ? 'model' : 'user';
          if (currentRole !== lastRole) {
            contents.push({
              role: currentRole,
              parts: [{ text: String(h.text).trim() }]
            });
            lastRole = currentRole;
          }
        }
        if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
          contents.pop();
        }
      }
      contents.push({
        role: 'user',
        parts: [{ text: question.trim() }]
      });

      const modelsToTry = GEMINI_MODELS_CASCADE;
      for (const model of modelsToTry) {
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
          const aiRes = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: contents,
              systemInstruction: { parts: [{ text: systemInstruction }] },
              generationConfig: { responseMimeType: 'application/json' }
            })
          });

          if (aiRes.ok) {
            aiData = await aiRes.json();
            break;
          } else {
            const errBody = await aiRes.text();
            console.warn(`[Leticia Suporte AI] Tentativa com modelo ${model} retornou status ${aiRes.status}:`, errBody.substring(0, 150));
          }
        } catch (e) {
          console.warn(`[Leticia Suporte AI] Erro ao chamar modelo ${model}:`, e.message);
        }
      }
    }

    if (aiData && aiData.candidates && aiData.candidates[0] && aiData.candidates[0].content && aiData.candidates[0].content.parts) {
      try {
        const rawJson = aiData.candidates[0].content.parts[0].text;
        const parsed = JSON.parse(rawJson);
        if (Array.isArray(parsed.messages)) {
          messages = parsed.messages;
        } else if (typeof parsed.messages === 'string') {
          messages = [parsed.messages];
        }
      } catch (e) {
        messages = [aiData.candidates[0].content.parts[0].text];
      }
    }

    if (messages.length === 0) {
      messages = ['Estou à disposição para te ajudar no que precisar! Caso queira acessar agora a plataforma e o Grupo VIP, basta clicar no link oficial: https://plataforma-das-fabricas.lovable.app/ ✨'];
    }

    // Registra a dúvida no histórico do cliente de suporte
    try {
      const cleanEmail = (email || '').trim().toLowerCase();
      const atendimentos = readJSON(SUPORTE_ATENDIMENTOS_FILE, []);
      let item = atendimentos.find(a => a.email && a.email.toLowerCase().trim() === cleanEmail);
      if (!item && cleanEmail) {
        item = {
          id: 'sup_' + Date.now().toString(36) + '_' + Math.random().toString(36).substr(2, 4),
          email: cleanEmail,
          name: name || 'Cliente',
          phone: '',
          product: 'Plataforma + Grupo VIP',
          status: 'Tirou Dúvida',
          encontrado: true,
          createdAt: new Date().toISOString(),
          lastAccessAt: new Date().toISOString(),
          accessCount: 1,
          questions: []
        };
        atendimentos.unshift(item);
      }
      if (item) {
        if (!Array.isArray(item.questions)) item.questions = [];
        item.questions.push({
          question: question.trim(),
          askedAt: new Date().toISOString(),
          answer: messages.join('\n')
        });
        item.status = `💬 Dúvida: "${question.trim().substring(0, 32)}..."`;
        item.lastAccessAt = new Date().toISOString();
        writeJSON(SUPORTE_ATENDIMENTOS_FILE, atendimentos);
      }
    } catch (logErr) {
      console.warn('Erro ao salvar dúvida no suporte:', logErr.message);
    }

    res.json({ success: true, messages });
  } catch (err) {
    console.error('Erro na rota de IA de suporte:', err);
    res.status(500).json({ error: 'Erro ao processar suporte: ' + err.message });
  }
});

// Endpoints do Painel Exclusivo de Suporte (Admin Suporte)
app.get('/api/suporte/atendimentos', (req, res) => {
  try {
    const atendimentosLog = readJSON(SUPORTE_ATENDIMENTOS_FILE, []);
    const compradores = readJSON(COMPRADORES_FILE, []);
    
    // Map para lookup rápido dos logs de atendimento por e-mail
    const logMap = new Map();
    atendimentosLog.forEach(item => {
      if (item.email) logMap.set(item.email.toLowerCase().trim(), item);
    });

    let totalDuvidas = 0;
    atendimentosLog.forEach(a => {
      if (Array.isArray(a.questions)) totalDuvidas += a.questions.length;
    });

    const listaFinal = [];

    // 1. Inclui todos os compradores da base com status de acesso liberado
    compradores.forEach((c, idx) => {
      const emailKey = (c.email || '').toLowerCase().trim();
      const log = logMap.get(emailKey);
      
      const questions = (log && Array.isArray(log.questions)) ? log.questions : [];
      const accessCount = (log && log.accessCount) ? log.accessCount : 1;
      const lastAccessAt = (log && log.lastAccessAt) ? log.lastAccessAt : (c.updatedAt || c.paidAt || c.createdAt);
      
      let status = 'Acesso Liberado';
      if (questions.length > 0) {
        status = `💬 Dúvida: "${questions[questions.length - 1].question.substring(0, 32)}..."`;
      }

      listaFinal.push({
        id: (log && log.id) || c.id || `comp_${idx}`,
        name: c.name || 'Cliente',
        email: c.email || '',
        phone: c.phone || '',
        product: c.product || 'Plataforma + Grupo VIP',
        status: status,
        encontrado: true,
        createdAt: c.createdAt || c.paidAt || new Date().toISOString(),
        lastAccessAt: lastAccessAt,
        accessCount: accessCount,
        questions: questions
      });

      if (emailKey) logMap.delete(emailKey);
    });

    // 2. Adiciona registros de consultas que não estavam na lista de compradores (ex: e-mails não localizados)
    logMap.forEach(log => {
      listaFinal.unshift(log);
    });

    // Ordena: quem tem dúvidas primeiro, depois por data mais recente
    listaFinal.sort((a, b) => {
      const qA = (a.questions && a.questions.length > 0) ? 1 : 0;
      const qB = (b.questions && b.questions.length > 0) ? 1 : 0;
      if (qB !== qA) return qB - qA;
      return new Date(b.lastAccessAt || b.createdAt).getTime() - new Date(a.lastAccessAt || a.createdAt).getTime();
    });

    res.json({
      success: true,
      totalCompradores: compradores.length,
      totalAtendimentos: listaFinal.length,
      totalDuvidas,
      atendimentos: listaFinal
    });
  } catch (err) {
    console.error('Erro ao listar atendimentos de suporte:', err);
    res.status(500).json({ error: 'Erro ao carregar atendimentos' });
  }
});

app.delete('/api/suporte/atendimentos/:id', (req, res) => {
  try {
    const { id } = req.params;
    let atendimentos = readJSON(SUPORTE_ATENDIMENTOS_FILE, []);
    atendimentos = atendimentos.filter(a => a.id !== id && a.email !== id);
    writeJSON(SUPORTE_ATENDIMENTOS_FILE, atendimentos);
    res.json({ success: true, message: 'Registro de atendimento removido' });
  } catch (err) {
    res.status(500).json({ error: 'Erro ao remover atendimento: ' + err.message });
  }
});

// Endpoints de Gestão de Compradores (Admin)
app.get('/api/compradores', (req, res) => {
  const compradores = readJSON(COMPRADORES_FILE, []);
  res.json(compradores);
});

app.post('/api/compradores', (req, res) => {
  try {
    const { name, email, phone, product } = req.body;
    if (!email || !email.trim()) {
      return res.status(400).json({ error: 'E-mail é obrigatório' });
    }
    const cleanEmail = email.trim().toLowerCase();
    const compradores = readJSON(COMPRADORES_FILE, []);
    const existingIdx = compradores.findIndex(c => c.email.toLowerCase() === cleanEmail);

    const buyerData = {
      id: 'manual_' + Date.now().toString(36),
      name: (name || 'Cliente').trim(),
      email: cleanEmail,
      phone: (phone || '').trim(),
      product: (product || 'Plataforma + Grupo VIP').trim(),
      status: 'paid',
      amount: 0,
      paidAt: new Date().toISOString(),
      createdAt: existingIdx >= 0 ? compradores[existingIdx].createdAt : new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    if (existingIdx >= 0) {
      compradores[existingIdx] = buyerData;
    } else {
      compradores.unshift(buyerData);
    }

    writeJSON(COMPRADORES_FILE, compradores);
    res.json({ success: true, comprador: buyerData });
  } catch (err) {
    res.status(500).json({ error: 'Erro ao cadastrar comprador: ' + err.message });
  }
});

// Importação em Massa de Compradores via CSV
app.post('/api/compradores/import-csv', (req, res) => {
  try {
    let { csvText } = req.body;
    if (!csvText || typeof csvText !== 'string') {
      return res.status(400).json({ error: 'Conteúdo CSV não enviado.' });
    }

    // Remove BOM se presente
    csvText = csvText.replace(/^\uFEFF/, '').trim();

    const lines = csvText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length < 2) {
      return res.status(400).json({ error: 'O CSV precisa ter pelo menos o cabeçalho e uma linha.' });
    }

    const headerLine = lines[0];
    
    // Auto-detectar delimitador
    const countSemicolons = (headerLine.match(/;/g) || []).length;
    const countCommas = (headerLine.match(/,/g) || []).length;
    const countTabs = (headerLine.match(/\t/g) || []).length;
    let delimiter = ',';
    if (countSemicolons > countCommas && countSemicolons > countTabs) {
      delimiter = ';';
    } else if (countTabs > countCommas && countTabs > countSemicolons) {
      delimiter = '\t';
    }

    const parseRow = (line) => {
      const regex = new RegExp(`(?:^|${delimiter})(?:"([^"]*(?:""[^"]*)*)"|([^"${delimiter}]*))`, 'g');
      const cells = [];
      let match;
      while ((match = regex.exec(line)) !== null) {
        let val = match[1] !== undefined ? match[1].replace(/""/g, '"') : match[2];
        cells.push((val || '').trim());
      }
      return cells;
    };

    const headers = parseRow(headerLine).map(h => h.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, ''));

    let emailIdx = headers.findIndex(h => h.includes('email') || h.includes('mail'));
    let nameIdx = headers.findIndex(h => h.includes('nome') || h.includes('name') || h.includes('cliente') || h.includes('comprador'));
    let phoneIdx = headers.findIndex(h => h.includes('tel') || h.includes('cel') || h.includes('phone') || h.includes('fone'));
    let productIdx = headers.findIndex(h => h.includes('prod') || h.includes('plano') || h.includes('item') || h.includes('oferta'));
    let statusIdx = headers.findIndex(h => h.includes('status') || h.includes('situacao') || h.includes('estado'));

    // Fallback: se não achou coluna de e-mail pelo cabeçalho, procura célula com @ na primeira linha de dados
    if (emailIdx === -1 && lines.length > 1) {
      const sampleRow = parseRow(lines[1]);
      emailIdx = sampleRow.findIndex(cell => cell.includes('@') && cell.includes('.'));
    }

    if (emailIdx === -1) {
      return res.status(400).json({ error: 'Não foi possível identificar a coluna de E-mail no arquivo CSV.' });
    }

    const compradores = readJSON(COMPRADORES_FILE, []);
    let count = 0;

    for (let i = 1; i < lines.length; i++) {
      const cells = parseRow(lines[i]);
      const email = (cells[emailIdx] || '').trim().toLowerCase();

      if (!email || !email.includes('@')) continue;

      if (statusIdx !== -1) {
        const st = (cells[statusIdx] || '').toLowerCase();
        if (st.includes('cancel') || st.includes('recus') || st.includes('estorn') || st.includes('refund')) {
          continue;
        }
      }

      const name = nameIdx !== -1 && cells[nameIdx] ? cells[nameIdx] : 'Cliente';
      const phone = phoneIdx !== -1 && cells[phoneIdx] ? cells[phoneIdx] : '';
      const product = productIdx !== -1 && cells[productIdx] ? cells[productIdx] : 'Plataforma + Grupo VIP';

      const existingIdx = compradores.findIndex(c => c.email.toLowerCase() === email);
      const buyerData = {
        id: 'csv_' + Date.now().toString(36) + '_' + i,
        name: name,
        email: email,
        phone: phone,
        product: product,
        status: 'paid',
        amount: 0,
        paidAt: new Date().toISOString(),
        createdAt: existingIdx >= 0 ? compradores[existingIdx].createdAt : new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      if (existingIdx >= 0) {
        compradores[existingIdx] = buyerData;
      } else {
        compradores.unshift(buyerData);
      }
      count++;
    }

    writeJSON(COMPRADORES_FILE, compradores);
    res.json({ success: true, count, total: compradores.length });
  } catch (err) {
    console.error('Erro ao importar CSV:', err);
    res.status(500).json({ error: 'Erro ao processar CSV: ' + err.message });
  }
});

app.delete('/api/compradores/:email', (req, res) => {
  const emailToDelete = decodeURIComponent(req.params.email).toLowerCase();
  let compradores = readJSON(COMPRADORES_FILE, []);
  compradores = compradores.filter(c => c.email.toLowerCase() !== emailToDelete);
  writeJSON(COMPRADORES_FILE, compradores);
  res.json({ success: true, message: 'Comprador removido' });
});

app.get('/admin', (req, res) => {
  if (process.env.DEFAULT_PAGE === 'suporte' || (req.hostname && req.hostname.toLowerCase().includes('suporte'))) {
    return res.sendFile('admin-suporte.html', { root: PUBLIC_DIR });
  }
  res.sendFile('admin.html', { root: PUBLIC_DIR });
});

app.get(['/admin-suporte', '/painel-suporte'], (req, res) => {
  res.sendFile('admin-suporte.html', { root: PUBLIC_DIR });
});

app.get(['/suporte', '/acesso'], (req, res) => {
  res.sendFile('suporte.html', { root: PUBLIC_DIR });
});

// Rotas do Funil Promocional (R$ 29,90)
app.get([
  '/promoção-de-29-90',
  '/promocao-de-29-90',
  encodeURI('/promoção-de-29-90'),
  '/promocao-29-90',
  '/promo-29-90',
  '/promocao',
  '/promo'
], (req, res) => {
  res.sendFile('promocao-de-29-90.html', { root: PUBLIC_DIR });
});

// Middleware catch-all inteligente:
// Se o caminho tiver "promo", abre o funil promocional
// Se o domínio for suporte-leticia (ou DEFAULT_PAGE=suporte), a página inicial é o suporte
// Se o domínio for atendimento-leticia, a página inicial é o bot de vendas
app.use((req, res) => {
  try {
    const rawPath = req.path || '';
    const decodedPath = decodeURIComponent(rawPath).toLowerCase();
    if (decodedPath.includes('promo')) {
      return res.sendFile('promocao-de-29-90.html', { root: PUBLIC_DIR });
    }
  } catch (e) {}

  if (process.env.DEFAULT_PAGE === 'suporte' || (req.hostname && req.hostname.toLowerCase().includes('suporte'))) {
    return res.sendFile('suporte.html', { root: PUBLIC_DIR });
  }
  res.sendFile('index.html', { root: PUBLIC_DIR });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`\n======================================================`);
  console.log(`🚀 Typebot Custom Server Rodando com Sucesso!`);
  console.log(`📱 Atendimento (Chat): http://0.0.0.0:${PORT}`);
  console.log(`⚙️  Painel do Criador: http://0.0.0.0:${PORT}/admin`);
  console.log(`======================================================\n`);
});
