// A strict, small XML checker for the plates' output: one <svg> root, every tag closed and nested,
// every attribute quoted and unique, every '&' a known entity, no raw '<' in text or attributes.
// Returns the elements with their (unescaped) attributes and the text runs.

const ENTITY = /^&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/;
const decode = (s) => s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_, e) =>
  e === 'amp' ? '&' : e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'quot' ? '"' : e === 'apos' ? "'" :
    String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)));

function checkAmps(s, where) {
  for (let i = s.indexOf('&'); i >= 0; i = s.indexOf('&', i + 1)) {
    if (!ENTITY.test(s.slice(i))) throw new Error(`bare & in ${where}: ${JSON.stringify(s.slice(i, i + 20))}`);
  }
}

export function parseSvg(src) {
  const elements = [], texts = [], stack = [];
  let i = 0, roots = 0;
  const n = src.length;
  while (i < n) {
    const lt = src.indexOf('<', i);
    const text = src.slice(i, lt < 0 ? n : lt);
    if (text) {
      if (!stack.length && text.trim()) throw new Error(`text outside the root: ${JSON.stringify(text.slice(0, 30))}`);
      checkAmps(text, 'text');
      if (text.includes('>')) throw new Error(`raw > in text: ${JSON.stringify(text.slice(0, 40))}`);
      if (stack.length) texts.push({ text: decode(text), parent: stack[stack.length - 1] });
    }
    if (lt < 0) break;
    if (src.startsWith('<!--', lt)) { const e = src.indexOf('-->', lt); if (e < 0) throw new Error('open comment'); i = e + 3; continue; }
    if (src[lt + 1] === '/') {
      const m = /^<\/([A-Za-z][\w:.-]*)\s*>/.exec(src.slice(lt));
      if (!m) throw new Error(`bad close tag at ${lt}`);
      const top = stack.pop();
      if (!top || top.name !== m[1]) throw new Error(`</${m[1]}> closes <${top?.name}>`);
      i = lt + m[0].length;
      continue;
    }
    const nm = /^<([A-Za-z][\w:.-]*)/.exec(src.slice(lt));
    if (!nm) throw new Error(`bad tag at ${lt}: ${JSON.stringify(src.slice(lt, lt + 20))}`);
    let j = lt + nm[0].length;
    const attrs = {};
    for (;;) {
      const ws = /^\s*/.exec(src.slice(j))[0]; j += ws.length;
      if (src.startsWith('/>', j)) { j += 2; break; }
      if (src[j] === '>') { j += 1; break; }
      if (!ws) throw new Error(`no space before attribute in <${nm[1]}> at ${j}`);
      const am = /^([^\s=/>"'<]+)="([^"<]*)"|^([^\s=/>"'<]+)='([^'<]*)'/.exec(src.slice(j));
      if (!am) throw new Error(`bad attribute in <${nm[1]}>: ${JSON.stringify(src.slice(j, j + 40))}`);
      const name = am[1] ?? am[3], raw = am[2] ?? am[4];
      if (name in attrs) throw new Error(`duplicate attribute ${name} in <${nm[1]}>`);
      checkAmps(raw, `attribute ${name}`);
      attrs[name] = decode(raw);
      j += am[0].length;
    }
    const selfClosing = src[j - 2] === '/';
    const el = { name: nm[1], attrs, parent: stack[stack.length - 1] ?? null };
    elements.push(el);
    if (!stack.length) roots++;
    if (!selfClosing) stack.push(el);
    i = j;
  }
  if (stack.length) throw new Error(`unclosed <${stack[stack.length - 1].name}>`);
  if (roots !== 1 || elements[0]?.name !== 'svg') throw new Error('want exactly one <svg> root');
  return { elements, texts };
}

export const ALLOWED_ELEMENTS = new Set(['svg', 'title', 'desc', 'defs', 'pattern', 'clipPath', 'g', 'rect', 'line', 'path', 'circle', 'text', 'tspan']);
export const CALC_ID = /^(?:natal\.[a-z0-9]+(?:[.-][a-z0-9]+)*|sky\.[a-z-]+|dasha\.[a-z]+(?:\.[a-z]+)?|ch:[a-z0-9.-]+@\d{4}-\d{2}-\d{2})$/;

/** All calc ids drawn, and the attributes of each element that carries one. */
export function calcIds(parsed) {
  const ids = new Set();
  for (const el of parsed.elements) for (const t of (el.attrs['data-calc-id'] ?? '').split(' ').filter(Boolean)) ids.add(t);
  return ids;
}
export const textOf = (parsed) => parsed.texts.map((t) => t.text).join('\n');
