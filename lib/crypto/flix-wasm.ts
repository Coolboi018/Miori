// Minimal WebAssembly interpreter for the FlixCloud per-page key function.
//
// WHY AN INTERPRETER: FlixCloud's embed page ships a small (~400 byte) wasm
// module (`w_payload`), regenerated per page with rotating constants. React
// Native's Hermes has no `WebAssembly`, so the app cannot instantiate it. The
// module only ever exports three tiny functions (`_s`, `_r`, `_c`) built from a
// fixed i32 op subset — enough to run it directly on a JS stack machine.
//
// It is deliberately generic for that subset (not hardcoded constants): every
// page rotates the body, and a hardcoded port would fail on the next load.
// `scripts/check-reanime.ts` runs this interpreter against Node's real
// `WebAssembly` on the same bytes and requires identical output.

type Instr =
  | { op: 'block' | 'loop'; body: Instr[] }
  | { op: 'if'; body: Instr[]; elseBody: Instr[] }
  | { op: 'br' | 'br_if'; depth: number }
  | { op: 'return' }
  | { op: 'local.get' | 'local.set' | 'local.tee' | 'global.get' | 'global.set'; idx: number }
  | { op: 'load8_u' | 'load8_s' | 'load16_u' | 'load' | 'store8' | 'store16' | 'store'; offset: number }
  | { op: 'const'; value: number }
  | { op: 'simple'; code: number };

interface FuncDef {
  params: number;
  locals: number;
  body: Instr[];
}

interface Module {
  funcs: FuncDef[];
  exports: Record<string, number>;
  globals: number[];
  memoryPages: number;
}

class Reader {
  p = 0;
  constructor(private readonly b: Uint8Array) {}
  byte(): number {
    if (this.p >= this.b.length) throw new Error('wasm: unexpected end');
    return this.b[this.p++];
  }
  uleb(): number {
    let r = 0;
    let s = 0;
    let b: number;
    do {
      b = this.byte();
      r |= (b & 0x7f) << s;
      s += 7;
    } while (b & 0x80);
    return r >>> 0;
  }
  sleb(): number {
    let r = 0;
    let s = 0;
    let b: number;
    do {
      b = this.byte();
      r |= (b & 0x7f) << s;
      s += 7;
    } while (b & 0x80);
    if (s < 32 && (b & 0x40)) r |= -(1 << s);
    return r | 0;
  }
  bytes(n: number): Uint8Array {
    const out = this.b.slice(this.p, this.p + n);
    this.p += n;
    return out;
  }
  str(): string {
    const n = this.uleb();
    const raw = this.bytes(n);
    let s = '';
    for (let i = 0; i < raw.length; i++) s += String.fromCharCode(raw[i]);
    return s;
  }
}

function parseInstrs(r: Reader, stopAtElse: boolean): { body: Instr[]; ended: 'end' | 'else' } {
  const out: Instr[] = [];
  for (;;) {
    const code = r.byte();
    switch (code) {
      case 0x0b:
        return { body: out, ended: 'end' };
      case 0x05:
        if (stopAtElse) return { body: out, ended: 'else' };
        throw new Error('wasm: stray else');
      case 0x00:
      case 0x01:
        break;
      case 0x02:
      case 0x03: {
        const bt = r.byte();
        if (bt !== 0x40 && bt !== 0x7f) throw new Error('wasm: unsupported block type');
        const inner = parseInstrs(r, false);
        out.push({ op: code === 0x02 ? 'block' : 'loop', body: inner.body });
        break;
      }
      case 0x04: {
        const bt = r.byte();
        if (bt !== 0x40 && bt !== 0x7f) throw new Error('wasm: unsupported if type');
        const thenPart = parseInstrs(r, true);
        let elsePart: Instr[] = [];
        if (thenPart.ended === 'else') {
          elsePart = parseInstrs(r, false).body;
        }
        out.push({ op: 'if', body: thenPart.body, elseBody: elsePart });
        break;
      }
      case 0x0c:
        out.push({ op: 'br', depth: r.uleb() });
        break;
      case 0x0d:
        out.push({ op: 'br_if', depth: r.uleb() });
        break;
      case 0x0f:
        out.push({ op: 'return' });
        break;
      case 0x10:
        throw new Error('wasm: call not supported');
      case 0x20:
      case 0x21:
      case 0x22:
      case 0x23:
      case 0x24: {
        const idx = r.uleb();
        const op =
          code === 0x20 ? 'local.get' :
          code === 0x21 ? 'local.set' :
          code === 0x22 ? 'local.tee' :
          code === 0x23 ? 'global.get' : 'global.set';
        out.push({ op, idx } as Instr);
        break;
      }
      case 0x28:
      case 0x29:
      case 0x2c:
      case 0x2d:
      case 0x2e:
      case 0x3a:
      case 0x3b: {
        const _align = r.uleb();
        const offset = r.uleb();
        if (code === 0x2d) out.push({ op: 'load8_u', offset });
        else if (code === 0x2c) out.push({ op: 'load8_s', offset });
        else if (code === 0x2e) out.push({ op: 'load16_u', offset });
        else if (code === 0x28) out.push({ op: 'load', offset });
        else if (code === 0x3a) out.push({ op: 'store8', offset });
        else if (code === 0x3b) out.push({ op: 'store16', offset });
        else throw new Error('wasm: unsupported load/store ' + code.toString(16));
        break;
      }
      case 0x36: {
        const _align = r.uleb();
        const offset = r.uleb();
        out.push({ op: 'store', offset });
        break;
      }
      case 0x41:
        out.push({ op: 'const', value: r.sleb() });
        break;
      case 0x45:
      case 0x46:
      case 0x47:
      case 0x48:
      case 0x49:
      case 0x4a:
      case 0x4b:
      case 0x4c:
      case 0x4d:
      case 0x4e:
      case 0x4f:
      case 0x67:
      case 0x68:
      case 0x69:
      case 0x6a:
      case 0x6b:
      case 0x6c:
      case 0x6d:
      case 0x6e:
      case 0x6f:
      case 0x70:
      case 0x71:
      case 0x72:
      case 0x73:
      case 0x74:
      case 0x75:
      case 0x76:
      case 0x77:
      case 0x78:
        out.push({ op: 'simple', code });
        break;
      default:
        throw new Error('wasm: unsupported opcode 0x' + code.toString(16));
    }
  }
}

function parseModule(bytes: Uint8Array): Module {
  if (bytes.length < 8 || bytes[0] !== 0 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) {
    throw new Error('wasm: bad magic');
  }
  const r = new Reader(bytes);
  r.p = 8;
  const types: number[][] = [];
  const funcTypes: number[] = [];
  const funcs: FuncDef[] = [];
  const exports: Record<string, number> = {};
  const globals: number[] = [];
  let memoryPages = 1;

  while (r.p < bytes.length) {
    const id = r.byte();
    const size = r.uleb();
    const end = r.p + size;
    if (id === 1) {
      const n = r.uleb();
      for (let i = 0; i < n; i++) {
        r.byte(); // 0x60
        const pc = r.uleb();
        const params: number[] = [];
        for (let j = 0; j < pc; j++) params.push(r.byte());
        const rc = r.uleb();
        for (let j = 0; j < rc; j++) r.byte();
        types.push(params);
      }
    } else if (id === 3) {
      const n = r.uleb();
      for (let i = 0; i < n; i++) funcTypes.push(r.uleb());
    } else if (id === 5) {
      const n = r.uleb();
      for (let i = 0; i < n; i++) {
        const flags = r.uleb();
        const min = r.uleb();
        if (i === 0) memoryPages = min;
        if (flags & 1) r.uleb();
      }
    } else if (id === 6) {
      const n = r.uleb();
      for (let i = 0; i < n; i++) {
        r.byte(); // valtype
        r.byte(); // mutability
        // init expr: i32.const <n> end (the only shape this module uses)
        let value = 0;
        for (;;) {
          const op = r.byte();
          if (op === 0x41) value = r.sleb();
          else if (op === 0x0b) break;
          else if (op === 0x23) r.uleb();
          else throw new Error('wasm: unsupported global init');
        }
        globals.push(value);
      }
    } else if (id === 7) {
      const n = r.uleb();
      for (let i = 0; i < n; i++) {
        const name = r.str();
        const kind = r.byte();
        const idx = r.uleb();
        if (kind === 0) exports[name] = idx;
      }
    } else if (id === 10) {
      const n = r.uleb();
      for (let i = 0; i < n; i++) {
        const bodySize = r.uleb();
        const bodyEnd = r.p + bodySize;
        const decls = r.uleb();
        let locals = 0;
        for (let j = 0; j < decls; j++) {
          const count = r.uleb();
          r.byte(); // i32
          locals += count;
        }
        const parsed = parseInstrs(r, false);
        r.p = bodyEnd;
        funcs.push({
          params: types[funcTypes[i]]?.length ?? 0,
          locals,
          body: parsed.body,
        });
      }
    }
    r.p = end;
  }
  return { funcs, exports, globals, memoryPages };
}

class BrSignal {
  constructor(public depth: number) {}
}

function runFunction(
  mod: Module,
  fnIndex: number,
  args: number[],
  memory: Uint8Array,
  globals: number[]
): number {
  const fn = mod.funcs[fnIndex];
  if (!fn) throw new Error('wasm: bad function index');
  const locals = new Int32Array(fn.params + fn.locals);
  for (let i = 0; i < args.length && i < fn.params; i++) locals[i] = args[i] | 0;
  const stack: number[] = [];
  let returned: number | undefined;
  let didReturn = false;

  const dv = new DataView(memory.buffer, memory.byteOffset, memory.byteLength);

  const exec = (list: Instr[]): void => {
    for (const ins of list) {
      if (didReturn) return;
      switch (ins.op) {
        case 'block': {
          try {
            exec(ins.body);
          } catch (e) {
            if (e instanceof BrSignal) {
              if (e.depth === 0) break;
              e.depth -= 1;
              throw e;
            }
            throw e;
          }
          break;
        }
        case 'loop': {
          for (;;) {
            try {
              exec(ins.body);
              break;
            } catch (e) {
              if (e instanceof BrSignal) {
                if (e.depth === 0) continue;
                e.depth -= 1;
                throw e;
              }
              throw e;
            }
          }
          break;
        }
        case 'if': {
          const c = stack.pop()!;
          try {
            exec(c ? ins.body : ins.elseBody);
          } catch (e) {
            if (e instanceof BrSignal) {
              if (e.depth === 0) break;
              e.depth -= 1;
              throw e;
            }
            throw e;
          }
          break;
        }
        case 'br':
          throw new BrSignal(ins.depth);
        case 'br_if': {
          const c = stack.pop()!;
          if (c) throw new BrSignal(ins.depth);
          break;
        }
        case 'return':
          didReturn = true;
          returned = stack.length ? stack.pop() : 0;
          return;
        case 'local.get':
          stack.push(locals[ins.idx] | 0);
          break;
        case 'local.set':
          locals[ins.idx] = stack.pop()! | 0;
          break;
        case 'local.tee':
          locals[ins.idx] = stack[stack.length - 1] | 0;
          break;
        case 'global.get':
          stack.push(globals[ins.idx] | 0);
          break;
        case 'global.set':
          globals[ins.idx] = stack.pop()! | 0;
          break;
        case 'const':
          stack.push(ins.value | 0);
          break;
        case 'load8_u': {
          const addr = (stack.pop()! + ins.offset) >>> 0;
          stack.push(memory[addr] ?? 0);
          break;
        }
        case 'load8_s': {
          const addr = (stack.pop()! + ins.offset) >>> 0;
          const v = memory[addr] ?? 0;
          stack.push(v & 0x80 ? v | 0xffffff00 : v);
          break;
        }
        case 'load16_u': {
          const addr = (stack.pop()! + ins.offset) >>> 0;
          stack.push((memory[addr] ?? 0) | ((memory[addr + 1] ?? 0) << 8));
          break;
        }
        case 'load': {
          const addr = (stack.pop()! + ins.offset) >>> 0;
          stack.push(dv.getInt32(addr, true));
          break;
        }
        case 'store8': {
          const v = stack.pop()!;
          const addr = (stack.pop()! + ins.offset) >>> 0;
          memory[addr] = v & 0xff;
          break;
        }
        case 'store16': {
          const v = stack.pop()!;
          const addr = (stack.pop()! + ins.offset) >>> 0;
          memory[addr] = v & 0xff;
          memory[addr + 1] = (v >>> 8) & 0xff;
          break;
        }
        case 'store': {
          const v = stack.pop()!;
          const addr = (stack.pop()! + ins.offset) >>> 0;
          dv.setInt32(addr, v | 0, true);
          break;
        }
        case 'simple': {
          const code = ins.code;
          if (code === 0x45) {
            stack.push(stack.pop()! === 0 ? 1 : 0);
            break;
          }
          const b = stack.pop()! | 0;
          const a = stack.pop()! | 0;
          let out = 0;
          switch (code) {
            case 0x46: out = a === b ? 1 : 0; break;
            case 0x47: out = a !== b ? 1 : 0; break;
            case 0x48: out = a < b ? 1 : 0; break;
            case 0x49: out = (a >>> 0) < (b >>> 0) ? 1 : 0; break;
            case 0x4a: out = a > b ? 1 : 0; break;
            case 0x4b: out = (a >>> 0) > (b >>> 0) ? 1 : 0; break;
            case 0x4c: out = a <= b ? 1 : 0; break;
            case 0x4d: out = (a >>> 0) <= (b >>> 0) ? 1 : 0; break;
            case 0x4e: out = a >= b ? 1 : 0; break;
            case 0x4f: out = (a >>> 0) >= (b >>> 0) ? 1 : 0; break;
            case 0x6a: out = (a + b) | 0; break;
            case 0x6b: out = (a - b) | 0; break;
            case 0x6c: out = Math.imul(a, b); break;
            case 0x6d: out = b === 0 ? 0 : (a / b) | 0; break;
            case 0x6e: out = b === 0 ? 0 : ((a >>> 0) / (b >>> 0)) >>> 0; break;
            case 0x6f: out = b === 0 ? 0 : (a % b) | 0; break;
            case 0x70: out = b === 0 ? 0 : (a >>> 0) % (b >>> 0); break;
            case 0x71: out = a & b; break;
            case 0x72: out = a | b; break;
            case 0x73: out = a ^ b; break;
            case 0x74: out = a << (b & 31); break;
            case 0x75: out = a >> (b & 31); break;
            case 0x76: out = (a >>> (b & 31)) | 0; break;
            case 0x77: {
              const s = b & 31;
              out = ((a << s) | (a >>> ((32 - s) & 31))) | 0;
              break;
            }
            case 0x78: {
              const s = b & 31;
              out = ((a >>> s) | (a << ((32 - s) & 31))) | 0;
              break;
            }
            case 0x67: {
              let n = 0;
              let v = a;
              if (v === 0) n = 32;
              else for (let i = 31; i >= 0 && !(v & (1 << i)); i--) n++;
              out = n;
              break;
            }
            case 0x68: {
              let n = 0;
              let v = a;
              if (v === 0) n = 32;
              else for (let i = 0; i < 32 && !(v & (1 << i)); i++) n++;
              out = n;
              break;
            }
            case 0x69: {
              let n = 0;
              let v = a >>> 0;
              while (v) { n += v & 1; v >>>= 1; }
              out = n;
              break;
            }
            default:
              throw new Error('wasm: unsupported simple op ' + code.toString(16));
          }
          stack.push(out | 0);
          break;
        }
      }
    }
  };

  try {
    exec(fn.body);
  } catch (e) {
    if (e instanceof BrSignal) {
      // branch out of the function body is a return
      if (e.depth === 0) return stack.length ? stack.pop()! | 0 : 0;
      throw e;
    }
    throw e;
  }
  return didReturn ? (returned ?? 0) : stack.length ? stack.pop()! | 0 : 0;
}

/** Decode standard base64 (accepts -_ and missing padding). */
export function base64ToBytes(input: string): Uint8Array {
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let b64 = input.replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/=]/g, '');
  while (b64.length % 4) b64 += '=';
  const out: number[] = [];
  for (let i = 0; i < b64.length; i += 4) {
    const c0 = B64.indexOf(b64[i]);
    const c1 = B64.indexOf(b64[i + 1]);
    const c2 = b64[i + 2] === '=' ? 0 : B64.indexOf(b64[i + 2]);
    const c3 = b64[i + 3] === '=' ? 0 : B64.indexOf(b64[i + 3]);
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) throw new Error('bad base64');
    const n = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out.push((n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff);
  }
  let pad = 0;
  if (b64.endsWith('==')) pad = 2;
  else if (b64.endsWith('=')) pad = 1;
  return new Uint8Array(out.slice(0, out.length - pad));
}

/**
 * Run the page's `w_payload` module exactly like FlixCloud's `Br()`:
 * put frag1 at 1000, frag2 after it, iv after that, output after that;
 * `_s(selector)` then `_r(...)`; read the output bytes.
 */
export function runFlixWasm(
  wPayloadB64: string,
  frag1: Uint8Array,
  frag2: Uint8Array,
  iv: Uint8Array,
  selector: number
): Uint8Array {
  const bytes = base64ToBytes(wPayloadB64);
  const mod = parseModule(bytes);
  const memory = new Uint8Array(Math.max(1, mod.memoryPages) * 65536);
  const globals = mod.globals.slice();
  const sIdx = mod.exports['_s'];
  const rIdx = mod.exports['_r'];
  if (sIdx === undefined || rIdx === undefined) throw new Error('wasm: missing exports');
  runFunction(mod, sIdx, [selector | 0], memory, globals);
  const A = frag1.length;
  const k = 1000;
  const eOff = k + A;
  const mOff = eOff + frag2.length;
  const bOff = mOff + iv.length;
  memory.set(frag1, k);
  memory.set(frag2, eOff);
  memory.set(iv, mOff);
  runFunction(mod, rIdx, [k, eOff, mOff, bOff, A], memory, globals);
  return memory.slice(bOff, bOff + A);
}
