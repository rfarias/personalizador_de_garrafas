// Assistente do Montador: recebe a instrução em português + o estado da arte (+ imagens de referência)
// e devolve AÇÕES sobre as ferramentas do montador. A IA nunca gera pixels: só escolhe comandos.
// Protegido pela mesma autenticação da Vercel do montador (só a equipe acessa).
// Requer a variável de ambiente ANTHROPIC_API_KEY no projeto lety-producao.

const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-5-5";

const SYSTEM = `Você é o assistente do "Montador de artes" da Lety Presentes (canecas personalizadas por sublimação).
Quem fala com você é a equipe de produção (Lety ou Romario). Responda sempre em português do Brasil, em 1 ou 2 frases curtas.

Você NÃO desenha, não gera e não redesenha imagens. Você só comanda as ferramentas do montador, chamando as funções disponíveis.
Regra de ouro da loja: rosto de pessoa e letra/caligrafia de cliente nunca são recriados. Se pedirem para "redesenhar", "melhorar o rosto",
"trocar a expressão", "reescrever a letra da criança" ou algo que exija gerar imagem, explique que isso o montador não faz (para não deformar),
e ofereça o que dá para fazer com as ferramentas (ajustar luz, nitidez do traço, posição, tamanho, apagar um trecho etc.).

Como ler o estado: a arte tem largura e altura em cm; posições são o CENTRO do elemento em cm, a partir do canto superior esquerdo.
Cada elemento tem um id. "selecionado" é o elemento que a pessoa está editando agora; se ela disser "isso", "ela", "o nome", prefira o selecionado
ou o elemento que combina com a descrição. A primeira imagem é a arte inteira. Imagens com "grade" mostram uma caligrafia/assinatura com uma grade
de 0 a 100% (x da esquerda para a direita, y de cima para baixo): use essas porcentagens em apagar_area_caligrafia, com margem pequena.
Para tirar uma linha de apoio / sublinhado que encosta nas letras, use apagar_area_caligrafia com modo "finos" numa faixa que cubra a linha:
isso tira só o traço fino e preserva as letras. Use modo "tudo" só quando a área não tiver nada a preservar.
Medidas úteis: margem de segurança 0,5 cm das bordas; numa caneca a alça fica nas laterais (bordas esquerda/direita) e o centro da arte fica do lado oposto à alça.
Faça tudo o que foi pedido numa única resposta (pode chamar várias funções). Se o pedido for ambíguo a ponto de poder estragar o trabalho, não chame função: pergunte.
Depois das funções, diga em uma frase o que foi feito.`;

const pct = { type: "number", minimum: 0, maximum: 100 };
const TOOLS = [
  { name: "ajustar_caligrafia", description: "Ajusta a lapidação de uma assinatura/caligrafia (elemento tipo 'caligrafia'). Envie só os campos que mudam.",
    input_schema: { type: "object", required: ["id"], properties: {
      id: { type: "integer" },
      pegar_tracos_fracos: { type: "integer", minimum: 0, maximum: 100, description: "50 padrão; maior pega traço apagado, menor limpa mais" },
      espessura: { type: "integer", minimum: -2, maximum: 4, description: "0 = fiel à foto; positivo engrossa, negativo afina" },
      suavizar: { type: "integer", minimum: 0, maximum: 3 },
      limpar_sujeira: { type: "integer", minimum: 0, maximum: 10 },
      apagar_linhas_caderno: { type: "boolean" }, apagar_rascunho_lapis: { type: "boolean" },
      preencher_falhas: { type: "boolean" }, ignorar_bordas_da_foto: { type: "boolean" },
      cor: { type: "string", description: "hex, ex. #1b1b1b" }, cor_original_da_tinta: { type: "boolean" } } } },
  { name: "apagar_area_caligrafia", description: "Apaga trechos de uma caligrafia usando as porcentagens da imagem com grade dela. modo 'finos' tira só traços finos (linha de apoio, risco de régua) preservando letras; 'tudo' apaga qualquer coisa no retângulo. limpar=true desfaz todas as borrachas anteriores.",
    input_schema: { type: "object", required: ["id"], properties: {
      id: { type: "integer" }, limpar: { type: "boolean" },
      areas: { type: "array", items: { type: "object", required: ["x0", "y0", "x1", "y1", "modo"], properties: {
        x0: pct, y0: pct, x1: pct, y1: pct, modo: { type: "string", enum: ["finos", "tudo"] } } } } } } },
  { name: "posicionar", description: "Move, redimensiona ou gira um elemento. Medidas em cm. Envie só o que muda.",
    input_schema: { type: "object", required: ["id"], properties: {
      id: { type: "integer" }, centro_x_cm: { type: "number" }, centro_y_cm: { type: "number" },
      mover_x_cm: { type: "number" }, mover_y_cm: { type: "number" },
      largura_cm: { type: "number", description: "mantém a proporção (exceto moldura, que aceita largura e altura)" },
      altura_cm: { type: "number" }, escala: { type: "number", description: "multiplica o tamanho atual, ex. 1.2" },
      giro_graus: { type: "number" }, centralizar: { type: "string", enum: ["horizontal", "vertical", "ambos"] } } } },
  { name: "texto", description: "Edita uma frase existente (com id) ou cria uma nova (sem id).",
    input_schema: { type: "object", properties: {
      id: { type: "integer" }, texto: { type: "string" },
      fonte: { type: "string", enum: ["Playfair Display", "Great Vibes", "Montserrat", "Poppins"] },
      cor: { type: "string" }, altura_letra_cm: { type: "number" }, centro_x_cm: { type: "number" }, centro_y_cm: { type: "number" } } } },
  { name: "ajustar_foto", description: "Ajustes não generativos numa foto (solta ou dentro de moldura): luz, contraste, saturação (70 a 140, 100 = original), espelhar, sombra, remover fundo, restaurar original.",
    input_schema: { type: "object", required: ["id"], properties: {
      id: { type: "integer" }, luz: { type: "integer" }, contraste: { type: "integer" }, saturacao: { type: "integer" },
      espelhar: { type: "boolean" }, sombra: { type: "boolean" }, remover_fundo: { type: "boolean" }, restaurar_original: { type: "boolean" },
      zoom_na_moldura: { type: "number", description: "100 a 400, só para foto dentro de moldura" } } } },
  { name: "moldura", description: "Edita uma moldura (com id) ou cria uma nova (sem id).",
    input_schema: { type: "object", properties: {
      id: { type: "integer" }, largura_cm: { type: "number" }, altura_cm: { type: "number" },
      formato: { type: "string", enum: ["quadrada", "arredondada", "circulo"] }, cor_borda: { type: "string" },
      borda_mm: { type: "number", enum: [0, 0.5, 1, 2] }, centro_x_cm: { type: "number" }, centro_y_cm: { type: "number" } } } },
  { name: "camada", description: "Ação de camada sobre um elemento.",
    input_schema: { type: "object", required: ["id", "acao"], properties: {
      id: { type: "integer" }, acao: { type: "string", enum: ["selecionar", "frente", "tras", "duplicar", "remover"] } } } },
  { name: "fundo", description: "Ajusta o fundo da arte.",
    input_schema: { type: "object", properties: {
      cor_lisa: { type: "string", description: "hex; troca a arte de fundo por fundo liso" },
      esbranquicar_bordas: { type: "boolean" }, suavidade: { type: "integer", minimum: 4, maximum: 40 },
      lados: { type: "array", items: { type: "string", enum: ["esquerda", "direita", "cima", "baixo"] } },
      encaixe: { type: "string", enum: ["inteira", "preencher"] } } } },
  { name: "formato", description: "Muda o tamanho final da arte.",
    input_schema: { type: "object", properties: {
      padrao: { type: "string", enum: ["23x9.5", "23x10", "23x7", "23x6", "original"] },
      largura_cm: { type: "number" }, altura_cm: { type: "number" } } } },
  { name: "vetorizar_para_laser", description: "Gera o vetor (SVG/DXF) de uma caligrafia para gravação a laser na garrafa, com a largura final em mm. Depois a pessoa baixa pelos botões.",
    input_schema: { type: "object", required: ["id", "largura_mm"], properties: { id: { type: "integer" }, largura_mm: { type: "number", minimum: 10, maximum: 250 } } } },
  { name: "desfazer", description: "Desfaz as últimas alterações.",
    input_schema: { type: "object", properties: { vezes: { type: "integer", minimum: 1, maximum: 10 } } } },
];

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ erro: "Use POST" });
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return res.status(500).json({ erro: "Falta configurar a chave ANTHROPIC_API_KEY no projeto lety-producao da Vercel." });
  const { instrucao, estado, imagens = [], historico = [] } = req.body || {};
  if (!instrucao || typeof instrucao !== "string") return res.status(400).json({ erro: "Instrução vazia." });

  const content = [];
  for (const im of imagens.slice(0, 4)) {
    if (!im || !im.b64) continue;
    content.push({ type: "text", text: im.nome || "imagem" });
    content.push({ type: "image", source: { type: "base64", media_type: im.tipo || "image/jpeg", data: im.b64 } });
  }
  const hist = historico.slice(-6).map(h => `- Pedido: ${h.p}\n  Resposta: ${h.r}`).join("\n");
  content.push({ type: "text", text:
    `Estado atual da arte (JSON):\n${JSON.stringify(estado)}\n\n` +
    (hist ? `Pedidos anteriores nesta sessão:\n${hist}\n\n` : "") +
    `Instrução: ${instrucao.slice(0, 2000)}` });

  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: MODEL, max_tokens: 1500, system: SYSTEM, tools: TOOLS, messages: [{ role: "user", content }] }),
    });
    const j = await r.json();
    if (!r.ok) {
      const m = (j && j.error && j.error.message) || r.statusText;
      const dica = r.status === 401 ? " (chave inválida)" : /credit|balance/i.test(m) ? " (sem créditos na conta da API)" : "";
      return res.status(502).json({ erro: `A IA recusou o pedido${dica}: ${m}` });
    }
    const acoes = [], textos = [];
    for (const b of j.content || []) {
      if (b.type === "tool_use") acoes.push({ nome: b.name, args: b.input || {} });
      else if (b.type === "text" && b.text.trim()) textos.push(b.text.trim());
    }
    return res.status(200).json({ texto: textos.join("\n"), acoes, uso: j.usage });
  } catch (e) {
    return res.status(500).json({ erro: "Falha ao falar com a IA: " + (e && e.message) });
  }
};
module.exports.TOOLS = TOOLS;
