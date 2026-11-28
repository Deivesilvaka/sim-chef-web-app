/**
 * Ajuste de porções: recalcula a quantidade escrita no começo do ingrediente.
 *
 * Os ingredientes são texto livre, mas seguem um padrão: a quantidade vem no começo
 * ("2 colheres (sopa) de azeite", "500g de frango", "1 e 1/2 xícara de leite",
 * "1/4 de cebola", "Suco de 2 limões"). Só essa quantidade e as medidas métricas entre
 * parênteses ("(200 g)") mudam. O que não tem quantidade ("Sal a gosto") fica igual.
 *
 * Também acerta o plural quando muda (1 cebola média → 2 cebolas médias,
 * 2 colheres → 1 colher). Se a quantidade não muda de singular para plural (ou o
 * contrário), as palavras ficam exatamente como foram escritas.
 *
 * ATENÇÃO: a API tem uma cópia desta lógica em src/recipes/helpers/ingredient-scale.ts
 * (a lista de compras guarda as quantidades ajustadas). O teste
 * test/recipes/ingredient-scale.unit.spec.ts compara as duas em todas as receitas de
 * exemplo: mudou aqui, mude lá.
 */

const UNICODE_FRACTIONS = { '½': 1 / 2, '¼': 1 / 4, '¾': 3 / 4, '⅓': 1 / 3, '⅔': 2 / 3 };

/** Número no começo do texto: "1 e 1/2", "1 1/2", "1/4", "1,5", "500", "½", "1½". */
const NUMBER_PATTERNS = [
  { re: /^(\d+)\s+e\s+(\d+)\/(\d+)/, value: (m) => Number(m[1]) + Number(m[2]) / Number(m[3]) },
  { re: /^(\d+)\s+(\d+)\/(\d+)/, value: (m) => Number(m[1]) + Number(m[2]) / Number(m[3]) },
  { re: /^(\d+)\/(\d+)/, value: (m) => Number(m[1]) / Number(m[2]) },
  { re: /^(\d+)\s*([½¼¾⅓⅔])/, value: (m) => Number(m[1]) + UNICODE_FRACTIONS[m[2]] },
  { re: /^([½¼¾⅓⅔])/, value: (m) => UNICODE_FRACTIONS[m[1]] },
  { re: /^(\d+)[.,](\d+)/, value: (m) => Number(`${m[1]}.${m[2]}`), decimal: true },
  { re: /^(\d+)/, value: (m) => Number(m[1]) },
];

function readNumber(text) {
  for (const pattern of NUMBER_PATTERNS) {
    const match = pattern.re.exec(text);
    if (match) {
      const value = pattern.value(match);
      if (!Number.isFinite(value) || value <= 0) return null;
      return { value, length: match[0].length, decimal: Boolean(pattern.decimal) };
    }
  }
  return null;
}

/** Medidas métricas: escala com arredondamento próprio (e vira kg/L quando passa de 1000). */
const METRIC_UNIT = /^(\s*)(kg|mg|g|ml|l)(?![a-zà-ÿ])/i;

/** Unidades por extenso: só a unidade muda de número ("2 colheres (sopa) de azeite"). */
const WORD_UNITS = [
  ['colher', 'colheres'], ['colherinha', 'colherinhas'], ['xícara', 'xícaras'], ['copo', 'copos'],
  ['dente', 'dentes'], ['pitada', 'pitadas'], ['caixa', 'caixas'], ['caixinha', 'caixinhas'],
  ['fio', 'fios'], ['lata', 'latas'], ['fatia', 'fatias'], ['folha', 'folhas'], ['pote', 'potes'],
  ['potinho', 'potinhos'], ['sachê', 'sachês'], ['scoop', 'scoops'], ['pedaço', 'pedaços'],
  ['maço', 'maços'], ['ramo', 'ramos'], ['talo', 'talos'], ['disco', 'discos'],
  ['envelope', 'envelopes'], ['unidade', 'unidades'], ['rodela', 'rodelas'], ['litro', 'litros'],
  ['gota', 'gotas'], ['punhado', 'punhados'], ['cubo', 'cubos'], ['tablete', 'tabletes'],
  ['concha', 'conchas'], ['pacote', 'pacotes'], ['bandeja', 'bandejas'], ['lâmina', 'lâminas'],
  ['cabeça', 'cabeças'], ['galho', 'galhos'], ['ramalhete', 'ramalhetes'], ['tira', 'tiras'],
  ['porção', 'porções'], ['vidro', 'vidros'], ['garrafa', 'garrafas'], ['bisnaga', 'bisnagas'],
];
const UNIT_FORMS = new Map();
for (const [singular, plural] of WORD_UNITS) {
  UNIT_FORMS.set(singular, { singular, plural });
  UNIT_FORMS.set(plural, { singular, plural });
}

/** Palavras que terminam a parte que concorda com a quantidade ("2 cebolas médias | em cubos"). */
const STOP_WORDS = new Set([
  'de', 'do', 'da', 'dos', 'das', 'em', 'com', 'para', 'ou', 'e', 'sem', 'a', 'ao', 'à', 'aos',
  'às', 'no', 'na', 'nos', 'nas', 'por', 'até', 'cerca', 'aprox', 'aprox.', 'tipo', 'que',
]);
/** Advérbios no meio ("1 cebola média bem picada"): não mudam, mas não encerram. */
const SKIP_WORDS = new Set(['bem', 'mais', 'muito', 'pouco', 'bastante', 'levemente', 'ligeiramente']);
/** Não mudam de número. */
const INVARIANT = new Set([
  'brócolis', 'lápis', 'pires', 'simples', 'light', 'zero', 'diet', 'baby', 'fit', 'extra',
  'mini', 'premium', 'integral', 'gourmet', 'cottage', 'cream', 'cheese', 'shimeji', 'shitake',
  'shiitake', 'tofu', 'wrap', 'iceberg', 'americana', 'mix',
]);
const IRREGULAR_PLURALS = new Map([
  ['grão', 'grãos'], ['mão', 'mãos'], ['pão', 'pães'], ['alemão', 'alemães'], ['cidadão', 'cidadãos'],
  ['batata-doce', 'batatas-doces'], ['couve-flor', 'couves-flores'], ['pão-de-forma', 'pães-de-forma'],
  ['ovo', 'ovos'], ['mel', 'méis'], ['filé', 'filés'], ['pé', 'pés'],
]);
const IRREGULAR_SINGULARS = new Map([...IRREGULAR_PLURALS].map(([singular, plural]) => [plural, singular]));

function keepCase(original, word) {
  return original[0] === original[0].toUpperCase() && original[0] !== original[0].toLowerCase()
    ? word[0].toUpperCase() + word.slice(1)
    : word;
}

export function pluralizeWord(word) {
  const lower = word.toLowerCase();
  if (INVARIANT.has(lower)) return word;
  if (IRREGULAR_PLURALS.has(lower)) return keepCase(word, IRREGULAR_PLURALS.get(lower));
  if (IRREGULAR_SINGULARS.has(lower)) return word;
  if (lower.includes('-')) {
    // "tomate-cereja" → "tomates-cereja": só a primeira parte (a que é o nome).
    const [head, ...rest] = word.split('-');
    return [pluralizeWord(head), ...rest].join('-');
  }
  if (/[sx]$/.test(lower)) return word;
  if (/ão$/.test(lower)) return `${word.slice(0, -2)}ões`;
  if (/[aeiouáéíóúâêôãõ]$/.test(lower)) return `${word}s`;
  if (/[rz]$/.test(lower)) return `${word}es`;
  if (/el$/.test(lower)) return `${word.slice(0, -2)}éis`;
  if (/ol$/.test(lower)) return `${word.slice(0, -2)}óis`;
  if (/[au]l$/.test(lower)) return `${word.slice(0, -1)}is`;
  if (/il$/.test(lower)) return `${word.slice(0, -1)}s`;
  if (/m$/.test(lower)) return `${word.slice(0, -1)}ns`;
  return `${word}s`;
}

export function singularizeWord(word) {
  const lower = word.toLowerCase();
  if (INVARIANT.has(lower)) return word;
  if (IRREGULAR_SINGULARS.has(lower)) return keepCase(word, IRREGULAR_SINGULARS.get(lower));
  if (IRREGULAR_PLURALS.has(lower)) return word;
  if (lower.includes('-')) {
    const [head, ...rest] = word.split('-');
    return [singularizeWord(head), ...rest].join('-');
  }
  if (!lower.endsWith('s')) return word;
  if (/(ões|ães|ãos)$/.test(lower)) return `${word.slice(0, -3)}ão`;
  if (/éis$/.test(lower)) return `${word.slice(0, -3)}el`;
  if (/óis$/.test(lower)) return `${word.slice(0, -3)}ol`;
  if (/[au]is$/.test(lower)) return `${word.slice(0, -2)}l`;
  if (/ns$/.test(lower)) return `${word.slice(0, -2)}m`;
  if (/[rz]es$/.test(lower)) return word.slice(0, -2);
  return word.slice(0, -1);
}

/** Muda o número das palavras que concordam com a quantidade, até a primeira palavra de ligação. */
function inflectPhrase(text, plural) {
  const tokens = text.split(/(\s+)/);
  let changed = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token || /^\s+$/.test(token)) continue;
    const match = /^([A-Za-zÀ-ÿ-]+)([,;.]?)$/.exec(token);
    if (!match) break; // número, parêntese, travessão: acabou a parte que concorda
    const lower = match[1].toLowerCase();
    if (STOP_WORDS.has(lower)) break;
    if (SKIP_WORDS.has(lower)) continue;
    tokens[index] = (plural ? pluralizeWord(match[1]) : singularizeWord(match[1])) + match[2];
    changed += 1;
    if (match[2] || changed >= 4) break; // vírgula encerra; nome + até 3 adjetivos
  }
  return tokens.join('');
}

/** Frações de cozinha: inteiro + 1/4, 1/3, 1/2, 2/3 ou 3/4. */
const KITCHEN_FRACTIONS = [
  [0, ''], [1 / 4, '1/4'], [1 / 3, '1/3'], [1 / 2, '1/2'], [2 / 3, '2/3'], [3 / 4, '3/4'], [1, ''],
];

function formatDecimal(value, maxDecimals) {
  const factor = 10 ** maxDecimals;
  const rounded = Math.round(value * factor) / factor;
  return String(rounded).replace('.', ',');
}

/** Arredonda e escreve uma quantidade de cozinha. Devolve também o valor arredondado. */
export function formatKitchenNumber(value, { decimal = false } = {}) {
  if (decimal) {
    const rounded = value >= 10 ? Math.round(value) : Math.round(value * 4) / 4;
    const safe = Math.max(rounded, 0.25);
    return { text: formatDecimal(safe, 2), value: safe };
  }
  if (value >= 10) {
    const rounded = Math.round(value);
    return { text: String(rounded), value: rounded };
  }
  if (value < 1 / 6) return { text: '1/8', value: 1 / 8 };
  const whole = Math.floor(value);
  let best = KITCHEN_FRACTIONS[0];
  for (const candidate of KITCHEN_FRACTIONS) {
    if (Math.abs(value - whole - candidate[0]) < Math.abs(value - whole - best[0])) best = candidate;
  }
  const total = whole + best[0];
  const integer = Math.floor(total + 1e-9);
  const fraction = best[0] === 1 || best[0] === 0 ? '' : best[1];
  if (!integer) return { text: fraction, value: total };
  return { text: fraction ? `${integer} e ${fraction}` : String(integer), value: total };
}

/** 500 g × 3 → "1,5 kg"; 30 ml × 0,5 → "15 ml". Mantém "500g" junto se não trocar de unidade. */
function scaleMetric(value, unit, factor, space) {
  const lower = unit.toLowerCase();
  if (lower === 'mg') return `${Math.max(1, Math.round(value * factor))}${space}${unit}`;
  const mass = lower === 'g' || lower === 'kg';
  const scaled = (lower === 'kg' || lower === 'l' ? value * 1000 : value) * factor;
  let text;
  let outUnit;
  if (scaled >= 1000) {
    text = formatDecimal((Math.round(scaled / 50) * 50) / 1000, 2);
    outUnit = mass ? 'kg' : unit === 'l' ? 'l' : 'L';
  } else {
    const rounded =
      scaled < 10 ? Math.max(0.5, Math.round(scaled * 2) / 2) : scaled < 100 ? Math.round(scaled) : Math.round(scaled / 5) * 5;
    text = formatDecimal(rounded, 1);
    outUnit = mass ? 'g' : 'ml';
  }
  const sameUnit = outUnit.toLowerCase() === lower;
  return `${text}${sameUnit ? space : ' '}${sameUnit ? unit : outUnit}`;
}

/** Medidas métricas dentro de parênteses: "(200 g)", "(aprox. 150ml)", "(1,5 L)". */
function scaleParentheses(text, factor) {
  return text.replace(/\(([^()]*)\)/g, (whole, inside) =>
    `(${inside.replace(/(\d+(?:[.,]\d+)?)(\s*)(kg|mg|g|ml|l)(?![a-zà-ÿ])/gi, (match, number, space, unit) =>
      scaleMetric(Number(number.replace(',', '.')), unit, factor, space),
    )})`,
  );
}

/** "Suco de 2 limões", "Raspas de 1 limão": a quantidade vem depois disso. */
const QUANTITY_PREFIX = /^((?:suco|raspas|polpa)(?:\s+e\s+(?:suco|raspas))?\s+de\s+)/i;

/**
 * Escala um trecho que começa com número. Devolve `null` se não começar com número.
 * `rest` é o que sobra depois da parte que concorda com a quantidade.
 */
function scaleSegment(text, factor) {
  const number = readNumber(text);
  if (!number) return null;
  let after = text.slice(number.length);

  const metric = METRIC_UNIT.exec(after);
  if (metric) {
    return {
      head: scaleMetric(number.value, metric[2], factor, metric[1]),
      rest: after.slice(metric[0].length),
    };
  }

  let value = number.value;
  // "1/4 de cebola", "3/4 de xícara": o "de" só fica se continuar sendo fração.
  const hadDe = /^\s+de\s/.test(after);
  if (hadDe) after = after.replace(/^\s+de/, '');

  const unitMatch = /^(\s+)([A-Za-zÀ-ÿ]+)/.exec(after);
  const unit = unitMatch ? UNIT_FORMS.get(unitMatch[2].toLowerCase()) : null;
  let unitText = '';
  let tail = after;
  if (unit) {
    unitText = unitMatch[2];
    tail = after.slice(unitMatch[0].length);
    // "1 xícara e 1/2 de farinha" = 1 e 1/2 xícara.
    const extra = /^\s+e\s+(\d+)\/(\d+)(?=\s)/.exec(tail);
    if (extra) {
      value += Number(extra[1]) / Number(extra[2]);
      tail = tail.slice(extra[0].length);
    }
  }

  const formatted = formatKitchenNumber(value * factor, { decimal: number.decimal });
  const wasPlural = value >= 2;
  const isPlural = formatted.value >= 2;
  const keepDe = hadDe && formatted.value < 1 ? ' de' : '';

  if (unit) {
    if (wasPlural === isPlural) return { head: `${formatted.text}${keepDe} ${unitText}`, rest: tail };
    // "1 maço pequeno de espinafre" → "2 maços pequenos de espinafre".
    const word = keepCase(unitText, isPlural ? unit.plural : unit.singular);
    return { head: `${formatted.text}${keepDe} ${word}`, rest: inflectPhrase(tail, isPlural) };
  }
  const phrase = wasPlural === isPlural ? after : inflectPhrase(after, isPlural);
  return { head: `${formatted.text}${keepDe}`, rest: phrase };
}

/** Tem alguma quantidade que muda com as porções? */
export function isScalable(text) {
  const body = String(text ?? '').replace(QUANTITY_PREFIX, '');
  return Boolean(readNumber(body.trimStart())) || /\([^()]*\d+(?:[.,]\d+)?\s*(kg|mg|g|ml|l)(?![a-zà-ÿ])[^()]*\)/i.test(body);
}

/**
 * Ingrediente para `factor` vezes a receita (porções desejadas ÷ porções da receita).
 * Fator 1 (ou inválido) devolve o texto original, sem mexer em nada.
 */
export function scaleIngredient(text, factor) {
  const original = String(text ?? '');
  if (!Number.isFinite(factor) || factor <= 0 || Math.abs(factor - 1) < 1e-9) return original;

  const prefix = QUANTITY_PREFIX.exec(original)?.[1] ?? '';
  const body = original.slice(prefix.length);
  const leading = /^\s*/.exec(body)[0];
  const segment = scaleSegment(body.slice(leading.length), factor);
  if (!segment) return prefix + scaleParentheses(body, factor);

  let rest = segment.rest;
  // "1/2 pimentão vermelho e 1/2 pimentão amarelo", "2 tomates ou 2 xícaras de molho":
  // a segunda quantidade também muda.
  const second = /^((?:\s+[A-Za-zÀ-ÿ-]+)*?\s+(?:e|ou)\s+)(?=\d)/.exec(rest);
  if (second) {
    const next = scaleSegment(rest.slice(second[0].length), factor);
    if (next) rest = second[0] + next.head + next.rest;
  }
  return prefix + leading + segment.head + scaleParentheses(rest, factor);
}

/** Limites do seletor de porções (a API aceita o mesmo intervalo). */
export const SERVINGS_LIMITS = { MIN: 1, MAX: 100 };
