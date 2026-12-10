// Coletor dos Diários Oficiais estaduais que usam o mesmo sistema de publicação
// (busca pública por página): AP, AM, ES, GO, MT e SE. Esses diários também trazem
// atos de municípios do estado.
// Alagoas (CEPAL) usa outro sistema: a busca diz a edição e a página, e o texto
// sai do PDF da edição (precisa de "pdfjs-dist" instalado).
//
// Só entram EDITAIS DE ABERTURA DE CONCURSO PÚBLICO. Nomeações, convocações,
// resultados, homologações, retificações, processos seletivos e licitações ficam de fora.
//
// Uso: node coletor/diarios-estaduais.mjs  (Node 20+, sem dependências).

import { readFile, writeFile } from "node:fs/promises";
import { area, banca, cargo, dataProva, norm, periodoInscricoes, textoLimpo, vagas } from "./regras.mjs";

const ARQUIVO = new URL("../concursos.json", import.meta.url);
const UA = "LumenPlanRadar/1.0 (+https://github.com/WSkywalker/lumen-radar-dados)";
const MUNICIPIOS_URL = "https://study-zen-planner-53.lovable.app/municipios.json";
const DIARIOS = [
  { uf: "ES", nome: "Diário Oficial do Espírito Santo", base: "https://ioes.dio.es.gov.br" },
  { uf: "AP", nome: "Diário Oficial do Amapá", base: "https://diofe.portal.ap.gov.br" },
  { uf: "AM", nome: "Diário Oficial do Amazonas", base: "https://diario.imprensaoficial.am.gov.br" },
  { uf: "GO", nome: "Diário Oficial de Goiás", base: "https://diariooficial.abc.go.gov.br" },
  { uf: "MT", nome: "Diário Oficial de Mato Grosso", base: "https://www.iomat.mt.gov.br" },
  { uf: "AL", nome: "Diário Oficial de Alagoas", base: "https://diario.imprensaoficial.al.gov.br", tipo: "cepal", atos: { tamCab: 400 } },
  { uf: "SE", nome: "Diário Oficial de Sergipe", base: "https://iose.se.gov.br", atos: { tamCab: 400, porTitulo: true }, link: "ver" },
];
// Alagoas: a busca do diário leva alguns dias para indexar, então a janela é maior
const DIAS_AL = Number(process.env.DIARIOS_DIAS_AL ?? 15);
const BUSCAS_AL = ["edital de abertura", "abertura das inscrições", "abertura de inscrições", "realização de concurso público"];
const MAX_EDICOES_AL = 12;
const BUSCAS = ['"concurso público" abertura', '"edital de abertura"', '"abertura de inscrições"', '"realização de concurso público"'];
const DIAS = Number(process.env.DIARIOS_DIAS ?? 3);
const MAX_PAGINAS = 8; // de 10 resultados cada
const PAUSA_MS = 1200;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isoDia = (d) => d.toISOString().slice(0, 10);

async function json(url) {
  for (let t = 1; t <= 3; t++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(30000) });
      if (r.ok) return await r.json();
      if (r.status === 404) return null;
    } catch {
      /* tenta de novo */
    }
    await sleep(2500 * t);
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* recorte do ato dentro da página do diário                           */
/* ------------------------------------------------------------------ */

const NAO_ABERTURA =
  /(nomea|convoca|resultado|homolog|classifica|retifica|prorroga|torna sem efeito|exonera|posse|gabarito|recurso|deferi|aprovad|licitac|pregao|contrato|extrato|processo seletivo|selecao simplificada|credenciamento|chamamento|estagi|residencia|aditamento|cancelamento|anulacao|suspensao)/;

// sinais de abertura (mais amplo que o do DOU: os diários estaduais também publicam "aviso de edital")
const SINAL_ABERTURA =
  /(torna (publica|publico)[^.]{0,80}abertura|abertura d[ae]s? inscric|abertura do concurso|edital de abertura|estarao abertas as inscric|ficam abertas as inscric|torna publica a realizacao de concurso|realizacao de concurso publico para (o )?provimento)/;
const INICIO_ATO = /\b(edital|aviso|portaria|decreto|resolucao|instrucao|extrato|ato|termo|comunicado|errata|despacho)\b/;

/**
 * Nestes diários cada ato termina com "Protocolo 1234567". Separa a página
 * em atos e devolve os que anunciam a abertura de um concurso público,
 * com o cabeçalho (nome do órgão) que vem antes do título do ato.
 */
function atosDeAbertura(pagina, { tamCab = 140, porTitulo = false } = {}) {
  const t = String(pagina).replace(/-\s*\n\s*/g, "");
  let partes = t.split(/protocolo\s*(?:n[ºo°.]*\s*)?\d{5,}/i);
  // diários sem "Protocolo" no fim de cada ato (Sergipe): corta antes de cada título em MAIÚSCULAS
  // e leva junto o fim do trecho anterior, onde fica o nome do órgão
  if (porTitulo && partes.length === 1) {
    const pedacos = t.split(/(?=\b(?:EDITAL|AVISO|EXTRATO|PORTARIA|DECRETO|RESOLU[ÇC][ÃA]O|ERRATA|TERMO|COMUNICADO)\b)/);
    partes = pedacos.map((x, k) => (k ? pedacos[k - 1].slice(-tamCab) : "") + x);
  }
  const out = [];
  for (const bruto of partes) {
    // espaços já colapsados: a versão sem acento tem o mesmo tamanho do original
    const parte = bruto.normalize("NFC").replace(/\s+/g, " ");
    const n = parte.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    if (!/concurso publico/.test(n) || !SINAL_ABERTURA.test(n)) continue;
    const i = n.search(INICIO_ATO);
    if (i < 0) continue;
    // o próprio ato (título + começo) precisa falar da abertura do concurso público,
    // não basta a página citar um concurso em outro ato
    const zona = n.slice(i, i + 700);
    if (!/concurso publico/.test(zona) || !SINAL_ABERTURA.test(zona)) continue;
    if (!/^(edital|aviso)/.test(n.slice(i, i + 10))) continue;
    const cabecalho = i > 3 ? parte.slice(0, i).replace(/\s+/g, " ").trim().slice(-tamCab) : "";
    // cabeçalho de órgão vem em MAIÚSCULAS; texto corrido é resto de outro ato (começo da página)
    const letras = cabecalho.replace(/[^\p{L}]/gu, "");
    const maiusculas = letras.replace(/[^\p{Lu}]/gu, "").length;
    if (letras.length < 4 || maiusculas / letras.length < 0.6) continue;
    out.push({
      ato: parte.slice(i, i + 12000),
      cabecalho: cabecalho.replace(/\b(executivo|diario oficial dos poderes do estado|di[áa]rio oficial)\b/gi, " ").replace(/\s+/g, " ").trim(),
    });
  }
  return out;
}

let MUNIS = [];
function achaCidade(nome, uf) {
  const k = norm(nome);
  return MUNIS.find((x) => x[1] === uf && norm(x[0]) === k) ?? null;
}

const titulo = (s) =>
  s
    .toLowerCase()
    .replace(/(^|[\s(/-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase())
    .replace(/\b(De|Do|Da|Dos|Das|E|Em)\b/g, (w) => w.toLowerCase())
    .replace(/\b(S\/a|Ltda)\b/gi, (w) => w.toUpperCase())
    .replace(/\(([^)]{2,15})\)/g, (m) => m.toUpperCase()); // sigla entre parênteses

/** Órgão e cidade: primeiro pelo cabeçalho do ato, depois pelo texto. */
function orgaoDoAto(ato, cabecalho, uf) {
  const fonte = `${cabecalho} ${String(ato).slice(0, 1500)}`.replace(/\s+/g, " ");
  const mun = fonte.match(/(prefeitura municipal|munic[ií]pio|c[âa]mara municipal)\s+d[eoa]s?\s+([A-ZÀ-Úa-zà-ú' -]{3,40}?)(?=\s*(?:[-/,.]|\b(?:ES|AP|AM|GO|MT|AL|SE)\b|estado|torna|edital|aviso|no uso|$))/i);
  if (mun) {
    const cidade = achaCidade(mun[2].trim(), uf);
    if (cidade) {
      const camara = /c[âa]mara/i.test(mun[1]);
      return { orgao: `${camara ? "Câmara Municipal" : "Prefeitura"} de ${cidade[0]}`, cidade, abrangencia: "municipal" };
    }
  }
  let cab = cabecalho.replace(/^[\d\s.,;:/•-]+/, "").trim();
  // cabeçalho longo (AL, SE): tira o título do concurso e fica com o último órgão citado
  // ("… SECRETARIA … (SEPLAG/AL) INSTITUTO DE PROTEÇÃO … DE ALAGOAS (PROCON/AL) CONCURSO PÚBLICO PARA …")
  if (cab.length > 140) {
    cab = cab.replace(/\bconcurso p[úu]blico\b[\s\S]*$/i, "").trim();
    const seg = cab
      .split(/(?<=\([A-Z][A-Z/ -]{1,15}\))\s+|\s+(?=(?:SECRETARIA|INSTITUTO|POL[ÍI]CIA|CORPO DE BOMBEIROS|TRIBUNAL|MINIST[ÉE]RIO|DEFENSORIA|PROCURADORIA|DEPARTAMENTO|AG[ÊE]NCIA|FUNDA[ÇC][ÃA]O|UNIVERSIDADE|ASSEMBLEIA|C[ÂA]MARA|PREFEITURA|COMPANHIA|JUNTA|CONTROLADORIA)\b)/)
      .map((x) => x.trim())
      .filter((x) => /^(secretaria|instituto|pol[íi]cia|corpo|tribunal|minist[ée]rio|defensoria|procuradoria|departamento|ag[êe]ncia|funda[çc][ãa]o|universidade|assembleia|c[âa]mara|prefeitura|companhia|junta|controladoria)\b/i.test(x));
    cab = seg.at(-1) ?? cab.slice(-140);
  }
  // tira o cabeçalho da edição ("Nº 8.774 Terça-Feira, 3 de Novembro de 2026 Governo do Estado do Amapá")
  cab = cab.replace(/^.*\b\d{4}\b\s*/s, (m) => (/(feira|s[áa]bado|domingo|edi[çc][ãa]o|n[ºo°]\s*\d)/i.test(m) ? "" : m));
  cab = cab.replace(/^governo do estado d[eoa] [\p{L} ]+?\s+(?=(secretaria|pol[íi]cia|corpo|instituto|departamento|ag[êe]ncia|funda[çc][ãa]o|companhia|junta|universidade|defensoria|procuradoria|controladoria)\b)/iu, "");
  // começa pelo nome do concurso ("VII Concurso de Ingresso ... da Defensoria Pública ..."): fica só o órgão
  const doConcurso = cab.match(/concurso[^]*?\b(d[ao]s?)\s+((defensoria|tribunal|minist[ée]rio|pol[íi]cia|procuradoria|assembleia|secretaria|prefeitura|c[âa]mara|universidade|instituto)[^,.;]*)$/i);
  if (doConcurso) cab = doConcurso[2];
  // nome repetido ("Banco X - Banestes Banco X - Banestes")
  const metade = Math.floor(cab.length / 2);
  if (cab.length > 20 && norm(cab.slice(0, metade)).replace(/\W/g, "") === norm(cab.slice(metade)).replace(/\W/g, "")) cab = cab.slice(0, metade).trim();
  const palavras = cab.split(" ");
  for (let k = Math.floor(palavras.length / 2); k >= 3; k--) {
    const a = norm(palavras.slice(0, k).join(" ")).replace(/[^a-z0-9]/g, "");
    const b = norm(palavras.slice(k, 2 * k).join(" ")).replace(/[^a-z0-9]/g, "");
    if (a && a === b) {
      cab = palavras.slice(0, k).join(" ");
      break;
    }
  }
  if (cab.length >= 4 && cab.length <= 140 && !/^(vitoria|goiania|cuiaba|macapa|manaus|maceio|aracaju)\b/i.test(cab)) {
    return { orgao: titulo(cab), cidade: null, abrangencia: "estadual" };
  }
  const est = fonte.match(
    /(secretaria de estado d[aoe]s? [^,.;:()]{3,70}|pol[íi]cia (?:militar|civil|penal|cient[íi]fica) d[oe] [^,.;:()]{3,40}|corpo de bombeiros militar[^,.;:()]{0,40}|tribunal (?:de justi[çc]a|de contas|regional)[^,.;:()]{0,60}|minist[ée]rio p[úu]blico[^,.;:()]{0,40}|defensoria p[úu]blica[^,.;:()]{0,40}|assembleia legislativa[^,.;:()]{0,40}|detran[^,.;:()]{0,30}|universidade (?:estadual|do estado)[^,.;:()]{0,60}|banco do estado[^,.;:()]{0,60}|instituto [^,.;:()]{3,60})/i,
  );
  if (est) return { orgao: titulo(est[1].trim()), cidade: null, abrangencia: "estadual" };
  return { orgao: null, cidade: null, abrangencia: "estadual" };
}


/**
 * Lê uma página (ou trecho) do diário e registra os editais de abertura achados.
 * pg = { data: "AAAA-MM-DD", chave, pagina, texto, link }
 */
function registrar(d, pg) {
  let aceitos = 0, novos = 0;
    for (const { ato, cabecalho } of atosDeAbertura(pg.texto, d.atos ?? {})) {
          const n0 = norm(ato);
          const k = n0.search(INICIO_ATO);
          const tituloAto = n0.slice(Math.max(0, k), Math.max(0, k) + 220);
          if (NAO_ABERTURA.test(tituloAto) && !/edital de abertura|abertura d[ae]s? inscric/.test(tituloAto)) continue;
          if (/processo seletivo|selecao simplificada/.test(n0.slice(0, 800)) && !/concurso publico/.test(n0.slice(0, 500))) continue;
          const o = orgaoDoAto(ato, cabecalho, d.uf);
          if (!o.orgao) continue; // sem órgão identificável: melhor não publicar
          aceitos++;
          // mesmo edital em várias páginas do mesmo dia = um item só
          const id = `${d.uf.toLowerCase()}:${pg.chave}-${norm(o.orgao).replace(/[^a-z0-9]+/g, "-").slice(0, 40)}`;
          if (porId.has(id)) {
            porId.get(id).visto_em = new Date().toISOString();
            continue;
          }
          const [insIni, insFim] = periodoInscricoes(ato);
          const prova = dataProva(ato);
          const hoje = isoDia(new Date());
          let situacao = "edital_publicado";
          if (prova && prova < hoje) situacao = "encerrado";
          else if (insIni && hoje < insIni) situacao = "edital_publicado";
          else if (insFim && hoje > insFim) situacao = "andamento";
          else if (insIni || insFim) situacao = "aberto";
          const link = pg.link;
          porId.set(id, {
            id,
            fonte_chave: id,
            origem: "robo",
            orgao: o.orgao,
            cargo: cargo(ato),
            area: area(`${o.orgao} ${ato.slice(0, 2500)}`),
            abrangencia: o.abrangencia,
            uf: d.uf,
            cidade: o.cidade?.[0] ?? null,
            latitude: o.cidade?.[2] ?? null,
            longitude: o.cidade?.[3] ?? null,
            situacao,
            vagas: vagas(ato),
            banca: banca(ato),
            inscricoes_inicio: insIni,
            inscricoes_fim: insFim,
            prova_data: prova,
            edital_url: link,
            fonte_url: link,
            observacoes: `${d.nome} de ${String(pg.data ?? "").split("-").reverse().join("/")}, pág. ${pg.pagina}.`,
            publicado_em: pg.data ?? hoje,
            verificado_em: new Date().toISOString(),
            visto_em: new Date().toISOString(),
          });
          novos++;
          }
  return { aceitos, novos };
}

let porId = new Map();

/* ------------------------------------------------------------------ */
/* Alagoas (CEPAL): busca -> edição e página -> texto do PDF da edição   */
/* ------------------------------------------------------------------ */

async function coletarAlagoas(d) {
  const api = `${d.base}/apinova/api`;
  const di = isoDia(new Date(Date.now() - DIAS_AL * 86_400_000));
  const df = isoDia(new Date());
  const achados = new Map(); // "edicao:pagina" -> { edicao, pagina, data }
  let erro = null;
  for (const termo of BUSCAS_AL) {
    for (let p = 1; p <= 5; p++) {
      let res = null;
      try {
        const r = await fetch(`${api}/editions/searchES?page=${p}&bucket_size=10`, {
          method: "POST",
          headers: { "User-Agent": UA, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ keywords: termo, range: [di, df], edition_number: "", searchType: "frase_exata", order: "novo" }),
          signal: AbortSignal.timeout(30000),
        });
        if (r.ok) res = (await r.json())?.result ?? null;
      } catch {
        res = null;
      }
      await sleep(PAUSA_MS);
      if (!res) {
        erro = "busca sem resposta";
        break;
      }
      const itens = res.items ?? [];
      for (const it of itens) {
        const k = `${it.edition_id}:${it.page_number}`;
        if (!achados.has(k)) achados.set(k, { edicao: it.edition_id, pagina: it.page_number, data: String(it.publication_date).slice(0, 10) });
      }
      if (itens.length < 10) break;
    }
  }

  // um PDF por edição; lê a página achada e a seguinte (o ato pode continuar)
  const porEdicao = new Map();
  for (const a of achados.values()) {
    if (!porEdicao.has(a.edicao)) porEdicao.set(a.edicao, []);
    porEdicao.get(a.edicao).push(a);
  }
  let pdfjs = null;
  try {
    pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  } catch {
    return `AL: sem pdfjs-dist instalado`;
  }
  let aceitos = 0, novos = 0, edicoes = 0;
  for (const [edicao, paginas] of [...porEdicao.entries()].slice(0, MAX_EDICOES_AL)) {
    let doc = null;
    try {
      const r = await fetch(`${api}/editions/viewPdf/${edicao}`, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(120000) });
      if (!r.ok) continue;
      doc = await pdfjs.getDocument({ data: new Uint8Array(await r.arrayBuffer()), isEvalSupported: false, verbosity: 0 }).promise;
    } catch {
      continue;
    }
    edicoes++;
    const texto = async (n) => {
      if (n < 1 || n > doc.numPages) return "";
      const c = await (await doc.getPage(n)).getTextContent();
      let linha = "", ultimoY = null;
      const out = [];
      for (const it of c.items) {
        const y = it.transform?.[5];
        if (ultimoY !== null && Math.abs(y - ultimoY) > 2) {
          out.push(linha);
          linha = "";
        }
        linha += (linha && !linha.endsWith(" ") ? " " : "") + it.str;
        ultimoY = y;
      }
      out.push(linha);
      // o PDF do diário perde a ligadura "fi" ("Oicial", "inal"): devolve as mais comuns
      return out
        .join("\n")
        .replace(/\b([Oo])icia(l|is)\b/g, "$1ficia$2")
        .replace(/\binal\b/g, "final")
        .replace(/\bica(m|r)\b/g, "fica$1");
    };
    for (const a of paginas) {
      const t = `${await texto(a.pagina)}\n${await texto(a.pagina + 1)}`;
      const r = registrar(d, {
        data: a.data,
        chave: a.data,
        pagina: a.pagina,
        texto: t,
        link: `${d.base}/ver-edicao?edition=${edicao}&page=${a.pagina}`,
      });
      aceitos += r.aceitos;
      novos += r.novos;
    }
    await doc.destroy().catch(() => {});
    await sleep(PAUSA_MS);
  }
  return `AL: ${achados.size} páginas em ${edicoes} edições, editais ${aceitos}, novos ${novos}${erro ? `, ${erro}` : ""}`;
}

async function main() {
  const base = JSON.parse(await readFile(ARQUIVO, "utf8"));
  porId = new Map(base.itens.map((i) => [i.id, i]));
  try {
    const r = await fetch(MUNICIPIOS_URL, { headers: { "User-Agent": UA } });
    if (r.ok) MUNIS = await r.json();
  } catch {
    MUNIS = [];
  }
  const di = isoDia(new Date(Date.now() - DIAS * 86_400_000));
  const df = isoDia(new Date());
  const resumo = [];

  // DIARIOS_SO=AL,GO: roda só esses (para testar)
  const so = (process.env.DIARIOS_SO ?? "").split(",").map((x) => x.trim().toUpperCase()).filter(Boolean);
  for (const d of DIARIOS.filter((x) => !so.length || so.includes(x.uf))) {
    if (d.tipo === "cepal") {
      resumo.push(await coletarAlagoas(d));
      continue;
    }
    let paginas = 0, aceitos = 0, novos = 0, erro = null;
    for (const termo of BUSCAS) {
      for (let p = 0; p < MAX_PAGINAS; p++) {
        const j = await json(`${d.base}/busca/busca/buscar/query/${p}/di:${di}/df:${df}/?q=${encodeURIComponent(termo)}`);
        await sleep(PAUSA_MS);
        if (!j) {
          erro = "sem resposta";
          break;
        }
        const hits = j?.hits?.hits ?? [];
        if (!hits.length) break;
        paginas++;
        for (const h of hits) {
          const src = h._source ?? {};
          const link =
            d.link === "ver"
              ? `${d.base}/ver/${src.diario_id}/${src.pagina}/""`
              : `${d.base}/portal/visualizacoes/pdf/${src.diario_id}/#e:${src.diario_id}/#p:${src.pagina}`;
          const r = registrar(d, { data: src.data, chave: src.data ?? src.diario_id, pagina: src.pagina, texto: textoLimpo(src.conteudo ?? ""), link });
          aceitos += r.aceitos;
          novos += r.novos;
        }
        if (hits.length < 10) break;
      }
    }
    resumo.push(`${d.uf}: páginas ${paginas}, editais ${aceitos}, novos ${novos}${erro ? `, ${erro}` : ""}`);
  }

  // situação pelas datas; tira o que já passou
  const hoje = isoDia(new Date());
  const limite = isoDia(new Date(Date.now() - 45 * 86_400_000));
  const velho = isoDia(new Date(Date.now() - 240 * 86_400_000));
  const nossos = (i) => /^(es|ap|am|go|mt|al|se):/.test(i.id);
  const itens = [...porId.values()]
    .map((i) => {
      if (!nossos(i)) return i;
      let s = "edital_publicado";
      if (i.prova_data && i.prova_data < hoje) s = "encerrado";
      else if (i.inscricoes_inicio && hoje < i.inscricoes_inicio) s = "edital_publicado";
      else if (i.inscricoes_fim && hoje > i.inscricoes_fim) s = "andamento";
      else if (i.inscricoes_inicio || i.inscricoes_fim) s = "aberto";
      return { ...i, situacao: s };
    })
    .filter((i) => !nossos(i) || !(i.prova_data && i.prova_data < limite))
    .filter((i) => !nossos(i) || !(!i.prova_data && String(i.publicado_em) < velho));

  await writeFile(
    ARQUIVO,
    JSON.stringify({ ...base, gerado_em: new Date().toISOString(), total: itens.length, itens }, null, 1) + "\n",
  );
  console.log(`Diários estaduais — ${resumo.join(" | ")}; total no arquivo ${itens.length}`);
}

export { atosDeAbertura, orgaoDoAto };

if (import.meta.url === `file://${process.argv[1]}`)
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
