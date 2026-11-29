import { spawnSync } from 'node:child_process'
import { clampTimeout, runSandboxedAsync } from './sandbox'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { RunReport, RunRequest } from './code'
import { materializeTests } from './code'

type Lang = 'javascript' | 'cpp' | 'java'

function norm(s: string) {
  return s
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .join('\n')
    .trim()
}

/** Tolerant stdout compare for ACM-style judging. */
export function compareStdout(got: string, expected: string): boolean {
  const g = norm(String(got ?? ''))
  const e = norm(String(expected ?? ''))
  if (g === e) return true
  const gn = Number(g)
  const en = Number(e)
  return Number.isFinite(gn) && Number.isFinite(en) && Math.abs(gn - en) < 1e-6
}

function toolAvailable(cmd: string): boolean {
  const out = spawnSync('sh', ['-c', `command -v ${cmd}`], { encoding: 'utf8', timeout: 5000 })
  return out.status === 0 && Boolean(String(out.stdout ?? '').trim())
}

let cachedAvail: { at: number; value: ReturnType<typeof probeLanguages> } | null = null

function probeLanguages() {
  return {
    python: true,
    javascript: toolAvailable('node'),
    cpp: toolAvailable('g++') || toolAvailable('c++'),
    java: toolAvailable('javac') && toolAvailable('java'),
  }
}

/** Toolchain availability, memoized for 60s so per-question checks stay cheap. */
export function languageAvailability() {
  const now = Date.now()
  if (!cachedAvail || now - cachedAvail.at > 60_000) cachedAvail = { at: now, value: probeLanguages() }
  return cachedAvail.value
}

/** Default wall-clock limit per language (compile is outside this budget). */
export function defaultTimeLimitMs(language: string): number {
  if (language === 'java') return 6000
  if (language === 'cpp') return 4000
  return 3000
}

function baseReport(cases: RunReport['cases'], stdout: string, stderr: string, durationMs: number): RunReport {
  return { status: 'ok', cases, stdout, stderr, durationMs }
}

function errReport(message: string, durationMs = 0): RunReport {
  return { status: 'runtime_error', cases: [], stdout: '', stderr: message, durationMs }
}

/** Build a JS harness that calls a function or drives a class through an operation sequence. */
function jsHarness(req: RunRequest, mode: 'function' | 'class'): string {
  const tests = JSON.stringify(req.tests ?? [])
  const fn = JSON.stringify(req.functionName ?? 'solve')
  const fnIdent = req.functionName ?? 'solve'
  // new Function runs in global scope, so candidate code cannot close over the harness's
  // module-level __TESTS (hidden expected values) or __out. console.log/JSON.stringify are
  // captured up front so overriding them cannot forge the result marker.
  const userSource = JSON.stringify(`${req.code}\n;return typeof ${fnIdent} !== 'undefined' ? ${fnIdent} : undefined`)
  return `const __print = console.log.bind(console)
const __stringify = JSON.stringify.bind(JSON)
const __TESTS = ${tests}
const __FN_NAME = ${fn}

function __cmp(got, exp) {
  if (__stringify(got) === __stringify(exp)) return true
  const norm = (v) => String(v ?? '').trim().split('\\n').map((l) => l.replace(/\\s+$/, '')).join('\\n')
  const g = norm(got), e = norm(exp)
  if (g === e) return true
  const gn = Number(g), en = Number(e)
  return Number.isFinite(gn) && Number.isFinite(en) && Math.abs(gn - en) < 1e-6
}
function __deep(a, b) {
  if (a == null && b == null) return true
  if (a === b) return true
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-6
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => __deep(x, b[i]))
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a), kb = Object.keys(b)
    return ka.length === kb.length && ka.every((k) => __deep(a[k], b[k]))
  }
  return false
}
const __checkTwoSum = (got, args) => {
  const [nums, target] = args
  if (!Array.isArray(got) || got.length !== 2) return 'expected a pair of indices, got ' + JSON.stringify(got)
  const [i, j] = got.map(Number)
  if (!Number.isInteger(i) || !Number.isInteger(j)) return 'indices must be integers: ' + JSON.stringify(got)
  if (i < 0 || j < 0 || i >= nums.length || j >= nums.length) return 'index out of range: ' + JSON.stringify(got)
  if (i === j) return 'the same element was used twice: ' + JSON.stringify(got)
  if (nums[i] + nums[j] !== target) return 'nums[' + i + '] + nums[' + j + '] = ' + (nums[i] + nums[j]) + ', expected ' + target
  return ''
}
const __out = []
try {
  const __FN = new Function(${userSource})()
  if (typeof __FN !== 'function') throw new Error('function or class not found: ' + __FN_NAME)
  for (const __t of __TESTS) {
    try {
      if (${JSON.stringify(mode)} === 'class') {
        const ops = __t.ops || []
        const args = __t.arguments || []
        let obj = null
        const got = []
        for (let i = 0; i < ops.length; i++) {
          const a = args[i] || []
          if (obj === null) { obj = new __FN(...a); got.push(null) }
          else { got.push(obj[ops[i]](...a)) }
        }
        __out.push({ id: __t.id, passed: __deep(got, __t.expected), hidden: !!__t.hidden, got })
      } else {
        const args = __t.args !== undefined ? __t.args : [__t.input]
        const got = __FN(...args)
        if (__t.check === 'two_sum') {
          const why = __checkTwoSum(got, args)
          __out.push({ id: __t.id, passed: why === '', hidden: !!__t.hidden, got, error: why || undefined })
        } else {
          __out.push({ id: __t.id, passed: __deep(got, __t.expected), hidden: !!__t.hidden, got })
        }
      }
    } catch (e) {
      __out.push({ id: __t.id, passed: false, hidden: !!__t.hidden, error: String(e && e.stack || e).slice(-1200) })
    }
  }
} catch (e) {
  __out.push({ id: '__compile__', passed: false, hidden: false, error: String(e && e.stack || e).slice(-1200) })
}
__print('__IFG_RESULTS__' + __stringify(__out))
`
}


/** Infer a C++ type from a JSON sample value. Returns null when the shape is unsupported. */
function cppType(v: unknown): string | null {
  if (v === null || v === undefined) return 'int'
  if (typeof v === 'boolean') return 'bool'
  if (typeof v === 'number') {
    if (Number.isInteger(v)) return Number(v) >= -2147483648 && Number(v) <= 2147483647 ? 'int' : 'long long'
    return 'double'
  }
  if (typeof v === 'string') return 'std::string'
  if (Array.isArray(v)) {
    const inner = v.length ? cppType(v[0]) : 'int'
    if (!inner) return null
    const allSame = v.every((x) => cppType(x) === inner)
    return allSame ? `std::vector<${inner}>` : null
  }
  return null
}

/** Render a JSON value as a C++ initializer for the inferred type. */
function cppLiteral(v: unknown, type: string): string {
  if (type === 'bool') return v ? 'true' : 'false'
  if (type === 'double') return `${Number(v)}`
  if (type === 'long long') return `${Math.trunc(Number(v))}LL`
  if (type === 'int') return `${Math.trunc(Number(v))}`
  if (type === 'std::string') return JSON.stringify(String(v))
  const m = type.match(/^std::vector<(.*)>$/)
  if (m && Array.isArray(v)) return `std::vector<${m[1]}>{${v.map((x) => cppLiteral(x, m[1])).join(', ')}}`
  return '0'
}

/**
 * C++ harness for function/class modes: the test data is emitted as typed literals,
 * the call goes through a `void`-aware wrapper, and each case prints canonical JSON
 * that Node compares against `expected` (so non-unique answers stay semantically checked).
 */
function cppHarness(req: RunRequest, mode: 'function' | 'class', dir: string): string {
  const tests = req.tests ?? []
  const fn = req.functionName ?? 'solve'
  const body: string[] = []
  for (const t of tests) {
    body.push(`  { // ${t.id}`)
    body.push('    const size_t __start = __res.size();')
    body.push('    try {')
    if (mode === 'class') {
      const ops = (t as any).ops ?? []
      const args = ((t as any).arguments ?? []) as unknown[][]
      const ctorArgs = args[0] ?? []
      const ctorTypes = ctorArgs.map((a) => cppType(a))
      if (ctorTypes.some((x) => !x)) {
        body.push(`      __fail("${t.id}", "unsupported constructor argument type");`)
        body.push('    } catch (...) {}')
        body.push('  }')
        continue
      }
      const decls = ctorArgs.map((a, i) => `      ${ctorTypes[i]} a${i} = ${cppLiteral(a, ctorTypes[i] as string)};`).join('\n')
      body.push(decls)
      body.push(`      ${fn} obj(${ctorArgs.map((_, i) => `a${i}`).join(', ')});`)
      body.push('      __res.push_back("null"); // the constructor itself is not part of the answer sequence')
      // A long operation sequence would produce thousands of statements (slow to compile):
      // write it to a side file and dispatch through a typed loop instead.
      const heavy = ops.length > 200
      if (heavy) {
        const lines: string[] = [`${ops.length - 1}`]
        const sigs = new Map<string, Map<number, string[]>>()
        ops.slice(1).forEach((op: string, i: number) => {
          const callArgs = (args[i + 1] ?? []) as unknown[]
          const types = callArgs.map((a) => cppType(a) ?? 'int')
          sigs.set(op, sigs.get(op) ?? new Map())
          sigs.get(op)!.set(callArgs.length, types)
          // No arity token: the dispatch below is generated per (op, arity) and reads exactly that many args.
          lines.push(`${op} ${callArgs.map((a, k) => cppLiteral(a, types[k])).join(' ')}`.trim())
        })
        const file = `${t.id}.txt`
        fs.writeFileSync(path.join(dir, file), lines.join('\n') + '\n')
        body.push(`      { std::ifstream __f(${JSON.stringify(file)}); int __n; __f >> __n;`)
        body.push('        for (int __i = 0; __i < __n; __i++) { std::string __op; __f >> __op;')
        let first = true
        for (const [op, byArity] of sigs) {
          for (const [arity, types] of byArity) {
            body.push(`        ${first ? 'if' : 'else if'} (__op == ${JSON.stringify(op)} && ${arity} == ${arity}) {`)
            for (let k = 0; k < arity; k++) body.push(`          ${types[k]} x${k}; __f >> x${k};`)
            body.push(`          __emit(__res, [&]{ return obj.${op}(${Array.from({ length: arity }, (_, k) => `x${k}`).join(', ')}); });`)
            body.push('        }')
            first = false
          }
        }
        body.push('        } }')
      }
      ops.slice(1).forEach((op: string, i: number) => {
        if (ops.length > 200) return // driven by the typed loop below
        const callArgs = (args[i + 1] ?? []) as unknown[]
        const types = callArgs.map((a) => cppType(a))
        if (types.some((x) => !x)) {
          body.push(`      __fail("${t.id}", "unsupported argument type for ${op}");`)
          return
        }
        const nested = callArgs.map((a, k) => `b${i}_${k}`)
        callArgs.forEach((a, k) => body.push(`      ${types[k]} b${i}_${k} = ${cppLiteral(a, types[k] as string)};`))
        body.push(`      __emit(__res, [&]{ return obj.${op}(${nested.join(', ')}); });`)
      })
    } else {
      const args = ((t as any).args ?? ((t as any).input !== undefined ? [(t as any).input] : [])) as unknown[]
      const types = args.map((a) => cppType(a))
      if (types.some((x) => !x)) {
        body.push(`      __fail("${t.id}", "unsupported argument type");`)
        body.push('    } catch (...) {}')
        body.push('  }')
        continue
      }
      args.forEach((a, i) => body.push(`      ${types[i]} a${i} = ${cppLiteral(a, types[i] as string)};`))
      body.push(`      __emit(__res, [&]{ return ${fn}(${args.map((_, i) => `a${i}`).join(', ')}); });`)
    }
    body.push(`      __ok("${t.id}", __join(__res, __start));`)
    body.push('    } catch (const std::exception& e) {')
    body.push(`      __fail("${t.id}", std::string("runtime error: ") + e.what());`)
    body.push('    } catch (...) {')
    body.push(`      __fail("${t.id}", "runtime error");`)
    body.push('    }')
    body.push('  }')
  }
  return `#include <iostream>
#include <fstream>
#include <vector>
#include <string>
#include <sstream>
#include <type_traits>
#include <utility>
#include <map>
#include <unordered_map>
#include <set>
#include <unordered_set>
#include <queue>
#include <stack>
#include <deque>
#include <list>
#include <algorithm>
#include <numeric>
#include <climits>
#include <cmath>

${req.code}

static std::vector<std::string> __res;

static std::string __enc(int v) { return std::to_string(v); }
static std::string __enc(long long v) { return std::to_string(v); }
static std::string __enc(unsigned v) { return std::to_string(v); }
static std::string __enc(bool v) { return v ? "true" : "false"; }
static std::string __enc(double v) { std::ostringstream o; o << v; return o.str(); }
static std::string __quote(const std::string& v) { return std::string(1, '"') + v + std::string(1, '"'); }
static std::string __enc(const std::string& v) { return __quote(v); }
static std::string __enc(const char* v) { return __quote(std::string(v)); }
template <class A, class B>
static std::string __enc(const std::pair<A, B>& p) { return "[" + __enc(p.first) + "," + __enc(p.second) + "]"; }
template <class T>
static std::string __enc(const std::vector<T>& v) {
  std::string o = "[";
  for (size_t i = 0; i < v.size(); i++) { if (i) o += ","; o += __enc(v[i]); }
  return o + "]";
}

template <class F>
static void __emit(std::vector<std::string>& out, F&& fn) {
  using R = decltype(fn());
  if constexpr (std::is_void_v<R>) { fn(); out.push_back("null"); }
  else { out.push_back(__enc(fn())); }
}

static std::string __join(const std::vector<std::string>& v, size_t from) {
  std::string o = "[";
  for (size_t i = from; i < v.size(); i++) { if (i > from) o += ","; o += v[i]; }
  return o + "]";
}

static void __ok(const std::string& id, const std::string& out) {
  std::cout << "__IFG_CASE__{\\"id\\":\\"" << id << "\\",\\"out\\":" << out << "}\\n";
}
static void __fail(const std::string& id, const std::string& msg) {
  std::string esc;
  for (char c : msg) { if (c == '\\\\' || c == '"' || c == '\\n') { esc += '\\\\'; if (c == '\\n') { esc += 'n'; continue; } } esc += c; }
  std::cout << "__IFG_CASE__{\\"id\\":\\"" << id << "\\",\\"error\\":\\"" << esc << "\\"}\\n";
}

int main() {
${body.join('\n')}
  std::cout.flush();
  return 0;
}
`
}

/**
 * Big array arguments (stress cases) are written to a side file: a 200k-element
 * literal would blow javac's method/code size limits.
 */
function javaArgLiteral(v: unknown, dir?: string, file?: string): string {
  if (Array.isArray(v) && v.length > 512 && v.every((x) => Number.isInteger(x)) && dir && file) {
    const target = path.join(dir, file)
    fs.writeFileSync(target, `${v.length}\n${v.join(' ')}\n`)
    return `__readInts(${JSON.stringify(target)})`
  }
  if (v === null || v === undefined) return 'null'
  if (Array.isArray(v)) {
    if (!v.length) return 'new int[]{}'
    const first = v[0]
    if (Array.isArray(first)) return `new Object[]{${v.map((x) => javaArgLiteral(x)).join(', ')}}`
    if (typeof first === 'string') return `new String[]{${v.map((x) => JSON.stringify(String(x))).join(', ')}}`
    if (typeof first === 'boolean') return `new boolean[]{${v.map((x) => (x ? 'true' : 'false')).join(', ')}}`
    if (Number.isInteger(first) && v.every((x) => Number.isInteger(x) && Math.abs(Number(x)) < 2 ** 31)) {
      return `new int[]{${v.map((x) => Math.trunc(Number(x))).join(', ')}}`
    }
    if (Number.isInteger(first)) return `new long[]{${v.map((x) => `${Math.trunc(Number(x))}L`).join(', ')}}`
    return `new double[]{${v.map((x) => Number(x)).join(', ')}}`
  }
  if (typeof v === 'string') return JSON.stringify(v)
  if (typeof v === 'boolean') return v ? 'Boolean.TRUE' : 'Boolean.FALSE'
  const n = Number(v)
  if (!Number.isInteger(n)) return `Double.valueOf(${n})`
  return Math.abs(n) < 2 ** 31 ? `Integer.valueOf(${n})` : `Long.valueOf(${n}L)`
}

/**
 * Java harness for function/class modes. Reflection resolves the declared parameter
 * types, so boxed ints/longs/strings/arrays and void methods all work without codegen
 * per signature.
 */
function javaHarness(req: RunRequest, mode: 'function' | 'class', dir: string): string {
  const tests = req.tests ?? []
  const fn = req.functionName ?? 'solve'
  const cases: string[] = []
  for (const t of tests) {
    if (mode === 'class') {
      const ops = (t as any).ops ?? []
      const args = ((t as any).arguments ?? []) as unknown[][]
      const ctor = (args[0] ?? []).map((a, k) => javaArgLiteral(a, dir, `${t.id}-ctor${k}.txt`))
      // A long operation sequence would exceed javac's method size limit: stream it from a file.
      if (ops.length > 200) {
        const rel = `${t.id}.ops.txt`
        const lines = [`${ops.length - 1}`]
        ops.slice(1).forEach((op: string, i: number) => {
          const callArgs = (args[i + 1] ?? []) as unknown[]
          lines.push(`${op} ${callArgs.length} ${callArgs.map((a) => (Array.isArray(a) ? 0 : Math.trunc(Number(a)))).join(' ')}`.trim())
        })
        fs.writeFileSync(path.join(dir, rel), lines.join('\n') + '\n')
        cases.push(`    try {
      int start = out.size();
      out.add("null"); // the constructor itself is not part of the answer sequence
      Object obj = __ctor(${JSON.stringify(fn)}, new Object[]{${ctor.join(', ')}});
      try (Scanner sc = new Scanner(new java.io.File(${JSON.stringify(rel)}))) {
        int n = sc.nextInt();
        for (int i = 0; i < n; i++) {
          String op = sc.next();
          int argc = sc.nextInt();
          Object[] a = new Object[argc];
          for (int k = 0; k < argc; k++) a[k] = Integer.valueOf(sc.nextInt());
          obj = __call(obj, op, a);
        }
      }
      __ok(${JSON.stringify(t.id)}, start);
    } catch (Throwable e) { __fail(${JSON.stringify(t.id)}, e); }`)
      } else {
        const calls: string[] = []
        ops.slice(1).forEach((op: string, i: number) => {
          const callArgs = ((args[i + 1] ?? []) as unknown[]).map((a, k) => javaArgLiteral(a, dir, `${t.id}-op${i}${k}.txt`))
          calls.push(`      obj = __call(obj, ${JSON.stringify(op)}, new Object[]{${callArgs.join(', ')}});`)
        })
        cases.push(`    try {
      int start = out.size();
      out.add("null"); // the constructor itself is not part of the answer sequence
      Object obj = __ctor(${JSON.stringify(fn)}, new Object[]{${ctor.join(', ')}});
${calls.join('\n')}
      __ok(${JSON.stringify(t.id)}, start);
    } catch (Throwable e) { __fail(${JSON.stringify(t.id)}, e); }`)
      }
    } else {
      const args = ((t as any).args ?? ((t as any).input !== undefined ? [(t as any).input] : [])) as unknown[]
      const callArgs = args.map((a, k) => javaArgLiteral(a, dir, `${t.id}-arg${k}.txt`))
      cases.push(`    try {
      int start = out.size();
      __invoke(${JSON.stringify(fn)}, new Object[]{${callArgs.join(', ')}});
      __ok(${JSON.stringify(t.id)}, start);
    } catch (Throwable e) { __fail(${JSON.stringify(t.id)}, e); }`)
    }
  }
  const userCode = String(req.code ?? '')
    .replace(/^\s*public\s+(?=(final\s+)?(class|interface|enum)\s)/gm, '')
    .replace(/^\s*package\s+[^;]+;/gm, '')
  return `import java.lang.reflect.*;
import java.util.*;

${userCode}

public class Harness {
  static final List<String> out = new ArrayList<>();

  static int[] __readInts(String file) {
    try {
      Scanner sc = new Scanner(new java.io.File(file));
      int n = sc.nextInt();
      int[] a = new int[n];
      for (int i = 0; i < n; i++) a[i] = sc.nextInt();
      sc.close();
      return a;
    } catch (java.io.IOException e) {
      throw new RuntimeException("cannot read test data: " + file, e);
    }
  }

  static Object coerce(Object v, Class<?> t) {
    if (v == null) return null;
    if (t.isInstance(v)) return v;
    if (v instanceof Number) {
      Number n = (Number) v;
      if (t == int.class || t == Integer.class) return n.intValue();
      if (t == long.class || t == Long.class) return n.longValue();
      if (t == double.class || t == Double.class) return n.doubleValue();
      if (t == float.class || t == Float.class) return n.floatValue();
    }
    if (v instanceof Object[]) {
      Object[] a = (Object[]) v;
      if (t.isArray()) {
        Class<?> ct = t.getComponentType();
        Object arr = java.lang.reflect.Array.newInstance(ct, a.length);
        for (int i = 0; i < a.length; i++) java.lang.reflect.Array.set(arr, i, coerce(a[i], ct));
        return arr;
      }
      if (List.class.isAssignableFrom(t) || t == Object.class) return new ArrayList<>(Arrays.asList(a));
    }
    if (v instanceof String && (t == char.class || t == Character.class)) return ((String) v).charAt(0);
    return v;
  }

  static Method find(Class<?> cls, String name, int argc) {
    for (Method m : cls.getMethods()) {
      if (m.getName().equals(name) && m.getParameterCount() == argc) return m;
    }
    for (Method m : cls.getDeclaredMethods()) {
      if (m.getName().equals(name) && m.getParameterCount() == argc) { m.setAccessible(true); return m; }
    }
    throw new RuntimeException("method not found: " + name + "/" + argc);
  }

  static Object ctorOf(Class<?> cls, Object[] args) throws Exception {
    for (Constructor<?> c : cls.getDeclaredConstructors()) {
      if (c.getParameterCount() == args.length) {
        c.setAccessible(true);
        Class<?>[] pt = c.getParameterTypes();
        Object[] conv = new Object[args.length];
        for (int i = 0; i < args.length; i++) conv[i] = coerce(args[i], pt[i]);
        return c.newInstance(conv);
      }
    }
    throw new RuntimeException("constructor not found for " + cls.getSimpleName());
  }

  static Object __ctor(String clsName, Object[] args) throws Exception {
    return ctorOf(Class.forName(clsName), args);
  }

  static Object __call(Object target, String name, Object[] args) throws Exception {
    Method m = find(target.getClass(), name, args.length);
    Class<?>[] pt = m.getParameterTypes();
    Object[] conv = new Object[args.length];
    for (int i = 0; i < args.length; i++) conv[i] = coerce(args[i], pt[i]);
    Object r = m.invoke(target, conv);
    out.add(enc(r));
    return target;
  }

  static Class<?> resolve(String name) {
    String[] candidates = { "Solution", "Main", "App", Character.toUpperCase(name.charAt(0)) + name.substring(1), name };
    for (String c : candidates) {
      try { return Class.forName(c); } catch (Throwable ignored) { }
    }
    throw new RuntimeException("class not found: tried Solution / Main / " + name);
  }

  static void __invoke(String name, Object[] args) throws Exception {
    Class<?> cls = resolve(name);
    Method m = find(cls, name, args.length);
    Class<?>[] pt = m.getParameterTypes();
    Object[] conv = new Object[args.length];
    for (int i = 0; i < args.length; i++) conv[i] = coerce(args[i], pt[i]);
    // LeetCode-style code is an instance method on a stateless class: instantiate it.
    Object receiver = null;
    if (!Modifier.isStatic(m.getModifiers())) {
      Constructor<?> c = cls.getDeclaredConstructor();
      c.setAccessible(true);
      receiver = c.newInstance();
    }
    Object r = m.invoke(receiver, conv);
    out.add(enc(r));
  }

  static String enc(Object o) {
    if (o == null) return "null";
    if (o instanceof String) return "\\"" + ((String) o).replace("\\\\", "\\\\\\\\").replace("\\"", "\\\\\\"") + "\\"";
    if (o instanceof Character) return "\\"" + o + "\\"";
    if (o instanceof Boolean || o instanceof Number) return String.valueOf(o);
    if (o instanceof int[]) return Arrays.toString((int[]) o).replace(" ", "");
    if (o instanceof long[]) return Arrays.toString((long[]) o).replace(" ", "");
    if (o instanceof double[]) return Arrays.toString((double[]) o).replace(" ", "");
    if (o instanceof boolean[]) return Arrays.toString((boolean[]) o).replace(" ", "");
    if (o instanceof Object[]) return enc(Arrays.asList((Object[]) o));
    if (o instanceof Collection) {
      StringBuilder b = new StringBuilder("[");
      boolean first = true;
      for (Object x : (Collection<?>) o) { if (!first) b.append(','); first = false; b.append(enc(x)); }
      return b.append(']').toString();
    }
    return "\\"" + String.valueOf(o) + "\\"";
  }

  static void __ok(String id, int from) {
    StringBuilder b = new StringBuilder("[");
    for (int i = from; i < out.size(); i++) { if (i > from) b.append(','); b.append(out.get(i)); }
    b.append(']');
    System.out.println("__IFG_CASE__{\\"id\\":\\"" + id + "\\",\\"out\\":" + b + "}");
  }

  static void __fail(String id, Throwable e) {
    String msg = String.valueOf(e.getMessage() == null ? e.toString() : e.getMessage()).replace("\\\\", "\\\\\\\\").replace("\\"", "\\\\\\"").replace("\\n", " ");
    System.out.println("__IFG_CASE__{\\"id\\":\\"" + id + "\\",\\"error\\":\\"" + msg + "\\"}");
  }

  public static void main(String[] args) {
${cases.join('\n')}
  }
}
`
}

/** Turn `__IFG_CASE__` lines into case results, comparing against `expected` in Node. */
function harnessReport(stdout: string, stderr: string, tests: RunRequest['tests'], durationMs: number, mode: 'function' | 'class' = 'function'): RunReport {
  const results = new Map<string, { out?: string; error?: string }>()
  for (const line of stdout.split('\n')) {
    const at = line.indexOf('__IFG_CASE__')
    if (at < 0) continue
    try {
      const parsed = JSON.parse(line.slice(at + '__IFG_CASE__'.length).trim())
      // `parsed.out` is already decoded JSON: re-encode it so the comparison path stays string-based.
      results.set(String(parsed.id), { out: parsed.out === undefined ? undefined : JSON.stringify(parsed.out), error: parsed.error })
    } catch {
      /* ignore malformed line */
    }
  }
  const cases = (tests ?? []).map((t) => {
    const got = results.get(String(t.id))
    if (!got) return { id: t.id, passed: false, hidden: Boolean(t.hidden), timeMs: 0, error: 'case did not run (timeout or crash)' }
    if (got.error) return { id: t.id, passed: false, hidden: Boolean(t.hidden), timeMs: 0, error: got.error }
    // The harness reports every call result; function mode has exactly one.
    const raw = got.out ?? ''
    let value = raw
    try {
      const arr = JSON.parse(raw)
      value = JSON.stringify(mode === 'class' ? arr : Array.isArray(arr) ? arr[0] : arr)
    } catch {
      /* keep raw */
    }
    if ((t as any).check === 'two_sum') {
      const why = checkTwoSumJson(value, (t as any).args ?? [])
      return { id: t.id, passed: why === '', hidden: Boolean(t.hidden), timeMs: 0, stdout: got.out, error: why || undefined }
    }
    const ok = compareJson(value, t.expected)
    return { id: t.id, passed: ok, hidden: Boolean(t.hidden), timeMs: 0, stdout: value }
  })
  return { status: 'ok', cases, stdout: stdout.split('__IFG_CASE__')[0], stderr, durationMs }
}

/** Validate a two-sum answer decoded from JSON without relying on a favourite index order. */
function checkTwoSumJson(out: string, args: unknown[]): string {
  let got: unknown
  try {
    got = JSON.parse(out)
  } catch {
    return 'answer was not valid JSON: ' + out.slice(0, 80)
  }
  const nums = (args[0] ?? []) as number[]
  const target = Number(args[1])
  if (!Array.isArray(got) || got.length !== 2) return 'expected a pair of indices, got ' + JSON.stringify(got)
  const [i, j] = got.map(Number)
  if (!Number.isInteger(i) || !Number.isInteger(j)) return 'indices must be integers: ' + JSON.stringify(got)
  if (i < 0 || j < 0 || i >= nums.length || j >= nums.length) return 'index out of range: ' + JSON.stringify(got)
  if (i === j) return 'the same element was used twice: ' + JSON.stringify(got)
  if (nums[i] + nums[j] !== target) return `nums[${i}] + nums[${j}] = ${nums[i] + nums[j]}, expected ${target}`
  return ''
}

/** Structural comparison of a JSON-encoded result with the expected value. */
function compareJson(got: string, expected: unknown): boolean {
  const norm = (x: unknown): unknown => {
    if (typeof x === 'string') return x
    if (Array.isArray(x)) return x.map(norm)
    if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x as Record<string, unknown>).map(([k, v]) => [k, norm(v)]))
    return x
  }
  try {
    return JSON.stringify(norm(JSON.parse(got))) === JSON.stringify(norm(expected))
  } catch {
    return compareStdout(got, String(expected ?? ''))
  }
}

/**
 * Run non-Python languages in a subprocess (always killable by timeout).
 * JS, C++ and Java support function/class/stdin.
 */
export async function runMultiLanguage(rawReq: RunRequest): Promise<RunReport> {
  const req = materializeTests(rawReq)
  const language = (req.language ?? 'python') as Lang | 'python'
  if (language === 'python') return errReport('runMultiLanguage does not handle python')
  const started = Date.now()
  const mode = req.mode ?? (req.functionName ? 'function' : 'stdin')
  const timeMs = clampTimeout(req.limits?.timeMs ?? 3000)
  const tests = req.tests ?? []
  const avail = languageAvailability()
  if (language === 'javascript' && !avail.javascript) return errReport('node runtime not found')
  if (language === 'cpp' && !avail.cpp) return errReport('g++/c++ compiler not found')
  if (language === 'java' && !avail.java) return errReport('javac/java not found')

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ifg-run-'))
  try {
    if (language === 'javascript') {
      if (mode === 'stdin') {
        const file = path.join(dir, 'main.mjs')
        fs.writeFileSync(file, req.code)
        const cases: { id: string; passed: boolean; hidden: boolean; timeMs: number; error?: string; stdout?: string }[] = []
        for (const t of tests) {
          const r = await runSandboxedAsync('node', [file], { cwd: dir, input: String(t.input ?? ''), timeMs, maxBuffer: 8 * 1024 * 1024 })
          if (r.timedOut) cases.push({ id: t.id, passed: false, hidden: Boolean(t.hidden), timeMs, error: 'timeout' })
          else cases.push({ id: t.id, passed: compareStdout(r.stdout ?? '', String(t.expected ?? '')), hidden: Boolean(t.hidden), timeMs: 0, stdout: r.stdout ?? '' })
        }
        if (!cases.length) {
          const r = await runSandboxedAsync('node', [file], { cwd: dir, input: '', timeMs })
          if (r.timedOut) return { status: 'timeout', cases: [], stdout: '', stderr: 'timeout', durationMs: Date.now() - started }
          return baseReport([], r.stdout ?? '', r.stderr ?? '', Date.now() - started)
        }
        return baseReport(cases, '', '', Date.now() - started)
      }
      const file = path.join(dir, 'harness.mjs')
      fs.writeFileSync(file, jsHarness(req, mode))
      const r = await runSandboxedAsync('node', [file], { cwd: dir, timeMs, maxBuffer: 8 * 1024 * 1024 })
      if (r.timedOut) return { status: 'timeout', cases: [], stdout: '', stderr: 'timeout', durationMs: Date.now() - started }
      const out = String(r.stdout ?? '')
      // Last marker wins: anything the candidate printed earlier stays plain stdout.
      const marker = out.lastIndexOf('__IFG_RESULTS__')
      if (marker < 0) return baseReport([], out, String(r.stderr ?? ''), Date.now() - started)
      try {
        const parsed = JSON.parse(out.slice(marker + '__IFG_RESULTS__'.length).trim().split('\n')[0])
        if (!Array.isArray(parsed)) throw new Error('not an array')
        const expectedIds = tests.map((t) => String(t.id)).sort()
        const gotIds = parsed.map((c: any) => String(c?.id)).sort()
        const compileOnly = gotIds.length === 1 && gotIds[0] === '__compile__'
        if (expectedIds.length && !compileOnly && (gotIds.length !== expectedIds.length || gotIds.some((id: string, i: number) => id !== expectedIds[i]))) {
          return errReport('测试结果与用例集不符', Date.now() - started)
        }
        const cases = parsed.map((c: any) => ({ id: c.id, passed: Boolean(c.passed), hidden: Boolean(c.hidden), timeMs: 0, error: c.error }))
        const compile = parsed.find((c: any) => c.id === '__compile__')
        return { status: compile ? 'compile_error' : 'ok', cases, stdout: out.slice(0, marker), stderr: compile?.error ?? String(r.stderr ?? ''), durationMs: Date.now() - started }
      } catch {
        return errReport('failed to parse results', Date.now() - started)
      }
    }

    if (language === 'cpp') {
      if (mode !== 'stdin') {
        const src = path.join(dir, 'harness.cpp')
        const csrc = cppHarness(req, mode as 'function' | 'class', dir)
        fs.writeFileSync(src, csrc)
        const bin = path.join(dir, 'harness')
        const cc = await runSandboxedAsync('g++', ['-O2', '-std=c++17', src, '-o', bin], { cwd: dir, timeMs: 25_000, capMs: 45_000 })
        if (cc.timedOut) return { status: 'timeout', cases: [], stdout: '', stderr: 'compilation timed out (25s)', durationMs: Date.now() - started }
        if (cc.status !== 0) return { status: 'compile_error', cases: [], stdout: '', stderr: String(cc.stderr ?? '').slice(0, 2000), durationMs: Date.now() - started }
        const r = await runSandboxedAsync(bin, [], { cwd: dir, timeMs, maxBuffer: 16 * 1024 * 1024 })
        if (r.timedOut) return { status: 'timeout', cases: [], stdout: '', stderr: 'timeout', durationMs: Date.now() - started }
        return harnessReport(String(r.stdout ?? ''), String(r.stderr ?? ''), tests, Date.now() - started, mode as any)
      }
      const src = path.join(dir, 'main.cpp')
      fs.writeFileSync(src, req.code)
      const bin = path.join(dir, 'main')
      const cc = await runSandboxedAsync('g++', ['-O2', '-std=c++17', src, '-o', bin], { cwd: dir, timeMs: 20_000, capMs: 45_000 })
      if (cc.timedOut) return { status: 'timeout', cases: [], stdout: '', stderr: 'compilation timed out (20s)', durationMs: Date.now() - started }
      if (cc.status !== 0) return { status: 'compile_error', cases: [], stdout: '', stderr: String(cc.stderr ?? '').slice(0, 2000), durationMs: Date.now() - started }
      const cases: { id: string; passed: boolean; hidden: boolean; timeMs: number; error?: string; stdout?: string }[] = []
      for (const t of tests) {
        const r = await runSandboxedAsync(bin, [], { cwd: dir, input: String(t.input ?? ''), timeMs, maxBuffer: 8 * 1024 * 1024 })
        if (r.timedOut) cases.push({ id: t.id, passed: false, hidden: Boolean(t.hidden), timeMs, error: 'timeout' })
        else cases.push({ id: t.id, passed: compareStdout(r.stdout ?? '', String(t.expected ?? '')), hidden: Boolean(t.hidden), timeMs: 0, stdout: r.stdout ?? '' })
      }
      return baseReport(cases, '', '', Date.now() - started)
    }

    // java
    if (mode !== 'stdin') {
      const src = path.join(dir, 'Harness.java')
      const jsrc = javaHarness(req, mode as 'function' | 'class', dir)
      fs.writeFileSync(src, jsrc)
      const jc = await runSandboxedAsync('javac', ['-encoding', 'UTF-8', '-d', dir, src], { cwd: dir, timeMs: 40_000, capMs: 60_000 })
      if (jc.timedOut) return { status: 'timeout', cases: [], stdout: '', stderr: 'compilation timed out (40s)', durationMs: Date.now() - started }
      if (jc.status !== 0) return { status: 'compile_error', cases: [], stdout: '', stderr: String(jc.stderr ?? '').slice(0, 2000), durationMs: Date.now() - started }
      const r = await runSandboxedAsync('java', ['-cp', dir, 'Harness'], { cwd: dir, timeMs, maxBuffer: 16 * 1024 * 1024 })
      if (r.timedOut) return { status: 'timeout', cases: [], stdout: '', stderr: 'timeout', durationMs: Date.now() - started }
      return harnessReport(String(r.stdout ?? ''), String(r.stderr ?? ''), tests, Date.now() - started, mode as any)
    }
    const src = path.join(dir, 'Main.java')
    fs.writeFileSync(src, req.code)
    const jc = await runSandboxedAsync('javac', ['-d', dir, src], { cwd: dir, timeMs: 30_000, capMs: 60_000 })
    if (jc.timedOut) return { status: 'timeout', cases: [], stdout: '', stderr: 'compilation timed out (30s)', durationMs: Date.now() - started }
    if (jc.status !== 0) return { status: 'compile_error', cases: [], stdout: '', stderr: String(jc.stderr ?? '').slice(0, 2000), durationMs: Date.now() - started }
    const cases: { id: string; passed: boolean; hidden: boolean; timeMs: number; error?: string; stdout?: string }[] = []
    for (const t of tests) {
      const r = await runSandboxedAsync('java', ['-cp', dir, 'Main'], { cwd: dir, input: String(t.input ?? ''), timeMs, maxBuffer: 8 * 1024 * 1024 })
      if (r.timedOut) cases.push({ id: t.id, passed: false, hidden: Boolean(t.hidden), timeMs, error: 'timeout' })
      else cases.push({ id: t.id, passed: compareStdout(r.stdout ?? '', String(t.expected ?? '')), hidden: Boolean(t.hidden), timeMs: 0, stdout: r.stdout ?? '' })
    }
    return baseReport(cases, '', '', Date.now() - started)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}